import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import archive from '../src/archive.mjs';
const jpeg=Uint8Array.from([255,216,255,192,0,11,8,0,16,0,16,1,1,17,0,255,217]),host='archive.test',token='Q'.repeat(40);
const old='2020-01-01T00:00:00Z',later='2020-01-01T00:01:00Z',sha='a'.repeat(64),md5='b'.repeat(32);
function fixture(){
 const db=new DatabaseSync(':memory:');
 for(const name of ['0001_pilot.sql','0002_local_pilot.sql','0003_archive_controls.sql','0004_api_limits.sql','0005_upload_evidence.sql','0006_recovery.sql','0007_scan_progress.sql','0011_classifier_progress_index.sql','0013_batch_cursor.sql']) db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
 db.exec('UPDATE archive_controls SET ai_enabled=1,uploads_enabled=1');
 const d1={prepare(sql){let p=[];return {bind(...v){p=v;return this;},first(){return db.prepare(sql).get(...p)||null;},run(){return db.prepare(sql).run(...p);}};}};
 let calls=0,p=.98;
 const env={PILOT_HOST:host,SHORTCUT_TOKEN:token,DB:d1,AI:{async run(){calls++;return {answers:{concert:{noul:p}}};}}};
 return {db,env,calls:()=>calls,prob:v=>{p=v;},classify:(date=old,name='IMG_001',frame=jpeg)=>archive.fetch(new Request('https://'+host+'/api/scan/classify',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'image/jpeg','X-Archive-Recorded-At':date,'X-Archive-Source-Name':name},body:frame}),env),
 mark:date=>archive.fetch(new Request('https://'+host+'/api/scan/checkpoint',{method:'POST',headers:{Authorization:'Bearer '+token,'X-Archive-Recorded-At':date}}),env),
 next:()=>archive.fetch(new Request('https://'+host+'/api/scan/next',{headers:{Authorization:'Bearer '+token}}),env),
 complete:b=>archive.fetch(new Request('https://'+host+'/api/scan/complete',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(b)}),env)};
}
test('non-concert scans complete and update overlapped date; duplicate uses cache without new AI',async()=>{
 const f=fixture();f.prob(.01);
 let r=await f.classify();let b=await r.json();assert.equal(r.status,200);assert.equal(b.scanComplete,true);assert.equal(b.scanOutcome,'non_concert');assert.match(b.sourceKey,/^[a-f0-9]{64}$/);
 assert.equal(await (await f.mark(old)).text(),"SAVED");
 let next=await (await f.next()).json();assert.equal(next.startDate,'2019-12-31T23:59:55.000Z');assert.equal(next.completed,1);assert.equal(f.calls(),1);
 r=await f.classify();b=await r.json();assert.equal(b.cached,true);assert.equal(b.scanComplete,true);assert.equal(f.calls(),1);
});
test('concert checkpoint is pending until recovery confirmed; manual scans do not move the cursor',async()=>{
 const f=fixture();let r=await f.classify();let b=await r.json();assert.equal(b.scanComplete,false);const key=b.sourceKey;
 assert.equal((await f.complete({sourceKey:key,sha256:sha})).status,409);
 let next=await (await f.next()).json();assert.equal(next.startDate,'1970-01-01T00:00:00.000Z');assert.equal(next.pending,1);
 f.prob(.01);const other=jpeg.slice();other[13]=18;await f.classify(later,'IMG_002',other);
 next=await (await f.next()).json();assert.equal(next.startDate,'1970-01-01T00:00:00.000Z');assert.equal((await f.mark(old)).status,409);
 f.db.prepare("INSERT INTO archive_media(sha256,md5,size,filename,recorded_at,mime,state) VALUES(?,?,?,?,?,?,?)").run(sha,md5,100,'test',old,'video/quicktime','md5_verified');
 f.db.prepare("INSERT INTO archive_recovery_receipts(id,sha256,recovered_sha256,method) VALUES(?,?,?,'owner_manual_confirmation')").run('test-recovery',sha,sha);
 r=await f.complete({sourceKey:key,sha256:sha});b=await r.json();assert.equal(b.scanOutcome,'archived');assert.equal(b.scanComplete,true);assert.equal(b.deleteAllowed,false);
 await f.mark(later);await f.mark(old);
 next=await (await f.next()).json();assert.equal(next.startDate,'2020-01-01T00:00:55.000Z');assert.equal(next.archived,1);
 r=await f.classify();b=await r.json();assert.equal(b.scanOutcome,'archived');assert.equal(b.scanComplete,true);
});
test('invalid dates cannot advance; oversized review must be greater than limit',async()=>{
 const f=fixture();
 assert.equal((await f.classify('not-a-date')).status,400);assert.equal(f.calls(),0);
 const b=await (await f.classify()).json();
 assert.equal((await f.complete({sourceKey:b.sourceKey,outcome:'oversized',size:10})).status,400);
 const done=await (await f.complete({sourceKey:b.sourceKey,outcome:'oversized',size:'6000000000'})).json();
 assert.equal(done.scanOutcome,'oversized');assert.equal(done.deleteAllowed,false);
 const next=await (await f.next()).json();assert.equal(next.review,1);
});

test('changing criteria resets only the matching scan checkpoint and rejects stale completion',async()=>{
 const f=fixture();f.prob(.01);
 const before=await (await f.classify()).json();
 assert.equal((await (await f.next()).json()).completed,1);
 f.prob(.98);
 const other=jpeg.slice();other[13]=18;
 const pending=await (await f.classify(later,'another-video',other)).json();
 assert.equal(pending.scanComplete,false);
 f.env.ARCHIVE_MATCH_INSTRUCTIONS='Is someone clearly playing a musical instrument?';
 const next=await (await f.next()).json();
 assert.equal(next.completed,0);assert.equal(next.pending,0);
 assert.equal(next.startDate,'1970-01-01T00:00:00.000Z');
 assert.equal((await f.complete({sourceKey:pending.sourceKey,outcome:'oversized',size:6000000000})).status,404);
 const after=await (await f.classify()).json();
 assert.notEqual(after.modelRevision,before.modelRevision);
 assert.notEqual(after.sourceKey,before.sourceKey);
 assert.equal(after.cached,false);assert.equal(f.calls(),3);
 // Both revisions still consume the account's shared daily AI allowance.
 assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM archive_ai_claims').get().n,3);
});
test('a future standalone test cannot skip remaining chronological videos',async()=>{
 const f=fixture();f.prob(.01);
 await f.classify(old);
 assert.equal((await f.mark(old)).status,200);
 await f.classify('2025-12-01T00:00:00Z','manual');
 assert.equal((await f.mark(later)).status,409);
 assert.equal((await (await f.next()).json()).startDate,'2019-12-31T23:59:55.000Z');
});

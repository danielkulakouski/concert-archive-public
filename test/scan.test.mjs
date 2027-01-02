import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import archive from '../src/archive.mjs';
const jpeg=Uint8Array.from([255,216,255,192,0,11,8,0,16,0,16,1,1,17,0,255,217]),host='archive.test',token='Q'.repeat(40);
const old='2020-01-01T00:00:00Z',later='2020-01-01T00:01:00Z',sha='a'.repeat(64),md5='b'.repeat(32);
function fixture(){
 const db=new DatabaseSync(':memory:');
 for(const name of ['0001_pilot.sql','0002_local_pilot.sql','0003_archive_controls.sql','0004_api_limits.sql','0005_upload_evidence.sql','0006_recovery.sql','0007_scan_progress.sql','0011_classifier_progress_index.sql','0013_batch_cursor.sql','0016_scan_retries.sql','0017_scan_trace.sql','0018_read_holds.sql']) db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
 db.exec('UPDATE archive_controls SET ai_enabled=1,uploads_enabled=1');
 const d1={prepare(sql){let p=[];return {bind(...v){p=v;return this;},all(){return {results:db.prepare(sql).all(...p)};},first(){return db.prepare(sql).get(...p)||null;},run(){return db.prepare(sql).run(...p);}};}};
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
 let next=await (await f.next()).json();assert.equal(next.resumeAt,'2019-12-31T23:59:55.000Z');assert.equal(next.completed,1);assert.equal(f.calls(),1);
 r=await f.classify();b=await r.json();assert.equal(b.cached,true);assert.equal(b.scanComplete,true);assert.equal(f.calls(),1);
});
test('concert checkpoint is pending until recovery confirmed; manual scans do not move the cursor',async()=>{
 const f=fixture();let r=await f.classify();let b=await r.json();assert.equal(b.scanComplete,false);const key=b.sourceKey;
 assert.equal((await f.complete({sourceKey:key,sha256:sha})).status,409);
 let next=await (await f.next()).json();assert.equal(next.resumeAt,'1970-01-01T00:00:00.000Z');assert.equal(next.pending,1);
 f.prob(.01);const other=jpeg.slice();other[13]=18;await f.classify(later,'IMG_002',other);
 next=await (await f.next()).json();assert.equal(next.resumeAt,'1970-01-01T00:00:00.000Z');assert.equal((await f.mark(old)).status,409);
 f.db.prepare("INSERT INTO archive_media(sha256,md5,size,filename,recorded_at,mime,state) VALUES(?,?,?,?,?,?,?)").run(sha,md5,100,'test',old,'video/quicktime','md5_verified');
 f.db.prepare("INSERT INTO archive_recovery_receipts(id,sha256,recovered_sha256,method) VALUES(?,?,?,'owner_manual_confirmation')").run('test-recovery',sha,sha);
 r=await f.complete({sourceKey:key,sha256:sha});b=await r.json();assert.equal(b.scanOutcome,'archived');assert.equal(b.scanComplete,true);assert.equal(b.deleteAllowed,false);
 await f.mark(later);await f.mark(old);
 next=await (await f.next()).json();assert.equal(next.resumeAt,'2020-01-01T00:00:55.000Z');assert.equal(next.archived,1);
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
 assert.equal(next.resumeAt,'1970-01-01T00:00:00.000Z');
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
 assert.equal((await (await f.next()).json()).resumeAt,'2019-12-31T23:59:55.000Z');
});
test('retry a skipped concert without rolling back progress or trapping a missing asset',async()=>{
 const f=fixture();
 const item=await (await f.classify(old)).json();
 f.prob(.01);const other=jpeg.slice();other[13]=18;
 await f.classify(later,'other',other);await f.mark(later);
 const next=async()=>await (await f.next()).json();
 const r=await next();
 assert.equal(r.resumeAt,'2019-12-31T23:59:59.000Z');
 assert.equal(r.lastCompletedAt,'2020-01-01T00:01:00.000Z');
 assert.equal(r.pending,1);
 assert.equal((await next()).retryAt,null);
 f.db.exec('UPDATE archive_scan_retries SET offered_at=unixepoch()-21601');
 assert.equal((await next()).retryAt,r.retryAt);
 assert.equal((await f.complete({sourceKey:item.sourceKey,sha256:sha})).status,409);
});
test('prioritize interrupted uploads, rotate gaps, and respect attempt limits',async()=>{
 const f=fixture(), middle='2020-01-01T00:00:30Z';
 await f.classify(old);const b=await (await f.classify(middle,'reserved')).json();
 const other=jpeg.slice();other[13]=18;f.prob(.01);await f.classify(later,'other',other);await f.mark(later);
 f.db.prepare("INSERT INTO archive_media(sha256,md5,size,filename,recorded_at,mime,state) VALUES(?,?,?,?,?,?,?)").run(sha,md5,100,'test',new Date(middle).toISOString(),'video/quicktime','reserved');
 f.db.prepare('INSERT INTO archive_media_evidence SELECT ?,frame_sha256,model_revision FROM archive_scan_items WHERE source_key=?').run(sha,b.sourceKey);
 const next=async()=> (await (await f.next()).json()).retryAt;
 const add=()=>f.db.prepare('INSERT INTO archive_upload_attempts(id,sha256) VALUES(?,?)').run(crypto.randomUUID(),sha);
 add();
 assert.equal(await next(),new Date(old).toISOString());
 assert.equal(await next(),null);
 f.db.exec('DELETE FROM archive_scan_retries; UPDATE archive_upload_attempts SET issued_at=unixepoch()-1000');
 assert.equal(await next(),new Date(middle).toISOString());
 assert.equal(await next(),new Date(old).toISOString());
});
import {traceInit} from '../src/scan.mjs';
test('repeated previews flag a stalled read without skipping, storing names or claiming success',async()=>{
 const f=fixture(),next=async()=> (await (await f.next()).json());
 const a=await (await f.classify()).json();
 assert.equal((await next()).retryHint,null);
 await f.classify();
 const r=await next();
 assert.deepEqual(r.retryHint,{recordedAt:a.recordedAt,previews:2,reason:'repeated_preview_without_init'});
 assert.equal(r.pending,1);assert.equal(r.lastCompletedAt,null);
 await traceInit(f.env.DB,a.recordedAt,a.frameSha256,a.modelRevision);
 assert.equal((await next()).retryHint,null);
 await f.classify(old,'other');await f.classify(old,'other');
 await traceInit(f.env.DB,a.recordedAt,a.frameSha256,a.modelRevision);
 assert.equal((await next()).retryHint.previews,2);
 for(let i=0;i<65;i++)await f.classify();
 const trace=f.db.prepare('SELECT * FROM archive_scan_trace').all();
 assert.equal(trace.length,64);assert.ok(!JSON.stringify(trace).includes('IMG_'));
 f.db.exec('DROP TABLE archive_scan_trace');
 assert.equal((await f.classify()).status,200);assert.equal((await next()).pending,2);
});
test('resume past an interrupted read, keep pending, and retry without extending the hold',async()=>{
 const f=fixture(),next=async()=> (await f.next()).json();
 await next();
 const a=await (await f.classify()).json();
 assert.equal(a.scanOutcome,'pending');
 const restart=await next();
 assert.equal(restart.deferred,1);assert.equal(restart.pending,1);assert.equal(restart.completed,0);
 const skip=await (await f.classify()).json();
 assert.equal(skip.scanOutcome,'uncertain');assert.equal(skip.decision,'concert');
 assert.equal(skip.deferred,true);assert.equal(skip.scanComplete,false);assert.equal(skip.deleteAllowed,false);
 assert.equal(await (await f.mark(old)).text(),'SAVED');
 assert.equal((await next()).lastCompletedAt,null);
 assert.equal((await f.complete({sourceKey:a.sourceKey,sha256:sha})).status,409);
 const different=await (await f.classify(old,'same-second')).json();
 assert.equal(different.scanOutcome,'pending');
 f.prob(.01);const other=jpeg.slice();other[13]=18;
 await f.classify(later,'later',other);await f.mark(later);
 const run=await next();
 assert.equal(run.lastCompletedAt,new Date(later).toISOString());
 assert.equal(run.deferred,2);assert.equal(run.retryAt,null);
 assert.equal((await (await f.classify()).json()).retryAfter,skip.retryAfter);
 f.db.prepare('UPDATE archive_read_holds SET retry_after=unixepoch()-1 WHERE source_key=?').run(a.sourceKey);
 assert.equal((await next()).retryAt,a.recordedAt);
 assert.equal((await (await f.classify()).json()).scanOutcome,'pending');
 assert.equal((await next()).deferred,2);
});
test('init clears a hold and an upload interruption is not treated as a Photos read failure',async()=>{
 const f=fixture();await f.next();
 const a=await (await f.classify()).json();
 await f.next();
 await traceInit(f.env.DB,a.recordedAt,a.frameSha256,a.modelRevision);
 assert.equal((await (await f.next()).json()).deferred,0);
 assert.equal((await (await f.classify()).json()).scanOutcome,'pending');
 await traceInit(f.env.DB,a.recordedAt,a.frameSha256,a.modelRevision);
 assert.equal((await (await f.next()).json()).deferred,0);
});
test('resume with padded dates and reconcile the Oct 28 gap independently of cursor',async()=>{
 const f=fixture(), run=(inventory,count)=>archive.fetch(new Request('https://'+host+'/api/scan/reconcile',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({inventory,count})}),f.env);
 const dates=['00:33:03','00:39:36','00:59:41','01:03:11','01:14:07','01:18:18'].map(t=>'2024-10-29T'+t+'-04:00');
 await f.next();await f.classify(dates[0],'IMG_5075');
 const other=jpeg.slice();other[13]=20;f.prob(.01);
 await f.classify(later,'known',other);await f.mark(later);
 const inv=dates.map((d,i)=>'i'+(i+1)+'|'+d+'|IMG_'+(5075+i)).join('\n')+'\ni7|'+later+'|known\ni8|'+later+'|different';
 const plan=await (await run(inv,8)).json();
 assert.equal(plan.held,1);assert.equal(plan.known,1);assert.equal(plan.missing,6);
 for(const i of [2,3,4,5,6,8])assert.equal(plan['i'+i],'RUN');
 assert.equal(plan.i1,'SKIP');assert.equal(plan.i7,'SKIP');assert.equal(plan.deleteAllowed,false);
 assert.equal((await run(inv,9)).status,400);
 const next=await (await f.next()).json();
 assert.equal(next.lastCompletedAt,new Date(later).toISOString());
 assert.equal(Date.parse(next.resumeAt)-Date.parse(next.startDate),36*3600000);
 assert.equal(f.calls(),2);
 const many=Array.from({length:251},(_,i)=>'i'+(i+1)+'|'+old+'|clip'+i).join('\n');
 assert.equal((await (await run(many,251)).json()).i251,'SKIP');
});

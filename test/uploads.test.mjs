import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHmac,createHash} from 'node:crypto';
import archive from '../src/archive.mjs';
import {parseUpload} from '../src/uploads.mjs';
import {signArchive} from '../src/r2-sign.mjs';
import {classifierRevision} from '../src/classification-config.mjs';
const REVISION=await classifierRevision();
const SHA='a'.repeat(64), MD5='b'.repeat(32), FRAME='c'.repeat(64), NON='d'.repeat(64);
const HOST='archive.test', TOKEN='Y'.repeat(40), input={sha256:SHA,md5:MD5,frameSha256:FRAME,size:'300000000',name:'IMG_1234.MOV'};
function fixture(){
  const db=new DatabaseSync(':memory:');
  for(const name of ['0001_pilot.sql','0002_local_pilot.sql','0003_archive_controls.sql','0004_api_limits.sql','0005_upload_evidence.sql','0006_recovery.sql','0007_scan_progress.sql','0008_stage_status.sql','0009_gallery_organization.sql']) db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  db.exec("UPDATE archive_controls SET ai_enabled=1, uploads_enabled=1, upload_daily_requests=3, upload_daily_bytes=2000000000;");
  db.prepare("INSERT INTO archive_ai_claims(frame_sha256,model_revision,decision,probability) VALUES(?,?,'concert',0.98),(?,?,'non_concert',0.01)").run(FRAME,REVISION,NON,REVISION);
  const d1={prepare(sql){let params=[];return {bind(...v){params=v;return this;},first(){return db.prepare(sql).get(...params)||null;},run(){return db.prepare(sql).run(...params);},execute(){const stmt=db.prepare(sql);if(/RETURNING/i.test(sql))return {results:stmt.all(...params)};return {meta:{changes:stmt.run(...params).changes},results:[]};}};},async batch(stmts){db.exec('BEGIN IMMEDIATE');try{const results=stmts.map(s=>s.execute());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}};
  let object=null;const reads=[];
  const env={DB:d1,PILOT_HOST:HOST,SHORTCUT_TOKEN:TOKEN,R2_ACCOUNT_ID:'1'.repeat(32),R2_ACCESS_KEY_ID:'example-test-id',R2_SECRET_ACCESS_KEY:'example-test-secret',ARCHIVE:{
    async head(key){assert.equal(key,'archive/'+SHA);return object;},
    async get(key,opts){assert.equal(key,'archive/'+SHA);assert.equal(opts.onlyIf.etagMatches,object.etag);reads.push(opts.range);return {body:true,arrayBuffer:async()=>new ArrayBuffer(opts.range.length)};}
  }};
  return {db,env,reads,setObject:o=>{object=o;},request:async(path,b=input,token=TOKEN)=>archive.fetch(new Request('https://'+HOST+'/api/uploads/'+path,{method:'POST',headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(b)}),env)};
}
function rowCount(f,table){return f.db.prepare('SELECT count(*) n FROM '+table).get().n;}
test('parse validates formats, normalized keys, bounded size, date and path',()=>{
  assert.equal(parseUpload(input).size,300000000);
  assert.equal(parseUpload(input).recordedAt,'');
  for(const b of [{...input,size:'322 MB'},{...input,size:5000000001},{...input,name:'../file.MOV'},{...input,name:'notes.txt'},{...input,frameSha256:'bad'},{...input,recordedAt:'yesterday'}])assert.equal(parseUpload(b),null);
});
test('unauthenticated and negative classification cannot reserve or sign',async()=>{
  const f=fixture();
  assert.equal((await f.request('init',input,'bad')).status,401);
  assert.equal((await f.request('init',{...input,frameSha256:NON})).status,403);
  assert.equal(rowCount(f,'archive_media'),0);
  assert.equal(rowCount(f,'archive_upload_attempts'),0);
});
test('successful reservation and immediate retry blocked',async()=>{
  const f=fixture();
  const r=await f.request('init');assert.equal(r.status,200);
  const b=await r.json();
  assert.equal(b.status,'upload_ready');assert.equal(b.deleteAllowed,false);assert.equal(b.contentLength,300000000);
  assert.equal(b.contentMD5,Buffer.from(MD5,'hex').toString('base64'));assert.equal(b.ifNoneMatch,'*');
  const u=new URL(b.uploadUrl);assert.equal(u.pathname,'/concert-archive/archive/'+SHA);
  assert.equal(u.searchParams.get('X-Amz-SignedHeaders'),'content-length;content-md5;host;if-none-match');
  assert.equal(rowCount(f,'archive_media'),1);assert.equal(rowCount(f,'archive_media_evidence'),1);assert.equal(rowCount(f,'archive_upload_attempts'),1);
  const retry=await f.request('init');assert.equal(retry.status,409);assert.equal((await retry.json()).error,'upload_cooldown');assert.equal(rowCount(f,'archive_upload_attempts'),1);
});
test('disabled, capacity and daily byte failures roll back entire reservation',async()=>{
  for(const [sql,status,error] of [
    ['UPDATE archive_controls SET uploads_enabled=0',503,'uploads_disabled'],
    ['UPDATE archive_controls SET capacity_bytes=1',409,'archive_capacity_exceeded'],
    ['UPDATE archive_controls SET upload_daily_bytes=1',429,'daily_upload_bytes']
  ]){
    const f=fixture();f.db.exec(sql);const r=await f.request('init');assert.equal(r.status,status);assert.equal((await r.json()).error,error);
    for(const table of ['archive_media','archive_media_evidence','archive_upload_attempts'])assert.equal(rowCount(f,table),0);
  }
});
test('status pending then exact MD5 and retrieval; no duplicate issuance; GET signed, not public',async()=>{
  const f=fixture();await f.request('init');
  let r=await f.request('status',{sha256:SHA});assert.equal((await r.json()).status,'pending');
  f.setObject({size:Number(input.size),etag:MD5,version:'v1',checksums:{md5:Buffer.from(MD5,'hex')}});
  r=await f.request('status',{sha256:SHA});let b=await r.json();assert.equal(b.status,'md5_verified');assert.equal(b.md5Matched,true);assert.equal(b.sha256Matched,null);assert.equal(b.retrievable,true);assert.equal(b.deleteAllowed,false);
  assert.deepEqual(f.reads,[{offset:0,length:16},{offset:Number(input.size)-16,length:16}]);
  r=await f.request('init');b=await r.json();assert.equal(b.alreadyStored,true);assert.equal(b.uploadUrl,undefined);assert.equal(rowCount(f,'archive_upload_attempts'),1);
  r=await f.request('download',{sha256:SHA});b=await r.json();assert.equal(b.expectedSha256,SHA);assert.equal(new URL(b.downloadUrl).searchParams.get('X-Amz-SignedHeaders'),'host');assert.equal(b.deleteAllowed,false);
});
test('wrong size or checksum permanently blocks upload and download',async()=>{
  const f=fixture();await f.request('init');f.setObject({size:1,etag:MD5,version:'v1',checksums:{md5:Buffer.from(MD5,'hex')}});
  const r=await f.request('status',{sha256:SHA});assert.equal(r.status,409);assert.equal((await r.json()).status,'integrity_failed');
  assert.equal((await f.request('init')).status,409);assert.equal((await f.request('download',{sha256:SHA})).status,409);
});
test('independent Node crypto verifies both GET and PUT SigV4 signatures',async()=>{
  const f=fixture(), row=parseUpload(input), now=new Date('2026-12-28T21:00:00Z');
  for(const method of ['PUT','GET']){
    const signed=await signArchive(f.env,row,method,now),u=new URL(signed.uploadUrl||signed.downloadUrl);
    const sig=u.searchParams.get('X-Amz-Signature');u.searchParams.delete('X-Amz-Signature');
    const names=u.searchParams.get('X-Amz-SignedHeaders');
    const headers={host:u.hostname,'content-length':String(row.size),'content-md5':Buffer.from(row.md5,'hex').toString('base64'),'if-none-match':'*'};
    const query=[...u.searchParams.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&');
    // All AWS query parameter names share X-Amz- prefix and ASCII order here.
    const canon=[method,u.pathname,query,names.split(';').map(n=>n+':'+headers[n]+'\n').join(''),names,'UNSIGNED-PAYLOAD'].join('\n');
    const date='20261228',scope=date+'/auto/s3/aws4_request',stringToSign=['AWS4-HMAC-SHA256','20261228T210000Z',scope,createHash('sha256').update(canon).digest('hex')].join('\n');
    let k='AWS4'+f.env.R2_SECRET_ACCESS_KEY;for(const p of [date,'auto','s3','aws4_request'])k=createHmac('sha256',k).update(p).digest();
    assert.equal(sig,createHmac('sha256',k).update(stringToSign).digest('hex'));
  }
});

test('iPhone name without extension is accepted without guessing MIME; diagnostics do not echo values',async()=>{
  const b={...input,name:'IMG_1234'};
  assert.equal(parseUpload(b).mime,'application/octet-stream');
  assert.equal(parseUpload({...b,fileExtension:'MOV'}).name,'IMG_1234.mov');
  const f=fixture();const r=await f.request('init',{...b,frameSha256:'wrong'});
  assert.equal(r.status,400);const body=await r.json();assert.deepEqual(body.invalidFields,['frameSha256']);assert.equal(rowCount(f,'archive_media'),0);
  assert.equal((await f.request('init',b)).status,200);
});


test('full recovery receipt is version-bound, digest-checked, idempotent and never allows deletion',async()=>{
  const f=fixture();await f.request('init');f.setObject({size:Number(input.size),etag:MD5,version:'v1',checksums:{md5:Buffer.from(MD5,'hex')}});
  const download=await (await f.request('download',{sha256:SHA})).json();assert.match(download.recoveryId,/^[a-f0-9-]{36}$/);
  const body={sha256:SHA,recoveredSha256:SHA,recoveryId:download.recoveryId};
  assert.equal((await f.request('confirm-recovery',{...body,recoveredSha256:'e'.repeat(64)})).status,409);
  assert.equal((await f.request('confirm-recovery',{...body,recoveryId:'11111111-1111-1111-1111-111111111111'})).status,409);
  assert.equal(rowCount(f,'archive_recovery_receipts'),0);
  let r=await f.request('confirm-recovery',body);assert.equal(r.status,200);let b=await r.json();
  assert.equal(b.recoveryConfirmed,true);assert.equal(b.deleteAllowed,false);assert.equal(b.sha256Matched,null);
  r=await f.request('confirm-recovery',body);b=await r.json();assert.equal(b.alreadyConfirmed,true);assert.equal(rowCount(f,'archive_recovery_receipts'),1);
  r=await f.request('status',{sha256:SHA});b=await r.json();assert.equal(b.recoveryConfirmed,true);
  f.setObject({size:Number(input.size),etag:MD5,version:'v2',checksums:{md5:Buffer.from(MD5,'hex')}});
  assert.equal((await f.request('confirm-recovery',body)).status,409);
  r=await f.request('status',{sha256:SHA});assert.equal((await r.json()).recoveryConfirmed,false);
});

test('preserve phone calendar date before UTC conversion and keep user override',async()=>{
  const f=fixture(),date='2025-07-05T23:45:00-07:00';
  const result=await f.request('init',{...input,recordedAt:date});
  assert.equal(result.status,200);
  assert.equal(f.db.prepare('SELECT recorded_at FROM archive_media WHERE sha256=?').get(SHA).recorded_at,'2025-07-06T06:45:00.000Z');
  assert.equal(f.db.prepare('SELECT capture_day FROM archive_gallery_info WHERE sha256=?').get(SHA).capture_day,'2025-07-05');
  f.db.prepare('UPDATE archive_gallery_info SET override_day=? WHERE sha256=?').run('2025-07-04',SHA);
  f.setObject({size:Number(input.size),etag:MD5,version:'v1',checksums:{md5:Buffer.from(MD5,'hex')}});
  const r=await f.request('init',{...input,recordedAt:date});
  assert.equal(r.status,200);
  assert.equal(f.db.prepare('SELECT override_day FROM archive_gallery_info WHERE sha256=?').get(SHA).override_day,'2025-07-04');
  assert.equal(rowCount(f,'archive_upload_attempts'),1);
});

test('changing matching criteria cannot use old positive evidence to reserve storage',async()=>{
  const f=fixture();
  f.env.ARCHIVE_MATCH_INSTRUCTIONS='Is a person clearly playing a musical instrument?';
  const r=await f.request('init');
  assert.equal(r.status,403);
  assert.equal((await r.json()).error,'concert_evidence_required');
  assert.equal(rowCount(f,'archive_media'),0);
  assert.equal(rowCount(f,'archive_upload_attempts'),0);
});
test('travel does not split a Vancouver show across Eastern midnight',()=>{
 const day=(recordedAt,captureTimeZone)=>parseUpload({...input,recordedAt,captureTimeZone},'America/Vancouver').captureDay;
 for(const stamp of ['2024-09-27T23:59:00-04:00','2024-09-28T00:18:28-04:00','2024-09-28T05:13:18Z'])assert.equal(day(stamp),'2024-09-27');
 assert.equal(day('2024-09-28T07:00:00Z'),'2024-09-28');
 assert.equal(day('2024-01-28T07:59:00Z'),'2024-01-27');
 assert.equal(day('2024-09-28T05:13:18Z','America/Toronto'),'2024-09-28');
 assert.equal(day('2024-10-29T04:33:03Z'),'2024-10-28');
});

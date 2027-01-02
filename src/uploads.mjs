import {traceInit} from './scan.mjs';
import {MATCH_THRESHOLD} from './classification-config.mjs';
import {signArchive,signingConfigured,objectKey} from './r2-sign.mjs';
const hex=bytes=>bytes?Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join(''):null;
const MAX_BYTES=5000000000;
const digestInput=(s,n)=>typeof s==='string'&&new RegExp('^[a-fA-F0-9]{'+n+'}$').test(s)?s.toLowerCase():null;
const readRow=(db,sha)=>db.prepare('SELECT sha256,md5,size,state,filename,recorded_at,mime FROM archive_media WHERE sha256=?').bind(sha).first();
const DL_SQL=`INSERT INTO archive_download_requests(utc_day,count) VALUES(date('now'),1)
ON CONFLICT(utc_day) DO UPDATE SET count=count+1 WHERE count<30 RETURNING count`;
// D1 batch makes reservation, classification evidence, and counted upload attempt atomic.
export const MEDIA_SQL=`INSERT INTO archive_media(sha256,md5,size,filename,recorded_at,mime)
VALUES(?,?,?,?,?,?) ON CONFLICT(sha256) DO NOTHING`;
// Keep the first venue-local day on retry. Manual gallery overrides take precedence.
const CAPTURE_SQL=`INSERT INTO archive_gallery_info(sha256,capture_day) VALUES(?,?)
ON CONFLICT(sha256) DO UPDATE SET capture_day=COALESCE(archive_gallery_info.capture_day,excluded.capture_day)`;
export const EVIDENCE_SQL=`INSERT INTO archive_media_evidence(sha256,frame_sha256,model_revision)
SELECT sha256,?,? FROM archive_media WHERE sha256=? AND md5=? AND size=?
ON CONFLICT(sha256) DO NOTHING`;
export const ATTEMPT_SQL=`INSERT INTO archive_upload_attempts(id,sha256)
SELECT ?,sha256 FROM archive_media WHERE sha256=? AND md5=? AND size=? AND state='reserved' RETURNING id`;
export function metadataIssues(b) {
  if(!b||typeof b!=='object'||Array.isArray(b))return ['body'];
  const issues=[];
  for(const [field,length] of [['sha256',64],['md5',32],['frameSha256',64]])if(!digestInput(b[field],length))issues.push(field);
  const size=Number(b.size),name=b.name;
  if(!['number','string'].includes(typeof b.size)||!(/^[1-9][0-9]{0,9}$/).test(String(b.size))||!Number.isSafeInteger(size)||size>MAX_BYTES)issues.push('size');
  if(typeof name!=='string'||!name.length||name.length>255||/[\x00-\x1f\x7f/\\]/.test(name))issues.push('name');
  else if(name.includes('.')&&!/\.(mov|mp4|m4v)$/i.test(name))issues.push('name_extension');
  if(b.fileExtension!==undefined&&b.fileExtension!==''&&(typeof b.fileExtension!=='string'||!/^(mov|mp4|m4v)$/i.test(b.fileExtension)))issues.push('fileExtension');
  if(b.recordedAt!==undefined&&b.recordedAt!==''&&(typeof b.recordedAt!=='string'||b.recordedAt.length>40||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(b.recordedAt)||!Number.isFinite(Date.parse(b.recordedAt))))issues.push('recordedAt');
  return issues;
}
// The phone may be in a different zone when the archive runs.
function venueDay(timestamp,zone){
  if(!timestamp)return null;
  if(!zone)return timestamp.slice(0,10);
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(timestamp));
  const fields=Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return [fields.year,fields.month,fields.day].join('-');
}
export function parseUpload(b,defaultZone='') {
  if(metadataIssues(b).length)return null;
  const sha256=digestInput(b.sha256,64),md5=digestInput(b.md5,32),frameSha256=digestInput(b.frameSha256,64),size=Number(b.size);
  // iOS Get Name may omit the extension. Keep unknown media type generic;
  // an explicit fileExtension from the original asset may complete the name.
  const ext=b.name.includes('.')?b.name.split('.').pop().toLowerCase():(b.fileExtension||'').toLowerCase();
  const name=!b.name.includes('.')&&ext?b.name+'.'+ext:b.name;
  const mime=ext==='mov'?'video/quicktime':ext==='mp4'||ext==='m4v'?'video/mp4':'application/octet-stream';
  const recordedAt=b.recordedAt?new Date(b.recordedAt).toISOString():'';
  let captureDay;
  try {captureDay=venueDay(b.recordedAt,b.captureTimeZone||defaultZone);}
  catch {return null;}
  return {sha256,md5,frameSha256,size,name,mime,recordedAt,captureDay};
}
const knownError=e=>{
  const message=String(e);
  for(const [key,status] of [
    ['archive_capacity_exceeded',409],['daily_upload_requests',429],['daily_upload_bytes',429],['file_retry_limit',429],['upload_cooldown',409],['uploads_disabled',503],['concert_evidence_required',403],['not_uploadable',409]
  ])if(message.includes(key))return {key,status};
  return null;
};
// Only accept a verified object after R2 confirms the exact signed length and MD5;
// check retrieval with tiny samples from both ends. Never infer SHA-256 from MD5.
export async function inspectObject(env,row){
  const key=objectKey(row.sha256), obj=await env.ARCHIVE.head(key);
  if(!obj)return {status:row.state==='reserved'?'pending':'missing_object',sha256:row.sha256,bytes:row.size,retrievable:false,md5Matched:false,sha256Matched:null};
  const md5=hex(obj.checksums?.md5),sha=hex(obj.checksums?.sha256);
  if(obj.size!==row.size||md5!==row.md5||(sha!==null&&sha!==row.sha256)){
    await env.DB.prepare("UPDATE archive_media SET state='integrity_failed' WHERE sha256=?").bind(row.sha256).run();
    return {status:'integrity_failed',sha256:row.sha256,bytes:obj.size,retrievable:false,md5Matched:md5===row.md5,sha256Matched:sha===null?null:sha===row.sha256};
  }
  const length=Math.min(16,obj.size), offsets=[...new Set([0,obj.size-length])];
  for(const offset of offsets){
    // Pin retrieval to the observed ETag; conditional misses are not successful reads.
    const sample=await env.ARCHIVE.get(key,{range:{offset,length},onlyIf:{etagMatches:obj.etag}});
    if(!sample?.body||typeof sample.arrayBuffer!=='function'||(await sample.arrayBuffer()).byteLength!==length){
      return {status:'read_failed',sha256:row.sha256,bytes:obj.size,retrievable:false,md5Matched:true,sha256Matched:sha===null?null:sha===row.sha256};
    }
  }
  const state=sha===row.sha256?'sha256_verified':'md5_verified';
  await env.DB.prepare("UPDATE archive_media SET state=?,verified_at=COALESCE(verified_at,unixepoch()) WHERE sha256=? AND state<>'integrity_failed'").bind(state,row.sha256).run();
  if(row.state==='integrity_failed')return {status:'integrity_failed',sha256:row.sha256,bytes:obj.size,retrievable:false,md5Matched:true,sha256Matched:sha===null?null:sha===row.sha256};
  return {status:state,sha256:row.sha256,bytes:obj.size,retrievable:true,md5Matched:true,sha256Matched:sha===null?null:true,objectVersion:obj.version||null};
}
function inspectResponse(json,result,extra={}) {
  const {objectVersion,...publicResult}=result;
  return json(result.status==='integrity_failed'||result.status==='missing_object'?409:result.status==='read_failed'?503:200,{...publicResult,...extra});
}
async function init(b,env,json,revision){
  const input=parseUpload(b,env.ARCHIVE_TIME_ZONE||'');
  if(!input)return json(400,{error:'invalid_upload_metadata',invalidFields:metadataIssues(b),maxBytes:MAX_BYTES});
  const {sha256,md5,size,frameSha256,name,mime,recordedAt,captureDay}=input;
  const proof=await env.DB.prepare("SELECT decision,probability FROM archive_ai_claims WHERE frame_sha256=? AND model_revision=?").bind(frameSha256,revision).first();
  if(proof?.decision!=='concert'||!(proof.probability>=MATCH_THRESHOLD))return json(403,{error:'concert_evidence_required'});
  await traceInit(env.DB,recordedAt,frameSha256,revision);
  const prior=await readRow(env.DB,sha256);
  if(prior){
    if(prior.md5!==md5||prior.size!==size)return json(409,{error:'digest_metadata_conflict'});
    if(prior.state==='integrity_failed')return json(409,{error:'integrity_failed'});
    const status=await inspectObject(env,prior);
    if(status.status!=='pending'){
      if(captureDay&&status.retrievable)await env.DB.prepare(CAPTURE_SQL).bind(sha256,captureDay).run();
      return inspectResponse(json,status,{alreadyStored:status.retrievable});
    }
  }
  if(!signingConfigured(env))return json(503,{error:'signing_not_configured'});
  // Never generate a URL until all reservation and attempt quota checks have committed.
  const requestId=crypto.randomUUID();
  try{
    const result=await env.DB.batch([
      env.DB.prepare(MEDIA_SQL).bind(sha256,md5,size,name,recordedAt,mime),
      env.DB.prepare(EVIDENCE_SQL).bind(frameSha256,revision,sha256,md5,size),
      env.DB.prepare(ATTEMPT_SQL).bind(requestId,sha256,md5,size),
      ...(captureDay?[env.DB.prepare(CAPTURE_SQL).bind(sha256,captureDay)]:[])
    ]);
    if(result[2]?.results?.[0]?.id!==requestId)return json(409,{error:'not_uploadable'});
  }catch(e){
    const known=knownError(e);
    if(known)return json(known.status,{error:known.key,...(known.key==='upload_cooldown'?{retryAfterSeconds:900}:{})});
    throw e;
  }
  const signed=await signArchive(env,input,'PUT');
  return json(200,{status:'upload_ready',sha256,...signed,alreadyStored:false});
}
const receiptFor=(db,sha,version)=>db.prepare(
  "SELECT method,confirmed_at FROM archive_recovery_receipts WHERE sha256=? AND (object_version=? OR method='owner_manual_confirmation') ORDER BY confirmed_at DESC LIMIT 1"
).bind(sha,version||'').first();
const validRecoveryId=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
async function confirmRecovery(b,env,row,status,json) {
  if(!status.retrievable||!status.objectVersion)return json(409,{error:'object_not_retrievable'});
  const recoveryId=b.recoveryId,recoveredSha256=digestInput(b.recoveredSha256,64);
  if(!validRecoveryId(recoveryId)||!recoveredSha256)return json(400,{error:'invalid_recovery_metadata'});
  if(recoveredSha256!==row.sha256)return json(409,{error:'recovered_sha256_mismatch'});
  const existing=await env.DB.prepare('SELECT sha256,object_version,confirmed_at FROM archive_recovery_receipts WHERE challenge_id=?').bind(recoveryId).first();
  if(existing){
    if(existing.sha256!==row.sha256||existing.object_version!==status.objectVersion)return json(409,{error:'recovery_challenge_unavailable'});
    return inspectResponse(json,status,{recoveryConfirmed:true,verificationMethod:'shortcut_download',alreadyConfirmed:true});
  }
  const receipt=await env.DB.prepare(`INSERT INTO archive_recovery_receipts(id,sha256,recovered_sha256,method,object_version,challenge_id)
    SELECT ?,sha256,?,'shortcut_download',object_version,id FROM archive_recovery_challenges
    WHERE id=? AND sha256=? AND object_version=? AND issued_at>=unixepoch()-3600
    ON CONFLICT(challenge_id) DO NOTHING RETURNING id`).bind(recoveryId,recoveredSha256,recoveryId,row.sha256,status.objectVersion).first();
  if(!receipt){
    const concurrent=await env.DB.prepare('SELECT sha256,object_version FROM archive_recovery_receipts WHERE challenge_id=?').bind(recoveryId).first();
    if(!concurrent||concurrent.sha256!==row.sha256||concurrent.object_version!==status.objectVersion)return json(409,{error:'recovery_challenge_unavailable'});
  }
  return inspectResponse(json,status,{recoveryConfirmed:true,verificationMethod:'shortcut_download',alreadyConfirmed:false});
}
export const isUploadPath=path=>['/api/uploads/init','/api/uploads/status','/api/uploads/download','/api/uploads/confirm-recovery'].includes(path);
export async function uploadRoute(req,env,path,json,boundedBody,revision){
  if(req.method!=='POST')return json(405,{error:'method_not_allowed'});
  if(!env.ARCHIVE)return json(503,{error:'archive_not_configured'});
  if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return json(415,{error:'json_required'});
  let b;try{b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedBody(req,4096)));}catch{return json(400,{error:'invalid_body'});}
  if(path==='/api/uploads/init')return init(b,env,json,revision);
  const sha256=digestInput(b?.sha256,64);
  if(!sha256)return json(400,{error:'invalid_sha256'});
  const row=await readRow(env.DB,sha256);
  if(!row)return json(404,{error:'not_found'});
  const status=await inspectObject(env,row);
  if(path==='/api/uploads/status'){
    const receipt=status.retrievable?await receiptFor(env.DB,row.sha256,status.objectVersion):null;
    return inspectResponse(json,status,{recoveryConfirmed:!!receipt,verificationMethod:receipt?.method||null});
  }
  if(path==='/api/uploads/confirm-recovery')return confirmRecovery(b,env,row,status,json);
  if(!status.retrievable)return inspectResponse(json,status);
  if(!signingConfigured(env))return json(503,{error:'signing_not_configured'});
  if(!await env.DB.prepare(DL_SQL).first())return json(429,{error:'daily_download_limit'});
  if(!status.objectVersion)return json(503,{error:'object_version_unavailable'});
  const recoveryId=crypto.randomUUID();
  await env.DB.prepare('INSERT INTO archive_recovery_challenges(id,sha256,object_version) VALUES(?,?,?)').bind(recoveryId,row.sha256,status.objectVersion).run();
  const {objectVersion,...publicStatus}=status;
  return json(200,{...publicStatus,...await signArchive(env,row,'GET'),expectedSha256:row.sha256,expectedMD5:row.md5,recoveryId,receiptExpiresIn:3600});
}


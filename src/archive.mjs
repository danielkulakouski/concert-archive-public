import {scanHeaders,scanMetadataIssues,scanResult,isScanPath,scanRoute} from './scan.mjs';
import {isUploadPath,uploadRoute} from './uploads.mjs';
import {MODEL,MODEL_INPUT_NAME,MODEL_CONTEXT,MATCH_THRESHOLD,NON_MATCH_THRESHOLD,classifierConfig,classifierRevision} from './classification-config.mjs';
const MAX_FRAME = 512 * 1024;
const enc = new TextEncoder();
const hex = data => Array.from(new Uint8Array(data), x => x.toString(16).padStart(2, '0')).join('');
const digest = async data => hex(await crypto.subtle.digest('SHA-256', data));
const json = (status, value) => Response.json({...value, deleteAllowed:false}, {
  status, headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}
});
export const LIMIT_SQL = `INSERT INTO archive_api_requests(utc_day,count) VALUES(date('now'),1)
ON CONFLICT(utc_day) DO UPDATE SET count=count+1 WHERE count<5000 RETURNING count`;
export const CLAIM_SQL = `INSERT INTO archive_ai_claims(frame_sha256,model_revision)
VALUES(?,?) ON CONFLICT(frame_sha256,model_revision) DO NOTHING RETURNING decision`;
const LOOKUP = 'SELECT decision,probability FROM archive_ai_claims WHERE frame_sha256=? AND model_revision=?';
export async function authorized(req, secret) {
  if (typeof secret !== 'string' || secret.length<32) return false;
  const auth = req.headers.get('authorization') || '';
  if (auth.length>512 || !auth.startsWith('Bearer ')) return false;
  const a = await digest(enc.encode(auth.slice(7))), b = await digest(enc.encode(secret));
  let diff = 0;
  for(let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
async function boundedBody(req,max) {
  if (!req.body) throw new Error('empty');
  const declared=req.headers.get('content-length');
  if (declared!==null && (!/^\d+$/.test(declared)||Number(declared)>max)) throw new Error('size');
  const reader=req.body.getReader(), chunks=[];
  let size=0;
  for (;;) {
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>max){await reader.cancel();throw new Error('size');}
    chunks.push(value);
  }
  if(!size)throw new Error('empty');
  const data=new Uint8Array(size);
  let offset=0;for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}
  return data;
}
// Parse enough of a JPEG to limit dimensions and reject other file types. No full decode.
export function frameDimensions(b) {
  if(b.length<12||b[0]!==255||b[1]!==216||b.at(-2)!==255||b.at(-1)!==217)return null;
  let p=2;
  const sof=new Set([0xc0,0xc1,0xc2]);
  while(p+4<b.length) {
    if(b[p++]!==255)return null;
    while(b[p]===255)p++;
    const marker=b[p++];
    if(marker===0xda||marker===0xd9) return null;
    const length=b[p]*256+b[p+1];
    if(length<2||p+length>b.length)return null;
    if(sof.has(marker)) {
      if(length<8||b[p+2]!==8)return null;
      const height=b[p+3]*256+b[p+4],width=b[p+5]*256+b[p+6];
      if(!width||!height||width>1600||height>1600||width*height>1200000)return null;
      return {width,height};
    }
    p+=length;
  }
  return null;
}
function toBase64(bytes) {
  let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(s);
}
export function decide(result) {
  const p=result?.answers?.concert?.noul;
  if(typeof p!=='number'||!Number.isFinite(p)||p<0||p>1)return {decision:'failed',probability:null};
  return {decision:p>=MATCH_THRESHOLD?'concert':p<=NON_MATCH_THRESHOLD?'non_concert':'uncertain',probability:p};
}
async function classification(r,sha,cached,env,meta,config,revision){
  const scan=await scanResult(env,meta,sha,revision,r,cached);
  return json(r.decision==='failed'&&!scan.scanComplete?503:200,{...r,frameSha256:sha,modelRevision:revision,targetLabel:config.label,cached,...scan});
}
async function classify(req,env,scanMode,config,revision) {
  const meta=scanMode?scanHeaders(req):null;
  if(scanMode&&!meta)return json(400,{error:'invalid_scan_metadata',invalidFields:scanMetadataIssues(req)});
  if(!env.AI)return json(503,{error:'ai_not_configured'});
  const controls=await env.DB.prepare('SELECT ai_enabled FROM archive_controls WHERE id=1').first();
  if(!controls?.ai_enabled)return json(503,{error:'ai_disabled'});
  if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='image/jpeg')return json(415,{error:'jpeg_required'});
  let bytes;
  try {bytes=await boundedBody(req,MAX_FRAME);}catch{return json(413,{error:'invalid_or_oversized_frame',maxBytes:MAX_FRAME});}
  if(!frameDimensions(bytes))return json(400,{error:'invalid_jpeg_or_dimensions'});
  const sha=await digest(bytes);
  const prior=await env.DB.prepare(LOOKUP).bind(sha,revision).first();
  if(prior)return classification(prior,sha,true,env,meta,config,revision);
  let claim;
  try{claim=await env.DB.prepare(CLAIM_SQL).bind(sha,revision).first();}
  catch(e){if(String(e).includes('daily_ai_budget_exceeded'))return json(429,{error:'daily_ai_budget_exceeded'});throw e;}
  if(!claim) {
    const concurrent=await env.DB.prepare(LOOKUP).bind(sha,revision).first();
    return classification(concurrent||{decision:'pending',probability:null},sha,true,env,meta,config,revision);
  }
  // Only the explicitly supplied JPEG is passed to Workers AI. No image is stored in D1/R2.
  let result={decision:'failed',probability:null};
  try{
    const answer=await env.AI.run(MODEL,{
      model:MODEL_INPUT_NAME,
      state:MODEL_CONTEXT,
      images:['data:image/jpeg;base64,'+toBase64(bytes)],
      questions:{concert:{type:'noul',instructions:config.instructions}}
    });
    result=decide(answer);
  }catch { /* Failed and pending claims are not retried automatically. */ }
  await env.DB.prepare('UPDATE archive_ai_claims SET decision=?,probability=? WHERE frame_sha256=? AND model_revision=? AND decision=\'pending\'').bind(result.decision,result.probability,sha,revision).run();
  return classification(result,sha,false,env,meta,config,revision);
}
// Minimal bounded troubleshooting state: one row per authenticated API route.
const SAFE_RESULTS=new Set([
  'deferred',
  'ok','invalid_scan_metadata','ai_not_configured','ai_disabled','jpeg_required',
  'invalid_or_oversized_frame','invalid_jpeg_or_dimensions','daily_ai_budget_exceeded',
  'method_not_allowed','temporarily_unavailable','invalid_body','invalid_sha256',
  'invalid_source_key','json_required','not_oversized','recovery_confirmation_required',
  'scan_item_not_found','archive_not_configured','concert_evidence_required',
  'daily_download_limit','digest_metadata_conflict','integrity_failed','invalid_recovery_metadata',
  'invalid_upload_metadata','not_found','not_uploadable','object_not_retrievable',
  'object_version_unavailable','recovered_sha256_mismatch','recovery_challenge_unavailable',
  'signing_not_configured','archive_capacity_exceeded','daily_upload_requests',
  'daily_upload_bytes','file_retry_limit','upload_cooldown','uploads_disabled',
  'pending','concert','non_concert','uncertain','failed','archived','oversized',
  'md5_verified','sha256_verified','upload_ready','read_failed','missing_object'
]);
const SAFE_FIELDS=new Set(['recordedAt','sourceName','sha256','md5','size','name','frameSha256','fileExtension']);
export async function recordStage(db,path,response) {
  try {
    const value=await response.clone().json();
    const candidate=value.deferred===true?'deferred':value.error||value.status||value.scanOutcome||value.decision||'ok';
    const result=SAFE_RESULTS.has(candidate)?candidate:'other';
    const fields=Array.isArray(value.invalidFields)?[...new Set(value.invalidFields.filter(f=>SAFE_FIELDS.has(f)))].sort().join(','):'';
    await db.prepare(`INSERT INTO archive_stage_status(route,http_status,result,invalid_fields,updated_at)
      VALUES(?,?,?,?,unixepoch()) ON CONFLICT(route) DO UPDATE SET http_status=excluded.http_status,
      result=excluded.result,invalid_fields=excluded.invalid_fields,updated_at=excluded.updated_at`)
      .bind(path,response.status,result,fields).run();
  } catch { /* Diagnostics must never prevent an otherwise successful archive operation. */ }
  return response;
}
async function handleAuthorized(req,env,path) {
  const config=classifierConfig(env),revision=await classifierRevision(config);
  if(isUploadPath(path))return await uploadRoute(req,env,path,json,boundedBody,revision);
  if(isScanPath(path))return await scanRoute(req,env,path,json,boundedBody,revision);
  if(['/api/classify','/api/scan/classify'].includes(path) && req.method==='POST')return await classify(req,env,path==='/api/scan/classify',config,revision);
  if(path==='/api/archive/capacity' && req.method==='GET') {
    const c=await env.DB.prepare('SELECT * FROM archive_capacity').first();
    return json(200,{...c,remainingBytes:c.capacity_bytes-c.pilot_reserved_bytes-c.production_reserved_bytes});
  }
  return json(405,{error:'method_not_allowed'});
}
export default {async fetch(req,env) {
  const url=new URL(req.url),path=url.pathname;
  if(url.hostname!==env.PILOT_HOST||url.search||!(['/api/classify','/api/scan/classify','/api/archive/capacity'].includes(path)||isUploadPath(path)||isScanPath(path)))return json(404,{error:'not_found'});
  if(!await authorized(req,env.SHORTCUT_TOKEN))return json(401,{error:'unauthorized'});
  if(!env.DB)return json(503,{error:'not_configured'});
  try {
    if(!await env.DB.prepare(LIMIT_SQL).first())return json(429,{error:'daily_request_limit'});
    let response;
    try { response=await handleAuthorized(req,env,path); }
    catch { response=json(503,{error:'temporarily_unavailable'}); }
    return await recordStage(env.DB,path,response);
  }catch{return json(503,{error:'temporarily_unavailable'});}
}};


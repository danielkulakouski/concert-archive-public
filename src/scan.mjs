const shaValid=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const DATE_FORMAT=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const enc=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
export function scanMetadataIssues(req,now=Date.now()) {
  const recordedAt=req.headers.get('x-archive-recorded-at'),sourceName=req.headers.get('x-archive-source-name');
  const stamp=Date.parse(recordedAt);
  const issues=[];
  if(!recordedAt||!DATE_FORMAT.test(recordedAt)||!Number.isFinite(stamp)||stamp<Date.UTC(1970,0,1)||stamp>now+86400000)issues.push('recordedAt');
  if(!sourceName||sourceName.length>255||/[\x00-\x1f\x7f]/.test(sourceName))issues.push('sourceName');
  return issues;
}
export function scanHeaders(req,now=Date.now()) {
  if(scanMetadataIssues(req,now).length)return null;
  return {recordedAt:new Date(req.headers.get('x-archive-recorded-at')).toISOString(),sourceName:req.headers.get('x-archive-source-name')};
}
export async function scanSourceKey(meta,frameSha,revision) {
  // Name is used only to derive the key. No original source name or preview bytes
  // are retained for non-concert videos. This is a scan identifier, NOT proof of file identity.
  return hex(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify([meta.recordedAt,meta.sourceName,frameSha,revision]))));
}
export const readScan=(db,key)=>db.prepare('SELECT outcome,recorded_at,media_sha256,model_revision FROM archive_scan_items WHERE source_key=?').bind(key).first();
// Never infer an upload, grant deletion, or advance the cursor from these observations.
export async function traceInit(db,recordedAt,frameSha,revision) {
  if(!recordedAt)return;
  try {
    // Init has no source key. Skip ambiguous matches rather than guessing.
    await db.prepare(`INSERT INTO archive_scan_trace(source_key,stage)
      SELECT MIN(source_key),'init_received' FROM archive_scan_items
      WHERE outcome='pending' AND recorded_at=? AND frame_sha256=? AND model_revision=?
      HAVING COUNT(*)=1`).bind(recordedAt,frameSha,revision).run();
  } catch { /* Optional diagnostics. */ }
}
export async function scanResult(env,meta,frameSha,revision,r,cached) {
  if(!meta)return {};
  const sourceKey=await scanSourceKey(meta,frameSha,revision);
  let item=await readScan(env.DB,sourceKey);
  if(!item&&['concert','non_concert','uncertain','failed'].includes(r.decision)){
    const outcome=r.decision==='concert'?'pending':r.decision;
    await env.DB.prepare(`INSERT INTO archive_scan_items(source_key,recorded_at,frame_sha256,model_revision,outcome,completed_at)
      VALUES(?,?,?,?,?,CASE WHEN ?='pending' THEN NULL ELSE unixepoch() END)
      ON CONFLICT(source_key) DO NOTHING`).bind(sourceKey,meta.recordedAt,frameSha,revision,outcome,outcome).run();
    item=await readScan(env.DB,sourceKey);
  }
  if(item?.outcome==='pending' && r.decision==='concert'){
    const hold=await env.DB.prepare('SELECT retry_after,reason FROM archive_read_holds WHERE source_key=? AND retry_after>unixepoch()').bind(sourceKey).first();
    // Installed Shortcuts use "uncertain" to continue before reading the original.
    // Keep the actual decision and database outcome intact. Never emit a new preview trace for a skip.
    if(hold)return {sourceKey,recordedAt:meta.recordedAt,scanOutcome:'uncertain',storedOutcome:'pending',
      deferred:true,reason:hold.reason,retryAfter:new Date(hold.retry_after*1000).toISOString(),scanComplete:false,deleteAllowed:false};
    try {
      await env.DB.prepare("INSERT INTO archive_scan_trace(source_key,stage) VALUES(?,'preview_ready')").bind(sourceKey).run();
    } catch { /* Optional diagnostics. */ }
  }
  return {sourceKey,recordedAt:meta.recordedAt,scanOutcome:item?.outcome||'pending',scanComplete:!!item&&item.outcome!=='pending'};
}
async function closeWindow(db,revision){
    try {
      await db.prepare(`INSERT INTO archive_read_windows(model_revision,last_trace)
      SELECT ?,COALESCE(MAX(t.id),0) FROM archive_scan_trace t JOIN archive_scan_items s USING(source_key)
      WHERE s.model_revision=? ON CONFLICT(model_revision) DO UPDATE SET last_trace=excluded.last_trace`).bind(revision,revision).run();
    } catch(e){
      // Existing deferrals still work if the optional trace has been removed.
      if(!String(e).includes('no such table: archive_scan_trace'))throw e;
    }
}
// Inventory is transient. A metadata match can only suppress work, never verify a file.
async function reconcile(req,db,revision,json,boundedBody){
  if(req.method!=='POST')return json(405,{error:'method_not_allowed'});
  if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return json(415,{error:'json_required'});
  let list;
  try{
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedBody(req,4*1024*1024)));
    list=body.inventory.split(/\r?\n/).filter(Boolean);
    if(!list.length||list.length>25000||String(list.length)!==String(body.count))throw Error();
    list=list.map((line,i)=>{
      const match=/^i([0-9]+)\|([^|]+)\|([^\x00-\x1f\x7f]{1,255})$/.exec(line);
      if(!match||match[1]!==String(i+1)||!DATE_FORMAT.test(match[2]))throw Error();
      return {recordedAt:new Date(match[2]).toISOString(),sourceName:match[3]};
    });
  }catch{return json(400,{error:'invalid_inventory'});}
  await closeWindow(db,revision);
  const rows=await db.prepare(`SELECT s.source_key,s.recorded_at,s.frame_sha256,s.outcome,
    COALESCE(h.retry_after>unixepoch(),0) held FROM archive_scan_items s
    LEFT JOIN archive_read_holds h USING(source_key) WHERE s.model_revision=?`).bind(revision).all();
  const byTime=new Map(),counts=new Map();
  for(const r of rows.results){
    if(!byTime.has(r.recorded_at))byTime.set(r.recorded_at,[]);
    byTime.get(r.recorded_at).push(r);
  }
  const identity=m=>JSON.stringify([m.recordedAt,m.sourceName]);
  for(const meta of list)counts.set(identity(meta),(counts.get(identity(meta))||0)+1);
  const plan=Object.fromEntries(list.map((_,i)=>['i'+(i+1),'SKIP'])),missing=[],retry=[];
  let held=0,known=0;
  for(const [i,meta] of list.entries()){
    const candidates=byTime.get(meta.recordedAt)||[];
    let hit;
    for(const r of candidates){
      if(await scanSourceKey(meta,r.frame_sha256,revision)===r.source_key){hit=r;break;}
    }
    if(hit?.held){held++;continue;}
    if(!hit||counts.get(identity(meta))>1)missing.push(i+1);
    else if(hit.outcome==='pending')retry.push(i+1);
    else known++;
  }
  const selected=[...missing,...retry].slice(0,250);
  for(const i of selected)plan['i'+i]='RUN';
  return json(200,{...plan,status:'READY',known,held,missing:missing.length,retry:retry.length,
    summary:'Checked '+list.length+' videos. '+missing.length+' unmatched, '+retry.length+' pending, '+held+' deferred. Selected '+selected.length+' for normal processing.'});
}
export const isScanPath=p=>p==='/api/scan/reconcile'||p==='/api/scan/checkpoint'||p==='/api/scan/next'||p==='/api/scan/complete';
export async function scanRoute(req,env,path,json,boundedBody,revision) {
  if(path==='/api/scan/reconcile')return reconcile(req,env.DB,revision,json,boundedBody);
  if(path==='/api/scan/checkpoint'&&req.method==='POST'){
    const raw=req.headers.get('x-archive-recorded-at');
    if(!raw||!DATE_FORMAT.test(raw)||!Number.isFinite(Date.parse(raw)))return json(400,{error:'invalid_scan_metadata'});
    const stamp=new Date(raw).toISOString();
    const saved=await env.DB.prepare(`INSERT INTO archive_batch_cursor(model_revision,recorded_at)
      SELECT model_revision,recorded_at FROM archive_scan_items
      WHERE model_revision=? AND recorded_at=? AND outcome IN ('archived','uncertain','non_concert')
      LIMIT 1 ON CONFLICT(model_revision) DO UPDATE SET recorded_at=MAX(recorded_at,excluded.recorded_at)
      RETURNING recorded_at`).bind(revision,stamp).first();
    if(!saved){
      // Acknowledge an already persisted deferral without advancing the completed cursor.
      const held=await env.DB.prepare(`SELECT 1 FROM archive_scan_items s JOIN archive_read_holds h USING(source_key)
        WHERE s.model_revision=? AND s.recorded_at=? AND s.outcome='pending' AND h.retry_after>unixepoch() LIMIT 1`).bind(revision,stamp).first();
      if(!held)return json(409,{error:'checkpoint_unconfirmed'});
    }
    return new Response('SAVED',{headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}});
  }
  if(path==='/api/scan/next'&&req.method==='GET'){
    await closeWindow(env.DB,revision);
    const p=await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM archive_read_holds h JOIN archive_scan_items i USING(source_key)
        WHERE i.model_revision=? AND i.outcome='pending' AND h.retry_after>unixepoch()) AS deferred,
      (SELECT recorded_at FROM archive_batch_cursor WHERE model_revision=?) AS last_completed_at,
      COALESCE(SUM(outcome<>'pending'),0) AS completed,
      COALESCE(SUM(outcome='archived'),0) AS archived,
      COALESCE(SUM(outcome IN ('uncertain','failed','oversized')),0) AS review,
      COALESCE(SUM(outcome='pending'),0) AS pending FROM archive_scan_items WHERE model_revision=?`).bind(revision,revision,revision).first();
    const anchor=p.last_completed_at?Date.parse(p.last_completed_at):0;
    const date=Math.max(0,anchor-5000);
    // Find Photos can omit an item. Revisit gaps independently of the monotonic cursor.
    // Claim at most one older start per call. A missing asset must not pin every run.
    const retry=p.last_completed_at?await env.DB.prepare(`INSERT INTO archive_scan_retries(source_key,offered_at)
      SELECT s.source_key,unixepoch() FROM archive_scan_items s
      LEFT JOIN archive_scan_retries r ON r.source_key=s.source_key
      LEFT JOIN archive_media_evidence e ON e.frame_sha256=s.frame_sha256 AND e.model_revision=s.model_revision
      LEFT JOIN archive_media m ON m.sha256=e.sha256 AND m.recorded_at=s.recorded_at
      LEFT JOIN archive_upload_attempts a ON a.sha256=m.sha256
      WHERE s.model_revision=? AND s.outcome='pending' AND s.recorded_at<=?
        AND NOT EXISTS (SELECT 1 FROM archive_read_holds h WHERE h.source_key=s.source_key AND h.retry_after>unixepoch())
        AND (r.offered_at IS NULL OR r.offered_at<=unixepoch()-21600)
      GROUP BY s.source_key
      HAVING COALESCE(MAX(a.issued_at),0)<unixepoch()-900
        AND COUNT(CASE WHEN a.utc_day=date('now') THEN 1 END)<2 AND COUNT(a.id)<5
      ORDER BY COALESCE(r.offered_at,0), MAX(CASE WHEN m.state='reserved' THEN 1 ELSE 0 END) DESC,
        s.recorded_at,s.source_key LIMIT 1
      ON CONFLICT(source_key) DO UPDATE SET offered_at=excluded.offered_at
      RETURNING source_key`).bind(revision,new Date(date).toISOString()).first():null;
    const target=retry?await readScan(env.DB,retry.source_key):null;
    const retryAt=target?.outcome==='pending'?target.recorded_at:null;
    const start=retryAt?Math.max(0,Date.parse(retryAt)-1000):date;
    // Repeated previews without a corresponding init are a lead, not proof of a Photos error.
    let retryHint=null;
    try {
      const hit=await env.DB.prepare(`SELECT s.recorded_at, COUNT(*) AS previews
        FROM archive_scan_trace t JOIN archive_scan_items s ON s.source_key=t.source_key
        WHERE s.model_revision=? AND s.outcome='pending' AND t.stage='preview_ready'
          AND t.seen_at>=unixepoch()-86400 AND t.id>COALESCE(
            (SELECT MAX(i.id) FROM archive_scan_trace i WHERE i.source_key=t.source_key AND i.stage='init_received'),0)
        GROUP BY s.source_key HAVING COUNT(*)>=2 ORDER BY MAX(t.id) DESC LIMIT 1`).bind(revision).first();
      if(hit)retryHint={recordedAt:hit.recorded_at,previews:hit.previews,reason:'repeated_preview_without_init'};
    } catch { /* Older databases can still resume. */ }
    // Never use a scan checkpoint as a deletion authorization. It can skip old imports.
    return json(200,{resumeAt:new Date(start).toISOString(),startDate:new Date(Math.max(0,start-36*3600000)).toISOString(),retryAt,retryHint,lastCompletedAt:p.last_completed_at,completed:p.completed,archived:p.archived,review:p.review,pending:p.pending,deferred:p.deferred,batchLimit:250});
  }
  if(path!=='/api/scan/complete'||req.method!=='POST')return json(405,{error:'method_not_allowed'});
  if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return json(415,{error:'json_required'});
  let b;try{b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedBody(req,4096)));}catch{return json(400,{error:'invalid_body'});}
  const key=b?.sourceKey;
  if(!shaValid(key))return json(400,{error:'invalid_source_key'});
  const item=await readScan(env.DB,key);
  if(!item||item.model_revision!==revision)return json(404,{error:'scan_item_not_found'});
  if(item.outcome!=='pending')return json(200,{scanComplete:true,scanOutcome:item.outcome,sourceKey:key,alreadyComplete:true});
  if(b.outcome==='oversized'){
    const size=Number(b.size);
    if(!['string','number'].includes(typeof b.size)||!Number.isSafeInteger(size)||size<=5000000000)return json(400,{error:'not_oversized'});
    await env.DB.prepare("UPDATE archive_scan_items SET outcome='oversized',completed_at=unixepoch() WHERE source_key=? AND outcome='pending'").bind(key).run();
  }else {
    if(!shaValid(b.sha256))return json(400,{error:'invalid_sha256'});
    // Require actual recovery evidence, not an arbitrary client 'success' field.
    const proof=await env.DB.prepare("SELECT m.sha256 FROM archive_media m WHERE m.sha256=? AND m.state IN ('md5_verified','sha256_verified') AND EXISTS(SELECT 1 FROM archive_recovery_receipts WHERE sha256=m.sha256)").bind(b.sha256).first();
    if(!proof)return json(409,{error:'recovery_confirmation_required'});
    await env.DB.prepare("UPDATE archive_scan_items SET outcome='archived',media_sha256=?,completed_at=unixepoch() WHERE source_key=? AND outcome='pending'").bind(b.sha256,key).run();
  }
  const done=await readScan(env.DB,key);
  return json(200,{sourceKey:key,scanComplete:done.outcome!=='pending',scanOutcome:done.outcome});
}

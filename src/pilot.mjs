// Non-destructive, local-file feasibility trial; initial Photos reservation retained. No AI, listing, or deletion.
// Existing pilot reservations are accounted for separately.
const MAX_BYTES = 1_500_000_000;
const OBJECT = 'pilot/local-original.mov';
const TTL = 900;
const encoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
const bin = s => Uint8Array.from(s.match(/../g), x => parseInt(x,16));
const base64 = s => btoa(String.fromCharCode(...bin(s)));
const encode = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%'+c.charCodeAt(0).toString(16).toUpperCase());
const digest = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
async function hmac(key, message) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? encoder.encode(key) : key, {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
  return await crypto.subtle.sign('HMAC', k, encoder.encode(message));
}
export async function presign(env, row, now = new Date()) {
  const host = env.R2_ACCOUNT_ID + '.r2.cloudflarestorage.com';
  const path = '/concert-archive/' + OBJECT;
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g,'');
  const day=stamp.slice(0,8);
  const scope=day+'/auto/s3/aws4_request';
  const headers = {
    'content-length': String(row.size),
    'content-md5': base64(row.md5),
    'host': host,
    'if-none-match': '*',
  };
  const names=Object.keys(headers).sort().join(';');
  const canonicalHeaders=Object.keys(headers).sort().map(k=>k+':'+headers[k]+'\n').join('');
  const params={
    'X-Amz-Algorithm':'AWS4-HMAC-SHA256',
    'X-Amz-Credential':env.R2_ACCESS_KEY_ID+'/'+scope,
    'X-Amz-Date':stamp,
    'X-Amz-Expires':String(TTL),
    'X-Amz-SignedHeaders':names,
  };
  const query=Object.keys(params).sort().map(k=>encode(k)+'='+encode(params[k])).join('&');
  const canonical=['PUT',path,query,canonicalHeaders,names,'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign=['AWS4-HMAC-SHA256',stamp,scope,await digest(canonical)].join('\n');
  let key=await hmac('AWS4'+env.R2_SECRET_ACCESS_KEY,day);
  for (const part of ['auto','s3','aws4_request']) key=await hmac(key,part);
  const signature=hex(await hmac(key,stringToSign));
  return {uploadUrl:'https://'+host+path+'?'+query+'&X-Amz-Signature='+signature, contentMD5:headers['content-md5'], contentLength:row.size, ifNoneMatch:'*', expiresIn:TTL};
}
const response=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
async function authed(request, secret) {
  if (!secret || secret.length<32) return false;
  const incoming=request.headers.get('authorization')||'';
  if(incoming.length>512 || !incoming.startsWith('Bearer ')) return false;
  const a=await digest(incoming.slice(7)), b=await digest(secret);
  let diff=0;
  for(let i=0;i<a.length;i++) diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
async function smallJSON(request) {
  const reader=request.body?.getReader();
  if(!reader) throw new Error('invalid body');
  let contents='', length=0; const decoder=new TextDecoder('utf-8',{fatal:true});
  for(;;) {
    const {value,done}=await reader.read();
    if(done)break;
    length+=value.byteLength;
    if(length>4096){await reader.cancel();throw new Error('too large');}
    contents+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(contents+decoder.decode());
}
function parseInput(b) {
  if (!b || typeof b!=='object') return null;
  const {size,name,md5,sha256}=b;
  const n=Number(size);
  if (!/^[1-9][0-9]{0,9}$/.test(String(size))||!Number.isSafeInteger(n)||n>MAX_BYTES ||
      typeof md5!=='string'||!/^([a-fA-F0-9]{32})$/.test(md5) ||
      typeof sha256!=='string'||!/^([a-fA-F0-9]{64})$/.test(sha256) ||
      typeof name!=='string'||name.length<1||name.length>200||/[\u0000-\u001f]/.test(name)) return null;
  return {size:n,name,md5:md5.toLowerCase(),sha256:sha256.toLowerCase()};
}
export const RESERVE_SQL = `INSERT INTO pilot_local_slot(id,size,md5,sha256,name,day,daily_issued,total_issued,last_issued_at)
VALUES (1,?,?,?,?,?,1,1,?) ON CONFLICT(id) DO UPDATE SET
day=excluded.day,daily_issued=CASE WHEN pilot_local_slot.day=excluded.day THEN pilot_local_slot.daily_issued+1 ELSE 1 END,
total_issued=pilot_local_slot.total_issued+1,last_issued_at=excluded.last_issued_at
WHERE pilot_local_slot.size=excluded.size AND pilot_local_slot.md5=excluded.md5 AND pilot_local_slot.sha256=excluded.sha256
AND pilot_local_slot.name=excluded.name AND pilot_local_slot.verified_at IS NULL
AND pilot_local_slot.total_issued<5 AND (pilot_local_slot.day<>excluded.day OR pilot_local_slot.daily_issued<2)
AND pilot_local_slot.last_issued_at<=excluded.last_issued_at-900
RETURNING size,md5,sha256,name`;
const READ_SQL=`INSERT INTO pilot_reads(id,day,count) VALUES(1,?,1)
ON CONFLICT(id) DO UPDATE SET day=excluded.day,count=CASE WHEN pilot_reads.day=excluded.day THEN pilot_reads.count+1 ELSE 1 END
WHERE pilot_reads.day<>excluded.day OR pilot_reads.count<20 RETURNING count`;
export default { async fetch(request,env) {
  const url=new URL(request.url);
  // Block alternate/preview hostnames, route aliases, and secrets in query parameters.
  if(url.hostname!==env.PILOT_HOST||url.search||!['/pilot/init','/pilot/status'].includes(url.pathname))return response(404,{error:'not_found'});
  if(!await authed(request,env.SHORTCUT_TOKEN))return response(401,{error:'unauthorized'});
  if(!env.DB||!env.ARCHIVE)return response(503,{error:'not_configured'});
  try {
    const now=new Date(), day=now.toISOString().slice(0,10);
    if(url.pathname==='/pilot/init'&&request.method==='POST') {
      if(env.PILOT_ENABLED!=='true'||!env.R2_SECRET_ACCESS_KEY||!env.R2_ACCESS_KEY_ID||!/^\w{32}$/.test(env.R2_ACCOUNT_ID||''))return response(503,{error:'uploads_disabled'});
      let input;try {input=parseInput(await smallJSON(request));} catch {return response(400,{error:'invalid_body'});}
      if(!input)return response(400,{error:'invalid_file_or_size',limitBytes:MAX_BYTES});
      // Reserve exactly one immutable object slot before signing; failures retain reservation.
      const row=await env.DB.prepare(RESERVE_SQL).bind(input.size,input.md5,input.sha256,input.name,day,Math.floor(now.getTime()/1000)).first();
      if(!row)return response(409,{error:'slot_reserved_or_limit',retryAfterSeconds:TTL});
      return response(200,{...await presign(env,row,now),pilotOnly:true,deleteAllowed:false});
    }
    if(url.pathname==='/pilot/status'&&request.method==='GET') {
      if(!await env.DB.prepare(READ_SQL).bind(day).first())return response(429,{error:'read_limit'});
      const row=await env.DB.prepare('SELECT size,md5,sha256,verified_at FROM pilot_local_slot WHERE id=1').first();
      if(!row)return response(200,{status:'not_started',deleteAllowed:false});
      const obj=await env.ARCHIVE.head(OBJECT);
      if(!obj)return response(200,{status:'pending',deleteAllowed:false});
      const md5=obj.checksums?.md5?hex(obj.checksums.md5):'';
      if(obj.size!==row.size||md5!==row.md5)return response(409,{status:'mismatch',deleteAllowed:false});
      const sample=await env.ARCHIVE.get(OBJECT,{range:{offset:0,length:Math.min(16,obj.size)}});
      if(!sample|| (await sample.arrayBuffer()).byteLength!==Math.min(16,obj.size))return response(503,{status:'read_failed',deleteAllowed:false});
      await env.DB.prepare('UPDATE pilot_local_slot SET verified_at=COALESCE(verified_at,?) WHERE id=1').bind(Math.floor(now.getTime()/1000)).run();
      return response(200,{status:'pilot_verified',bytes:obj.size,md5Matched:true,retrievable:true,deleteAllowed:false});
    }
    return response(405,{error:'method_not_allowed'});
  } catch {return response(503,{error:'temporarily_unavailable',deleteAllowed:false});}
}};


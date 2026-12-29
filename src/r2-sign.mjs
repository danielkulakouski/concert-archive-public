// Same SigV4 signing scheme as the successful local-file pilot. Never log signed URLs.
const TTL=900, enc=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
const bin=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
const base64=s=>btoa(String.fromCharCode(...bin(s)));
const encode=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
const digest=async s=>hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));
async function hmac(key,message){
  const k=await crypto.subtle.importKey('raw',typeof key==='string'?enc.encode(key):key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return crypto.subtle.sign('HMAC',k,enc.encode(message));
}
export function signingConfigured(env) {
  return /^[a-f0-9]{32}$/.test(env.R2_ACCOUNT_ID||'')&&!!env.R2_ACCESS_KEY_ID&&!!env.R2_SECRET_ACCESS_KEY;
}
export const objectKey=sha256=>{
  if(!/^[a-f0-9]{64}$/.test(sha256))throw Error('invalid digest');
  return 'archive/'+sha256;
};
export async function signArchive(env,row,method,now=new Date()){
  if(!signingConfigured(env)||!['GET','PUT'].includes(method))throw Error('not configured');
  const host=env.R2_ACCOUNT_ID+'.r2.cloudflarestorage.com', path='/concert-archive/'+objectKey(row.sha256);
  const stamp=now.toISOString().replace(/[:-]|\.\d{3}/g,''),day=stamp.slice(0,8),scope=day+'/auto/s3/aws4_request';
  const headers={host};
  if(method==='PUT'){
    if(!Number.isSafeInteger(row.size)||row.size<1||row.size>5e9||!/^([a-f0-9]{32})$/.test(row.md5))throw Error('invalid upload');
    headers['content-length']=String(row.size);
    headers['content-md5']=base64(row.md5);
    headers['if-none-match']='*';
  }
  const keys=Object.keys(headers).sort(),names=keys.join(';'),canonicalHeaders=keys.map(k=>k+':'+headers[k]+'\n').join('');
  const params={'X-Amz-Algorithm':'AWS4-HMAC-SHA256','X-Amz-Credential':env.R2_ACCESS_KEY_ID+'/'+scope,'X-Amz-Date':stamp,'X-Amz-Expires':String(TTL),'X-Amz-SignedHeaders':names};
  const query=Object.keys(params).sort().map(k=>encode(k)+'='+encode(params[k])).join('&');
  const canonical=[method,path,query,canonicalHeaders,names,'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign=['AWS4-HMAC-SHA256',stamp,scope,await digest(canonical)].join('\n');
  let key=await hmac('AWS4'+env.R2_SECRET_ACCESS_KEY,day);
  for(const part of ['auto','s3','aws4_request'])key=await hmac(key,part);
  const url='https://'+host+path+'?'+query+'&X-Amz-Signature='+hex(await hmac(key,stringToSign));
  return method==='PUT'?{uploadUrl:url,contentMD5:headers['content-md5'],contentLength:row.size,ifNoneMatch:'*',expiresIn:TTL}:{downloadUrl:url,expiresIn:TTL};
}

// Independent origin-side verification of the Access application JWT, not a cookie or spoofable identity header.
const enc=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
let cache=null;
const b64=s=>{
  if(typeof s!=='string'||!s.length||!/^[a-zA-Z0-9_-]+$/.test(s))throw Error('bad JWT segment');
  return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-s.length%4)%4)),c=>c.charCodeAt(0));
};
const parse=s=>JSON.parse(decoder.decode(b64(s)));
export async function accessAllowed(req,env,fetcher=fetch,now=Math.floor(Date.now()/1000)) {
  const issuer=env.ACCESS_TEAM_DOMAIN,aud=env.ACCESS_AUD,email=env.ACCESS_EMAIL;
  if(!/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.cloudflareaccess\.com$/.test(issuer||'')||
      !/^[a-f0-9]{64}$/.test(aud||'')||typeof email!=='string'||!email.includes('@'))return false;
  const token=req.headers.get('cf-access-jwt-assertion')||'';
  if(token.length>8192)return false;
  try {
    const jwt=token.split('.');
    if(jwt.length!==3)return false;
    const h=parse(jwt[0]),p=parse(jwt[1]);
    if(h.alg!=='RS256'||typeof h.kid!=='string'||h.kid.length>128||!h.kid||h.crit!==undefined)return false;
    if(p.iss!==issuer||!(Array.isArray(p.aud)?p.aud.includes(aud):p.aud===aud)||
       typeof p.email!=='string'||p.email.toLowerCase()!==email.toLowerCase()||
       !Number.isInteger(p.exp)||p.exp<=now||
       (p.nbf!==undefined&&(!Number.isInteger(p.nbf)||p.nbf>now))||
       (p.iat!==undefined&&(!Number.isInteger(p.iat)||p.iat>now+60)))return false;
    const find=()=>cache?.issuer===issuer&&cache.until>now?cache.keys.find(k=>k.kid===h.kid):null;
    let jwk=find();
    // On a new/rotated kid, refresh only the configured Cloudflare team endpoint.
    if(!jwk){
      const r=await fetcher(issuer+'/cdn-cgi/access/certs',{redirect:'error',headers:{Accept:'application/json'}});
      if(!r.ok)return false;
      const data=await r.json();
      if(!Array.isArray(data.keys)||data.keys.length>10)return false;
      cache={issuer,until:now+300,keys:data.keys.filter(k=>k.kty==='RSA'&&(!k.alg||k.alg==='RS256')&&(!k.use||k.use==='sig'))};
      jwk=find();
    }
    if(!jwk)return false;
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,b64(jwt[2]),enc.encode(jwt[0]+'.'+jwt[1]));
  }catch{return false;}
}

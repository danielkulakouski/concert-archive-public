import test from 'node:test';
import assert from 'node:assert/strict';
import archive,{frameDimensions,decide,authorized} from '../src/archive.mjs';
const jpeg=Uint8Array.from([255,216,255,192,0,11,8,0,16,0,16,1,1,17,0,255,217]);
const host='archive.test', secret='z'.repeat(40);
function fixture() {
  const claims=new Map();const prompts=[];let calls=0,requests=0;
  const env={PILOT_HOST:host,SHORTCUT_TOKEN:secret,AI:{async run(model,input){
    calls++;prompts.push(input.questions.concert.instructions);assert.equal(model,'@cf/cloudflare/clef-flash');assert.equal(input.model,'clef-flash');assert.match(input.images[0],/^data:image\/jpeg;base64,/);
    return {answers:{concert:{noul:0.98}}};
  }},DB:{prepare(sql){
    let args=[];
    const stmt={bind(...values){args=values;return stmt;},async first(){
      if(sql.includes('archive_api_requests')){requests++;return requests<=5000?{count:requests}:null;}
      if(sql.startsWith('SELECT ai_enabled'))return {ai_enabled:1};
      if(sql.startsWith('SELECT decision'))return claims.get(args[0]+':'+args[1])||null;
      if(sql.startsWith('INSERT INTO archive_ai_claims')){if(claims.has(args[0]+':'+args[1]))return null;claims.set(args[0]+':'+args[1],{decision:'pending',probability:null});return {decision:'pending'};}
      throw new Error('unexpected '+sql);
    },async run(){if(sql.startsWith('UPDATE archive_ai_claims')){claims.set(args[2]+':'+args[3],{decision:args[0],probability:args[1]});return {};}throw new Error('unexpected');}};
    return stmt;
  }}};
  return {env,claims,prompts,calls:()=>calls,requests:()=>requests};
}
const request=(body=jpeg,token=secret,type='image/jpeg',h=host)=>new Request('https://'+h+'/api/classify',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':type},body});
test('frame format and dimensions',()=>{
  assert.deepEqual(frameDimensions(jpeg),{width:16,height:16});
  assert.equal(frameDimensions(new Uint8Array(20)),null);
  const big=jpeg.slice();big[7]=16;assert.equal(frameDimensions(big),null);
});
test('strict classification output',()=>{
  for(const [n,decision] of [[0.95,'concert'],[0.05,'non_concert'],[0.5,'uncertain'],['0.99','failed'],[1.1,'failed']])assert.equal(decide({answers:{concert:{noul:n}}}).decision,decision);
  assert.equal(decide({}).decision,'failed');
});
test('auth and host checks precede DB and AI',async()=>{
  const f=fixture();
  assert.equal((await archive.fetch(request(jpeg,'wrong'),f.env)).status,401);
  assert.equal((await archive.fetch(request(jpeg,secret,'image/jpeg','other.test'),f.env)).status,404);
  assert.equal(f.calls(),0);assert.equal(f.requests(),0);
});
test('classification and cache; no automatic deletion',async()=>{
  const f=fixture();
  let r=await archive.fetch(request(),f.env);assert.equal(r.status,200);
  let data=await r.json();assert.equal(data.decision,'concert');assert.equal(data.deleteAllowed,false);assert.equal(data.cached,false);assert.match(data.frameSha256,/^[a-f0-9]{64}$/);
  r=await archive.fetch(request(),f.env);data=await r.json();assert.equal(data.cached,true);assert.equal(f.calls(),1);
});
test('non-JPEG and over-limit data never use AI',async()=>{
  const f=fixture();assert.equal((await archive.fetch(request(jpeg,secret,'video/mp4'),f.env)).status,415);
  assert.equal((await archive.fetch(request(new Uint8Array(524289)),f.env)).status,413);
  assert.equal((await archive.fetch(request(new Uint8Array(12)),f.env)).status,400);assert.equal(f.calls(),0);
});
test('failed provider is cached and not retried',async()=>{
  const f=fixture();let calls=0;f.env.AI.run=async()=>{calls++;throw Error('failure');};
  assert.equal((await archive.fetch(request(),f.env)).status,503);
  assert.equal((await archive.fetch(request(),f.env)).status,503);assert.equal(calls,1);
});
test('concurrent identical requests only call AI once',async()=>{
  const f=fixture();await Promise.all([archive.fetch(request(),f.env),archive.fetch(request(),f.env)]);assert.equal(f.calls(),1);
});


test('stage diagnostic retains only allowlisted codes and field names; original response unchanged',async()=>{
  const {recordStage}=await import('../src/archive.mjs');
  let stored;
  const db={prepare(){return {bind(...values){stored=values;return {async run(){}};}};}};
  const response=Response.json({error:'invalid_scan_metadata',invalidFields:['sourceName','recordedAt','private filename'],uploadUrl:'private-url',name:'private-name'},{status:400});
  assert.equal(await recordStage(db,'/api/scan/classify',response),response);
  assert.deepEqual(stored,['/api/scan/classify',400,'invalid_scan_metadata','recordedAt,sourceName']);
  assert.equal((await response.json()).uploadUrl,'private-url');
  await recordStage(db,'/api/scan/classify',Response.json({error:'private text'}));
  assert.equal(stored[2],'other');
});

test('custom criteria sent to AI and change cache revision; invalid config fails closed',async()=>{
  const f=fixture();
  const first=await (await archive.fetch(request(),f.env)).json();
  assert.equal(first.targetLabel,'concert');
  const original=f.prompts[0];
  f.env.ARCHIVE_MATCH_LABEL='instrument practice';
  f.env.ARCHIVE_MATCH_INSTRUCTIONS='Is a person visibly playing a musical instrument?';
  const changed=await (await archive.fetch(request(),f.env)).json();
  assert.equal(changed.targetLabel,'instrument practice');
  assert.notEqual(changed.modelRevision,first.modelRevision);
  assert.equal(changed.cached,false);
  assert.notEqual(f.prompts[1],original);
  assert.equal(f.prompts[1],f.env.ARCHIVE_MATCH_INSTRUCTIONS);
  assert.equal((await (await archive.fetch(request(),f.env)).json()).cached,true);
  f.env.ARCHIVE_MATCH_INSTRUCTIONS=' ';
  assert.equal((await archive.fetch(request(),f.env)).status,503);
  assert.equal(f.calls(),2);
});

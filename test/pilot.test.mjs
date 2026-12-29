import assert from 'node:assert/strict';
import test from 'node:test';
import worker,{presign} from '../src/pilot.mjs';
import {createHmac, createHash} from 'node:crypto';
const env={PILOT_HOST:'example.invalid',PILOT_ENABLED:'false',SHORTCUT_TOKEN:'x'.repeat(64),R2_ACCOUNT_ID:'a'.repeat(32),R2_ACCESS_KEY_ID:'fake-test-key',R2_SECRET_ACCESS_KEY:'fake-test-secret',DB:{},ARCHIVE:{}};
const post=(token,path='/pilot/init',host=env.PILOT_HOST)=>new Request('https://'+host+path,{method:'POST',headers:token?{'authorization':'Bearer '+token}:{}});
test('auth and disabled switch fail before storage',async()=>{
 assert.equal((await worker.fetch(post(),env)).status,401);
 assert.equal((await worker.fetch(post('wrong'),env)).status,401);
 assert.equal((await worker.fetch(post(env.SHORTCUT_TOKEN,'/pilot/init','preview.invalid'),env)).status,404);
 assert.equal((await worker.fetch(post(env.SHORTCUT_TOKEN),env)).status,503);
 assert.equal((await worker.fetch(post(env.SHORTCUT_TOKEN),{...env,SHORTCUT_TOKEN:''})).status,401);
});
test('presign matches an independent Node crypto canonical signature, fixes length and digest',async()=>{
 const row={size:123,md5:'0123456789abcdef0123456789abcdef'};
 const result=await presign(env,row,new Date('2026-12-28T12:34:56Z'));
 const u=new URL(result.uploadUrl);
 assert.equal(u.pathname,'/concert-archive/pilot/local-original.mov');
 assert.equal(u.searchParams.get('X-Amz-Expires'),'900');
 assert.equal(u.searchParams.get('X-Amz-SignedHeaders'),'content-length;content-md5;host;if-none-match');
 assert.equal(result.contentMD5,Buffer.from(row.md5,'hex').toString('base64'));
 const signed=u.searchParams.get('X-Amz-Signature');
 const q=u.search.slice(1).split('&X-Amz-Signature=')[0];
 const canonical='PUT\n'+u.pathname+'\n'+q+'\ncontent-length:123\ncontent-md5:'+result.contentMD5+'\nhost:'+u.host+'\nif-none-match:*\n\ncontent-length;content-md5;host;if-none-match\nUNSIGNED-PAYLOAD';
 let key=Buffer.from('AWS4'+env.R2_SECRET_ACCESS_KEY);
 for(const p of ['20261228','auto','s3','aws4_request'])key=createHmac('sha256',key).update(p).digest();
 const expected=createHmac('sha256',key).update('AWS4-HMAC-SHA256\n20261228T123456Z\n20261228/auto/s3/aws4_request\n'+createHash('sha256').update(canonical).digest('hex')).digest('hex');
 assert.equal(signed,expected);
});
test('invalid input cannot reserve or sign',async()=>{
 const req=new Request('https://'+env.PILOT_HOST+'/pilot/init',{method:'POST',headers:{authorization:'Bearer '+env.SHORTCUT_TOKEN},body:JSON.stringify({size:1500000001,name:'test.mov',md5:'a'.repeat(32),sha256:'a'.repeat(64)})});
 assert.equal((await worker.fetch(req,{...env,PILOT_ENABLED:'true'})).status,400);
});


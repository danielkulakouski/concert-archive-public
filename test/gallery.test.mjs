import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import gallery,{rangeSpec,downloadName} from '../src/gallery/index.mjs';
import {accessAllowed} from '../src/gallery/access.mjs';
import {listPage} from '../src/gallery/ui.mjs';
const host='gallery.test',issuer='https://example.cloudflareaccess.com',aud='a'.repeat(64),email='owner@example.test',sha='b'.repeat(64),md5='c'.repeat(32);
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'test-key',alg:'RS256',use:'sig'};
const env={GALLERY_HOST:host,GALLERY_ENABLED:'true',ACCESS_TEAM_DOMAIN:issuer,ACCESS_AUD:aud,ACCESS_EMAIL:email};
const now=Math.floor(Date.now()/1000);
function token(over={},header={}){
 const h=Buffer.from(JSON.stringify({alg:'RS256',kid:jwk.kid,...header})).toString('base64url');
 const p=Buffer.from(JSON.stringify({iss:issuer,aud:[aud],email,exp:now+300,nbf:now-10,iat:now-10,...over})).toString('base64url');
 const signed=h+'.'+p;
 return signed+'.'+sign('RSA-SHA256',Buffer.from(signed),privateKey).toString('base64url');
}
const req=(path='/',jwt=token(),headers={},method='GET')=>new Request('https://'+host+path,{method,headers:{...headers,...(jwt?{'Cf-Access-Jwt-Assertion':jwt}:{})}});
const fakeFetch=async url=>{assert.equal(url,issuer+'/cdn-cgi/access/certs');return Response.json({keys:[jwk]});};
test('JWT verifies the signature, audience, email, expiry, issuer, algorithm; missing or forged tokens fail',async()=>{
 assert.equal(await accessAllowed(req(),env,fakeFetch,now),true);
 for(const t of [null,token({email:'other@example.test'}),token({aud:['wrong']}),token({exp:now}),token({iss:'https://evil.cloudflareaccess.com'}),token({nbf:now+1}),token({},{alg:'none'}),token().replace(/\.[^.]+$/,'.AAAA')]){
   assert.equal(await accessAllowed(req('/',t),env,fakeFetch,now),false);
 }
 assert.equal(await accessAllowed(req(),{...env,ACCESS_AUD:''},fakeFetch,now),false);
});
test('gallery fails closed before DB for an alternate host, disabled switch, or unauthenticated request',async()=>{
 assert.equal((await gallery.fetch(new Request('https://wrong.test/'),env)).status,404);
 assert.equal((await gallery.fetch(req(),{...env,GALLERY_ENABLED:'false'})).status,403);
 assert.equal((await gallery.fetch(req('/',null),env)).status,403);
});
test('single ranges including Safari probe, suffix and end clamp; invalid range rejects',()=>{
 assert.deepEqual(rangeSpec('bytes=0-1',100),{offset:0,length:2,end:1});
 assert.deepEqual(rangeSpec('bytes=5-',100),{offset:5,length:95,end:99});
 assert.deepEqual(rangeSpec('bytes=-5',100),{offset:95,length:5,end:99});
 assert.deepEqual(rangeSpec('bytes=90-150',100),{offset:90,length:10,end:99});
 for(const r of ['bytes=100-','bytes=10-1','bytes=0-2,4-6','bytes=-0','nope'])assert.throws(()=>rangeSpec(r,100));
 assert.match(downloadName({filename:'IMG_1234'},'video/quicktime'),/IMG_1234.mov/);
});
test('all gallery UI strings escaped; no autoplay or preloaded media on list',()=>{
 const page=listPage([{sha256:sha,filename:'<script>oops</script>',recorded_at:'',size:1000000,state:'md5_verified'}],{capacity_bytes:1e11,pilot_reserved_bytes:0,production_reserved_bytes:1e6,production_verified_bytes:1e6},1,'"><img src=x>',1,false);
 assert.ok(!page.includes('<script>oops</script>'));assert.ok(!page.includes('<img src=x>'));assert.ok(!page.includes('<video'));assert.ok(page.includes('data-frame="/video/'+sha));assert.ok(page.includes('IntersectionObserver'));assert.match(page,/&lt;script&gt;/);
});
test('authenticated list and stream; private date, folder and tag editing without media writes',async()=>{
 const db=new DatabaseSync(':memory:');
 for(const name of ['0001_pilot.sql','0002_local_pilot.sql','0003_archive_controls.sql','0004_api_limits.sql','0005_upload_evidence.sql','0006_recovery.sql','0007_scan_progress.sql','0008_stage_status.sql','0009_gallery_organization.sql','0010_gallery_video_names.sql','0014_gallery_thumbnails.sql','0015_gallery_requests.sql'])db.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
 db.exec("UPDATE archive_controls SET uploads_enabled=1");
 db.prepare("INSERT INTO archive_media(sha256,md5,size,filename,recorded_at,mime,state) VALUES(?,?,?,?,?,?,?)").run(sha,md5,100,'IMG_1234','','video/quicktime','md5_verified');
 const d1={prepare(sql){let params=[];return {bind(...p){params=p;return this;},first(){return db.prepare(sql).get(...params)||null;},all(){return {results:db.prepare(sql).all(...params)};},run(){return db.prepare(sql).run(...params);}};},async batch(stmts){return stmts.map(s=>s.all());}};
 const reads=[];const live={...env,DB:d1,ARCHIVE:{async head(key){assert.equal(key,'archive/'+sha);return {size:100,etag:md5,checksums:{md5:Buffer.from(md5,'hex')}};},async get(key,opts){assert.equal(key,'archive/'+sha);reads.push(opts);return {size:100,etag:md5,checksums:{md5:Buffer.from(md5,"hex")},body:new Uint8Array(opts.range?.length||100)};}}};
 const old=globalThis.fetch;globalThis.fetch=fakeFetch;
 const post=(path,body,origin='https://'+host,jwt=token())=>gallery.fetch(new Request('https://'+host+path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Origin':origin,'Sec-Fetch-Site':'same-origin',...(jwt?{'Cf-Access-Jwt-Assertion':jwt}:{})},body:new URLSearchParams(body)}),live);

 try {
 let r=await gallery.fetch(req('/'),live);assert.equal(r.status,200);assert.equal(r.headers.get('referrer-policy'),'same-origin');assert.match(await r.text(),/IMG_1234/);
 r=await gallery.fetch(req('/?q=IMG_1234'),live);assert.equal(r.status,200);assert.match(await r.text(),/IMG_1234/);
 const thumb=(origin='https://'+host,data=[255,216,255,1,255,217])=>gallery.fetch(new Request('https://'+host+'/thumbnail/'+sha,{method:'POST',headers:{'Cf-Access-Jwt-Assertion':token(),'Content-Type':'image/jpeg','Content-Length':String(data.length),Origin:origin},body:Uint8Array.from(data)}),live);
 assert.equal((await thumb('https://other.test')).status,403);
 assert.equal((await thumb(undefined,[0,0,0,0,0,0])).status,400);
 assert.equal((await thumb()).status,204);
 const cached=await (await gallery.fetch(req('/'),live)).text();
 assert.match(cached,/data:image\/jpeg;base64,/);
 assert.ok(!cached.includes('data-frame=')&&!cached.includes('<script>'));
 assert.equal(reads.length,0);
 r=await gallery.fetch(req('/video/'+sha,token(),{Range:'bytes=0-1'}),live);assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 0-1/100');assert.equal((await r.arrayBuffer()).byteLength,2);
 assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(r.headers.get('referrer-policy'),'no-referrer');assert.equal(reads.length,1);
 db.prepare("UPDATE archive_media SET mime='application/octet-stream' WHERE sha256=?").run(sha);
 let probes=0;
 const stream={...live,ARCHIVE:{get:async(key,opts)=>{
  if(opts.onlyIf){probes++;return {body:true,arrayBuffer:async()=>Buffer.from('0000ftypqt  ')};}
  return live.ARCHIVE.get(key,opts);
 }}};
 for(const range of ['bytes=0-1','bytes=2-9']){
  const part=await gallery.fetch(req('/video/'+sha,token(),{Range:range}),stream);
  assert.equal(part.status,206);
  assert.equal(part.headers.get('content-type'),'video/quicktime');
 }
 assert.equal(probes,1);
 db.prepare("UPDATE archive_media SET mime='video/quicktime' WHERE sha256=?").run(sha);
 const bad={...live,ARCHIVE:{get:async()=>({size:100,checksums:{md5:new Uint8Array(16)},body:new Uint8Array(2)})}};
 assert.equal((await gallery.fetch(req('/video/'+sha,token(),{Range:'bytes=0-1'}),bad)).status,503);
 r=await gallery.fetch(req('/download/'+sha),live);assert.equal(r.status,200);assert.match(r.headers.get('content-disposition'),/IMG_1234.mov/);
 assert.equal((await gallery.fetch(req('/video/'+sha,token(),{},'DELETE'),live)).status,405);
 // Cross-origin and unauthenticated mutations are blocked before writing.
 
 const fields={name:'<West> Tour',artist:'Example Artist',auto_day:'2025-07-05'};
 assert.equal((await post('/organize/folder',fields,'https://other.test')).status,403);
 assert.equal((await post('/organize/folder',fields,'null')).status,403);
 assert.equal((await post('/organize/folder',fields,'https://'+host,null)).status,403);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM archive_concert_folders').get().n,0);
 assert.equal((await post('/organize/video/'+sha,{override_day:'2025-02-30',folder_id:''})).status,400);
 r=await post('/organize/folder',fields);assert.equal(r.status,303);const folder=new URL(r.headers.get('location'),'https://'+host).searchParams.get('id');
 assert.equal((await post('/organize/folder',fields)).status,409);
 r=await post('/organize/video/'+sha,{override_day:'2025-07-05',folder_id:''});assert.equal(r.status,303);
 assert.equal(db.prepare('SELECT folder_id FROM archive_gallery_index WHERE sha256=?').get(sha).folder_id,folder);
 r=await gallery.fetch(req('/?view=dates'),live);assert.equal(r.status,200);assert.match(await r.text(),/Jul 5, 2025/);
 r=await gallery.fetch(req('/?view=day&day=2025-07-05'),live);assert.equal(r.status,200);assert.match(await r.text(),/Open &lt;West&gt; Tour/);
 r=await gallery.fetch(req('/?view=folder&id='+folder),live);assert.equal(r.status,200);const folderHtml=await r.text();assert.match(folderHtml,/IMG_1234/);assert.match(folderHtml,/Example Artist/);assert.ok(!folderHtml.includes('<West>'));
 r=await gallery.fetch(req('/?q=Example+Artist'),live);assert.match(await r.text(),/IMG_1234/);
 // Date-to-concert requires just artist (or neither name nor artist).
 r=await gallery.fetch(req('/?view=day&day=2025-07-07'),live);const dateHtml=await r.text();assert.match(dateHtml,/Artist \(optional\)/);assert.ok(!dateHtml.includes('name="name"'));assert.match(dateHtml,/name="auto_day" value="2025-07-07"/);
 r=await post('/organize/folder',{artist:'Date Artist',auto_day:'2025-07-07'});assert.equal(r.status,303);const auto=new URL(r.headers.get('location'),'https://'+host).searchParams.get('id');
 r=await gallery.fetch(req('/?view=folder&id='+auto),live);assert.match(await r.text(),/<h2>Date Artist<\/h2>/);
 r=await post('/organize/folder/'+auto,{name:'',artist:'Edited Artist',auto_day:'2025-07-07'});assert.equal(r.status,303);
 r=await gallery.fetch(req('/?view=folder&id='+auto),live);assert.match(await r.text(),/<h2>Edited Artist<\/h2>/);
 // Automatic matching also includes later archived video metadata, not just existing items.
 const other='d'.repeat(64);
 db.prepare("INSERT INTO archive_media(sha256,md5,size,filename,recorded_at,mime,state) VALUES(?,?,?,?,?,?,?)").run(other,md5,100,'IMG_NEW','2025-07-06T04:00:00.000Z','video/quicktime','md5_verified');
 db.prepare('INSERT INTO archive_gallery_info(sha256,capture_day) VALUES(?,?)').run(other,'2025-07-05');
 assert.equal(db.prepare('SELECT folder_id FROM archive_gallery_index WHERE sha256=?').get(other).folder_id,folder);
 r=await post('/organize/folder',{name:'Manual concert',artist:'Another Artist',auto_day:''});const manual=new URL(r.headers.get('location'),'https://'+host).searchParams.get('id');
 r=await post('/organize/video/'+sha,{override_day:'2025-07-05',folder_id:manual});assert.equal(r.status,303);
 assert.equal(db.prepare('SELECT folder_id FROM archive_gallery_index WHERE sha256=?').get(sha).folder_id,manual);
 r=await post('/organize/folder/'+manual,{name:'Renamed concert',artist:'New artist',auto_day:''});assert.equal(r.status,303);
 r=await gallery.fetch(req('/watch/'+sha),live);assert.match(await r.text(),/Renamed concert/);
 // Renaming is an alias, searchable and escaped, not a stored filename or download rename.
 r=await post('/organize/video/'+sha,{override_day:'2025-07-05',folder_id:manual,display_name:'Opening <song>'});assert.equal(r.status,303);
 assert.equal(db.prepare('SELECT title FROM archive_gallery_display WHERE sha256=?').get(sha).title,'Opening <song>');
 r=await gallery.fetch(req('/?q=Opening'),live);const renamed=await r.text();assert.match(renamed,/Opening &lt;song&gt;/);assert.ok(!renamed.includes('Opening <song>'));
 r=await gallery.fetch(req('/?q=IMG_1234'),live);assert.match(await r.text(),/Opening &lt;song&gt;/);
 r=await gallery.fetch(req('/watch/'+sha),live);assert.match(await r.text(),/Opening &lt;song&gt;/);
 r=await gallery.fetch(req('/download/'+sha),live);assert.match(r.headers.get('content-disposition'),/IMG_1234.mov/);
 r=await post('/organize/video/'+sha,{override_day:'2025-07-05',folder_id:manual,display_name:'x'.repeat(121)});assert.equal(r.status,400);
 r=await post('/organize/video/'+sha,{override_day:'2025-07-05',folder_id:manual,display_name:''});assert.equal(r.status,303);
 assert.equal(db.prepare('SELECT title FROM archive_gallery_display WHERE sha256=?').get(sha).title,'IMG_1234');
 // Metadata-only edits never change reservation, integrity fields, or original R2 key.
 assert.deepEqual(db.prepare('SELECT size,md5,state,recorded_at FROM archive_media WHERE sha256=?').get(sha),Object.assign(Object.create(null),{size:100,md5,state:'md5_verified',recorded_at:''}));
 assert.equal(db.prepare('SELECT COUNT(*) n FROM archive_media').get().n,2);

 }finally{globalThis.fetch=old;}
});
test('compact cards and consistent concert controls',()=>{
 const cap={capacity_bytes:1e11,pilot_reserved_bytes:0,production_reserved_bytes:0};
 const list=o=>listPage([{filename:'My video',artist:'Band',sha256:sha,size:100,recovery_method:'shortcut_download'}],cap,1,'',1,false,o);
 assert.doesNotMatch(list({}),/Recovery confirmed/);
 assert.match(list({}),/class="filesize"/);
 for(const o of [{view:'concerts'},{view:'folder',folder:{name:'Existing',artist:'Band',id:'test'}},{view:'day',day:'2025-01-01'}]){
  assert.doesNotMatch(list(o),/name="name"|＋|Unfiled videos/);
  assert.match(list(o),/name="artist"/);
 }
 assert.match(list({view:'concerts',unfiled:1}),/Unfiled videos/);
});

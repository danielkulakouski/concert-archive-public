import {accessAllowed} from './access.mjs';
import {listPage,watchPage,errorPage} from './ui.mjs';
import {validDay,validFolder,sameOriginForm,readForm,folderList,folderById,saveFolder,saveVideoInfo} from './organization.mjs';
const LIMIT=`INSERT INTO archive_gallery_requests_v2(utc_day,count) VALUES(date('now'),1)
ON CONFLICT(utc_day) DO UPDATE SET count=count+1 WHERE count<5000 RETURNING count`;
const HEADERS={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; media-src 'self'; img-src data:; connect-src 'self'; script-src 'sha256-FgXqlzMui+AnuSWJYO9hLrvJ8dYa5/TSDwBREDRTVdc='; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
const response=(body,status=200,headers={})=>new Response(body,{status,headers:{...HEADERS,...headers}});
// HTML form POSTs need the same-origin Origin header. no-referrer forces Origin:null.
// Same-origin still suppresses referrers to external destinations. Media stays no-referrer.
const html=s=>response(s,200,{'Content-Type':'text/html; charset=UTF-8','Referrer-Policy':'same-origin'});
const deny=()=>response('Access denied',403);
const rowSelect='SELECT * FROM archive_gallery_display';
const rowByKey=(db,k)=>db.prepare(rowSelect+' WHERE sha256=?').bind(k).first();
const redirect=path=>response(null,303,{'Location':path});
const fail=(message,status=400)=>response(errorPage(message),status,{'Content-Type':'text/html; charset=UTF-8'});
const hex=b=>b?Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join(''):null;
const allowedTypes=new Set(['video/quicktime','video/mp4']);
export function rangeSpec(header,size) {
 if(!header)return null;
 const m=/^bytes=(\d*)-(\d*)$/.exec(header);
 if(!m||(!m[1]&&!m[2]))throw Error('invalid range');
 let start,end;
 if(!m[1]){
   const n=Number(m[2]);if(!Number.isSafeInteger(n)||n<=0)throw Error('invalid suffix');
   start=Math.max(0,size-n);end=size-1;
 }else{
   start=Number(m[1]);end=m[2]?Number(m[2]):size-1;
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||start>end)throw Error('invalid range');
   end=Math.min(size-1,end);
 }
 return {offset:start,length:end-start+1,end};
}
const detectedTypes=new Map();
async function fileType(env,row,obj,key) {
 if(allowedTypes.has(row.mime))return row.mime;
 const type=obj.httpMetadata?.contentType?.split(';')[0];if(allowedTypes.has(type))return type;
 const cacheKey=key+':'+obj.etag;
 if(detectedTypes.has(cacheKey))return detectedTypes.get(cacheKey);
 const sample=await env.ARCHIVE.get(key,{range:{offset:0,length:Math.min(16,obj.size)},onlyIf:{etagMatches:obj.etag}});
 if(!sample?.body)return 'application/octet-stream';
 const b=new Uint8Array(await sample.arrayBuffer());
 if(b.length>=12&&String.fromCharCode(...b.slice(4,8))==='ftyp'){
  const detected=String.fromCharCode(...b.slice(8,12))==='qt  '?'video/quicktime':'video/mp4';
  if(detectedTypes.size>=256)detectedTypes.delete(detectedTypes.keys().next().value);
  detectedTypes.set(cacheKey,detected);
  return detected;
 }
 return 'application/octet-stream';
}
export function downloadName(row,type){
 const ext=type==='video/mp4'?'.mp4':type==='video/quicktime'?'.mov':'';
 const name=(!/\.(mov|mp4|m4v)$/i.test(row.filename)?row.filename+ext:row.filename).replace(/[\x00-\x1f\x7f/\\]/g,'_');
 const fallback=name.replace(/[^a-zA-Z0-9_. -]/g,'_').replace(/"/g,'_');
 return 'attachment; filename="'+fallback+'"; filename*=UTF-8\'\''+encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
}
async function serveVideo(req,env,row,download) {
 const key='archive/'+row.sha256;
 let range;try{range=rangeSpec(req.headers.get('range'),row.size);}catch{return response(null,416,{'Content-Range':'bytes */'+row.size,'Accept-Ranges':'bytes'});}
 // Validate the metadata returned with the same object body before streaming.
 const head=req.method==='HEAD';
 const obj=head?await env.ARCHIVE.head(key):await env.ARCHIVE.get(key,range?{range:{offset:range.offset,length:range.length}}:{});
 if(!obj||(!head&&!obj.body)||obj.size!==row.size||hex(obj.checksums?.md5)!==row.md5){
  await obj?.body?.cancel?.();
  return response('File unavailable',503);
 }
 const type=await fileType(env,row,obj,key);
 const h={'Content-Type':type,'Accept-Ranges':'bytes','Content-Length':String(range?range.length:obj.size),'ETag':obj.httpEtag||'"'+obj.etag+'"'};
 if(range)h['Content-Range']='bytes '+range.offset+'-'+range.end+'/'+obj.size;
 if(download)h['Content-Disposition']=downloadName(row,type);
 return response(head?null:obj.body,range?206:200,h);
}
const VIEWS=new Set(['all','dates','concerts','day','folder','unfiled']);
async function browse(req,env,url){
 const q=(url.searchParams.get('q')||'').slice(0,80),pageNum=Number(url.searchParams.get('page')||1);
 const page=Number.isInteger(pageNum)&&pageNum>0&&pageNum<=1000?pageNum:1;
 const view=url.searchParams.get('view')||'all',day=url.searchParams.get('day')||'',id=url.searchParams.get('id')||'';
 if(!VIEWS.has(view)||(view==='day'&&day!=='unknown'&&!validDay(day))||(view==='folder'&&!validFolder(id)))return fail('This view does not exist.',404);
 if(view==='folder'&&!await folderById(env.DB,id))return fail('Concert folder not found.',404);
 const needle='%'+q.replace(/[\\%_]/g,'\\$&')+'%';
 const filter="(title LIKE ? ESCAPE '\\' OR filename LIKE ? ESCAPE '\\' OR COALESCE(capture_day,'') LIKE ? ESCAPE '\\' OR COALESCE(folder_name,'') LIKE ? ESCAPE '\\' OR COALESCE(artist,'') LIKE ? ESCAPE '\\')";
 const args=[needle,needle,needle,needle,needle];
 let clause=filter;
 if(view==='day'){if(day==='unknown')clause+=' AND capture_day IS NULL';else{clause+=' AND capture_day=?';args.push(day);}}
 if(view==='folder'){clause+=' AND folder_id=?';args.push(id);}
 if(view==='unfiled')clause+=' AND folder_id IS NULL';
 const base=await env.DB.batch([env.DB.prepare('SELECT * FROM archive_capacity'),env.DB.prepare('SELECT COUNT(*) AS n FROM archive_gallery_display')]);
 const cap=base[0].results[0],total=base[1].results[0].n;
 let rows=[],groups=[],folder=null,more=false,unfiled=0,autoFolder=null;
 if(view==='dates'){
  const r=await env.DB.prepare('SELECT capture_day AS day,COUNT(*) AS n,SUM(size) AS bytes FROM archive_gallery_display WHERE '+filter+' GROUP BY capture_day ORDER BY capture_day DESC LIMIT 41 OFFSET ?').bind(...args,(page-1)*40).all();
  groups=r.results;more=groups.length>40;groups=groups.slice(0,40);
 }else if(view==='concerts'){
  const r=await env.DB.batch([
   env.DB.prepare("SELECT f.id,f.name,f.artist,f.auto_day,COUNT(v.sha256) AS n,COALESCE(SUM(v.size),0) AS bytes FROM archive_concert_folders f LEFT JOIN archive_gallery_display v ON v.folder_id=f.id WHERE (f.name LIKE ? ESCAPE '\\' OR f.artist LIKE ? ESCAPE '\\' OR COALESCE(f.auto_day,'') LIKE ? ESCAPE '\\') GROUP BY f.id ORDER BY f.name COLLATE NOCASE,f.id LIMIT 41 OFFSET ?").bind(needle,needle,needle,(page-1)*40),
   env.DB.prepare("SELECT COUNT(*) AS n FROM archive_gallery_display WHERE folder_id IS NULL")]);
  groups=r[0].results;more=groups.length>40;groups=groups.slice(0,40);unfiled=r[1].results[0].n;
 }else{
  const listing='SELECT v.*, (SELECT jpeg_base64 FROM archive_thumbnails t WHERE t.sha256=v.sha256) AS thumbnail FROM archive_gallery_display v';
  const r=await env.DB.prepare(listing+' WHERE '+clause+" ORDER BY capture_day DESC,COALESCE(julianday(recorded_at),julianday(created_at,'unixepoch')) DESC,sha256 LIMIT 41 OFFSET ?").bind(...args,(page-1)*40).all();
  rows=r.results;more=rows.length>40;rows=rows.slice(0,40);
  if(view==='folder')folder=await folderById(env.DB,id);
  if(view==='day'&&day!=='unknown')autoFolder=await env.DB.prepare('SELECT id,name,artist,auto_day FROM archive_concert_folders WHERE auto_day=?').bind(day).first();
 }
 return html(listPage(rows,cap,total,q,page,more,{view,day,id,groups,folder,unfiled,autoFolder}));
}
export default {async fetch(req,env){
 const url=new URL(req.url);
 if(url.hostname!==env.GALLERY_HOST||!env.GALLERY_HOST)return response('Not found',404);
 if(env.GALLERY_ENABLED!=='true'||!await accessAllowed(req,env))return deny();
 const isPost=req.method==='POST';
 if(!['GET','HEAD','POST'].includes(req.method))return response('Method not allowed',405);
 if(!env.DB||!env.ARCHIVE)return response('Not available',503);
 const thumbnail=/^\/thumbnail\/([a-f0-9]{64})$/.exec(url.pathname);
 if(thumbnail&&isPost&&!url.search){
  if(req.headers.get('origin')!==url.origin||req.headers.get('content-type')!=='image/jpeg'||
     (req.headers.has('sec-fetch-site')&&req.headers.get('sec-fetch-site')!=='same-origin'))return deny();
  const length=Number(req.headers.get('content-length'));
  if(!Number.isInteger(length)||length<6||length>24576)return response(null,413);
  try{
   if(!await env.DB.prepare(LIMIT).first())return response(null,429);
   const bytes=new Uint8Array(await req.arrayBuffer());
   if(bytes.length!==length||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||
      bytes.at(-2)!==255||bytes.at(-1)!==217)return response(null,400);
   if(!await rowByKey(env.DB,thumbnail[1]))return response(null,404);
   await env.DB.prepare('INSERT OR IGNORE INTO archive_thumbnails(sha256,jpeg_base64) VALUES(?,?)')
     .bind(thumbnail[1],btoa(String.fromCharCode(...bytes))).run();
   return response(null,204);
  }catch{return response(null,503);}
 }
 const folderRoute=/^\/organize\/folder(?:\/([a-f0-9-]{36}))?$/.exec(url.pathname);
 const infoRoute=/^\/organize\/video\/([a-f0-9]{64})$/.exec(url.pathname);
 if(isPost&&(!folderRoute&&!infoRoute||url.search))return response('Method not allowed',405);
 if(isPost&&!sameOriginForm(req,env.GALLERY_HOST))return deny();
 try {
  if(!await env.DB.prepare(LIMIT).first())return response('Daily gallery request limit reached. Resets at 00:00 UTC.',429);
  if(isPost){
   const form=await readForm(req);if(!form)return fail('Invalid form.');
   const saved=folderRoute?await saveFolder(env.DB,form,folderRoute[1]||null):await saveVideoInfo(env.DB,infoRoute[1],form);
   if(saved.error)return fail(saved.error,saved.status);
   return redirect(folderRoute?'/?view=folder&id='+saved.id:'/watch/'+saved.id);
  }
  if(url.pathname==='/')return req.method==='GET'?await browse(req,env,url):response(null,405);
  if(url.search)return response('Not found',404);
  const match=/^\/(watch|video|download)\/([a-f0-9]{64})$/.exec(url.pathname);
  if(!match)return response('Not found',404);
  const row=await rowByKey(env.DB,match[2]);if(!row)return response('Not found',404);
  if(match[1]==='watch'){
   if(req.method!=='GET')return response(null,405);
   const folders=(await folderList(env.DB)).results;
   return html(watchPage(row,folders));
  }
  return await serveVideo(req,env,row,match[1]==='download');
 }catch{return response('Temporarily unavailable',503);}
}};

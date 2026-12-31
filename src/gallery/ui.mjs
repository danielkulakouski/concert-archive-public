export const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const size=n=>n>=1e9?(n/1e9).toFixed(2)+' GB':(n/1e6).toFixed(1)+' MB';
const date=s=>s&&Number.isFinite(Date.parse(s))?new Date(s).toLocaleDateString('en-CA',{timeZone:'UTC',year:'numeric',month:'short',day:'numeric'}):'Date unknown';
const css=`
:root{color-scheme:dark;--background:#0f1117;--surface:#191d28;--border:#303644;--primary:#f3f5fa;--muted:#a6afbf;--accent:#b6a4ff}
*{box-sizing:border-box}body{margin:0;background:var(--background);color:var(--primary);font:16px system-ui,-apple-system,BlinkMacSystemFont,sans-serif;line-height:1.5}
main{max-width:1070px;margin:0 auto;padding:32px 18px 64px}header{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:0 0 12px;border-bottom:1px solid var(--border);margin-bottom:12px}
h1{font-size:clamp(27px,5vw,39px);letter-spacing:-1.2px;margin:0}h2{font-size:22px;margin:0 0 14px;overflow-wrap:anywhere}p{margin:0}
small,.muted{color:var(--muted);font-size:14px}a{color:inherit;text-decoration:none}.button,button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:9px 16px;border:1px solid var(--border);border-radius:12px;background:var(--surface);color:var(--primary);font:inherit;cursor:pointer}
.button:focus-visible,button:focus-visible,input:focus-visible,.tile:focus-visible{outline:3px solid var(--accent);outline-offset:3px}.primary{background:var(--accent);border-color:var(--accent);color:#131121;font-weight:650}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:14px 0}.stat{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:11px}.stat strong{display:block;margin-top:3px;font-size:clamp(19px,4vw,27px);font-variant-numeric:tabular-nums}
.bar{height:6px;border-radius:6px;overflow:hidden;background:#343b4b;margin-top:9px}.bar span{display:block;background:var(--accent);height:100%}
form{display:flex;gap:10px;margin:12px 0}input{min-width:0;flex:1;background:var(--surface);color:var(--primary);font:inherit;border:1px solid var(--border);padding:11px 14px;border-radius:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:14px}.tile{display:block;overflow:hidden;border:1px solid var(--border);border-radius:16px;background:var(--surface)}.tile:hover{border-color:var(--accent)}
.preview{height:140px;display:grid;place-items:center;background:linear-gradient(125deg,#211b38,#222a3d);position:relative}
.preview img,.preview canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .18s}.preview img,.preview canvas.ready{opacity:1}
.play{position:absolute;bottom:10px;right:10px;display:grid;place-items:center;border:1px solid #8f85b2;border-radius:50%;width:32px;height:32px;color:#dfd4ff;font-size:13px;padding-left:2px;background:#10101bcc}
.detail{padding:10px 12px}.filename{font-weight:650;overflow-wrap:anywhere}.meta{display:flex;justify-content:space-between;gap:10px;color:var(--muted);font-size:13px;margin-top:5px}.verified{font-size:12px;color:#98deb8;margin-top:10px}.pending{font-size:12px;color:#e6c58f;margin-top:10px}
.player{width:100%;max-height:70vh;background:#000;border:1px solid var(--border);border-radius:15px;margin:14px 0 16px}.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
.pages{display:flex;justify-content:space-between;align-items:center;margin-top:20px}.empty{border:1px dashed var(--border);border-radius:14px;padding:28px;text-align:center;color:var(--muted)}

.tabs{display:flex;gap:7px;padding:4px;background:#171b25;border:1px solid var(--border);border-radius:14px;width:max-content;max-width:100%;margin:0 0 12px}
.tab{font-weight:550;font-size:14px;padding:9px 18px;min-height:42px;display:flex;align-items:center;border-radius:10px;color:var(--muted);white-space:nowrap}.tab.active{background:#363048;color:#efe8ff}.tab:focus-visible{outline:3px solid var(--accent)}
.section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin:14px 0 10px}.section-head h2{margin:0}
.folder-card{display:flex;align-items:center;gap:12px;padding:11px 13px;min-height:70px}.folder-mark{min-width:34px;width:34px;height:27px;background:#60518a;border-radius:6px;position:relative;display:block}.folder-mark:before{content:'';width:20px;height:7px;position:absolute;left:0;top:-5px;background:#60518a;border-radius:4px 4px 0 0}.folder-mark:after{content:'';position:absolute;inset:6px 0 0;background:linear-gradient(135deg,#9b86e2,#6f61a1);border-radius:5px}.folder-label{min-width:0;flex:1}.folder-label .meta{display:block}
.tag{display:inline-flex;align-items:center;background:#322847;color:#d8c9ff;font-size:12px;font-weight:600;line-height:1.4;border-radius:8px;padding:4px 8px;margin:7px 2px 0 0;max-width:100%;overflow-wrap:anywhere}.tag-muted{background:#282e3c;color:#b9c2d0}
.organize{border:1px solid var(--border);border-radius:16px;background:var(--surface);padding:10px 14px;margin:12px 0}.organize h2{font-size:19px;margin:0 0 6px}.organize summary{font-weight:650;cursor:pointer;color:var(--primary);padding:4px 0;min-height:36px}.organize details[open] summary{margin-bottom:8px}
.edit{display:grid;grid-template-columns:1fr 1fr;gap:13px;margin:12px 0 0}.edit label{display:grid;gap:6px;font-size:13px;color:var(--muted);min-width:0}.edit input,.edit select{width:100%;background:var(--background);border:1px solid var(--border);color:var(--primary);padding:11px 12px;border-radius:10px;font:inherit;font-size:16px;min-height:44px;min-width:0}.edit select{appearance:auto}.edit .wide{grid-column:1/-1}.edit button{justify-self:start}.backnav{margin:0 0 14px;color:var(--muted);display:inline-block;font-size:14px}.help{font-size:13px;color:var(--muted);margin:2px 0 3px}.tile .detail .tag{margin-top:8px}.folder-card .filename{font-size:16px}.folder-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(245px,1fr))}
@media(max-width:550px){.tabs{width:100%;justify-content:space-between}.tab{flex:1;justify-content:center;padding:8px 10px}.edit{grid-template-columns:1fr}.folder-grid{grid-template-columns:1fr}.section-head{align-items:center}}
@media(max-width:550px){main{padding:20px 14px 48px}.stats{gap:7px}.stat{padding:10px}.stat small{font-size:12px}.grid{grid-template-columns:1fr 1fr;gap:9px}.preview{height:auto;aspect-ratio:16/9}.detail{padding:8px 10px}.meta{display:block}.meta span{display:block}.filename{font-size:14px}.button{padding:9px 12px}header{gap:8px}}
.filesize{position:absolute;bottom:8px;left:8px;color:#fff;background:#090b14cc;border-radius:5px;padding:2px 6px;font:550 11px/1.45 system-ui}
.play{bottom:7px;right:7px;width:27px;height:27px;font-size:0}
.play:before{content:'';border-left:8px solid white;border-top:5px solid transparent;border-bottom:5px solid transparent}
.tile{border-radius:13px;min-width:0}.detail,.folder-label{line-height:1.35}
.tile .meta{margin-top:2px;font-size:12px;display:block}
.tile .tag{display:block;background:none;color:#c9baff;font-size:13px;font-weight:500;padding:0;margin:2px 0 0}
.detail .filename,.detail .tag{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.folder-grid{gap:10px}.section-head h2{font-size:19px}
.organize:has(details){padding:0 13px}.organize details[open]{padding-bottom:13px}
.organize summary{display:flex;align-items:center;justify-content:space-between;min-height:46px;list-style:none;font-size:15px}
.organize summary::-webkit-details-marker{display:none}
.organize summary::after{content:'';width:8px;height:8px;border-bottom:2px solid var(--accent);border-right:2px solid var(--accent);transform:rotate(45deg);margin:0 4px 4px}
.organize details[open] summary::after{transform:rotate(225deg);margin-top:7px}
@media(max-width:550px){main{padding-top:14px}.tabs{gap:2px}.tab{padding:6px 4px;font-size:13px;min-height:38px}.stat{padding:8px}.stat strong{font-size:16px;margin:0}.stat small{font-size:11px}.stats{grid-template-columns:0.7fr 1fr 1.4fr}.stats{margin:10px 0}.edit input{max-width:100%}h1{font-size:23px}.folder-card{min-height:66px}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.stat .usage{font-size:clamp(14px,3.7vw,20px);white-space:nowrap;font-variant-numeric:tabular-nums}@media(max-width:380px){.stat .usage{font-size:13px}}
@media(max-width:340px){.grid{grid-template-columns:1fr}.stats{grid-template-columns:1fr}}
`;
function layout(title,body){
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>'+esc(title)+'</title><style>'+css+'</style></head><body><main>'+body+'</main></body></html>';
}
const stamp=row=>row.recovery_method?'Recovery confirmed':row.state==='sha256_verified'?'SHA256 verified':'MD5 verified · recovery pending';
const link=(view,extra={})=>'/?'+new URLSearchParams({view,...extra}).toString();
const pill=(label,muted=false)=>label?'<span class="tag'+(muted?' tag-muted':'')+'">'+esc(label)+'</span>':'';
const videoDate=r=>date(r.capture_day||r.recorded_at);
const videoTitle=r=>r.display_name||r.filename;
const tab=(label,v,active)=>'<a class="tab'+(active?' active':'')+'" '+(active?'aria-current="page" ':'')+'href="'+esc(link(v))+'">'+esc(label)+'</a>';
const folderCard=(title,subtitle,tag,href)=>'<a class="tile folder-card" href="'+esc(href)+'"><span class="folder-mark" aria-hidden="true"></span><div class="folder-label"><div class="filename">'+esc(title)+'</div><div class="meta">'+esc(subtitle)+'</div>'+pill(tag)+'</div><span aria-hidden="true" class="muted">›</span></a>';
const generatedName=f=>!!f?.auto_day&&f.name==='Concert · '+f.auto_day;
const folderTitle=f=>generatedName(f)?f.artist||'Concert':f?.name||'Concert';
const artistTag=f=>folderTitle(f)===f.artist?'':f.artist;
const folderFields=(f={},button='Create concert')=>'<form class="edit" method="post" action="/organize/folder'+(f.id?'/'+esc(f.id):'')+'">'+
 '<label>Artist<input name="artist" maxlength="80" value="'+esc(f.artist||(generatedName(f)?'':f.name)||'')+'" placeholder="Artist or band"></label>'+
 '<label>Concert date<input type="date" name="auto_day" min="1970-01-01" max="9999-12-31" value="'+esc(f.auto_day||'')+'"></label>'+
 '<p class="wide help">Choose a date to group videos automatically, or enter just an artist to add videos manually.</p>'+
 '<button type="submit" class="primary">'+esc(button)+'</button></form>';
const dateConcertEditor=day=>'<section class="organize"><details><summary>Turn this date into a concert</summary><form class="edit" method="post" action="/organize/folder"><input type="hidden" name="auto_day" value="'+esc(day)+'"><label class="wide">Artist (optional)<input name="artist" maxlength="80" placeholder="Artist or band"><span class="help">All videos from '+esc(date(day))+' will be included automatically. You can add the artist later.</span></label><button class="primary" type="submit">Create concert</button></form></details></section>';
const folderEditor=(f,title,open=false)=>'<section class="organize"><details'+(open?' open':'')+'><summary>'+esc(title)+'</summary>'+folderFields(f,f.id?'Save concert':'Create concert')+'</details></section>';
export function listPage(rows,cap,total,q,page,more,o={}){
  const {view='all',day='',id='',groups=[],folder=null,unfiled=0,autoFolder=null}=o;
  const available=cap.capacity_bytes-cap.pilot_reserved_bytes-cap.production_reserved_bytes;
  const reserved=cap.capacity_bytes-available,percent=Math.min(100,Math.max(0,reserved/cap.capacity_bytes*100));
  const tiles=rows.map(r=>'<a class="tile" href="/watch/'+esc(r.sha256)+'"><div class="preview">'+(r.thumbnail?'<img alt="" decoding="async" src="data:image/jpeg;base64,'+esc(r.thumbnail)+'">':'<canvas aria-hidden="true" data-frame="/video/'+esc(r.sha256)+'"></canvas>')+'<span class="filesize">'+size(r.size)+'</span><span class="play" aria-hidden="true"></span></div><div class="detail"><div class="filename">'+esc(videoTitle(r))+'</div>'+pill(r.artist||r.folder_name)+'<div class="meta">'+esc(videoDate(r))+'</div></div></a>').join('');
  const extra={...(view==='day'?{day}:{}),...(view==='folder'?{id}:{})};
  const query=p=>link(view,{...extra,q,page:p});
  const heading=view==='day'?date(day==='unknown'?'':day):view==='folder'?folderTitle(folder):view==='unfiled'?'Unfiled videos':view==='dates'?'By date':view==='concerts'?'Concert folders':'All videos';
  let body='';
  if(view==='day')body+='<a class="backnav" href="'+esc(link('dates'))+'">← All dates</a>';
  if(view==='folder'||view==='unfiled')body+='<a class="backnav" href="'+esc(link('concerts'))+'">← Concert folders</a>';
  body+='<div class="section-head"><div><h2>'+esc(heading)+'</h2>'+(folder?.artist?pill(artistTag(folder)):'')+(folder?.auto_day?'<p class="help">Automatically includes '+esc(date(folder.auto_day))+'</p>':'')+'</div></div>';
  if(view==='concerts')body+=folderEditor({},'Create concert')+'<div class="folder-grid">'+
   (page===1&&!q&&unfiled>0?folderCard('Unfiled videos',unfiled+(unfiled===1?' video':' videos'),'',link('unfiled')):'')+
   groups.map(f=>folderCard(folderTitle(f),f.n+' video'+(f.n===1?'':'s')+(f.auto_day?' · '+date(f.auto_day):''),artistTag(f),link('folder',{id:f.id}))).join('')+'</div>';
  else if(view==='dates')body+=groups.length?'<div class="folder-grid">'+groups.map(g=>folderCard(date(g.day),g.n+' video'+(g.n===1?'':'s')+' · '+size(g.bytes),'',link('day',{day:g.day||'unknown'}))).join('')+'</div>':'<div class="empty">No dates match.</div>';
  else{
   if(view==='day'&&day!=='unknown')body+=autoFolder?'<p><a class="button" href="'+esc(link('folder',{id:autoFolder.id}))+'">Open '+esc(folderTitle(autoFolder))+'</a></p>':dateConcertEditor(day);
   if(view==='folder')body+=folderEditor(folder,'Edit concert');
   body+=(rows.length?'<div class="grid">'+tiles+'</div>':'<div class="empty">No archived videos match.</div>');
  }
  return layout('Concert archive','<header><div><h1>Concert archive</h1></div><a class="button" href="/cdn-cgi/access/logout">Sign out</a></header>'+
    '<section class="stats" aria-label="Archive statistics"><div class="stat"><small>Videos</small><strong>'+total+'</strong></div><div class="stat"><small>Archived</small><strong>'+size(cap.production_verified_bytes)+'</strong></div><div class="stat"><small>Reserved</small><strong class="usage">'+(reserved/1e9).toFixed(2)+' / '+(cap.capacity_bytes/1e9)+' GB</strong><div class="bar" aria-hidden="true"><span style="width:'+percent.toFixed(2)+'%"></span></div></div></section>'+
    '<nav class="tabs" aria-label="Gallery views">'+tab('All videos','all',view==='all')+tab('By date','dates',['dates','day'].includes(view))+tab('Concerts','concerts',['concerts','folder','unfiled'].includes(view))+'</nav>'+
    '<form action="/" method="get"><input type="hidden" name="view" value="'+esc(view)+'">'+(view==='day'?'<input type="hidden" name="day" value="'+esc(day)+'">':'')+(view==='folder'?'<input type="hidden" name="id" value="'+esc(id)+'">':'')+'<input aria-label="Search videos or concert folders" name="q" value="'+esc(q)+'" placeholder="Search name, date or artist" maxlength="80"><button type="submit">Search</button></form>'+
    body+(rows.some(r=>!r.thumbnail)?'<script>'+previewScript+'</script>':'')+((page>1||more)?'<nav class="pages" aria-label="Pages">'+(page>1?'<a class="button" href="'+esc(query(page-1))+'">Previous</a>':'<span></span>')+'<small>Page '+page+'</small>'+(more?'<a class="button" href="'+esc(query(page+1))+'">Next</a>':'<span></span>')+'</nav>':''));
}
export function watchPage(r,folders=[]){
  const k=esc(r.sha256),selected=r.manual_folder_id||'';
  const options='<option value=""'+(!selected?' selected':'')+'>Automatic by date / no matching folder</option>'+folders.map(f=>'<option value="'+esc(f.id)+'"'+(selected===f.id?' selected':'')+'>'+esc(folderTitle(f)+(f.auto_day?' · '+date(f.auto_day):artistTag(f)?' · '+f.artist:''))+'</option>').join('');
  return layout(videoTitle(r)+' · Concert archive','<header><a class="button" href="/">← Archive</a><a class="button" href="/cdn-cgi/access/logout">Sign out</a></header><h2>'+esc(videoTitle(r))+'</h2><p class="muted">'+esc(videoDate(r))+' · '+size(r.size)+'</p>'+
    (r.folder_id?'<a class="tag" href="'+esc(link('folder',{id:r.folder_id}))+'">'+esc(r.folder_name)+'</a>':'')+pill(r.artist===r.folder_name?'':r.artist)+
    '<video class="player" controls playsinline preload="none" src="/video/'+k+'">Your browser does not support playback. Download the original.</video><p class="'+(r.recovery_method?'verified':'pending')+'">'+esc(stamp(r))+'</p><div class="actions"><a class="button primary" href="/download/'+k+'">Download original</a></div>'+
    '<section class="organize"><h2>Organize video</h2><p class="help">'+(r.source_day?'Original captured date: '+esc(date(r.source_day)):'Capture date is missing. You can enter the date from Photos.')+'</p><form class="edit" action="/organize/video/'+k+'" method="post"><label class="wide">Video name<input name="display_name" maxlength="120" value="'+esc(r.display_name||'')+'" placeholder="'+esc(r.filename)+'"><span class="help">Blank uses the original filename. Downloads always keep the original name.</span></label><label>Capture date override<input type="date" name="override_day" min="1970-01-01" max="9999-12-31" value="'+esc(r.override_day||'')+'"><span class="help">Blank uses the original date, if available.</span></label><label>Concert folder<select name="folder_id">'+options+'</select><span class="help"><a href="'+esc(link('concerts'))+'">Create or edit concert folders</a></span></label><button class="primary" type="submit">Save details</button></form></section>');
}
export function errorPage(message){return layout('Concert archive','<header><a class="button" href="/">← Archive</a></header><div class="empty"><h2>Could not save</h2><p>'+esc(message)+'</p></div>');}

const previewScript=`// Decode two visible frames at a time, then release the media resources.
const queue = [];
let active = 0;
function pump(){
 while(active < 2 && queue.length){
  const canvas=queue.shift();
  if(!canvas.isConnected)continue;
  active++;
  const video=document.createElement('video');
  let finished=false;
  function release(){
   if(finished)return;
   finished=true;
   clearTimeout(timer);
   video.onloadedmetadata=video.onseeked=video.onerror=null;
   video.removeAttribute('src');
   video.load();
   active--;
   pump();
  }
  const timer=setTimeout(release,18000);
  video.muted=true;
  video.playsInline=true;
  video.preload='metadata';
  video.onerror=release;
  video.onloadedmetadata=()=>{
   video.currentTime=Math.min(0.25,video.duration/3);
  };
  video.onseeked=()=>{
   try{
    const scale=Math.min(1,480/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=Math.round(video.videoWidth*scale);
    canvas.height=Math.round(video.videoHeight*scale);
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    canvas.classList.add('ready');
    // Persist only a small JPEG, never the original video.
    const save=quality=>canvas.toBlob(blob=>{
     if(!blob)return;
     if(blob.size>24576){if(quality>0.4)save(quality-0.18);return;}
     fetch(canvas.dataset.frame.replace('/video/','/thumbnail/'),{
      method:'POST',body:blob,mode:'same-origin',keepalive:true
     }).catch(()=>{});
    },'image/jpeg',quality);
    save(0.74);
   }finally{release();}
  };
  video.src=canvas.dataset.frame;
 }
}
const observer=new IntersectionObserver(entries=>{
 for(const item of entries)if(item.isIntersecting){
  observer.unobserve(item.target);
  queue.push(item.target);
 }
 pump();
}, {rootMargin:'160px 0px'});
document.querySelectorAll('canvas[data-frame]').forEach(c=>observer.observe(c));
`;

// Only owner-approved gallery labels. No media operations or credentials.
export const validDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&s>='1970-01-01'&&s<='9999-12-31'&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
export const validFolder=s=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(s);
export const cleanLabel=s=>typeof s==='string'&&s.length<=80&&!/[\x00-\x1f\x7f]/.test(s)?s.trim():null;
export const sameOriginForm=(req,host)=>req.headers.get('origin')==='https://'+host&&(!req.headers.get('sec-fetch-site')||req.headers.get('sec-fetch-site')==='same-origin')&&req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/x-www-form-urlencoded';
export async function readForm(req){
  if(!req.body)return null;
  const length=req.headers.get('content-length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>8192))return null;
  let size=0;const parts=[];const reader=req.body.getReader();
  for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();return null;}parts.push(value);}
  const bytes=new Uint8Array(size);let at=0;for(const p of parts){bytes.set(p,at);at+=p.byteLength;}
  try{const params=new URLSearchParams(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if([...params.keys()].length!==new Set(params.keys()).size)return null;return params;}catch{return null;}
}
export const folderList=db=>db.prepare("SELECT id,name,artist,auto_day FROM archive_concert_folders ORDER BY name COLLATE NOCASE,id LIMIT 250").all();
export const folderById=(db,id)=>db.prepare("SELECT id,name,artist,auto_day FROM archive_concert_folders WHERE id=?").bind(id).first();
export async function saveFolder(db,form,id=null){
  const name=cleanLabel(form.get('name')||''),artist=cleanLabel(form.get('artist')||''),day=form.get('auto_day')||'';
  if(name===null||artist===null||(!name&&!day&&!artist)||(day&&!validDay(day))||(id&&!validFolder(id)))return {error:'Enter an artist or a valid concert date.',status:400};
  const prior=id?await folderById(db,id):null;
  if(id&&!prior)return {error:'Concert folder not found.',status:404};
  if(day){
    const existing=await db.prepare('SELECT id FROM archive_concert_folders WHERE auto_day=?').bind(day).first();
    if(existing&&existing.id!==id)return {error:'That date already has an automatic concert folder. You can still create a manual folder.',status:409};
  }
  // Keep distinct legacy titles when editing only the artist or date.
  const custom=prior&&!form.has('name')&&prior.artist&&prior.name!==prior.artist&&prior.name!=='Concert · '+prior.auto_day;
  const title=custom?prior.name:name||artist||'Concert · '+day;
  if(id){
    await db.prepare('UPDATE archive_concert_folders SET name=?,artist=?,auto_day=? WHERE id=?').bind(title,artist,day||null,id).run();
  }else{
    id=crypto.randomUUID();
    const saved=await db.prepare('INSERT INTO archive_concert_folders(id,name,artist,auto_day) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM archive_concert_folders)<250 RETURNING id').bind(id,title,artist,day||null).first();
    if(!saved)return {error:'Concert folder limit reached.',status:409};
  }
  return {id};
}
export async function saveVideoInfo(db,key,form){
  const day=form.get('override_day')||'',folder=form.get('folder_id')||'',label=form.get('display_name');
  if(label!==null&&(label.length>120||/[\x00-\x1f\x7f]/.test(label)))return {error:'Enter a valid video name (up to 120 characters).',status:400};
  if((day&&!validDay(day))||(folder&&!validFolder(folder)))return {error:'Enter a valid date or folder.',status:400};
  if(!await db.prepare("SELECT sha256 FROM archive_gallery_index WHERE sha256=?").bind(key).first())return {error:'Video not found.',status:404};
  if(folder&&!await folderById(db,folder))return {error:'Concert folder not found.',status:404};
  if(label===null){
    await db.prepare('INSERT INTO archive_gallery_info(sha256,override_day,folder_id) VALUES(?,?,?) ON CONFLICT(sha256) DO UPDATE SET override_day=excluded.override_day,folder_id=excluded.folder_id').bind(key,day||null,folder||null).run();
  }else{
    await db.prepare('INSERT INTO archive_gallery_info(sha256,override_day,folder_id,display_name) VALUES(?,?,?,?) ON CONFLICT(sha256) DO UPDATE SET override_day=excluded.override_day,folder_id=excluded.folder_id,display_name=excluded.display_name').bind(key,day||null,folder||null,label.trim()||null).run();
  }
  return {id:key};
}

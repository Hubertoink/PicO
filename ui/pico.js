'use strict';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
$$('[data-i]').forEach(b=>{b.insertAdjacentHTML('afterbegin',ic(b.dataset.i));if(b.title)b.setAttribute('aria-label',b.title)});
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const num=n=>String(n).padStart(2,'0');
const ui={
  faces:['Gesichter'],
  overlays:['Overlays'],
  ...creativeTools,
  light:['Licht',['ev','Belichtung',-200,200],['contrast','Kontrast'],['lights','Lichter'],['darks','Schatten'],['whites','Weiß'],['blacks','Schwarz']],
  color:['Farbe',['heat','Temperatur'],['tint','Tönung'],['vibrance','Dynamik'],['sat','Sättigung']],
  fx:['Effekte',['glow','Leuchten',0],['grain','Körnung',0],['fade','Verblassen',0],['vignette','Vignette',0]],
  mixer:['Farbmischer'],local:['Lokale Maske'],
  detail:['Details',['sharp','Schärfe',0,150],['radius','Radius',5,50],['threshold','Schwelle',0,30],['clarity','Klarheit']],
  crop:['Zuschneiden'], analysis:['Bildanalyse']
};
const invoke=window.__TAURI__.core.invoke;
let session={active:null,projects:[],custom:[],mode:'grid'},project,p,group='light',compare=false,magnify=1,offset={x:0,y:0};
let thumbs=new Map(),edits=new Map(),sequence=0,paintRequest,timer,drag,mark,stats,busy=false;
let server=null,waitSave=Promise.resolve(),revision=0,saveError=null,ready=false;
const mode=()=>session.mode;
const filtered=()=>project.photos.filter(f=>!project.filter||f.flag===project.filter);
const selected=()=>project.photos.filter(f=>f.flag===1);
const historyOf=f=>{if(!edits.has(f.id))edits.set(f.id,{past:[],future:[]});return edits.get(f.id)};
function toast(s){clearTimeout(timer);$('#toast').textContent=s;$('#toast').hidden=false;timer=setTimeout(()=>$('#toast').hidden=true,4100)}
const dlg=$('dialog');
function dialog(title,content,close=true){
  hideFloating();dlg.scrollTop=0;
  $('.modal').innerHTML='<div class="dialogtitle"><h2 id="modalTitle">'+esc(title)+'</h2>'+(close?'<button data-act="close" aria-label="Schließen">'+ic('cross',20)+'</button>':'')+'</div>'+content;
  if(!dlg.open)dlg.showModal();
}
function problem(error){busy=false;dialog('Hinweis','<p>'+esc(error)+'</p><button class="outline" data-act="close">Schließen</button>')}
function save(){
  if(!ready)return waitSave;
  const rev=++revision,el=$('#save');
  el.textContent='Wird gesichert …';
  // Serialize writes and fold bursts of keyboard navigation into the latest state.
  waitSave=waitSave.then(async()=>{
    if(rev!==revision)return;
    const value=JSON.stringify({...session,group,custom:session.custom.map(t=>t.name)});
    await invoke('save_session',{value});
    saveError=null;
    if(rev===revision)el.innerHTML=ic('check',15)+'Lokal gesichert';
  }).catch(err=>{saveError=String(err);el.textContent='Nicht gesichert';toast('Speichern fehlgeschlagen · '+saveError)});
  return waitSave;
}
function activate(id){
  hideFloating();
  ++sequence;thumbs.clear();edits.clear();currentImage=null;
  project=session.projects.find(x=>x.id===id);
  session.active=project?.id??null;
  document.body.classList.toggle('start',!project);
  if(!project)document.body.classList.remove('editing');
  p=project?.photos[project.index];$('#search').value='';
  if(project){show()}else{$('#grid').replaceChildren();$('#strip').replaceChildren()}
  return save();
}
let currentImage;
async function getImage(f,size=1800,edit=null){
  const payload=await invoke('preview',{id:f.id,size,edit:edit?engineEdit(f,edit):null});
  const url=URL.createObjectURL(new Blob([payload],{type:'image/jpeg'}));
  const img=new Image();
  try{img.src=url;await img.decode();return img}finally{URL.revokeObjectURL(url)}
}
const thumbQueue=[],loading=new Map();
let jobs=0;
const observer=new IntersectionObserver(entries=>{
  for(const entry of entries){
    const im=entry.target;
    if(!entry.isIntersecting)continue;
    observer.unobserve(im);
    thumbQueue.push(im);
  }
  pump();
},{rootMargin:'180px'});
function pump(){
  while(jobs<3&&thumbQueue.length){
    const im=thumbQueue.shift();
    if(!im.isConnected||!im.getClientRects().length)continue;
    const f=im.photo;
    if(thumbs.has(f.id)){im.src=thumbs.get(f.id);continue}
    jobs++;
    updateThumb(f).finally(()=>{jobs--;pump()});
  }
}
function updateThumb(f){
  const key=f.id,edit=JSON.stringify(f.e);
  if(loading.get(key)?.edit===edit)return loading.get(key).task;
  thumbs.delete(key);
  const task=getImage(f,420,f.e).then(img=>{
    if(loading.get(key)?.task!==task)return;
    const c=surface(img.width,img.height);c.getContext('2d').drawImage(img,0,0);
    const thumb=c.toDataURL('image/jpeg',.9);
    thumbs.set(key,thumb);
    if(thumbs.size>450)thumbs.delete(thumbs.keys().next().value);
    $$('img[data-id="'+key+'"]').forEach(im=>im.src=thumb);
  }).catch(()=>{$$('img[data-id="'+key+'"]').forEach(im=>im.alt='Vorschau fehlt')})
    .finally(()=>{if(loading.get(key)?.task===task)loading.delete(key)});
  loading.set(key,{task,edit});
  return task;
}
function bindThumb(im,f){
  im.dataset.id=f.id;im.photo=f;im.alt=f.name;
  if(thumbs.has(f.id))im.src=thumbs.get(f.id);else observer.observe(im);
}
function show(){
  gradeJob=null;
  hideFloating();
  mutedTool='';eyePress=null;fullPreview=null;lastTemplate=null;browsePhoto=null;
  const job=++sequence;stroke=null;lookJob++;collection='';
  observer.disconnect();thumbQueue.length=0;
  currentImage=null;$('#picture').style.visibility='hidden';$('#ambience').classList.remove('loaded');
  $('#stage').classList.remove('unavailable');
  compare=false;magnify=1;offset={x:0,y:0};drag=null;mark=null;
  project.photos.forEach((f,i)=>{f.idx=i});
  const files=filtered();
  if(!files.includes(p)&&files.length)p=files[0];
  if(p)project.index=project.photos.indexOf(p);
  const empty=!files.length,grid=mode()==='grid';
  updateNav();
  $('#layout').classList.toggle('wide',grid||empty);
  $('#canvasArea').hidden=grid||empty;$('#overview').hidden=!grid||empty;$('#empty').hidden=!empty;
  $('#empty').innerHTML='<h2>'+(project.filter===1?'Noch keine Auswahl':'Keine aussortierten Fotos')+'</h2><button class="outline" data-filter="0">Alle Fotos ansehen</button>';
  sidebar(empty);
  document.body.classList.toggle('editing',!grid&&!empty);
  if(grid||empty)$('[data-mode=looks]').classList.remove('hasEdit');
  if(empty)return;
  if(grid){$('#strip').replaceChildren();renderGrid();return}
  $('#grid').replaceChildren();
  showName();
  showShot(p);
  $('#count').innerHTML='<b>'+num(files.indexOf(p)+1)+'</b> / '+num(files.length);
  drawFlags();
  $('#strip').replaceChildren(...files.map(f=>tile(f,false)));
  $('#strip .active')?.scrollIntoView({block:'nearest',inline:'center'});
  $('#strip').classList.toggle('scroll',files.length>8);
  panel();const target=p;
  getImage(p).then(img=>{
    if(job!==sequence||p!==target||mode()==='grid')return;
    currentImage=img;paint();drawLooks();
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      $('#picture').animate([{opacity:.55,transform:'translateY(3px)'},{opacity:1,transform:'none'}],{duration:225,easing:'cubic-bezier(.22,.61,.36,1)'});
  }).catch(err=>{if(job===sequence){$('#stage').classList.add('unavailable');toast(String(err))}});
}
function sidebar(empty){
  $('#folder').innerHTML=ic('folder',18)+'<span>'+esc(project.name)+'</span>'+ic('down',15);
  drawDiscard();
  $('#filters').innerHTML=['Alle Fotos','Ausgewählt','Aussortiert'].map((s,i)=>
    '<button data-filter="'+i+'" class="'+(project.filter===i?'active':'')+'">'+ic(['photos','pick','reject'][i])+s+'<small>'+project.photos.filter(f=>!i||f.flag===i).length+'</small></button>').join('');
  const list=mode()==='grid';
  $('#tagtitle').hidden=empty;$('#tags').hidden=empty;$('#details').hidden=list||empty;
  if(empty)return;
  $('#tagtitle').firstChild.textContent=list?'Tags im Ordner':'Tags am Foto';
  $('#tagtitle button').hidden=list;
  $('#rail [data-act=tag]').classList.toggle('hasTags',!list&&p.tags.length>0);
  const tags=list?[...new Set(project.photos.flatMap(f=>f.tags))]:p.tags;
  $('#tags').innerHTML=tags.map((s,i)=>'<button data-tag="'+i+'" style="--pill:'+tagColor(s)+'" title="'+(list?'Nach Tag filtern':'Tag entfernen')+'">'+esc(s)+(list?'':ic('cross',12))+'</button>').join('')|| (list?'Keine Tags':'<button data-act="inlineTag">+ Tag hinzufügen</button>');
  $('#details').innerHTML='<div class="title">Bildinfo</div><div>'+esc(p.name)+'</div><div>'+p.w+' × '+p.h+' px</div><div>'+esc(p.date)+'</div><div>'+esc(p.camera||'')+'</div>';
}
function drawFlags(){
  drawShotKeys();
  const pick=$('#rail [data-act=pick]');
  pick.innerHTML=ic('heart',21);
  pick.title=p.flag===1?'Auswahl aufheben (A)':'Zur Auswahl hinzufügen (A)';
  pick.setAttribute('aria-label',pick.title);
  pick.setAttribute('aria-pressed',String(p.flag===1));
  $('#rail [data-act=more]').classList.toggle('out',p.flag===2);
  $('[data-act="undo"]').disabled=!historyOf(p).past.length;
  $('[data-act="redo"]').disabled=!historyOf(p).future.length;
}
function tile(f,big){
  const el=document.createElement(big?'div':'button');
  el.className='tile'+(!big&&f===p?' active':'')+(f.flag===2?' out':'');
  const idx=f.idx;
  if(big)el.innerHTML='<button data-go="'+idx+'" title="Foto bearbeiten"><span class="filename">'+esc(f.name)+'</span></button>';
  else{el.dataset.go=idx;el.title=f.name}
  const img=document.createElement('img');img.draggable=false;img.alt=f.name;
  bindThumb(img,f);
  (big?el.firstChild:el).prepend(img);
  if(big||f.flag)el.insertAdjacentHTML('beforeend',big?
    '<button class="badge '+(f.flag===1?'picked':'')+'" data-flag="1" data-idx="'+idx+'" title="Auswählen">'+ic('check',14)+'</button><button class="badge reject '+(f.flag===2?'rejected':'')+'" data-flag="2" data-idx="'+idx+'" title="Aussortieren">'+ic('cross',14)+'</button>':
    '<span class="badge '+(f.flag===1?'picked':'rejected')+'">'+ic(f.flag===1?'check':'cross',11)+'</span>');
  if(f.missing)el.insertAdjacentHTML('beforeend','<span class="missing">Quelle fehlt</span>');
  if(f.variant)el.insertAdjacentHTML('beforeend','<span class="variantLabel">KI</span>');
  if(changed(f.e))el.insertAdjacentHTML('beforeend','<span class="modified">'+ic('sliders',12)+'</span>');
  return el;
}
function renderGrid(){
  const term=$('#search').value.trim().toLocaleLowerCase();
  const files=filtered().filter(f=>[f.name,...f.tags].join(' ').toLocaleLowerCase().includes(term));
  $('#overview h1').textContent=project.name+' ('+files.length+')';
  $('#grid').replaceChildren(...files.map(f=>tile(f,true)));
  if(!files.length)$('#grid').textContent='Keine Treffer';
}
function choose(f){
  if(!f)return;
  p=f;if(mode()==='grid')session.mode='edit';
  show();save();
}
function step(n){
  const items=filtered(),idx=items.indexOf(p);if(idx<0)return;
  choose(items[(idx+n+items.length)%items.length]);
}
function flag(f,v){
  const old=filtered(),idx=old.indexOf(f);
  f.flag=f.flag===v?0:v;
  if(project.filter&&f.flag!==project.filter&&p===f)p=old[idx+1]||old[idx-1]||f;
  if(mode()!=='grid'&&!project.filter){
    sidebar(false);drawFlags();
    $('#strip .active')?.replaceWith(tile(p,false));
  }else show();
  save();
}
function display(k,val){
  if(k==='overlay_angle')return val.toLocaleString('de-DE',{maximumFractionDigits:1})+'°';
  if(k.startsWith('face_'))return val+' %';
  if(k.startsWith('overlay_'))return k==='overlay_fade'&&!val?'Aus':val.toLocaleString('de-DE',{maximumFractionDigits:1})+' %';
  if(k==='age_style')return ageStyles[val];
  if(k==='grad_angle')return val+'°';
  if(creativeKeys.includes(k)&&!gradKeys.includes(k))return val+' %';
  if(k==='local')return Math.abs(val)+' %';
  if(k==='radius')return (val/10).toLocaleString('de-DE',{minimumFractionDigits:1});
  if(/^h\d$/.test(k))return val+'°';
  if(k==='angle')return (val/10).toLocaleString('de-DE',{minimumFractionDigits:1})+'°';
  return k==='ev'?(val/100).toLocaleString('de-DE',{minimumFractionDigits:2}):val+(['amount','zoom'].includes(k)?' %':'');
}
function slider([k,s,min=-100,max=100]){
  return '<div class="slider"><label for="control-'+k+'">'+s+'</label><div class="value"><button data-reset-key="'+k+'" title="'+s+' zurücksetzen" aria-label="'+s+' zurücksetzen">'+ic('reset',13)+'</button><output for="control-'+k+'" id="v'+k+'">'+display(k,p.e[k])+'</output></div><input id="control-'+k+'" type="range" min="'+min+'" max="'+max+'" value="'+(k==='local'?Math.abs(p.e[k]):p.e[k])+'" data-k="'+k+'" title="Doppelklick zum Zurücksetzen"></div>';
}
function contents(key){
  if(key==='faces')return faceForm();
  if(key==='overlays')return overlayForm();
  if(Object.hasOwn(creativeTools,key))return creativeForm(key);
  if(key==='mixer')return mixer();
  if(key==='local')return localTools();
  if(key==='crop')return '<div class="ratios">'+ratios.map((r,i)=>'<button data-ratio="'+i+'" aria-pressed="'+(i===p.e.ratio)+'">'+r+'</button>').join('')+'</div><button data-act="rotate" class="outline">'+ic('rotate')+'90° drehen</button>'+slider(['angle','Begradigen',-150,150])+slider(['zoom','Vergrößerung',100,300])+'<p>Ziehe das Foto, um den Ausschnitt zu verschieben.</p>';
  if(key==='analysis')return '<div id="metrics"></div><p>Gemessen an der Vorschau. Die Randwerte zeigen fast schwarze und fast weiße Bildbereiche.</p>';
  const sliders=ui[key].slice(1).map(slider).join('');
  return key==='fx'?sliders+'<button class="outline" data-act="retouch" title="Bildinhalte mit Sunburst verändern">'+ic('magic')+'KI-Retusche …</button>':sliders;
}
function panel(){
  const right=$('#right');
  const layerScroll=$('#textures')?.scrollTop||0,placement=$('#placement')?.open;
  const previousPack=$('#looks')?.dataset.collection,scroll=$('#looks')?.scrollTop||0;
  const fineScroll=$('#fineControls')?.scrollTop||0;
  right.classList.toggle('looksPanel',mode()==='looks');
  right.classList.toggle('gradePanel',mode()==='ai');
  if(mode()==='ai'){
    gradePanel();initFaceTools();drawFlags();indicateChanges();positionLayerBox();return;
  }
  gradeJob=null;
  const html=mode()==='looks'?'<div class="ptitle">Looks<button id="favoriteLooks" aria-pressed="'+favoritesOnly+'" aria-label="Favoriten anzeigen" title="Favoriten anzeigen">'+ic('heart',18)+'</button><button data-act="reset" title="Alle Bildbearbeitungen zurücksetzen">'+ic('reset',16)+'</button></div>'+lookPanel():toolsPanel();
  right.innerHTML=html;initFaceTools();metrics();drawFlags();indicateChanges();
  positionLayerBox();
  for(const k of ['overlay_scale','overlay_x','overlay_y','overlay_angle']){
    const control=$('#control-'+k);
    if(control){control.step='0.1';control.value=p.e[k]}
  }
  if($('#textures'))$('#textures').scrollTop=layerScroll;
  if($('#fineControls'))$('#fineControls').scrollTop=fineScroll;
  if($('#placement')&&placement)$('#placement').open=true;
  const gallery=$('#looks');
  if(gallery){
    gallery.dataset.collection=collection;
    if(previousPack===collection)gallery.scrollTop=scroll;
    const active=gallery.querySelector('[data-look][aria-pressed=true],[data-template][aria-pressed=true]');
    if(active){
      const gap=active.getBoundingClientRect().top-gallery.getBoundingClientRect().top;
      if(gap<0||gap+active.offsetHeight>gallery.clientHeight)gallery.scrollTop+=gap-6;
    }
  }
}
let band=1,collection='',fine=false;
let paintMode='add',brushSize=8,displayMask=true,stroke=null,maskDraft=null;
function mixer(){
  const hue=[0,30,60,120,180,235,275,320][band];
  const swatches=bands.map((name,i)=>'<button data-band="'+i+'" title="'+name+'" aria-label="'+name+'" aria-pressed="'+(i===band)+'" style="--swatch:'+tones[i]+'"></button>').join('');
  return '<div class="bands">'+swatches+'</div><div class="band-name">'+bands[band]+'<button data-act="bandreset">Zurücksetzen</button></div>'+
    '<div class="hsl" style="--hue:'+hue+'">'+slider(['h'+band,'Farbton',-45,45])+slider(['s'+band,'Sättigung'])+slider(['l'+band,'Helligkeit'])+'</div>';
}
function localTools(){
  const has=p.e.mask.length>0;
  const tool=(name,text)=>'<button data-tool="'+name+'" aria-pressed="'+(paintMode===name)+'">'+text+'</button>';
  return '<div class="segments">'+tool('add','Pinsel')+tool('erase','Radierer')+tool('pan','Hand')+'</div>'+
    '<label class="slider"><span>Pinselgröße</span><output id="diameter">'+brushSize+' %</output><input id="brush" type="range" min="1" max="40" value="'+brushSize+'"></label>'+
    '<button data-act="suggest" class="outline">'+ic('magic')+'Mit OpenAI auswählen</button>'+
    '<div class="maskopts"><button data-act="overlay" aria-pressed="'+displayMask+'">Maske zeigen</button><button data-act="invert" aria-pressed="'+p.e.invert+'">Umkehren</button></div>'+
    '<div class="segments"><button data-act="blur" aria-pressed="'+(p.e.local<0)+'">Weichzeichnen</button><button data-act="focus" aria-pressed="'+(p.e.local>0)+'">Schärfen</button></div>'+
    slider(['local','Stärke',1,100])+slider(['feather','Weiche Kante',0])+
    (has?'<button class="outline" data-act="clearMask">Maske entfernen</button>':'<p>Male über das Motiv. Mit „Umkehren“ bearbeitest du nur den Hintergrund.</p>')+
    (p.e.local>0?'<p>Radius und Schwelle unter „Details“ gelten auch für die lokale Schärfung.</p>':'');
}
function lookInfo(){
  return [...looks.map((name,id)=>({name,id,collection:'PicO'})),...session.custom];
}
let favoritesOnly=false;
function lookCard({name,id,size}){
  const favorite=session.favorites.includes(id);
  const title=esc(name)+(size?' · '+size+'³':'');
  return '<div class="lookCard"><button data-look="'+id+'" title="'+title+'" aria-pressed="'+(p.e.look===id)+'"><span></span><small>'+esc(name)+'</small></button>'+
    (id?'<button data-favorite="'+id+'" aria-label="'+esc(name)+' als Favorit" title="'+(favorite?'Aus Favoriten entfernen':'Als Favorit markieren')+'" aria-pressed="'+favorite+'">'+ic('heart',16)+'</button>':'')+'</div>';
}
function lookPanel(){
  const all=lookInfo(),selected=all.find(l=>l.id===p.e.look);
  const groups=[...new Set(all.map(l=>l.collection))];
  const packs=[...new Set(templates.map(t=>t.collection))];
  const pack=favoritesOnly?null:packs.find((_,i)=>collection==='@template:'+i);
  if(!favoritesOnly&&pack==null&&!groups.includes(collection))collection=selected?.collection||'PicO';
  const options='<optgroup label="Farbfilter">'+groups.map(s=>'<option '+(s===collection?'selected':'')+' value="'+esc(s)+'">'+esc(s)+' ('+all.filter(l=>l.collection===s).length+')</option>').join('')+'</optgroup>'+
    (packs.length?'<optgroup label="Vorlagen mit Reglern">'+packs.map((s,i)=>'<option '+(pack===s?'selected':'')+' value="@template:'+i+'">Vorlagen · '+esc(s)+' ('+templates.filter(t=>t.collection===s).length+')</option>').join('')+'</optgroup>':'');
  const gallery=pack!=null?templates.map((t,i)=>t.collection!==pack?'':'<button data-template="'+i+'" title="'+esc(t.name)+(t.edit.look?' · mit LUT':'')+'" aria-pressed="'+(lastTemplate?.index===i)+'"><span></span><small>'+esc(t.name)+'</small></button>').join(''):all.filter(l=>favoritesOnly?session.favorites.includes(l.id):l.collection===collection).map(lookCard).join('');
  const detail=fine?slider(['lut_sat','LUT-Sättigung'])+slider(['lut_contrast','LUT-Kontrast'])+slider(['protect_dark','Schatten schützen',0])+slider(['protect_light','Lichter schützen',0]):'';
  return '<div id="personal"><button data-act="presets" aria-haspopup="true"><span id="presetCount">Eigene Looks ('+session.presets.length+')</span>'+ic('down',14)+'</button><button data-act="remember" title="Aktuellen Look speichern" aria-label="Look speichern">'+ic('save',18)+'</button></div>'+
    (favoritesOnly?'<p class="templateNote">Favoriten ('+session.favorites.length+')</p>':'<div class="collection"><select id="packs" aria-label="Farbfilter und Vorlagen">'+options+'</select><button data-act="cube" title="LUTs, Vorlagen und Overlays importieren">'+ic('plus')+'</button></div>')+
    (pack!=null?'<p class="templateNote">Vorlagen ändern Regler und teils den Farbfilter. Strg+Z macht den Schritt rückgängig.</p>':'')+
    '<div id="looks">'+(gallery||'<p class="emptyStars">Markiere einen Farbfilter mit dem Herz. Klicke oben auf das Herz, um alle Filter zu sehen.</p>')+'</div>'+
    (pack!=null&&!p.e.look?'':'<div class="amount"><div class="activeLook"><span>'+esc(selected?.name||'Original')+'</span>'+toolEye('look')+'<button data-act="noLook" title="Look zurücksetzen">'+ic('reset',14)+'</button></div>'+
    slider(['amount',pack!=null?'Filterstärke':'Stärke',0])+'<div class="heading"><button class="fine" data-act="fine" aria-expanded="'+fine+'" aria-controls="fineControls">Feinabstimmung <i class="dot" aria-hidden="true"></i>'+ic('down',15)+'</button><button class="revert" data-reset-group="fine" title="Feinabstimmung zurücksetzen" aria-label="Feinabstimmung zurücksetzen">'+ic('reset',15)+'</button>'+toolEye('fine')+'</div></div>'+
    '<div id="fineControls" role="region" aria-label="Feinabstimmung" tabindex="0"'+(fine?'':' hidden')+'>'+detail+'</div>')+
    '<button data-act="batch" class="outline">'+ic('stack')+'Look auf Auswahl</button>';
}
let lookJob=0;
async function drawLooks(){
  const job=++lookJob;
  if(!currentImage||mode()!=='looks')return;
  const target=p,buttons=$$('[data-look],[data-template]');
  async function next(){
    while(buttons.length&&job===lookJob&&target===p&&mode()==='looks'){
      const b=buttons.shift();
      const edit=b.dataset.template!=null?templateEdit(+b.dataset.template):{...target.e,amount:95,look:+b.dataset.look,mask:[]};
      try{
        const img=await getImage(target,420,edit);
        if(b.isConnected&&job===lookJob)b.firstElementChild.replaceChildren(img);
      }catch{b.firstElementChild.textContent='–'}
    }
  }
  await Promise.all([next(),next()]);
}
function readData(file){
  return new Promise((ok,no)=>{
    const r=new FileReader();r.onerror=()=>no(r.error);
    r.onload=()=>ok(r.result.split(',')[1]);r.readAsDataURL(file);
  });
}
function openMask(){
  return mode()==='edit'&&group==='local'&&!compare&&!mutedTool&&!!currentImage;
}
function overlay(){
  const canvas=$('#mask'),img=$('#photo');
  canvas.hidden=!openMask()||(!displayMask&&!stroke);
  $('#picture').classList.toggle('paint',!!openMask()&&paintMode!=='pan');
  $('#tip').hidden=true;
  if(canvas.hidden)return;
  const factor=Math.min(1,1100/Math.max(img.width,img.height));
  const w=canvas.width=Math.max(1,Math.round(img.width*factor)),h=canvas.height=Math.max(1,Math.round(img.height*factor));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle=ctx.strokeStyle='#ff3b34';ctx.lineJoin='round';ctx.lineCap='round';
  const active=p.e.mask.map(coordinates(p,p.e).project);
  if(stroke)active.push(stroke);
  for(const path of active){
    ctx.globalCompositeOperation=path.erase?'destination-out':'source-over';
    ctx.beginPath();
    for(const [x,y] of path.points)ctx.lineTo(x*w,y*h);
    if(!path.radius){ctx.closePath();ctx.fill()}
    else{
      const r=path.radius*Math.min(w,h);ctx.lineWidth=2*r;ctx.stroke();
      if(path.points.length===1){const [[x,y]]=path.points;ctx.beginPath();ctx.arc(x*w,y*h,r,0,Math.PI*2);ctx.fill()}
    }
  }
  if(active.length&&p.e.invert){ctx.globalCompositeOperation='xor';ctx.fillRect(0,0,w,h)}
}
function cursor(ev){
  const box=$('#picture').getBoundingClientRect();
  const x=limit((ev.clientX-box.x)/box.width),y=limit((ev.clientY-box.y)/box.height);
  const tip=$('#tip');tip.hidden=false;
  const d=brushSize*.01*Math.min(box.width,box.height);
  Object.assign(tip.style,{width:d+'px',height:d+'px',left:x*100+'%',top:y*100+'%'});
  return [x,y];
}
$('#picture').addEventListener('pointerdown',ev=>{
  if(!openMask()||paintMode==='pan'||ev.button!==0)return;
  ev.stopPropagation();ev.preventDefault();
  $('#picture').setPointerCapture(ev.pointerId);
  stroke={points:[cursor(ev)],radius:brushSize*.005,erase:paintMode==='erase'};
  overlay();
});
$('#picture').addEventListener('pointermove',ev=>{
  if(!openMask()||paintMode==='pan')return;
  const pt=cursor(ev);
  if(stroke){
    const last=stroke.points.at(-1);
    if(Math.hypot(pt[0]-last[0],pt[1]-last[1])>.001){stroke.points.push(pt);overlay();cursor(ev)}
  }
});
$('#picture').addEventListener('pointerleave',()=>$('#tip').hidden=true);
$('#picture').addEventListener('lostpointercapture',()=>{
  if(!stroke||!currentImage)return;
  const path=coordinates(p,p.e).store(stroke);stroke=null;
  if(path.erase&&!p.e.mask.length)return;
  adjust({mask:[...p.e.mask,path]});overlay();
});
let aiView=null;
async function aiDialog(){
  if(!openMask())return;
  const f=p,job=sequence;
  const [status,source]=await Promise.all([invoke('ai_status'),getImage(f,1800,{...f.e,mask:[]})]);
  if(job!==sequence||p!==f||!openMask())return;
  // Strip all metadata by encoding only the rendered crop into a fresh canvas.
  const a=Math.min(1,1024/Math.max(source.width,source.height));
  const view=surface(source.width*a,source.height*a);
  view.getContext('2d').drawImage(source,0,0,view.width,view.height);
  aiView=view.toDataURL('image/jpeg',.84);
  const credentials=status.available?
    '<div class="verified">'+ic('check')+(status.saved?'Schlüssel in Windows gespeichert':'OPENAI_API_KEY verfügbar')+(status.saved?'<button data-act="forgetAi">Entfernen</button>':'')+'</div>':
    '<form id="openai"><input id="apiToken" type="password" placeholder="OpenAI-API-Schlüssel" autocomplete="new-password" required><button class="outline">Lokal speichern</button></form><small>'+keyStorageNote()+'</small>';
  dialog('Bereich mit OpenAI auswählen',
    '<img class="aiPreview" alt="Genau diese Vorschau wird gesendet" src="'+aiView+'">'+
    '<label class="aiLabel">Welches Motiv soll markiert werden?<input id="target" maxlength="180" value="Das Hauptmotiv im Vordergrund"></label>'+
    '<div class="aiOptions"><button data-subject="Das Hauptmotiv im Vordergrund">Motiv</button><button data-subject="Das größte sichtbare Gesicht">Gesicht</button></div>'+
    credentials+'<p>Nur auf deinen Klick sendet PicO dieses JPEG ('+view.width+' × '+view.height+', ohne EXIF) und den Text an OpenAI. Die Anfrage an GPT-5.4 mini kann API-Kosten verursachen.</p>'+
    '<p>Die vorgeschlagene Kontur kann ungenau sein. Prüfe und korrigiere sie mit dem Pinsel. Sie ersetzt die aktuelle Maske erst nach deiner Bestätigung.</p>'+
    '<div class="actions"><button data-act="close">Abbrechen</button><button class="primary" data-act="sendAi" '+(!status.available?'disabled':'')+'>Vorschau senden</button></div>');
  if($('#openai'))$('#openai').onsubmit=async ev=>{
    ev.preventDefault();const key=$('#apiToken').value,target=$('#target').value;
    if(!key.trim())return;$('#apiToken').value='';
    try{await invoke('ai_key',{key});await aiDialog();$('#target').value=target}catch(err){problem(err)}
  };
}
async function sendAi(){
  const subject=$('#target').value.trim(),image=aiView;
  if(!subject){$('#target').focus();return}
  busy=true;
  dialog('Kontur wird ermittelt','<p>OpenAI analysiert die freigegebene Vorschau.</p><progress></progress>',false);
  try{
    const points=await invoke('ai_selection',{image,subject});
    maskDraft=coordinates(p,p.e).store({points,radius:0,erase:false});
    const img=new Image();img.src=image;await img.decode();
    const c=surface(img.width,img.height),ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    ctx.beginPath();for(const [x,y] of points)ctx.lineTo(x*img.width,y*img.height);
    ctx.closePath();ctx.fillStyle='#ff713b66';ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=3;ctx.stroke();
    dialog('Kontur prüfen','<img class="aiPreview check" src="'+c.toDataURL()+'" alt="Vorgeschlagene Kontur"><p>Orange markiert das erkannte Motiv. Nach dem Übernehmen kannst du die Auswahl korrigieren und die Stärke anpassen.</p>'+
      '<button class="outline" data-use="background">Hintergrund weichzeichnen</button><button class="outline" data-use="blur">Markierten Bereich weichzeichnen</button><button class="outline" data-use="focus">Markierten Bereich schärfen</button><button class="outline" data-act="close">Verwerfen</button>');
  }finally{busy=false;aiView=null}
}
function metrics(){
  if(!stats||!$('#hist'))return;
  histogram($('#hist'),stats.bins);
  if($('#metrics'))$('#metrics').innerHTML=[['Mittlere Helligkeit',stats.mean],['Sehr dunkel',stats.dark],['Sehr hell',stats.light]].map(([k,v])=>'<p>'+k+'<b>'+v+'</b></p>').join('');
}
function fit(){
  const c=$('#photo'),box=$('#stage'),margin=8;
  if(!box.clientWidth)return;
  const scale=Math.min((box.clientWidth-margin*2)/c.width,(box.clientHeight-10)/c.height);
  const w=Math.round(c.width*scale*magnify),h=Math.round(c.height*scale*magnify);
  const dx=Math.max(0,(w-box.clientWidth)/2),dy=Math.max(0,(h-box.clientHeight)/2);
  const x=limit(offset.x,-dx,dx),y=limit(offset.y,-dy,dy);
  if(mutedTool!=='crop')offset={x,y};
  // Centre a portrait in the window. Wide photos use all space between the floating controls.
  const centre=innerWidth/2-box.getBoundingClientRect().left-box.clientWidth/2;
  const shift=Math.max(0,Math.min(centre,(box.clientWidth-w)/2-margin));
  Object.assign($('#picture').style,{width:w+'px',height:h+'px',left:(x+shift)+'px',top:y+'px'});
  $('#zoomText').textContent=Math.round(100*scale*magnify)+' %';
  $('#stage').classList.toggle('move',magnify>1||group==='crop'&&mode()==='edit');
  positionLayerBox();
}
let painting=false,pending=false,fullPreview=null;
async function paint(){
  cancelAnimationFrame(paintRequest);
  if(!currentImage||$('#canvasArea').hidden)return;
  if(compare||mutedTool)$('#layerBox').hidden=true;
  if(drag?.layer&&drag.moved&&drawPlacement())return;
  if(painting){pending=true;return}
  const job=sequence,f=p,original=compare,img=currentImage,omit=mutedTool;
  const review=gradeJob?.after?gradeJob:null;
  const facePreview=drag?.preview;
  const stillCurrent=()=>facePreview===drag?.preview&&review===(gradeJob?.after?gradeJob:null)&&job===sequence&&p===f&&compare===original&&omit===mutedTool&&!$('#canvasArea').hidden;
  painting=true;pending=false;
  try{
    const edit=omit?{...f.e,...categoryDefaults(omit)}:facePreview??f.e;
    // Keep one full frame so releasing the eye restores it without rendering twice.
    const key=original||omit?null:JSON.stringify(edit);
    let out=img;
    if(review)out=original?review.before:review.after;
    else if(!original&&changed(edit)){
      out=key&&fullPreview?.key===key?fullPreview.image:await getImage(f,1800,edit);
    }
    if(!stillCurrent()||drag?.layer&&drag.moved&&drawPlacement())return;
    if(key&&!review)fullPreview={key,image:out};
    const c=$('#photo');c.width=out.width;c.height=out.height;c.getContext('2d').drawImage(out,0,0);
    if(review&&!original&&review.split){
      const ctx=c.getContext('2d'),x=c.width*review.split/100;
      ctx.save();ctx.beginPath();ctx.rect(0,0,x,c.height);ctx.clip();
      ctx.drawImage(review.before,0,0,c.width,c.height);ctx.restore();
      if(x<c.width){ctx.fillStyle='#fffc';ctx.fillRect(x-1,0,2,c.height)}
    }
    if($('#faceList'))drawFaceTiles();
    updateSurround(c);stats=measure(c);metrics();
    $('#stage').classList.remove('unavailable');
    $('#picture').style.visibility='visible';
    $('#before').textContent=omit?'Ohne '+toolName(omit):review?'Vorher':'Original';
    $('#before').hidden=!compare&&!omit;
    $('[data-act="compare"]').setAttribute('aria-pressed',compare);
    $('#guides').hidden=group!=='crop'||compare||!!omit||mode()!=='edit';
    fit();overlay();
  }catch(err){
    if(stillCurrent()){$('#picture').style.visibility='hidden';$('#stage').classList.add('unavailable');toast(String(err))}
  }finally{
    painting=false;
    if(pending){pending=false;requestPaint()}
  }
}
const requestPaint=()=>{cancelAnimationFrame(paintRequest);paintRequest=requestAnimationFrame(paint)};
// Register after both the DOM helpers and the session state are initialized.
new ResizeObserver(updateNav).observe($('header nav'));
new ResizeObserver(fit).observe($('#stage'));
function commit(prev){
  if(!prev||JSON.stringify(prev)===JSON.stringify(p.e))return;
  lastTemplate=null;
  const h=historyOf(p);h.past.push(prev);h.future.length=0;
  if(h.past.length>50)h.past.shift();
  indicateChanges();save();drawFlags();updateThumb(p);$('#strip .active')?.replaceWith(tile(p,false));
}
function adjust(e){
  const prev=p.e;p.e={...prev,...e};compare=false;
  if(e.look!=null)collection='';
  commit(prev);panel();paint();drawLooks();
}
function undo(redo){
  const {past,future}=historyOf(p),stack=redo?future:past;
  if(!stack.length)return;
  (redo?past:future).push(p.e);p.e=stack.pop();compare=false;collection='';browsePhoto=null;lastTemplate=null;
  save();panel();paint();drawLooks();updateThumb(p);$('#strip .active')?.replaceWith(tile(p,false));
}
$('#right').addEventListener('input',ev=>{
  if(ev.target.id==='brush'){brushSize=+ev.target.value;$('#diameter').textContent=brushSize+' %';return}
  if(ev.target.id==='gradColor'){
    compare=false;mark??={...p.e};activateCreative('grad_r');
    Object.assign(p.e,gradRGB(ev.target.value));indicateChanges();requestPaint();return;
  }
  const k=ev.target.dataset.k;if(!k)return;
  compare=false;mark??={...p.e};p.e[k]=+ev.target.value*(k==='local'&&p.e.local<0?-1:1);
  if(k.startsWith('overlay_'))positionLayerBox();
  activateCreative(k);$('#v'+k).textContent=display(k,p.e[k]);indicateChanges();requestPaint();
});
$('#right').addEventListener('change',ev=>{
  if(packSelection(ev.target))return;
  if(ev.target.id==='ageStyle'){adjust(enabledCreative('aging',{age_style:+ev.target.value}));return}
  if(ev.target.id==='packs'){collection=ev.target.value;panel();drawLooks();return}
  commit(mark);mark=null;
});
$('#right').addEventListener('dblclick',e=>{
  const k=e.target.dataset.k;if(k)adjust({[k]:defaults[k]});
});
$('#stage').onpointerdown=ev=>{
  if(!currentImage||compare||ev.button!==0||stroke||drag||busy||!ev.isPrimary)return;
  if(mode()==='edit'&&group==='faces'&&!mutedTool&&!ev.shiftKey&&startFace(ev))return;
  if(ev.target.closest('#layerBox')&&(ev.target.dataset.spin||!(ev.shiftKey&&magnify>1))){startPlacement(ev);return}
  const crop=group==='crop'&&mode()==='edit'&&magnify===1;
  if(!crop&&magnify===1)return;
  ev.currentTarget.setPointerCapture(ev.pointerId);
  drag={crop,x:ev.clientX,y:ev.clientY,e:{...p.e},offset:{...offset}};
};
$('#stage').onpointermove=ev=>{
  if(!drag){hoverFace(ev);return}
  if(drag.face){moveFace(ev);return}
  if(drag.layer){movePlacement(ev);return}
  const dx=ev.clientX-drag.x,dy=ev.clientY-drag.y;
  if(!drag.crop){offset={x:drag.offset.x+dx,y:drag.offset.y+dy};fit();return}
  const {w,h,cw,ch}=cropInfo(currentImage,p.e);
  if(w-cw>.001)p.e.x=limit(drag.e.x-dx*cw/$('#picture').clientWidth/(w-cw));
  if(h-ch>.001)p.e.y=limit(drag.e.y-dy*ch/$('#picture').clientHeight/(h-ch));
  requestPaint();
};
$('#stage').onpointercancel=ev=>{if(drag?.pointer===ev.pointerId)drag.face?endFace(true):finishPlacement(true)};
$('#stage').onlostpointercapture=ev=>{
  if(drag?.face){if(ev.pointerId===drag.pointer)endFace();return}
  if(drag?.layer){if(ev.pointerId===drag.pointer)finishPlacement();return}
  if(drag?.crop)commit(drag.e);drag=null;
};
window.addEventListener('blur',()=>finishPlacement(true));
async function openFolder(){
  busy=true;
  dialog('Fotoordner öffnen','<p>PicO liest Fotos und Unterordner ein. Die Originaldateien bleiben an ihrem Speicherort.</p><progress></progress>',false);
  try{
    const found=await invoke('open_folder');
    if(!found){dlg.close();return}
    await openWorkspace(found);
  }finally{busy=false}
}
async function openWorkspace(found){
    const old=session.projects.find(x=>x.id===found.id);
    const previous=new Map(old?.photos.map(f=>[f.id,f]));
    const activeId=old?.photos[old.index]?.id;
    const photos=found.photos.map(f=>({...(previous.get(f.id)??{e:neutral(),tags:[],flag:0}),...f}));
    const present=new Set(photos.map(f=>f.id));
    const missing=(old?.photos||[]).filter(f=>!present.has(f.id));
    // Keep old edit recipes even when a drive or part of a folder is missing.
    for(const f of photos)delete f.missing;
    for(const f of missing)f.missing=true;
    const next={id:found.id,name:found.name,path:found.path,photos:[...photos,...missing],filter:0,index:Math.max(0,photos.findIndex(f=>f.id===activeId))};
    session.projects=[next,...session.projects.filter(x=>x.id!==found.id)];
    session.mode='grid';dlg.close();await activate(next.id);
    const info=[photos.length+' Fotos',found.raw?found.raw+' RAW ausgelassen':'',found.skipped?found.skipped+' nicht lesbar':'',missing.length?missing.length+' ältere Quellen nicht erreichbar':''].filter(Boolean);
    toast(info.join(' · '));
}
function folders(){
  if(dlg.open){
    dlg.close();
    if(!$('#layout').classList.contains('wide'))library();
  }
  menu('#folder','folders',menuTitle('Arbeitstische')+session.projects.map((x,i)=>'<div class="row"><button data-project="'+i+'">'+ic('folder')+'<span>'+esc(x.name)+' · '+x.photos.length+'<small>'+esc(x.path)+'</small></span></button><button data-remove="'+i+'" title="Arbeitstisch entfernen">'+ic('cross')+'</button></div>').join('')+'<button class="outline" data-act="open">'+ic('folderPlus')+'Ordner öffnen</button><p>Öffne denselben Ordner erneut, um weitere Aufnahmen einzulesen. Bearbeitungen für unveränderte Fotos bleiben erhalten.</p>','left');
}
function help(){
  dialog('PicO · '+appInfo.version,'<p>Ein Klick im Raster öffnet das Foto. Die Bearbeitung bleibt auf diesem Rechner. Zum Aktualisieren eines Ordners einfach denselben Ordner erneut öffnen.</p>'+
    '<p>Über „Kamera abgleichen“ kopierst du neue Fotos auf den Rechner. Mit X sortierst du aus. Im Filter „Aussortiert“ kannst du lokale Kameraimporte in den Papierkorb legen. Die Kamera bleibt unverändert.</p>'+
    '<p>Das Plus unter „Looks“ oder „Kreativ → Overlays“ liest ZIP-Pakete, LUTs, Vorlagen und Bilddateien ein. Importierte Vorlagen übertragen die unterstützten Regler als Annäherung.</p>'+
    '<p>Halte das Auge neben einem geänderten Werkzeug gedrückt, um das Foto ohne diesen Bereich zu sehen. Ein kurzer Klick schaltet die Vorschau um. Erneut klicken oder Esc beendet den Vergleich.</p>'+
    '<p>Unter „Kreativ“ findest du Bildalterung, Aura und einen Farbverlauf. Mit dem Würfel verteilst du die Alterungsspuren neu. Die Pfeile zeigen, in welche Richtung der Verlauf ausblendet.</p>'+
    [['← →','Blättern'],['A','Auswahl umschalten'],['X','Aussortieren oder zurücklegen'],['T','Tag hinzufügen'],['Strg + Mausrad','Am Mauszeiger zoomen'],['Leertaste halten','Original ansehen'],['Strg + Z / Y','Bearbeitung zurück / vor'],['Esc','Zum Arbeitstisch']].map(([k,v])=>'<div class="row"><b>'+k+'</b>'+v+'</div>').join('')+
    '<p>Über den orangefarbenen Exportbutton wählst du Immich oder den lokalen Download. Klicke zum Umbenennen oben neben PicO auf den Dateinamen.</p><button class="outline" data-act="settings">Einstellungen</button>');
}
function thumbList(files){
  const box=$('.previews');
  for(const f of files){const im=document.createElement('img');im.title=f.name;box.append(im);bindThumb(im,f)}
}
let exportLocal=false;
let cancelled=false;
async function transfer(){
  const files=selected(),local=exportLocal,account=local?null:server.account;
  const attach=!local&&!!$('#sendTags')?.checked;
  busy=true;cancelled=false;freezeWorkspace(true);fly.inert=true;
  try{
    const dest=local?await invoke('export_folder'):server.base;
    if(!dest)return;
    $('#deliveryNotice').replaceChildren();
    const rows=[];
    fly.inert=false;
    menu('#share','delivery','<strong>'+(local?'Lokaler Export':'Import nach Immich')+'</strong><p id="progress"></p><progress max="'+files.length+'" value="0"></progress><button class="outline" data-act="stop">Nach diesem Foto anhalten</button>');
    for(const [i,f] of files.entries()){
      if(cancelled)break;
      $('#progress').textContent=(i+1)+' / '+files.length+' · '+f.name;
      try{
        const result=await invoke('deliver',{id:f.id,edit:engineEdit(f,f.e),tags:attach?f.tags:[],account,quality:prefs().quality,suffix:prefs().suffix});
        rows.push({f,result,failed:false});
      }catch(e){rows.push({f,result:String(e),failed:true})}
      $('progress').value=i+1;
    }
    hideMenu();
    showDeliveryToast(local,dest,rows,files.length-rows.length);
  }finally{busy=false;freezeWorkspace(false);fly.inert=false}
}
const lookKeys=['look','amount','heat','tint','vibrance','sat','fade','glow','vignette','grain',...mixKeys,...lutKeys,...creativeKeys,...overlayKeys];
function batch(){
  for(const f of selected()){
    if(f===p)continue;
    const h=historyOf(f);h.past.push(f.e);h.future.length=0;
    f.e={...f.e};
    for(const k of lookKeys)f.e[k]=p.e[k];
    thumbs.delete(f.id);
  }
  save();show();toast('Look übertragen');
}
// Compare luminance gradients and average colours of local previews.
// These are suggestions. No selection is changed by a similarity score.
function signature(img){
  const c=surface(9,8),ctx=c.getContext('2d');ctx.drawImage(img,0,0,9,8);
  const a=ctx.getImageData(0,0,9,8).data;
  const color=[0,0,0],bits=new Int8Array(64);let idx=0;
  for(let i=0;i<72;i++){
    for(let k=0;k<3;k++)color[k]+=a[i*4+k]/72;
    if(i%9!==8){
      const offset=i*4;
      const diff=(a[offset]-a[offset+4])*.3+(a[offset+1]-a[offset+5])*.6+(a[offset+2]-a[offset+6])*.1;
      bits[idx++]=Math.abs(diff)<3?0:Math.sign(diff);
    }
  }
  return {color,bits};
}
function similar(a,b){
  if(a.color.some((c,i)=>Math.abs(c-b.color[i])>26))return false;
  let d=0;
  for(let i=0;i<64;i++){d+=Math.abs(a.bits[i]-b.bits[i]);if(d>14)return false}
  return true;
}
async function scanSimilar(){
  const files=project.photos.filter(f=>!f.missing&&f.flag!==2);
  const groups=[];let skipped=0;busy=true;cancelled=false;
  try{
    dialog('Ähnliche Fotos suchen','<p id="progress"></p><progress max="'+files.length+'" value="0"></progress><button class="outline" data-act="stop">Anhalten</button>',false);
    for(const [i,f] of files.entries()){
      if(cancelled)break;
      $('#progress').textContent=(i+1)+' / '+files.length+' · '+f.name;
      try{
        const s=signature(await getImage(f,420));
        const match=groups.find(g=>similar(g.s,s));
        if(match)match.files.push(f);else groups.push({s,files:[f]});
      }catch{skipped++}
      $('progress').value=i+1;
    }
    const pairs=groups.filter(g=>g.files.length>1);
    dialog('Ähnliche Fotos','<p>'+(cancelled?'Suche angehalten. ':'')+(pairs.length?'Klicke zum Vergleichen auf ein Foto. Die Gruppen sind Vorschläge.':'Keine ähnlichen Aufnahmen gefunden.')+(skipped?' '+skipped+' nicht lesbar.':'')+'</p><div id="pairs"></div>');
    for(const g of pairs){
      const row=document.createElement('div');row.className='pair';$('#pairs').append(row);
      for(const f of g.files){
        const b=document.createElement('button');b.title=f.name;b.dataset.match=project.photos.indexOf(f);
        const im=new Image();b.append(im);row.append(b);bindThumb(im,f);
      }
    }
  }finally{busy=false}
}
$('#cube').onchange=async ev=>{
  const files=Array.from(ev.target.files);ev.target.value='';
  try{await importPacks(files)}catch(e){problem(e)}
};
const actions={
  toOverlays:()=>{dlg.close();goToOverlays()},
  toTemplates:()=>{dlg.close();favoritesOnly=false;switchMode('looks');collection='@template:0';panel();drawLooks();$('#packs')?.focus()},
  retouch:retouchDialog,generate:generateRetouch,acceptCopy:acceptRetouch,
  removeKey:async()=>{await invoke('ai_key',{key:''});await editKeyForm()},
  bandreset:()=>adjust({['h'+band]:0,['s'+band]:0,['l'+band]:0}),
  noLook:()=>resetCategory('look'),
  fine:()=>{fine=!fine;panel();drawLooks()},
  suggest:aiDialog,sendAi,forgetAi:async()=>{await invoke('ai_key',{key:''});await aiDialog()},
  overlay:()=>{displayMask=!displayMask;panel();overlay()},
  invert:()=>adjust({invert:!p.e.invert}),
  blur:()=>adjust({local:-Math.abs(p.e.local||45)}),focus:()=>adjust({local:Math.abs(p.e.local||45)}),
  clearMask:()=>{displayMask=true;adjust({mask:[],invert:false})},
  remember,presets,library,more:moreActions,background:backgroundMenu,share:exportMenu,destinations:exportMenu,
  dismiss:()=>hideMenu(true),
  closeDelivery:()=>closeDeliveryToast(),
  includeCurrent:()=>{flag(p,1);exportMenu()},
  camera:()=>cameraMenu('detect'),trashBatch:()=>confirmTrash(true),trashPhoto:()=>confirmTrash(false),
  shotInfo:shotMenu,shotPick:()=>flag(p,1),shotReject:()=>flag(p,2),
  include:()=>{for(const f of project.photos)if(!f.flag&&(f.variant||changed(f.e)))f.flag=1;show();save();exportMenu()},
  open:openFolder,folders,close:()=>dlg.close(),help,settings,rename:renameDialog,transfer,batch:applyMany,apply:batch,
  import:()=>overview(false),export:()=>overview(true),stop:()=>{cancelled=true},similar:scanSimilar,
  pick:()=>flag(p,1),reject:()=>flag(p,2),prev:()=>step(-1),next:()=>step(1),
  reset:()=>adjust(neutral()),undo:()=>undo(false),redo:()=>undo(true),
  tag:()=>addTag(true),inlineTag:()=>addTag(),cube:()=>$('#cube').click(),rotate:()=>adjust({turn:(p.e.turn+1)%4,x:.5,y:.5}),
  compare:()=>{compare=!compare;paint()},
  zoom:zoomMenu,
  fit:()=>{magnify=1;fit()}
};
document.addEventListener('click',async ev=>{
  const b=ev.target.closest('button');if(!b)return;
  const d=b.dataset;
  if(d.preview){
    // Pointer input is handled on press and release. Keyboard activation fires a click.
    if(!ev.detail)previewWithout(mutedTool===d.preview?'':d.preview);
    return;
  }
  if(flyAnchor===b&&!fly.hidden){hideMenu(true);return}
  if(d.act&&['reject','reset','apply','settings','open','similar','help'].includes(d.act))hideFloating();
  if(d.act){try{await actions[d.act]?.()}catch(err){problem(err)}return}
  if(!project)return;
  if(d.tab){changeTab(d.tab);return}
  if(d.texture!=null){useOverlay(+d.texture);return}
  if(d.placement==='turn'){adjust({overlay_rotate:(p.e.overlay_rotate+1)%4});return}
  if(d.placement==='flip'){adjust({overlay_flip:!p.e.overlay_flip});return}
  if(changeCreative(d))return;
  if(d.scale){magnify=+d.scale;offset={x:0,y:0};hideMenu(true);fit();return}
  if(d.suggestTag!=null){applyTag(d.suggestTag);return}
  if(d.resetGroup){resetCategory(d.resetGroup);return}
  if(d.resetKey){adjust({[d.resetKey]:defaults[d.resetKey]});return}
  if(d.subject){$('#target').value=d.subject;return}
  if(d.use&&maskDraft){
    dlg.close();displayMask=true;paintMode='add';
    adjust({mask:[maskDraft],invert:d.use==='background',local:d.use==='focus'?55:-45});maskDraft=null;return;
  }
  if(d.band!=null){band=+d.band;panel();return}
  if(d.tool){paintMode=d.tool;panel();overlay();return}
  if(d.preset!=null){
    const preset=session.presets[d.preset];hideMenu();
    adjust({...preset.edit,...(preset.deltas?gradeValues(p.e,preset.deltas,100):{})});return
  }
  if(d.drop!=null){presets(+d.drop);return}
  if(d.dropConfirm!=null){session.presets.splice(+d.dropConfirm,1);save();updatePresetCount();presets();return}
  if(d.match!=null){dlg.close();project.filter=0;choose(project.photos[d.match]);return}
  if(d.mode){hideFloating();switchMode(d.mode);return}
  if(d.filter!=null){dlg.close();project.filter=+d.filter;$('#search').value='';show();save()}
  if(d.go!=null)choose(project.photos[d.go]);
  if(d.flag)flag(project.photos[d.idx],+d.flag);
  if(d.project!=null){dlg.close();await activate(session.projects[d.project].id)}
  if(d.remove!=null){
    dialog('Arbeitstisch entfernen?','<p>Die lokalen Vorschauen, die Auswahl, lokale KI-Kopien und alle Bearbeitungen für „'+esc(session.projects[d.remove].name)+'“ werden aus PicO entfernt. Deine Originaldateien bleiben erhalten.</p><div class="actions"><button data-act="folders">Zurück</button><button class="primary" data-confirm="'+d.remove+'">Entfernen</button></div>');
  }
  if(d.confirm!=null){
    const removed=session.projects.splice(+d.confirm,1)[0];dlg.close();
    if(removed===project)await activate(session.projects[0]?.id);else await save();
    if(!saveError)await invoke('forget_folder',{folder:removed.id});
    return;
  }
  if(d.group){
    session.toolTab=activeTab();group=d.group===group?'':d.group;compare=false;panel();paint();save();
    const section=$('#right .section[aria-expanded=true]')?.parentElement;
    if(section)section.scrollIntoView({block:'nearest',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  }
  if(d.ratio!=null)adjust({ratio:+d.ratio,x:.5,y:.5,zoom:100});
  if(b.id==='favoriteLooks'){
    favoritesOnly=!favoritesOnly;panel();drawLooks();$('#favoriteLooks').focus({preventScroll:true});return;
  }
  if(d.favorite!=null){
    const id=+d.favorite,was=session.favorites.includes(id);
    session.favorites=was?session.favorites.filter(n=>n!==id):[...session.favorites,id];
    save();
    if(favoritesOnly){panel();drawLooks()}
    else {b.setAttribute('aria-pressed',!was);b.title=was?'Als Favorit markieren':'Aus Favoriten entfernen'}
    return;
  }
  if(d.template!=null){applyTemplate(+d.template);return}
  if(d.look!=null)adjust({look:+d.look});
  if(d.tag!=null){
    if(mode()==='grid'){
      const term=b.textContent;$('#search').value=$('#search').value===term?'':term;renderGrid();
    }else{p.tags.splice(+d.tag,1);sidebar(false);save();if(!$('#tagEntry').hidden)tagSuggestions()}
  }
});
$('#search').oninput=renderGrid;
$('#strip').onwheel=e=>{if(Math.abs(e.deltaY)>Math.abs(e.deltaX)){e.preventDefault();$('#strip').scrollLeft+=e.deltaY}};
dlg.oncancel=e=>{if(busy)e.preventDefault()};
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented||e.isComposing||busy||dlg.open||!fly.hidden||!p||e.target.isContentEditable||e.target.matches('input:not([type=range]),textarea,select')||e.altKey||e.metaKey)return;
  if(e.key==='Escape'){hideFloating();session.mode='grid';show();save();return}
  if(e.key==='?'){help();return}
  if($('#canvasArea').hidden)return;
  const k=e.key.toLowerCase();
  if(k==='delete'&&p.imported&&!e.repeat){e.preventDefault();confirmTrash(false);return}
  if(e.ctrlKey){if(['z','y'].includes(k)){e.preventDefault();undo(k==='y'||e.shiftKey)}return}
  if(k==='t'){
    e.preventDefault();
    if(!e.repeat&&!drag&&!stroke)addTag($('#tagEntry').hidden);
    return;
  }
  if(e.target.matches('input[type=range]')&&k.startsWith('arrow'))return;
  const bind={arrowleft:'prev',arrowright:'next',a:'pick',x:'reject'};
  if(k===' '&&e.target.closest('[data-preview],#deliveryNotice'))return;
  if(k===' '){e.preventDefault();if(!compare){compare=true;paint()}}
  else if(bind[k]){e.preventDefault();if(!e.repeat||k.startsWith('arrow'))actions[bind[k]]()}
});
function endCompare(){if(compare){compare=false;paint()}}
document.addEventListener('keyup',e=>{if(e.key===' ')endCompare()});
window.addEventListener('blur',endCompare);
window.addEventListener('unhandledrejection',ev=>{problem(ev.reason)});
(async()=>{
  try{
    appInfo=await invoke('app_info');
    const saved=await invoke('read_session');
    if(saved){
      session=JSON.parse(saved);
      for(const folder of session.projects)for(const f of folder.photos){f.e={...neutral(),...f.e};f.tags.forEach(tagColor)}
    }
    session.custom=await invoke('list_luts');
    await loadPacks();
    session.favorites??=[];
    session.presets??=[];
    for(const preset of session.presets){
      if(preset.edit?.overlay!=null)preset.edit.overlay_free??=false;
    }
    server=await invoke('server_info');
    applyBackground();
    group=session.group??'light';ready=true;$('header [data-act=settings]').disabled=false;
    await activate(session.active);
    if(prefs().autoUpdate)checkUpdates(true);
    const win=window.__TAURI__.window.getCurrentWindow();
    await win.onCloseRequested(async e=>{
      e.preventDefault();
      if(busy){toast('Bitte den laufenden Vorgang zuerst anhalten.');return}
      if(mark){commit(mark);mark=null}
      await save();
      if(saveError){
        dialog('Speichern fehlgeschlagen','<p>'+esc(saveError)+'</p><div class="actions"><button data-act="close">Zurück</button><button id="leave">Trotzdem schließen</button></div>');
        $('#leave').onclick=()=>win.destroy();return;
      }
      await win.destroy();
    });
  }catch(err){
    ready=false;document.querySelectorAll('header button, #welcome button').forEach(b=>b.disabled=true);
    problem('PicO konnte die lokalen Daten nicht öffnen. '+err);
  }
})();

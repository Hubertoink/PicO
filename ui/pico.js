'use strict';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
$$('[data-i]').forEach(b=>{b.insertAdjacentHTML('afterbegin',ic(b.dataset.i));if(b.title)b.setAttribute('aria-label',b.title)});
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const num=n=>String(n).padStart(2,'0');
const ui={
  curve:['Gradationskurve'],
  faces:['Gesichter'],
  overlays:['Overlays'],
  ...creativeTools,...toneTools,
  light:['Licht',['ev','Belichtung',-200,200],['contrast','Kontrast'],['lights','Lichter'],['darks','Schatten'],['whites','Weiß'],['blacks','Schwarz'],['tone_protect','Tonwertschutz',0]],
  color:['Farbe',['heat','Temperatur'],['tint','Tönung'],['vibrance','Dynamik'],['sat','Sättigung']],
  fx:['Effekte',['glow','Leuchten',0],['grain','Filmkorn',0],['grain_size','Korngröße',0],['grain_roughness','Rauheit',0],['fade','Verblassen',0],['vignette','Vignette',0]],
  mixer:['Farbmischer'],local:['Lokale Maske'],
  detail:['Details',['sharp','Schärfe',0,150],['radius','Radius',5,50],['threshold','Schwelle',0,30],['clarity','Klarheit']],
  crop:['Zuschneiden'], analysis:['Bildanalyse']
};
const invoke=window.__TAURI__.core.invoke;
let session={active:null,projects:[],custom:[],mode:'grid'},project,p,group='light',compare=false,magnify=1,offset={x:0,y:0};
let thumbs=new Map(),edits=new Map(),sequence=0,paintRequest,timer,drag,mark,stats,busy=false;
let server=null,waitSave=Promise.resolve(),revision=0,saveError=null,ready=false;
const mode=()=>session.mode;
let companions=new Map();
const visiblePhoto=f=>project.expandPairs||!companions.has(f)||f.raw;
const filtered=()=>project.photos.filter(f=>project.filter?f.flag===project.filter:visiblePhoto(f));
$('#rawPairs').onclick=()=>{
  project.expandPairs=!project.expandPairs;
  if(p&&!visiblePhoto(p))p=companions.get(p);
  show();save();
};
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
    const snapshot=personalLibrary.revision?currentLibraryKey():'';
    await invoke('save_session',{value});
    if(snapshot&&snapshot===currentLibraryKey())await updatePersonalLibrary();
    saveError=null;
    if(rev===revision)el.innerHTML=ic('check',15)+'Lokal gesichert';
  }).catch(err=>{saveError=String(err);el.textContent='Nicht gesichert';toast('Speichern fehlgeschlagen · '+saveError)});
  return waitSave;
}
function canOpenProject(folder){return !folder.remote||folder.remote===server?.account}
function activate(id){
  hideFloating();
  stopRawLoading();
  editorPreviews.clear();
  lookShelf.hide();
  ++sequence;thumbs.clear();edits.clear();currentImage=null;
  project=session.projects.find(x=>x.id===id&&canOpenProject(x));
  session.active=project?.id??null;
  document.body.classList.toggle('start',!project);
  if(!project)document.body.classList.remove('editing');
  p=project?.photos[project.index];$('#search').value='';
  let preview;
  if(project)preview=show();
  else{$('#grid').replaceChildren();$('#strip').replaceChildren()}
  return ready?save():firstView(preview);
}
// Only wait for the first visible content on startup. A slow or missing file
// must not block access to the rest of the folder once the session is loaded.
async function firstView(preview){
  if(!project)preview=$('#welcome figure img').decode();
  else if(mode()==='grid'){
    const first=$('#grid img');
    if(first)preview=updateThumb(first.photo).then(()=>first.decode());
  }
  if(!preview)return;
  let timer;
  try{
    await Promise.race([preview,new Promise(resolve=>{timer=setTimeout(resolve,3000)})]);
  }catch{ /* The image loader already handles unavailable previews. */ }
  finally{clearTimeout(timer)}
}
function revealWorkspace(){
  const screen=$('#startup');
  $('#welcome').hidden=false;
  document.body.classList.remove('booting');
  $('#layout').inert=false;
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)screen.remove();
  else screen.animate([{opacity:1},{opacity:0}],{duration:180,easing:'ease-out'}).finished.then(()=>screen.remove());
}
let currentImage,rawLoadTimer,firstRawEdit=false;
function startRawLoading(){
  if(rawLoadTimer!=null)return;
  rawLoadTimer=setTimeout(()=>{$('#rawLoading').hidden=false},180);
}
function stopRawLoading(){
  clearTimeout(rawLoadTimer);rawLoadTimer=null;
  $('#rawLoading').hidden=true;
}
async function getImage(f,size=1800,edit=null){
  const payload=await invoke('preview',{id:f.id,size,edit:edit?engineEdit(f,edit):null});
  if(size===720){
    const bytes=payload instanceof ArrayBuffer?payload:new Uint8Array(payload).buffer;
    const data=new DataView(bytes);
    if(data.getUint32(0)===0x52474241){ // RGBA + little-endian width and height
      const w=data.getUint32(4,true),h=data.getUint32(8,true),c=surface(w,h);
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(bytes,12),w,h),0,0);
      return c;
    }
  }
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
function show(keepView=false){
  stopRawLoading();
  endLiveEdit();
  endMiddlePan();
  filmPreview.release();
  clearDetail();
  detailCache=[];
  lookShelf.hide();
  discardRetouch();
  gradeJob=null;
  hideFloating();
  mutedTool='';eyePress=null;fullPreview=null;cropSource=null;browsePhoto=null;
  const job=++sequence;stroke=null;lookJob++;
  if(!keepView){collection='';magnify=1;offset={x:0,y:0}}
  observer.disconnect();thumbQueue.length=0;
  filmUploads.reset();
  currentImage=null;$('#picture').style.visibility='hidden';$('#ambience').classList.remove('loaded');
  $('#stage').classList.remove('unavailable');
  compare=false;drag=null;mark=null;
  project.photos.forEach((f,i)=>{f.idx=i});
  companions=rawCompanions(project.photos);
  const files=filtered();
  if(!files.includes(p)&&files.length)p=files[0];
  if(p)project.index=project.photos.indexOf(p);
  if(p&&!keepView&&(p.e.look||p.e.templateState)){
    spektra=!!spektraFilm(p.e.look);favoritesOnly=false;
  }
  const empty=!files.length,grid=mode()==='grid';
  updateNav();
  $('#layout').classList.toggle('wide',grid||empty);
  $('#canvasArea').hidden=grid||empty;$('#overview').hidden=!grid||empty;$('#empty').hidden=!empty;
  $('#empty').innerHTML='<h2>'+(project.filter===1?'Noch keine Auswahl':'Keine aussortierten Fotos')+'</h2><button class="outline" data-filter="0">Alle Fotos ansehen</button>';
  sidebar(empty);
  document.body.classList.toggle('editing',!grid&&!empty);
  if(grid||empty)for(const button of $$('header [data-mode].hasEdit'))button.classList.remove('hasEdit');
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
  firstRawEdit=!!target.raw&&!target.upscale;
  if(firstRawEdit)startRawLoading();
  return editorPreviews.get(p).then(img=>{
    if(job!==sequence||p!==target||mode()==='grid')return;
    currentImage=img;const frame=paint();drawLooks();
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      $('#picture').animate([{opacity:.55,transform:'translateY(3px)'},{opacity:1,transform:'none'}],{duration:225,easing:'cubic-bezier(.22,.61,.36,1)'});
    return frame;
  }).catch(err=>{if(job===sequence){stopRawLoading();$('#stage').classList.add('unavailable');toast(String(err))}});
}
function sidebar(empty){
  drawFolders();
  $('#filters').innerHTML=['Alle Fotos','Ausgewählt','Aussortiert'].map((s,i)=>
    '<button data-filter="'+i+'" class="'+(project.filter===i?'active':'')+'">'+ic(['photos','pick','reject'][i])+s+'<small>'+project.photos.filter(f=>i?f.flag===i:visiblePhoto(f)).length+'</small></button>').join('');
  const list=mode()==='grid';
  drawDiscard();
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
  const reject=$('#rail [data-act=reject]');
  reject.innerHTML=ic(p.flag===2?'rejectFilled':'reject',21);
  reject.title=p.flag===2?'Zurücklegen (X)':'Aussortieren (X)';
  reject.setAttribute('aria-label',reject.title);
  reject.setAttribute('aria-pressed',String(p.flag===2));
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
  if(f.upscale)el.insertAdjacentHTML('beforeend','<span class="variantLabel">KI '+f.upscale+'×</span>');
  else if(f.variant)el.insertAdjacentHTML('beforeend','<span class="variantLabel">KI</span>');
  else if(f.raw)el.insertAdjacentHTML('beforeend','<span class="variantLabel rawLabel">'+(companions.has(f)&&!project.expandPairs&&!project.filter?'RAW + JPG':'RAW')+'</span>');
  if(changed(f.e))el.insertAdjacentHTML('beforeend','<span class="modified">'+ic('sliders',12)+'</span>');
  if(!big)filmUploads.bind(el,f);
  return el;
}
function renderGrid(){
  const pairs=$('#rawPairs');
  pairs.hidden=!companions.size||!!project.filter;
  pairs.textContent=project.expandPairs?'Paare gruppieren':'Paare aufklappen ('+companions.size/2+')';
  const term=$('#search').value.trim().toLocaleLowerCase();
  const files=filtered().filter(f=>[f.name,...f.tags].join(' ').toLocaleLowerCase().includes(term));
  $('#overview h1').textContent=project.name+' ('+files.length+')';
  $('#grid').replaceChildren(...files.map(f=>tile(f,true)));
  if(!files.length)$('#grid').textContent='Keine Treffer';
}
function choose(f){
  if(!f)return;
  const navigating=mode()!=='grid'&&f!==p;
  p=f;if(mode()==='grid')session.mode='edit';
  show();save();
  if(navigating)showFilmPosition();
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
  if(k==='split_shue'||k==='split_hhue')return val+'°';
  if(['dusk_horizon','dusk_amount','dusk_water','dusk_glow','tone_protect','grain','grain_size','grain_roughness','split_amount','split_ssat','split_hsat'].includes(k))return val+' %';
  if(k==='overlay_angle')return val.toLocaleString('de-DE',{maximumFractionDigits:1})+'°';
  if(k.startsWith('face_'))return val+' %';
  if(k.startsWith('overlay_'))return k==='overlay_fade'&&!val?'Aus':val.toLocaleString('de-DE',{maximumFractionDigits:1})+' %';
  if(k==='age_style')return ageStyles[val];
  if(k==='grad_angle')return val+'°';
  if(creativeKeys.includes(k)&&!gradKeys.includes(k))return val+' %';
  if(maskPrefixes.includes(k)||k.endsWith('_strength'))return Math.abs(val)+' %';
  if(k.endsWith('_ev'))return (val>0?'+':'')+display('ev',val)+' EV';
  if(k==='radius')return (val/10).toLocaleString('de-DE',{minimumFractionDigits:1});
  if(/^h\d$/.test(k))return val+'°';
  if(k==='angle')return (val/10).toLocaleString('de-DE',{minimumFractionDigits:1})+'°';
  return k==='ev'?(val/100).toLocaleString('de-DE',{minimumFractionDigits:2}):val+(['amount','zoom'].includes(k)?' %':'');
}
function slider([k,s,min=-100,max=100]){
  return '<div class="slider">'+sliderLabel(k,s)+'<div class="value"><button data-reset-key="'+k+'" title="'+s+' zurücksetzen" aria-label="'+s+' zurücksetzen">'+ic('reset',13)+'</button><output for="control-'+k+'" id="v'+k+'">'+display(k,p.e[k])+'</output></div><input id="control-'+k+'" aria-labelledby="label-'+k+'" type="range" min="'+min+'" max="'+max+'" value="'+(maskPrefixes.includes(k)?Math.abs(p.e[k]):p.e[k])+'" data-k="'+k+'" title="Doppelklick zum Zurücksetzen"></div>';
}
function toneForm(key){
  const sections={
    dusk_horizon:'Verlauf',shadow_repair:'Schatten',zones_mids:'Mitteltöne',zones_lights:'Lichter',
    split_shue:'Schatten',split_hhue:'Lichter',cb_sr:'Schatten',cb_mr:'Mitteltöne',cb_hr:'Lichter'
  };
  return ui[key].slice(1).map(row=>{
    const k=row[0],title=sections[k];
    const heading=title?'<h4 class="toneTitle">'+title+'</h4>':'';
    return heading+slider(row);
  }).join('')+(key==='dusk'?'<p>Der Horizont wird von oben gemessen. Ohne Wasser kannst du die Spiegelung auf 0 % setzen.</p>':'');
}
function contents(key){
  if(Object.hasOwn(toneTools,key))return toneForm(key);
  if(key==='curve')return curveForm();
  if(key==='faces')return faceForm();
  if(key==='overlays')return overlayForm();
  if(Object.hasOwn(creativeTools,key))return creativeForm(key);
  if(key==='mixer')return mixer();
  if(key==='local')return localTools();
  if(key==='crop')return '<div class="ratios">'+ratios.map((r,i)=>'<button data-ratio="'+i+'" aria-pressed="'+(i===p.e.ratio)+'">'+r+'</button>').join('')+'</div><button data-act="rotate" class="outline">'+ic('rotate')+'90° drehen</button>'+slider(['angle','Begradigen',-150,150])+slider(['zoom','Vergrößerung',100,300])+'<p>Ziehe das Foto, um den Ausschnitt zu verschieben.</p>';
  if(key==='analysis')return '<div id="metrics"></div><p>Gemessen an der Vorschau. Die Randwerte zeigen fast schwarze und fast weiße Bildbereiche.</p>';
  const rawNote=p.raw&&!p.upscale&&key==='color'?'<h4 class="toneTitle" title="Bei 0 gilt der Weißabgleich der Kamera.">RAW · Weißabgleich</h4>':
    p.raw&&!p.upscale&&key==='light'?'<h4 class="toneTitle">RAW · Entwicklung</h4>':'';
  return rawNote+ui[key].slice(1).map(slider).join('');
}
function panel(){
  syncCropGuides();
  updatePresetCount();
  if(mode()!=='looks'||spektra)lookShelf.hide();
  if(mode()!=='edit'||group!=='overlays'||addOverlayTo!==p.e)addOverlayTo=null;
  discardRetouch();
  const right=$('#right');
  const layerScroll=$('#textures')?.scrollTop||0,placement=$('#placement')?.open;
  const stackScroll=$('#overlayStack')?.scrollTop||0;
  const previousPack=$('#looks')?.dataset.collection,scroll=$('#looks')?.scrollTop||0;
  const labScroll=$('#labPanel')?.scrollTop||0;
  const fineScroll=$('#fineControls')?.scrollTop||0;
  right.classList.toggle('looksPanel',mode()==='looks');
  right.classList.toggle('gradePanel',mode()==='ai');
  if(mode()==='ai'){
    gradePanel();initFaceTools();drawFlags();indicateChanges();positionLayerBox();return;
  }
  gradeJob=null;
  const html=mode()==='looks'?lookPanel():toolsPanel();
  right.innerHTML=(mode()==='looks'?filmSwitch():'')+presetBar()+html;
  const gallery=$('#looks');
  if(gallery)syncLooks(gallery);
  if($('#labPanel'))darkroom.mount(labScroll);
  initCurve();initFaceTools();drawMaskTiles();syncFocusZoom();metrics();drawFlags();indicateChanges();
  loadPresetPreviews(right);
  positionLayerBox();
  for(const k of ['overlay_scale','overlay_x','overlay_y','overlay_angle']){
    const control=$('#control-'+k);
    if(control){control.step='0.1';control.value=p.e[k]}
  }
  if($('#textures'))$('#textures').scrollTop=layerScroll;
  const stack=$('#overlayStack');
  if(stack){
    stack.scrollTop=stackScroll;
    const active=stack.querySelector('[aria-pressed=true]');
    if(active){
      const gap=active.getBoundingClientRect().top-stack.getBoundingClientRect().top;
      if(gap<0||gap+active.offsetHeight>stack.clientHeight)stack.scrollTop+=gap-3;
    }
  }
  if($('#fineControls'))$('#fineControls').scrollTop=fineScroll;
  if($('#placement')&&placement)$('#placement').open=true;
  if(mode()==='looks')lookShelf.refresh();
  if(gallery){
    if(previousPack===gallery.dataset.collection)gallery.scrollTop=scroll;
    revealLook(gallery);
  }
}
let band=1,collection='',fine=false;
let paintMode='add',brushSize=8,displayMask=true,stroke=null,maskDraft=null;
function mixer(){
  const hue=[0,30,60,120,180,235,275,320][band];
  const swatches=bands.map((name,i)=>'<button data-band="'+i+'" title="'+name+'" aria-label="'+name+'" aria-pressed="'+(i===band)+'" style="--swatch:'+tones[i]+'"></button>').join('');
  const reset=bands[band]+' zurücksetzen';
  return '<div class="bands">'+swatches+'</div><div class="band-name">'+bands[band]+'<button data-act="bandreset" title="'+reset+'" aria-label="'+reset+'">'+ic('reset',15)+'</button></div>'+
    '<div class="hsl" style="--hue:'+hue+'">'+slider(['h'+band,'Farbton',-45,45])+slider(['s'+band,'Sättigung'])+slider(['l'+band,'Helligkeit'])+'</div>';
}
const maskSelection=new WeakMap();
function activeMaskLayer(){
  if(!p.e.mask.length)return 'local';
  if(!maskSelection.has(p)){
    const active=maskPrefixes.find(k=>Object.values(maskLayer(p.e,k)).some(Boolean));
    maskSelection.set(p,active||'local');
  }
  return maskSelection.get(p);
}
function layerRow(k,i){
  const name=i?'Hintergrund':'Vordergrund',off=p.e[k+'_off'];
  const toggle=name+(off?' einblenden':' ausblenden');
  return '<div class="maskRow"><button data-mask-layer="'+k+'" aria-pressed="'+(activeMaskLayer()===k)+'">'+
    '<canvas aria-hidden="true"></canvas>'+name+'<span></span></button>'+
    '<button data-mask-eye="'+k+'" aria-pressed="'+!off+'" title="'+toggle+'" aria-label="'+toggle+'">'+ic(off?'eyeOff':'eye',16)+'</button></div>';
}
function syncMaskRows(){
  for(const button of $$('[data-mask-layer]')){
    const k=button.dataset.maskLayer,v=p.e[k+'_ev'];
    button.querySelector('span').textContent=v?display(k+'_ev',v):'';
    button.classList.toggle('tuned',!!(v||p.e[k]||p.e[k+'_contrast']||p.e[k+'_sat']||p.e[k+'_strength']));
  }
}
function drawMaskTiles(){
  if(!$('#maskLayers'))return;
  const {cw,ch}=cropInfo({width:p.w,height:p.h},p.e),scale=120/Math.max(cw,ch);
  const tile=surface(cw*scale,ch*scale);
  drawSelection(tile,'#fff',p.e.invert);
  const ctx=tile.getContext('2d');
  ctx.globalCompositeOperation='destination-over';ctx.fillStyle='#000';ctx.fillRect(0,0,tile.width,tile.height);
  for(const canvas of $$('#maskLayers canvas')){
    canvas.width=tile.width;canvas.height=tile.height;
    canvas.getContext('2d').drawImage(tile,0,0);
  }
  syncMaskRows();
}
function focusTools(k){
  const active=p.e[k+'_focus'];
  const mode=(value,label,hint)=>'<button data-restore-focus="'+value+'" title="'+hint+'" aria-pressed="'+(active===value)+'">'+label+'</button>';
  return '<div class="focusTools"><div class="focusTitle">'+ic('magic',15)+'KI-Fokus'+
    (active?'<button data-act="focusZoom" title="Auswahl bei 100 % prüfen">1:1</button>'+toolEye('kiFocus'):'')+'</div><div class="segments" role="group" aria-label="KI-Fokus">'+
    mode('defocus','Fehlfokus','Leichte Unschärfe durch verfehlten Fokus korrigieren')+
    mode('motion','Bewegung','Kurze Bewegungsspuren reduzieren')+'</div>'+
    (active?'<button data-act="wideFocus" aria-pressed="'+p.e[k+'_wide']+'" title="Auch breitere, weiche Konturen korrigieren">'+ic('check',14)+'Größere Unschärfe</button>'+
      slider([k+'_strength','Stärke',0,100]):'')+'</div>';
}
function syncFocusZoom(){
  const btn=$('[data-act=focusZoom]');
  if(!btn)return;
  const scale=frame?.oneToOne;
  btn.hidden=!scale||scale<=1||scale>12||Math.max(p.w,p.h)>8192;
  const full=Math.abs(magnify-scale)<.001;
  btn.textContent=full?'Einpassen':'1:1';
  btn.title=full?'Ganzes Foto anzeigen':'Auswahl bei 100 % prüfen';
}
function focusZoom(){
  if(!frame?.oneToOne)return;
  if(Math.abs(magnify-frame.oneToOne)<.001){magnify=1;offset={x:0,y:0};fit();return}
  // Use the existing thumbnail, including erasures and inversion, to centre the view.
  const tile=$('[data-mask-layer=local] canvas'),{width:w,height:h}=tile;
  const data=tile.getContext('2d').getImageData(0,0,w,h).data;
  const bg=activeMaskLayer()==='bg_local';
  let x=0,y=0,total=0;
  for(let i=0;i<w*h;i++){
    const weight=bg?255-data[i*4]:data[i*4];
    total+=weight;x+=(i%w+.5)*weight;y+=(Math.floor(i/w)+.5)*weight;
  }
  magnify=frame.oneToOne;
  offset=total?{x:(.5-x/(total*w))*frame.width/devicePixelRatio,y:(.5-y/(total*h))*frame.height/devicePixelRatio}:{x:0,y:0};
  displayMask=false;syncBrush();fit();
}
function syncBrush(){
  for(const button of $$('#right [data-tool]'))button.setAttribute('aria-pressed',button.dataset.tool===paintMode);
  $('[data-act=overlay]')?.setAttribute('aria-pressed',displayMask);
  overlay();
}
function localTools(){
  const has=p.e.mask.length>0,k=activeMaskLayer();
  const tool=(name,text)=>'<button data-tool="'+name+'" aria-pressed="'+(paintMode===name)+'">'+text+'</button>';
  const tools='<div class="segments">'+tool('add','Pinsel')+tool('erase','Radierer')+tool('pan','Hand')+'</div>'+
    '<div class="slider">'+sliderLabel('brush','Pinselgröße')+'<output id="diameter" for="brush">'+brushSize+' %</output><input id="brush" aria-labelledby="label-brush" type="range" min="1" max="40" value="'+brushSize+'"></div>'+
    (has?slider(['feather','Weiche Kante',0]):'');
  const suggest='<button data-act="suggest" class="outline" title="Lokal auf diesem Gerät · PPHumanSeg">'+ic('magic')+'Personen auswählen</button>';
  if(!has)return suggest+'<small class="localHint">Lokal auf diesem Gerät · PPHumanSeg</small>'+tools+
    '<p>Wähle Personen aus oder male den Vordergrund mit dem Pinsel. Danach kannst du beide Ebenen getrennt bearbeiten.</p>';
  return '<div id="maskLayers" role="group" aria-label="Ebenen">'+maskPrefixes.map(layerRow).join('')+'</div>'+
    '<div class="maskopts"><button data-act="overlay" aria-pressed="'+displayMask+'">Maske zeigen</button><button data-act="invert" title="Bereiche beider Ebenen tauschen" aria-pressed="'+p.e.invert+'">Umkehren</button></div>'+
    '<fieldset class="maskAdjust"'+(p.e[k+'_off']?' disabled':'')+'>'+
    slider([k+'_ev','Belichtung',-200,200])+slider([k+'_contrast','Kontrast'])+slider([k+'_sat','Sättigung'])+
    '<div class="segments"><button data-act="blur" aria-pressed="'+(p.e[k]<0)+'">Weichzeichnen</button><button data-act="focus" title="Radius und Schwelle unter „Details“ einstellen" aria-pressed="'+(p.e[k]>0)+'">Schärfen</button></div>'+
    (p.e[k]?slider([k,'Stärke',1,100]):'')+focusTools(k)+'</fieldset>'+
    '<div class="maskBrush">'+tools+'</div><div class="maskActions">'+suggest+
    '<button class="outline" data-act="clearMask" title="Maske entfernen" aria-label="Maske entfernen">'+ic('trash',16)+'</button></div>';
}
function lookInfo(){
  const rank=name=>lookStyles.includes(name)?lookStyles.indexOf(name):lookStyles.length;
  const custom=session.custom.map(styledLook).sort((a,b)=>rank(a.collection)-rank(b.collection));
  return [...looks.map((name,id)=>({name,id,collection:lookStyles[0]})),...custom];
}
let favoritesOnly=false;
function lookCard({name,id,size,source,note}){
  const favorite=session.favorites.includes(id);
  const title=esc(name)+(note?' · '+esc(note):'')+(source?' · '+esc(source):'')+(size?' · '+size+'³':'');
  return '<div class="lookCard"><button data-look="'+id+'" title="'+title+'"><span></span><small>'+esc(name)+'</small></button>'+
    (id?'<button class="favoriteButton" data-favorite="'+id+'" aria-label="'+esc(name)+' als Favorit" title="'+(favorite?'Aus Favoriten entfernen':'Als Favorit markieren')+'" aria-pressed="'+favorite+'">'+ic('heart',16)+'</button>':'')+'</div>';
}
const filmRows=[['lut_sat','Farbstärke'],['lut_contrast','Kontrast'],['protect_dark','Schatten schützen',0],['protect_light','Lichter schützen',0]];
const lutRows=[['lut_sat','LUT-Sättigung'],['lut_contrast','LUT-Kontrast'],['protect_dark','Schatten schützen',0],['protect_light','Lichter schützen',0]];
function lookHeading(){
  const favorite=spektra?'data-dark="favorites" aria-haspopup="dialog"':'aria-pressed="'+favoritesOnly+'"';
  return '<div class="ptitle">'+(spektra?'Filmmaterial':'Looks')+
    '<button id="favoriteLooks" '+favorite+' aria-label="Favoriten anzeigen" title="Favoriten anzeigen">'+ic('heart',18)+'</button>'+
    '<button id="originalLook" data-act="noLook" aria-pressed="'+(!p.e.look&&!activeTemplate(p.e))+'" title="Farbfilter oder Vorlage zurücksetzen">Original</button>'+
    '<button data-act="reset" title="Alle Bildbearbeitungen zurücksetzen" aria-label="Alle Bildbearbeitungen zurücksetzen">'+ic('reset',16)+'</button></div>';
}
function lookPanel(){
  const catalog=spektra?[]:lookCatalog(lookInfo());
  lookShelf.catalog=catalog;
  const preset=activePreset(p.e),expanded=preset&&presetInspector===p;
  const heading=preset?'<button class="presetToggle" data-act="togglePreset" aria-expanded="'+!!expanded+'">Anpassungen'+ic('down',15)+'</button>':'';
  if(expanded)return heading+presetAdjustments()+
    '<button class="presetBrowse" data-act="togglePreset">Farbfilter und Vorlagen'+ic('right',14)+'</button>'+
    '<button data-act="batch" class="outline">'+ic('stack')+'Auf Auswahl anwenden</button>';
  if(spektra)return heading+darkroom.html();
  const options=catalog.map(g=>'<optgroup label="'+g.title+'">'+g.groups.map(s=>
    '<option value="'+esc(s.key)+'">'+(s.template?'Vorlagen · ':'')+esc(s.name)+' ('+s.items.length+')</option>').join('')+'</optgroup>').join('');
  const activeBar='<div class="amount"><div class="activeLook"><span></span>'+toolEye('look')+'<button data-act="noLook" title="Look zurücksetzen">'+ic('reset',14)+'</button></div>';
  const films=lookInfo();
  const count=films.filter(f=>session.favorites.includes(f.id)).length;
  return heading+lookHeading()+
    (favoritesOnly?'<p class="templateNote">Favoriten ('+count+')</p>':'<div class="collection"><select id="packs" aria-label="Farbfilter und Vorlagen">'+options+'</select></div>')+
    '<div id="looks"></div>'+activeBar+
    '<div id="lookStrength"></div><div class="heading"><button class="fine" data-act="fine" aria-expanded="'+fine+'" aria-controls="fineControls">Feinabstimmung <i class="dot" aria-hidden="true"></i>'+ic('down',15)+'</button><button class="revert" data-reset-group="fine" title="Feinabstimmung zurücksetzen" aria-label="Feinabstimmung zurücksetzen">'+ic('reset',15)+'</button>'+toolEye('fine')+'</div></div>'+
    '<div id="fineControls" role="region" aria-label="Feinabstimmung" tabindex="0"'+(fine?'':' inert')+'></div>';
}
function revealLook(gallery){
  const active=gallery.querySelector('[data-look][aria-pressed=true],[data-template][aria-pressed=true]');
  if(!active)return;
  const gap=active.getBoundingClientRect().top-gallery.getBoundingClientRect().top;
  if(gap<0||gap+active.offsetHeight>gallery.clientHeight)gallery.scrollTop+=gap-6;
}
function syncLooks(gallery){
  const groups=lookShelf.catalog.flatMap(kind=>kind.groups);
  const active=activeTemplate(p.e);
  const recipe=active&&groups.find(g=>g.template&&g.items.some(t=>t.digest===active.digest));
  const filters=groups.find(g=>!g.template&&g.items.some(t=>t.id===p.e.look));
  const current=groups.find(g=>g.key===collection)??recipe??filters??groups[0];
  if(!favoritesOnly){
    collection=current.key;
    if($('#packs').value!==collection)$('#packs').value=collection;
  }
  const pack=!favoritesOnly&&current.template,key=favoritesOnly?'':current.key;
  if(gallery.dataset.collection!==key){
    gallery.dataset.collection=key;
    const items=favoritesOnly?lookInfo().filter(l=>session.favorites.includes(l.id)):current.items;
    gallery.innerHTML=items.map(t=>pack?'<button data-template="'+t.id+'" title="'+esc(t.name)+(t.edit.look?' · mit LUT':'')+'"><span></span><small>'+esc(t.name)+'</small></button>':lookCard(t)).join('')||
      '<p class="emptyStars">Markiere einen Farbfilter mit dem Herz. Klicke oben auf das Herz, um alle Filter zu sehen.</p>';
    gallery.scrollTop=0;
    gallery.previewBase=null;
  }
  for(const b of gallery.querySelectorAll('[data-look],[data-template]')){
    const selected=b.dataset.look!=null?!active&&+b.dataset.look===p.e.look:templates[+b.dataset.template]===active;
    if(b.getAttribute('aria-pressed')!==String(selected))b.setAttribute('aria-pressed',selected);
  }
  $('#originalLook').setAttribute('aria-pressed',!p.e.look&&!active);
  const film=spektraFilm(p.e.look);
  const label=$('.activeLook span');
  label.textContent=active?.name||film?.name||filters?.items.find(t=>t.id===p.e.look)?.name||lookInfo().find(t=>t.id===p.e.look)?.name||'Original';
  label.title=film?film.note+' · '+film.source:label.textContent;
  const detail=$('#fineControls'),keyForControls=active?.digest??(film?'film':'lut');
  detail.hidden=$('#right .amount').hidden=pack&&!active&&!p.e.look;
  if(detail.dataset.source!==keyForControls){
    detail.dataset.source=keyForControls;
    detail.innerHTML=(active?templateRows(active):film?filmRows:lutRows).map(slider).join('');
    detail.scrollTop=0;
    $('#lookStrength').innerHTML=active?strengthSlider('template',p.e.templateState.strength):slider(['amount','Stärke',0]);
    indicateChanges();
  }
  if(active)syncTemplateStrength();
  else{
    const label=film?'Filmstärke':pack?'Filterstärke':'Stärke',reset=$('[data-reset-key=amount]');
    $('#label-amount').textContent=label;
    reset.title=label+' zurücksetzen';
    reset.setAttribute('aria-label',reset.title);
  }
  syncLookValues(true);
}
function syncLookValues(animate){
  for(const input of $$('#right input[data-k]')){
    const k=input.dataset.k;
    if(input.valueAsNumber===p.e[k])continue;
    if(animate)returnThumb(input,p.e[k]);
    else input.value=p.e[k];
    $('#v'+k).textContent=display(k,p.e[k]);
  }
}
function refreshLooks(prev=p.e,history=false){
  const gallery=$('#looks');
  if(history&&prev.look!==p.e.look&&p.e.look){
    const next=!!spektraFilm(p.e.look);
    if(next!==spektra){spektra=next;favoritesOnly=false;return false}
  }
  if(!gallery||activePreset(prev)!==activePreset(p.e)||(!spektra&&favoritesOnly!==($('#packs')===null)))return false;
  const previous=gallery.dataset.collection;
  syncLooks(gallery);
  if(previous!==gallery.dataset.collection){
    revealLook(gallery);
    lookShelf.refresh();
  }
  if(history){
    const strength=$('#presetStrength');
    if(strength){
      const value=p.e.presetState.strength;
      returnThumb(strength,value);
      strength.style.setProperty('--level',value/1.5+'%');
      $('#presetPercent').textContent=value+' %';
    }
    indicateChanges();drawFlags();
  }
  return true;
}
function browseLooks(key){
  favoritesOnly=false;presetInspector=null;collection=key;
  if(!refreshLooks())panel();
  drawLooks();
}
function toggleFine(){
  const controls=$('#fineControls'),gallery=$('#looks'),button=$('[data-act=fine]');
  const panels=[gallery,controls],scroll=gallery.scrollTop;
  const heights=()=>panels.map(el=>el.getBoundingClientRect().height);
  // Sample the current frame first so even a mid-animation reversal is continuous.
  const start=heights(),opacity=getComputedStyle(controls).opacity;
  for(const el of panels)el.getAnimations().find(a=>a.id==='fineToggle')?.cancel();
  fine=!fine;
  button.setAttribute('aria-expanded',String(fine));
  controls.inert=!fine;
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;

  // Flex divides the available space differently on small windows. Animate
  // both measured heights without rebuilding the gallery or its image jobs.
  const end=heights();
  panels.forEach((el,i)=>{
    const frame=height=>({height:height+'px',minHeight:'0px',flexShrink:'0'});
    const from=frame(start[i]),to=frame(end[i]);
    if(el===controls){
      from.opacity=opacity;to.opacity=fine?'1':'0';
    }
    el.animate([from,to],{id:'fineToggle',duration:240,easing:'cubic-bezier(.22,.61,.36,1)'});
  });
  gallery.scrollTop=scroll;
}
let lookJob=0;
async function drawLooks(){
  const gallery=$('#looks');
  if($('#labPanel')&&mode()==='looks'){darkroom.thumbs();return}
  if(!currentImage||mode()!=='looks'||!gallery)return;
  // Every tile supplies its own filter and strength. Keep even in-flight
  // previews when only the selection changes.
  const base=templateBase(p.e),last=gallery.previewBase;
  if(last&&Object.keys(defaults).every(k=>k==='look'||k==='amount'||last[k]===base[k]))return;
  gallery.previewBase={...base};
  const job=++lookJob;
  const target=p,buttons=$$('#looks [data-look],#looks [data-template]');
  async function next(){
    while(buttons.length&&job===lookJob&&target===p&&mode()==='looks'){
      const b=buttons.shift();
      const edit=lookThumbnail(b.dataset.template!=null,+(b.dataset.template??b.dataset.look));
      try{
        const img=await getImage(target,420,edit);
        if(b.isConnected&&job===lookJob)b.firstElementChild.replaceChildren(img);
      }catch{
        if(b.isConnected&&job===lookJob){gallery.previewBase=null;b.firstElementChild.textContent='–'}
      }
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
  canvas.width=Math.max(1,Math.round(img.width*factor));canvas.height=Math.max(1,Math.round(img.height*factor));
  drawSelection(canvas,'#ff3b34',inverseSelection(),stroke);
}
function inverseSelection(){
  return p.e.invert!==(activeMaskLayer()==='bg_local');
}
function drawSelection(canvas,color,inverse,draft){
  const {width:w,height:h}=canvas;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle=ctx.strokeStyle=color;ctx.lineJoin='round';ctx.lineCap='round';
  const active=p.e.mask.map(coordinates(p,p.e).project);
  if(draft)active.push(draft);
  for(const path of active){
    ctx.globalCompositeOperation=path.erase?'destination-out':'source-over';
    if(path.matte){paintMatte(ctx,path,w,h,color);continue}
    ctx.beginPath();
    for(const [x,y] of path.points)ctx.lineTo(x*w,y*h);
    if(!path.radius){ctx.closePath();ctx.fill()}
    else{
      const r=path.radius*Math.min(w,h);ctx.lineWidth=2*r;ctx.stroke();
      if(path.points.length===1){const [[x,y]]=path.points;ctx.beginPath();ctx.arc(x*w,y*h,r,0,Math.PI*2);ctx.fill()}
    }
  }
  if(active.length&&inverse){ctx.globalCompositeOperation='xor';ctx.fillRect(0,0,w,h)}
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
  if(drag||!openMask()||paintMode==='pan'||ev.button!==0)return;
  ev.stopPropagation();ev.preventDefault();
  $('#picture').setPointerCapture(ev.pointerId);
  stroke={points:[cursor(ev)],radius:brushSize*.005,erase:(paintMode==='erase')!==inverseSelection()};
  overlay();
});
$('#picture').addEventListener('pointermove',ev=>{
  if(drag||!openMask()||paintMode==='pan')return;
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
  if(!p.e.mask.length){
    if(path.erase){overlay();return}
    maskSelection.set(p,'local');displayMask=true;
  }
  adjust({mask:[...p.e.mask,path]});
});
function paintMatte(ctx,path,w,h,color){
  const pixels=atob(path.matte),size=Math.sqrt(pixels.length);
  const c=surface(size,size),g=c.getContext('2d');
  g.fillStyle=color;g.fillRect(0,0,size,size);
  const rgba=g.getImageData(0,0,size,size);
  for(let i=0;i<pixels.length;i++)rgba.data[4*i+3]=pixels.charCodeAt(i);
  g.putImageData(rgba,0,0);
  const [[x,y],[u,v],[s,t]]=path.points;
  ctx.save();
  ctx.transform((u-x)*w,(v-y)*h,(s-x)*w,(t-y)*h,x*w,y*h);
  ctx.drawImage(c,0,0,1,1);
  ctx.restore();
}
async function personMask(){
  if(!openMask()||busy)return;
  maskDraft=null;busy=true;
  dialog('Personen erkennen','<p>PicO prüft den Bildausschnitt lokal auf diesem Gerät.</p><progress></progress>',false);
  try{
    // Use the ungraded crop so looks, overlays and existing edits cannot hide the subject.
    const crop=Object.fromEntries(categoryKeys('crop').map(k=>[k,p.e[k]]));
    const matte=await invoke('person_mask',{id:p.id,crop});
    const source=$('#photo'),scale=Math.min(1,1024/Math.max(source.width,source.height));
    const c=surface(source.width*scale,source.height*scale),ctx=c.getContext('2d');
    ctx.drawImage(source,0,0,c.width,c.height);
    const path={matte,points:[[0,0],[1,0],[0,1]],radius:0,erase:false};
    maskDraft=coordinates(p,p.e).store(path);
    ctx.globalAlpha=.55;
    paintMatte(ctx,path,c.width,c.height,'#ff496e');
    dialog('Personenmaske prüfen','<img class="aiPreview check" src="'+c.toDataURL('image/jpeg',.92)+'" alt="Erkannte Personen in Rosa">'+
      '<p>Rosa markiert erkannte Personen. Mit Pinsel und Radierer kannst du die Auswahl anschließend korrigieren.'+
      (p.e.mask.length?' Beim Übernehmen werden die bisherige Maske und ihre Einstellungen ersetzt.':'')+'</p>'+
      '<button class="primary" data-use="layers">Als Maske übernehmen</button><button class="outline" data-use="defocus">'+ic('magic',16)+'KI-Fokus für Personen</button><button class="outline" data-use="background">Hintergrund weichzeichnen</button><button class="outline" data-use="blur">Personen weichzeichnen</button><button class="outline" data-use="focus">Personen schärfen</button><button class="outline" data-act="close">Verwerfen</button>');
  }finally{busy=false}
}
function metrics(){
  if(!stats||!$('#hist'))return;
  histogram($('#hist'),stats.bins);
  if($('#metrics'))$('#metrics').innerHTML=[['Mittlere Helligkeit',stats.mean],['Sehr dunkel',stats.dark],['Sehr hell',stats.light]].map(([k,v])=>'<p>'+k+'<b>'+v+'</b></p>').join('');
}
// Keep the interactive canvas small. Only the displayed image gains resolution,
// so mask coordinates, histograms and live slider feedback stay independent of zoom.
let frame=null,detailTimer,detailLoading=false,detailCache=[];
function clearDetail(){
  clearTimeout(detailTimer);
  frame=null;
  filmPreview.hide();
  $('#detailPhoto')?.remove();
}
function setFrame(photo,edit,review,grain,key){
  const {cw,ch}=cropInfo({width:photo.w,height:photo.h},edit||defaults);
  frame={photo,edit,width:Math.max(1,Math.round(cw)),height:Math.max(1,Math.round(ch)),
    review,grain,key,level:1800,wanted:1800};
}
function showDetail(target,img,size){
  img.id='detailPhoto';img.alt='';img.draggable=false;
  $('#detailPhoto')?.remove();
  $('#photo').after(img);
  target.level=size;darkroom.updateLoupe();
}
function queueDetail(w,h){
  if(!frame||frame.review||liveEdit)return;
  const {photo,width,height}=frame;
  const source=Math.max(photo.w,photo.h);
  const needed=Math.min(source,Math.max(w/width,h/height)*devicePixelRatio*source);
  const wanted=needed>3600?8192:needed>1800?3600:1800;
  if(frame.wanted===wanted&&frame.level>=wanted)return;
  if(frame.wanted!==wanted){
    frame.wanted=wanted;
    frame.due=performance.now()+90;
    clearTimeout(detailTimer);
  }
  if(frame.wanted===1800){
    $('#detailPhoto')?.remove();
    frame.level=1800;
  }else if(frame.wanted>frame.level){
    frame.detailKey??=JSON.stringify([packRevision,prefs().hardware,frame.edit]);
    const hit=detailCache.find(entry=>entry.key===frame.detailKey&&entry.size===wanted);
    if(hit){showDetail(frame,hit.img,hit.size);return}
    scheduleDetail();
  }
}
function scheduleDetail(){
  if(!frame||frame.wanted<=frame.level||detailLoading||liveEdit||$('#canvasArea').hidden)return;
  // Panning at the same zoom must not restart the delay. If another request
  // has just finished, count time already spent waiting for it.
  clearTimeout(detailTimer);
  detailTimer=setTimeout(loadDetail,Math.max(0,frame.due-performance.now()));
}
async function loadDetail(){
  const target=frame;
  if(!target||target.wanted<=target.level||detailLoading)return;
  const size=target.wanted;
  detailLoading=true;
  try{
    const img=await getImage(target.photo,size,target.edit);
    if(target!==frame||target.wanted<size||target.level>=size||target.photo!==p||liveEdit||$('#canvasArea').hidden)return;
    showDetail(target,img,size);
    if(target.grain)fit();
    // Keep a comparison pair for this photo only, up to 32 million pixels.
    const pixels=img.naturalWidth*img.naturalHeight;
    if(pixels<=32e6){
      detailCache=[{key:target.detailKey,size,img,pixels},...detailCache.slice(0,1).filter(old=>old.pixels+pixels<=32e6)];
    }
  }catch{
    // The original may be offline while the cached preview is still usable.
    if(frame===target&&target.wanted>1800){
      target.level=size;
      toast('Höhere Auflösung nicht verfügbar. Bitte das Original prüfen.');
    }
  }finally{
    detailLoading=false;
    scheduleDetail();
  }
}
function fit(){
  if(!$('#upscaleView').hidden)return;
  const c=$('#photo'),box=$('#stage'),margin=8;
  if(!box.clientWidth||!box.clientHeight)return;
  const width=frame?.width||c.width,height=frame?.height||c.height;
  const scale=Math.min((box.clientWidth-margin*2)/width,(box.clientHeight-10)/height);
  const w=Math.round(width*scale*magnify),h=Math.round(height*scale*magnify);
  // Middle-button navigation also works at fit. Keep at least half the
  // smaller extent of the photo and viewport visible on each axis.
  const bound=(size,viewport)=>offset.free?Math.max(size,viewport)/2:Math.max(0,(size-viewport)/2);
  const dx=bound(w,box.clientWidth),dy=bound(h,box.clientHeight);
  const x=limit(offset.x,-dx,dx),y=limit(offset.y,-dy,dy);
  if(mutedTool!=='crop')offset={...offset,x,y};
  // Centre a portrait in the window. Wide photos use all space between the floating controls.
  const centre=innerWidth/2-box.getBoundingClientRect().left-box.clientWidth/2;
  const shift=offset.free?0:Math.max(0,Math.min(centre,(box.clientWidth-w)/2-margin));
  Object.assign($('#picture').style,{width:w+'px',height:h+'px',left:(x+shift)+'px',top:y+'px'});
  // Only use the unused space inside the stage. Never change the photo's scale or centre.
  if(mode()==='looks'&&currentImage)lookShelf.fit((box.clientWidth-w)/2+x+shift);
  $('#zoomText').textContent=Math.round(100*scale*magnify*devicePixelRatio)+' %';
  if(frame)frame.oneToOne=1/(scale*devicePixelRatio);
  syncFocusZoom();
  queueDetail(w,h);
  filmPreview.draw(frame,w,h,x+shift,y,box);
  $('#stage').classList.toggle('move',magnify>1||group==='crop'&&mode()==='edit');
  positionLayerBox();
}
let painting=false,pending=false,fullPreview=null,editRevision=0;
// Keep one uncropped, graded image for the whole gesture. Effects tied to the
// crop boundaries are approximate until the normal render on release.
let cropSource=null;
function prepareCropSource(edit){
  const base={...edit,...categoryDefaults('crop')};
  if(!changed(base)){cropSource=null;return}
  const key=JSON.stringify(base);
  if(cropSource?.key===key)return;
  const source=cropSource={key};
  if(fullPreview?.baseKey===key){source.image=fullPreview.image;return}
  editorPreviews.get(p,base,key).then(image=>{
    if(source!==cropSource)return;
    source.image=image;
    if(drag?.cropEdit)requestPaint();
  }).catch(()=>{ /* The loaded camera image still works for positioning. */ });
}
function drawCrop(d){
  const img=cropSource?.image||currentImage;
  const {w,h,cw,ch,left,top,angle}=cropInfo(img,d.cropEdit);
  const c=$('#photo');
  if(frame){
    // A previous ratio/rotation render or a held comparison may still be visible.
    const previous=frame.edit;
    clearDetail();
    if(!previous||previous.ratio!==d.e.ratio||previous.turn!==d.e.turn){
      c.width=Math.max(1,Math.round(cw));c.height=Math.max(1,Math.round(ch));
      fit();
    }
    $('#before').hidden=true;
    $('[data-act="compare"]').setAttribute('aria-pressed','false');
  }
  const ctx=c.getContext('2d');
  ctx.save();
  ctx.scale(c.width/cw,c.height/ch);
  ctx.translate(w/2-left,h/2-top);
  ctx.rotate(angle+d.cropEdit.turn*Math.PI/2);
  ctx.drawImage(img,-img.width/2,-img.height/2);
  ctx.restore();
}
function syncCropGuides(){
  if(mode()!=='edit'||group!=='crop')cropSource=null;
  $('#guides').hidden=mode()!=='edit'||group!=='crop'||compare||!!mutedTool||!currentImage;
}
async function paint(){
  endLiveEdit();
  // Tool visibility must not wait for a render or a cached grain frame.
  syncCropGuides();
  cancelAnimationFrame(paintRequest);
  if(!currentImage||$('#canvasArea').hidden)return;
  if(compare||mutedTool)$('#layerBox').hidden=true;
  else if(drag?.cropEdit&&drag.e===p.e){drawCrop(drag);return}
  if(drag?.layer&&drag.moved&&drawPlacement()){clearDetail();return}
  if(painting){pending=true;return}
  const job=sequence,revision=editRevision,f=p,original=compare,img=currentImage,omit=mutedTool;
  const review=gradeJob?.after?gradeJob:null;
  const facePreview=drag?.preview;
  const stillCurrent=()=>revision===editRevision&&facePreview===drag?.preview&&review===(gradeJob?.after?gradeJob:null)&&job===sequence&&p===f&&compare===original&&omit===mutedTool&&!$('#canvasArea').hidden;
  painting=true;pending=false;
  try{
    const settings=omit?previewEdit(f.e,omit):{...(facePreview??f.e)};
    // Review images already include grain. For live editing keep both JPEG
    // detail levels clean and composite grain once at the current pixel scale.
    const grain=!original&&!review&&settings.grain>0&&filmPreview.available()?settings:null;
    const neutralGrain=grain||(!settings.grain&&(settings.grain_size||settings.grain_roughness));
    const edit=neutralGrain?{...settings,grain:0,grain_size:0,grain_roughness:0}:settings;
    // Keep one full frame so releasing the eye restores it without rendering twice.
    const key=original||omit||review?null:JSON.stringify(settings);
    const baseKey=key&&edit!==settings?JSON.stringify(edit):key;
    if((grain||frame?.grain)&&baseKey&&fullPreview&&frame?.key===baseKey&&frame.photo===f){
      fullPreview.key=key;
      if(group==='crop'&&mode()==='edit'&&!cropSource)prepareCropSource(edit);
      frame.grain=grain;fit();return;
    }
    let out=img;
    if(review)out=original?review.before:review.after;
    else if(!original&&changed(edit)){
      // The unedited preview may have come from disk. The first edit can
      // still require a full RAW decode, even after the photo is visible.
      if(firstRawEdit){firstRawEdit=false;startRawLoading()}
      out=baseKey&&fullPreview?.baseKey===baseKey?fullPreview.image:await editorPreviews.get(f,edit,baseKey||JSON.stringify(edit));
    }
    if(!stillCurrent())return;
    if(drag?.layer&&drag.moved&&drawPlacement()){clearDetail();return}
    clearDetail();
    if(key)fullPreview={key,baseKey,image:out};
    if(key&&group==='crop'&&mode()==='edit')prepareCropSource(edit);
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
    setFrame(f,original?null:edit,review,grain,baseKey);
    fit();overlay();darkroom.updateLoupe();
  }catch(err){
    if(stillCurrent()){$('#picture').style.visibility='hidden';$('#stage').classList.add('unavailable');toast(String(err))}
  }finally{
    if(job===sequence&&!pending)stopRawLoading();
    painting=false;
    if(pending){pending=false;requestPaint()}
  }
}
const requestPaint=()=>{cancelAnimationFrame(paintRequest);paintRequest=requestAnimationFrame(paint)};
// Register after both the DOM helpers and the session state are initialized.
new ResizeObserver(updateNav).observe($('header nav'));
new ResizeObserver(fit).observe($('#stage'));
function commit(prev){
  endLiveEdit(true);
  if(!prev||JSON.stringify(prev)===JSON.stringify(p.e))return;
  tunePreset(prev,p.e);
  tuneTemplate(prev,p.e);
  const h=historyOf(p);h.past.push(prev);h.future.length=0;
  if(h.past.length>50)h.past.shift();
  indicateChanges();save();drawFlags();updateThumb(p);$('#strip .active')?.replaceWith(tile(p,false));
}
function refreshEdit(prev,history=false){
  // Strokes and their undo/redo change the matte, not the controls. Keep the
  // existing DOM, scroll position and keyboard focus throughout the edit.
  const layer=$('[data-mask-layer][aria-pressed=true]')?.dataset.maskLayer;
  const wide=layer+'_wide';
  const maskOnly=layer&&p.e.mask.length&&prev.mask.length&&layer===activeMaskLayer()&&
    (prev.mask!==p.e.mask||prev.invert!==p.e.invert||prev[wide]!==p.e[wide])&&
    Object.keys(defaults).every(k=>k==='mask'||k==='invert'||k===wide||prev[k]===p.e[k])&&
    prev.presetState===p.e.presetState;
  if(maskOnly){
    if(prev.mask!==p.e.mask||prev.invert!==p.e.invert)drawMaskTiles();
    if(history){indicateChanges();drawFlags()}
    $('[data-act=wideFocus]')?.setAttribute('aria-pressed',p.e[wide]);
    $('[data-act=invert]').setAttribute('aria-pressed',p.e.invert);
    syncBrush();
  }else if(mode()!=='looks'||!refreshLooks(prev,history))panel();
  paint();drawLooks();
}
function adjust(e){
  const prev=p.e;p.e={...(Object.hasOwn(e,'look')?templateBase(prev):prev),...e};compare=false;
  if(Object.hasOwn(e,'look')&&!spektraFilm(e.look))p.e.lab=null;
  if(e.presetState===null)delete p.e.presetState;
  if(e.look&&!spektra)collection='';
  commit(prev);refreshEdit(prev);
}
function undo(redo){
  const {past,future}=historyOf(p),stack=redo?future:past;
  if(!stack.length)return;
  // Drop frames requested before this history jump, but keep rendering live slider drags.
  editRevision++;
  const prev=p.e;
  (redo?past:future).push(prev);p.e=stack.pop();compare=false;browsePhoto=null;
  if(p.e.look||p.e.templateState)collection='';
  if(p.e.templateState){favoritesOnly=false;presetInspector=null}
  save();refreshEdit(prev,true);updateThumb(p);$('#strip .active')?.replaceWith(tile(p,false));
}
$('#right').addEventListener('input',ev=>{
  if(ev.target.dataset.lab){darkroom.input(ev.target);return}
  if(ev.target.id==='templateStrength'){setTemplateStrength(ev.target.valueAsNumber);return}
  if(ev.target.id==='presetStrength'){presetStrength(ev.target.valueAsNumber);return}
  if(ev.target.id==='brush'){brushSize=+ev.target.value;$('#diameter').textContent=brushSize+' %';return}
  if(ev.target.id==='gradColor'){
    compare=false;mark??={...p.e};activateCreative('grad_r');
    Object.assign(p.e,gradRGB(ev.target.value));indicateChanges();requestLiveEdit();return;
  }
  const k=ev.target.dataset.k;if(!k)return;
  compare=false;mark??={...p.e};p.e[k]=+ev.target.value*(maskPrefixes.includes(k)&&p.e[k]<0?-1:1);
  if(Object.hasOwn(maskDefaults,k)){
    syncMaskRows();
    if(displayMask&&!maskPrefixes.includes(k)){
      displayMask=false;$('#mask').hidden=true;$('[data-act=overlay]').setAttribute('aria-pressed','false');
    }
  }
  if(k.startsWith('overlay_'))positionLayerBox();
  if(k==='overlay_opacity')$('#overlayStack [aria-pressed=true] small').textContent=display(k,p.e[k]);
  activateCreative(k);$('#v'+k).textContent=display(k,p.e[k]);indicateChanges();requestLiveEdit(k);
});
$('#right').addEventListener('change',ev=>{
  if(ev.target.dataset.lab){darkroom.finish(ev.target);return}
  if(ev.target.id==='presetStrength'){finishStrength();return}
  if(packSelection(ev.target))return;
  if(ev.target.id==='ageStyle'){adjust(enabledCreative('aging',{age_style:+ev.target.value}));return}
  if(ev.target.id==='packs'){browseLooks(ev.target.value);return}
  commit(mark);mark=null;
});
$('#right').addEventListener('dblclick',e=>{
  if(e.target.matches('input[data-lab]')){darkroom.reset(e.target.dataset.lab);return}
  if(e.target.id==='templateStrength'){resetTemplateStrength();return}
  const k=e.target.dataset.k;if(k)resetSlider(k);
});
function endMiddlePan(){
  if(!drag?.middle)return;
  const stage=$('#stage'),id=drag.pointer;
  drag=null;
  stage.classList.remove('panning');
  if(stage.hasPointerCapture(id))stage.releasePointerCapture(id);
}
function endCrop(cancel=false){
  if(!drag?.crop)return;
  const d=drag,stage=$('#stage');
  drag=null;
  if(stage.hasPointerCapture(d.pointer))stage.releasePointerCapture(d.pointer);
  if(!d.cropEdit||d.e!==p.e)return;
  if(!cancel){p.e=d.cropEdit;commit(d.e)}
  paint();
}
$('#stage').onpointerdown=ev=>{
  if(!currentImage||stroke||drag||busy||!ev.isPrimary)return;
  if(ev.button===1&&ev.target.closest('#picture')){
    ev.preventDefault();
    const stage=ev.currentTarget;
    stage.setPointerCapture(ev.pointerId);
    // Include the automatic centering of portraits in the starting position.
    const start=$('#picture').style;
    drag={middle:true,pointer:ev.pointerId,x:ev.clientX,y:ev.clientY,
      offset:{x:parseFloat(start.left)||0,y:parseFloat(start.top)||0,free:true}};
    stage.classList.add('panning');
    $('#tip').hidden=true;hideFaceHint();
    return;
  }
  if(compare||ev.button!==0)return;
  if(mode()==='edit'&&group==='faces'&&!mutedTool&&!ev.shiftKey&&startFace(ev))return;
  if(ev.target.closest('#layerBox')&&(ev.target.dataset.spin||!(ev.shiftKey&&magnify>1))){startPlacement(ev);return}
  const crop=group==='crop'&&mode()==='edit'&&magnify===1;
  if(!crop&&magnify===1)return;
  ev.currentTarget.setPointerCapture(ev.pointerId);
  drag={crop,x:ev.clientX,y:ev.clientY,e:p.e,offset:{...offset},pointer:ev.pointerId};
};
$('#stage').onpointermove=ev=>{
  if(busy)return;
  if(!drag){hoverFace(ev);return}
  if(drag.middle){
    if(drag.pointer!==ev.pointerId)return;
    if(!(ev.buttons&4)){endMiddlePan();return}
  }
  if(drag.face){moveFace(ev);return}
  if(drag.layer){movePlacement(ev);return}
  const dx=ev.clientX-drag.x,dy=ev.clientY-drag.y;
  if(!drag.crop){offset={...drag.offset,x:drag.offset.x+dx,y:drag.offset.y+dy};fit();return}
  if(ev.pointerId!==drag.pointer||drag.e!==p.e||compare)return;
  const {w,h,cw,ch}=cropInfo(currentImage,p.e);
  const x=w-cw>.001?limit(drag.e.x-dx*cw/$('#picture').clientWidth/(w-cw)):drag.e.x;
  const y=h-ch>.001?limit(drag.e.y-dy*ch/$('#picture').clientHeight/(h-ch)):drag.e.y;
  const last=drag.cropEdit||drag.e;
  if(x===last.x&&y===last.y)return;
  // Invalidate any outstanding slider render before the first local frame.
  if(!drag.cropEdit){editRevision++;drag.cropEdit={...drag.e}}
  drag.cropEdit.x=x;drag.cropEdit.y=y;
  requestPaint();
};
$('#stage').onauxclick=ev=>{if(ev.button===1)ev.preventDefault()};
$('#stage').onpointercancel=ev=>{
  if(drag?.pointer!==ev.pointerId)return;
  if(drag.middle)endMiddlePan();
  else if(drag.crop)endCrop(true);
  else if(drag.face)endFace(true);
  else finishPlacement(true);
};
$('#stage').onlostpointercapture=ev=>{
  if(drag?.middle){if(ev.pointerId===drag.pointer)endMiddlePan();return}
  if(drag?.face){if(ev.pointerId===drag.pointer)endFace();return}
  if(drag?.layer){if(ev.pointerId===drag.pointer)finishPlacement();return}
  if(drag?.crop){if(ev.pointerId===drag.pointer)endCrop();return}
  drag=null;
};
window.addEventListener('blur',()=>{endMiddlePan();endCrop(true);finishPlacement(true)});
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
    await syncUpscales(photos);
    const present=new Set(photos.map(f=>f.id));
    const missing=(old?.photos||[]).filter(f=>!present.has(f.id));
    // Keep old edit recipes even when a drive or part of a folder is missing.
    for(const f of photos)delete f.missing;
    for(const f of missing)f.missing=true;
    const next={id:found.id,name:found.name,path:found.path,expandPairs:!!old?.expandPairs,photos:[...photos,...missing],filter:0,index:Math.max(0,photos.findIndex(f=>f.id===activeId))};
    session.projects=[next,...session.projects.filter(x=>x.id!==found.id)];
    session.mode='grid';dlg.close();await activate(next.id);
    const info=[fileCount(photos.length),found.raw?found.raw+' RAW':'',found.skipped?found.skipped+' nicht lesbar':'',missing.length?missing.length+' ältere Quellen nicht erreichbar':''].filter(Boolean);
    toast(info.join(' · '));
}
function drawFolders(){
  const list=$('#folderList');
  const previous=list.scrollTop;
  list.innerHTML=session.projects.map((folder,i)=>{
    if(!canOpenProject(folder))return '';
    const label=esc(folder.name),active=folder===project;
    return '<div class="folderRow"><button data-project="'+i+'" aria-current="'+active+'" title="'+esc(folder.path)+'">'+
      (folder.remote?'<img src="immich-logo.svg" alt="Immich">':ic('folder',18))+'<span>'+label+'</span><small>'+folder.photos.length+'</small></button>'+
      '<button data-remove="'+i+'" title="Arbeitstisch entfernen" aria-haspopup="dialog" aria-expanded="false" aria-controls="fly" aria-label="Arbeitstisch '+label+' entfernen">'+ic('cross',14)+'</button></div>';
  }).join('');
  list.scrollTop=previous;
}
function help(){
  dialog('PicO · '+appInfo.version,'<p>Ein Klick im Raster öffnet das Foto. Die Bearbeitung bleibt auf diesem Rechner. Zum Aktualisieren eines Ordners einfach denselben Ordner erneut öffnen.</p>'+
    '<p>Über „Kamera abgleichen“ kopierst du neue Fotos auf den Rechner. Mit X sortierst du aus. Mit Entf kannst du einzelne Kameraimporte und KI-Kopien nach Rückfrage in den Papierkorb legen. Die Kamera bleibt unverändert.</p>'+
    '<p>Über „Einstellungen → Paket-Import“ liest du ZIP-Pakete, LUTs, Vorlagen und Bilddateien für alle Arbeitstische ein.</p>'+
    '<p>Halte das Auge neben einem geänderten Werkzeug gedrückt, um das Foto ohne diesen Bereich zu sehen. Ein kurzer Klick schaltet die Vorschau um. Erneut klicken oder Esc beendet den Vergleich.</p>'+
    '<p>Unter „Kreativ“ findest du Bildalterung, Aura und einen Farbverlauf. Mit dem Würfel verteilst du die Alterungsspuren neu. Die Pfeile zeigen, in welche Richtung der Verlauf ausblendet.</p>'+
    [['← →','Blättern'],['A','Auswahl umschalten'],['X','Aussortieren oder zurücklegen'],['T','Tag hinzufügen'],['Mausrad','Am Mauszeiger zoomen'],['Mausrad halten','Ansicht verschieben'],['Leertaste halten','Original ansehen'],['Strg + Z / Y','Bearbeitung zurück / vor'],['Esc','Zum Arbeitstisch']].map(([k,v])=>'<div class="row"><b>'+k+'</b>'+v+'</div>').join('')+
    '<p>Über den orangefarbenen Exportbutton wählst du Immich oder den lokalen Download. Klicke zum Umbenennen oben neben PicO auf den Dateinamen.</p><button class="outline" data-act="settings">Einstellungen</button>');
}
function thumbList(files){
  const box=$('.previews');
  for(const f of files){const im=document.createElement('img');im.title=f.name;box.append(im);bindThumb(im,f)}
}
let cancelled=false;
async function transfer(){
  if(busy||!delivery)return;
  const {local,tagsOnly,matches,duplicates}=delivery,account=local?null:server.account;
  const revision=$('#immRevision')?.value;
  if(matches?.size&&!revision)return;
  const files=delivery.queue||delivery.files;
  if(!files.length)return;
  const tiff=local&&!!$('#exportTiff')?.checked;
  const factor=local?Number($('#exportScale')?.value):1;
  const upscale=factor>1?factor:null;
  const hardware=prefs().hardware;
  const remoteVersion=!local&&$('#immSaveMode')?.value==='version';
  const albums=remoteVersion&&!!$('#immAlbums')?.checked;
  const sourceTags=remoteVersion&&!!$('#immSourceTags')?.checked;
  const attach=tagsOnly||(!local&&!!$('#sendTags')?.checked);
  busy=true;cancelled=false;freezeWorkspace(true);fly.inert=true;
  try{
    const dest=local?await invoke('export_folder'):server.base;
    if(!dest)return;
    $('#deliveryToast')?.remove();
    const rows=[];
    fly.inert=false;
    menu('#share','delivery','<strong>'+(local?'Lokaler Export':tagsOnly?'Tags ergänzen':'Import nach Immich')+'</strong><p id="progress"></p><progress max="'+files.length+'" value="0"></progress>'+
      (upscale?'<button class="outline" data-act="stopUpscale">Abbrechen</button>':
        files.length>1?'<button class="outline" data-act="stop">Nach diesem Foto anhalten</button>':''));
    for(const [i,f] of files.entries()){
      if(cancelled)break;
      const title=(i+1)+' / '+files.length+' · '+f.name;
      const label=$('#progress'),bar=fly.querySelector('progress');
      label.textContent=upscale?'LocalSR wird vorbereitet … '+title:title;
      let active='';
      const progress=upscale?new window.__TAURI__.core.Channel():null;
      if(progress)progress.onmessage=([done,total,device])=>{
        if(bar.value>=i+1)return;
        active=hardware==='auto'||hardware===device?device.toUpperCase():hardware.toUpperCase()+' → '+device.toUpperCase();
        label.textContent='KI '+factor+'× · '+active+' · '+Math.floor(100*done/total)+' % · '+title;
        bar.value=i+done/total;
      };
      try{
        const stackOn=revision==='version'?matches.get(f):null;
        const known=duplicates?.has(f);
        const result=await invoke('deliver',{id:f.id,edit:engineEdit(f,f.e),tags:attach?f.tags:[],account,quality:prefs().quality,suffix:prefs().suffix,tagsOnly:tagsOnly||!!known,tiff,upscale,hardware,progress,version:remoteVersion||!!stackOn,stackOn,albums,sourceTags});
        rows.push({f,result,device:active,failed:false});
      }catch(e){
        if(cancelled&&upscale&&String(e)==='KI-Vergrößerung abgebrochen')break;
        rows.push({f,result:String(e),failed:true});
      }
      bar.value=i+1;
    }
    hideMenu();
    if(!local)filmUploads.refresh(rows);
    showDeliveryToast(local,dest,rows,files.length-rows.length);
  }finally{busy=false;freezeWorkspace(false);fly.inert=false}
}
const lookKeys=['look','lab','amount','curve','heat','tint','vibrance','sat','fade','glow','vignette','grain','grain_size','grain_roughness',...toneKeys,...mixKeys,...lutKeys,...creativeKeys,...overlayKeys];
function batch(){
  const preset=activePreset(p.e),state=p.e.presetState;
  if(!preset)return;
  for(const f of selected()){
    if(f===p)continue;
    const next=withPreset(f.e,preset,state.strength,state.tuning);
    if(JSON.stringify(f.e)===JSON.stringify(next))continue;
    const h=historyOf(f);h.past.push(f.e);h.future.length=0;
    if(h.past.length>50)h.past.shift();
    f.e=next;
    thumbs.delete(f.id);
  }
  save();show();toast('Preset übertragen');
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
  const files=project.photos.filter(f=>!f.missing&&f.flag!==2&&visiblePhoto(f));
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
function selectDetail(sign){
  const k=activeMaskLayer(),old=p.e[k];
  adjust({[k]:Math.sign(old)===sign?0:sign*Math.abs(old||45),[k+'_focus']:'',[k+'_strength']:0,[k+'_wide']:false});
}
function selectFocus(mode){
  const k=activeMaskLayer(),next=p.e[k+'_focus']===mode?'':mode;
  displayMask=false;
  adjust({[k]:0,[k+'_focus']:next,[k+'_strength']:next?(p.e[k+'_strength']||55):0,[k+'_wide']:!!next&&p.e[k+'_wide']});
  $('[data-restore-focus="'+mode+'"]')?.focus({preventScroll:true});
}
const actions={
  resetTemplateStrength,
  resetStrength:()=>{presetStrength(100,true);finishStrength(true)},
  togglePreset:()=>{presetInspector=presetInspector===p?null:p;panel();drawLooks()},
  clearPreset:()=>{hideMenu();adjust({...presetBase(p.e),presetState:null})},
  packSettings:()=>settings('packs'),
  toLuts:()=>showImportedLooks(importedCollection),
  toOverlays:()=>{dlg.close();goToOverlays()},
  toTemplates:()=>showImportedLooks(importedTemplatePack),
  retouch:retouchPanel,generate:generateRetouch,acceptCopy:acceptRetouch,
  gradeForm:()=>{if(!busy&&gradeJob){discardRetouch();gradeForm(gradeJob);paint()}},
  bandreset:()=>resetControls({['h'+band]:0,['s'+band]:0,['l'+band]:0}),
  noLook:()=>resetCategory('look'),
  fine:toggleFine,
  suggest:personMask,
  overlay:()=>{displayMask=!displayMask;syncBrush()},
  focusZoom,
  wideFocus:()=>{
    const key=activeMaskLayer()+'_wide';
    displayMask=false;adjust({[key]:!p.e[key]});
  },
  invert:()=>adjust({invert:!p.e.invert}),
  blur:()=>selectDetail(-1),focus:()=>selectDetail(1),
  clearMask:()=>{displayMask=true;paintMode='add';resetCategory('local')},
  remember,presets,library,more:moreActions,background:backgroundMenu,share:exportMenu,destinations:()=>exportMenu(delivery.single),
  upscaleMenu,startUpscale,resetUpscale,
  copyImage:()=>photoAction('copy_image'),copyPath:()=>photoAction('copy_path'),shareImage:()=>photoAction('share_image'),
  dismiss:()=>hideMenu(true),
  closeDelivery:()=>closeDeliveryToast(),
  includeCurrent:()=>{flag(p,1);exportMenu()},
  camera:()=>cameraMenu('detect'),trashBatch:()=>confirmTrash({batch:true}),trashPhoto:()=>confirmTrash({single:delivery?.single}),
  shotInfo:shotMenu,shotPick:()=>flag(p,1),shotReject:()=>flag(p,2),
  include:()=>{for(const f of project.photos)if(!f.flag&&(f.variant||hasEdits(f)))f.flag=1;show();save();exportMenu()},
  browseImmich,open:openFolder,close:()=>dlg.close(),help,settings,rename:renameDialog,transfer,batch:applyMany,apply:batch,
  import:()=>overview(false),export:()=>overview(true),stop:()=>{cancelled=true},similar:scanSimilar,
  stopUpscale:()=>{cancelled=true;return invoke('stop_upscale')},
  pick:()=>flag(p,1),reject:()=>flag(p,2),prev:()=>step(-1),next:()=>step(1),
  reset:()=>adjust({...neutral(),presetState:null}),undo:()=>undo(false),redo:()=>undo(true),
  tag:()=>addTag(true),inlineTag:()=>addTag(),cube:()=>$('#cube').click(),rotate:()=>adjust({turn:(p.e.turn+1)%4,x:.5,y:.5}),
  compare:()=>{compare=!compare;paint()},
  zoom:zoomMenu,
  fit:()=>{magnify=1;offset={x:0,y:0};fit()}
};
document.addEventListener('click',async ev=>{
  const b=ev.target.closest('button');if(!b)return;
  const d=b.dataset;
  if(d.openExport!=null){
    try{await invoke('open_export',{name:d.openExport})}
    catch(err){toast(String(err))}
    return;
  }
  if(d.preview){
    // Pointer input is handled on press and release. Keyboard activation fires a click.
    if(!ev.detail)previewWithout(mutedTool===d.preview?'':d.preview);
    return;
  }
  if(flyAnchor===b&&!fly.hidden){hideMenu(true);return}
  if(d.act&&['reject','reset','apply','settings','open','similar','help'].includes(d.act))hideFloating();
  if(d.act){try{await actions[d.act]?.()}catch(err){problem(err)}return}
  if(!project)return;
  if(d.sliderHelp){
    menu(b,'sliderHelp','<p role="tooltip">'+esc(sliderHint(d.sliderHelp))+'</p>','slider');
    b.setAttribute('aria-describedby','fly');
    return;
  }
  if(d.dark){try{darkroom.action(b)}catch(err){problem(err)}return}
  if(d.gallery){switchGallery(d.gallery==='spektra');return}
  if(d.tab){changeTab(d.tab);return}
  if(d.layerAction){layerAction(d.layerAction,+d.index);return}
  if(d.texture!=null){useOverlay(+d.texture);return}
  if(d.placement==='turn'){adjust({overlay_rotate:(p.e.overlay_rotate+1)%4});return}
  if(d.placement==='flip'){adjust({overlay_flip:!p.e.overlay_flip});return}
  if(changeCreative(d))return;
  if(d.scale){magnify=+d.scale;offset={x:0,y:0};hideMenu(true);fit();return}
  if(d.suggestTag!=null){applyTag(d.suggestTag);return}
  if(d.resetGroup){resetCategory(d.resetGroup);return}
  if(d.resetKey){resetSlider(d.resetKey);return}
  if(d.maskLayer){
    maskSelection.set(p,d.maskLayer);panel();overlay();
    $('[data-mask-layer="'+d.maskLayer+'"]').focus({preventScroll:true});return;
  }
  if(d.restoreFocus){selectFocus(d.restoreFocus);return}
  if(d.maskEye){
    const key=d.maskEye+'_off';displayMask=false;adjust({[key]:!p.e[key]});return;
  }
  if(d.use&&maskDraft){
    dlg.close();displayMask=d.use!=='defocus';paintMode='add';
    maskSelection.set(p,d.use==='background'?'bg_local':'local');
    adjust({...categoryDefaults('local'),mask:[maskDraft],feather:6,bg_local:d.use==='background'?-45:0,
      local_focus:d.use==='defocus'?'defocus':'',local_strength:d.use==='defocus'?55:0,
      local:d.use==='focus'?55:d.use==='blur'?-45:0});maskDraft=null;return;
  }
  if(d.band!=null){band=+d.band;panel();return}
  if(d.tool){paintMode=d.tool;syncBrush();return}
  if(d.preset!=null){choosePreset(+d.preset);return}
  if(d.drop!=null){presets(+d.drop);return}
  if(d.dropConfirm!=null){removePreset(+d.dropConfirm);return}
  if(d.match!=null){dlg.close();project.filter=0;choose(project.photos[d.match]);return}
  if(d.mode){hideFloating();switchMode(d.mode);return}
  if(d.filter!=null){dlg.close();project.filter=+d.filter;$('#search').value='';show();save()}
  if(d.go!=null)choose(project.photos[d.go]);
  if(d.flag)flag(project.photos[d.idx],+d.flag);
  if(d.project!=null){
    const folder=session.projects[d.project];
    if(folder!==project)await activate(folder.id);
    else hideFloating();
    return;
  }
  if(d.remove!=null){
    confirmWorkspaceRemoval(b,session.projects[d.remove]);
    return;
  }
  if(d.confirm!=null){
    const index=session.projects.findIndex(folder=>folder.id===d.confirm);
    hideMenu();
    if(index<0)return;
    const removed=session.projects.splice(index,1)[0];
    if(removed===project)await activate(session.projects.find(canOpenProject)?.id);else {drawFolders();await save()}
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
dlg.oncancel=e=>{if(busy)e.preventDefault()};
document.addEventListener('keydown',e=>{
  if(!ready||e.defaultPrevented||e.isComposing||busy||dlg.open||!fly.hidden||!p||e.target.isContentEditable||e.target.matches('input:not([type=range]),textarea,select')||e.altKey||e.metaKey)return;
  if(e.key==='Escape'){hideFloating();session.mode='grid';show();save();return}
  if(e.key==='?'){help();return}
  if($('#canvasArea').hidden)return;
  const k=e.key.toLowerCase();
  if(k==='delete'&&canTrashPhoto(p)&&!e.repeat){e.preventDefault();confirmTrash();return}
  if(e.ctrlKey){if(['z','y'].includes(k)){e.preventDefault();undo(k==='y'||e.shiftKey)}return}
  if(k==='t'){
    e.preventDefault();
    if(!e.repeat&&!drag&&!stroke)addTag($('#tagEntry').hidden);
    return;
  }
  if(e.target.matches('input[type=range]')&&k.startsWith('arrow'))return;
  const bind={arrowleft:'prev',arrowright:'next',a:'pick',x:'reject'};
  if(k===' '&&e.target.closest('[data-preview],#deliveryNotice,#lookShelf,[data-slider-help]'))return;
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
    await openPersonalLibrary();
    const saved=await invoke('read_session');
    if(saved){
      session=JSON.parse(saved);
      await syncUpscales(session.projects.flatMap(folder=>folder.photos));
      for(const folder of session.projects)for(const f of folder.photos){f.e=restoreEdit(f.e);f.tags.forEach(tagColor)}
    }
    session.custom=await invoke('list_luts');
    await loadPacks();
    session.favorites??=[];
    session.presets??=[];
    for(const preset of session.presets){
      preset.id??=presetId();
      if(preset.edit?.overlay!=null){
        preset.edit.overlay_free??=false;
        preset.edit.overlay_hidden??=false;
        preset.edit.overlay_below??=[];
        preset.edit.overlay_above??=[];
      }
    }
    libraryKey=currentLibraryKey();
    server=await invoke('server_info');
    applyAccent();applyBackground();await omarchy.start();
    group=session.group??'light';
    await activate(session.active);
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
    const screen=$('#startup');
    screen.classList.add('failed');
    const status=screen.querySelector('[role=status]');
    status.removeAttribute('aria-label');
    status.innerHTML='<b>PicO</b><p>Die lokalen Daten konnten nicht geöffnet werden.</p><p>'+esc(err)+'</p><button class="outline">Erneut versuchen</button>';
    status.querySelector('button').onclick=()=>location.reload();
    return;
  }
  ready=true;$('header [data-act=settings]').disabled=false;
  revealWorkspace();
  await save();
  if(personalLibrary.restored)toast('Persönliche Bibliothek aus OneDrive wiederhergestellt');
  if(prefs().autoUpdate)checkUpdates(true);
})();

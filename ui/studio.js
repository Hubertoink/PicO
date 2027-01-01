'use strict';

// The workspace keeps one anchored menu open at a time.
const fly=document.getElementById('fly');
let flyAnchor,flyEdge,flyAnchorTop;
let delivery=null;
function hideMenu(restore=false){
  if(fly.hidden)return;
  const anchor=flyAnchor;
  anchor?.setAttribute('aria-expanded','false');
  if(flyEdge==='slider')anchor?.removeAttribute('aria-describedby');
  fly.hidden=true;flyAnchor=null;delivery=null;fly.replaceChildren();
  if(restore&&anchor?.isConnected)anchor.focus({preventScroll:true});
}
function hideLibrary(){
  delete $('#left').dataset.view;
  $('#tagEntry').hidden=true;
  $('#tag').value='';
  $('#libraryButton').setAttribute('aria-expanded','false');
  $('#rail [data-act=tag]').setAttribute('aria-expanded','false');
}
function hideFloating(){
  hideMenu();hideLibrary();
}
function placeMenu(){
  if(!flyAnchor?.isConnected){hideMenu();return}
  const a=flyAnchor.getBoundingClientRect();
  flyAnchorTop=a.top;
  const width=fly.offsetWidth,height=fly.offsetHeight,margin=12;
  let left=a.right-width,top=a.bottom+9;
  if(typeof flyEdge==='object'){
    left=a.left+flyEdge.x;
    top=a.top+flyEdge.y;
    if(top+height>innerHeight-margin)top-=height;
  }
  if(flyEdge==='side'){left=(flyAnchor.closest('#left')?.getBoundingClientRect().right??a.right)+12;top=a.top-8}
  if(flyEdge==='beside'){
    const list=flyAnchor.closest('#folderList').getBoundingClientRect();
    const side=flyAnchor.closest('.sidebody').getBoundingClientRect();
    if(!a.width||a.bottom<=Math.max(list.top,side.top)||a.top>=Math.min(list.bottom,side.bottom)){hideMenu();return}
    left=a.right+8;top=a.top-5;
  }
  if(flyEdge==='slider'){
    const row=flyAnchor.parentElement.getBoundingClientRect();
    left=row.left;
    top=row.bottom+4;
    if(top+height>innerHeight-margin)top=row.top-height-4;
  }
  if(flyEdge==='left')left=a.left;
  if(flyEdge==='panel')left=$('#right').getBoundingClientRect().right-width-12;
  if(flyEdge==='above')top=a.top-height-8;
  if(flyEdge==='thumbnail'){
    const strip=$('#strip').getBoundingClientRect();
    if(!busy&&(a.right<=strip.left||a.left>=strip.right)){hideMenu();return}
    left=a.left+(a.width-width)/2;top=a.top-height-12;
  }
  fly.style.left=Math.round(limit(left,margin,innerWidth-width-margin))+'px';
  fly.style.top=Math.round(limit(top,margin,innerHeight-height-margin))+'px';
}
function menu(trigger,kind,content,edge='end'){
  const anchor=typeof trigger==='string'?$(trigger):trigger;
  if(!anchor)return;
  if(!anchor.closest('#left'))hideLibrary();
  if(flyAnchor!==anchor)hideMenu();
  flyAnchor=anchor;flyEdge=edge;
  anchor.setAttribute('aria-expanded','true');
  fly.dataset.menu=kind;fly.innerHTML=content;fly.hidden=false;
  fly.scrollTop=0;placeMenu();
  if(!fly.contains(document.activeElement))fly.querySelector('input:not([type=checkbox]),button:enabled')?.focus({preventScroll:true});
}
function menuTitle(name,back=''){
  return '<div class="flyTitle">'+(back?'<button data-act="'+back+'" title="Zurück">'+ic('back',17)+'</button>':'')+
    '<strong>'+esc(name)+'</strong><button data-act="dismiss" aria-label="Schließen">'+ic('cross',16)+'</button></div>';
}
new ResizeObserver(()=>{if(!fly.hidden)placeMenu()}).observe(fly);
window.addEventListener('resize',()=>{if(!fly.hidden)placeMenu()});
document.addEventListener('scroll',ev=>{
  if(!fly.hidden&&ev.target.contains?.(flyAnchor)){
    // A scroll queued before the click may arrive after the hint opens.
    if(flyEdge==='slider'&&flyAnchor.getBoundingClientRect().top!==flyAnchorTop)hideMenu();
    else placeMenu();
  }
},true);
document.addEventListener('focusin',ev=>{
  if(!busy&&!fly.hidden&&!fly.contains(ev.target)&&!flyAnchor.contains(ev.target))hideMenu();
});
document.addEventListener('pointerdown',ev=>{
  if(busy||dlg.open)return;
  if(!fly.hidden&&(fly.contains(ev.target)||flyAnchor?.contains(ev.target)))return;
  hideMenu();
  if(!ev.target.closest('#left,#libraryButton,#rail [data-act=tag]'))hideLibrary();
},true);
document.addEventListener('keydown',ev=>{
  if(dlg.open)return;
  if(drag?.layer){
    if(ev.key==='Escape')finishPlacement(true);
    ev.preventDefault();return;
  }
  if(ev.key==='Escape'){
    if(!fly.hidden){ev.preventDefault();if(!busy)hideMenu(true)}
    else if($('#deliveryToast')){ev.preventDefault();closeDeliveryToast()}
    else if($('#updateToast')){ev.preventDefault();closeNoticeCard($('#updateToast'))}
    else if($('#left').dataset.view||!$('#tagEntry').hidden){
      ev.preventDefault();
      const btn=$('#left').dataset.view==='tags'?$('#rail [data-act=tag]'):$('#libraryButton');
      hideLibrary();btn.focus();
    }
  }
},true);
function library(){
  const shown=$('#left').dataset.view==='library';
  hideFloating();
  if(!shown){
    $('#left').dataset.view='library';
    $('#libraryButton').setAttribute('aria-expanded','true');
  }
}
function confirmWorkspaceRemoval(anchor,folder){
  const name=esc(folder.name);
  const copies=folder.photos.some(f=>f.variant);
  const loss=copies?'Auswahl, Bearbeitungen und lokale KI-Kopien':'Auswahl und Bearbeitungen';
  menu(anchor,'removeWorkspace',
    '<div role="dialog" aria-labelledby="removeTitle" aria-describedby="removeInfo">'+
    '<strong id="removeTitle"><span title="'+name+'">„'+name+'</span>“ entfernen?</strong>'+
    '<p id="removeInfo">'+loss+' gehen verloren. Die Originale bleiben erhalten.</p>'+
    '<div class="actions"><button data-act="dismiss">Abbrechen</button>'+
    '<button data-confirm="'+esc(folder.id)+'">Entfernen</button></div></div>','beside');
}
function tagSuggestions(){
  const normalize=s=>s.normalize('NFC').toLocaleLowerCase('de');
  const term=normalize($('#tag').value.trim());
  const existing=new Set(p.tags.map(normalize));
  const names=new Map();
  for(const f of project.photos){
    for(const name of f.tags){
      const key=normalize(name);
      if(!existing.has(key)&&key.includes(term))names.set(key,name);
    }
    if(names.size>=8)break;
  }
  $('#tagSuggestions').innerHTML=[...names.values()].slice(0,8).map(name=>
    '<button data-suggest-tag="'+esc(name)+'" style="--pill:'+tagColor(name)+'">'+ic('plus',12)+esc(name)+'</button>').join('');
}
function addTag(fromRail=false){
  if(!p||mode()==='grid')return;
  hideMenu();
  if(fromRail){
    const same=$('#left').dataset.view==='tags';
    hideLibrary();
    if(same)return;
    $('#left').dataset.view='tags';
    $('#rail [data-act=tag]').setAttribute('aria-expanded','true');
  }
  $('#tagEntry').hidden=false;
  tagSuggestions();$('#tag').focus();
}
function applyTag(name){
  const value=name.trim().normalize('NFC');
  if(!value)return;
  if(!p.tags.some(s=>s.localeCompare(value,'de',{sensitivity:'accent'})===0)){
    p.tags.push(value);tagColor(value);save();
  }
  $('#tag').value='';sidebar(false);tagSuggestions();$('#tag').focus();
}
document.getElementById('tagForm').onsubmit=ev=>{
  ev.preventDefault();applyTag($('#tag').value);
};
document.getElementById('tag').oninput=tagSuggestions;
function moreActions(){
  const rejected=discardedPhotos().length;
  menu('[data-act=more]','more',
    (canTrashPhoto(p)?'<button class="menuRow" data-act="trashPhoto">'+ic('trash')+'In den Papierkorb<kbd>Entf</kbd></button>':'')+
    (rejected?'<button class="menuRow" data-act="trashBatch">'+ic('trash')+'Aussortierte entfernen ('+rejected+')</button>':'')+
    '<button class="menuRow" data-act="similar">'+ic('stack')+'Ähnliche Fotos</button>'+
    '<button class="menuRow" data-act="background">'+ic('image')+'Hintergrund'+ic('right',14)+'</button>'+
    '<button class="menuRow" data-act="reset">'+ic('reset')+'Alles zurücksetzen</button>'+
    '<button class="menuRow" data-act="help">'+ic('keyboard')+'Tastenkürzel<kbd>?</kbd></button>'+
    '<div class="photoMeta">'+esc(p.name)+'<br>'+p.w+' × '+p.h+' px · '+esc(p.date)+(p.camera?'<br>'+esc(p.camera):'')+'</div>','side');
}

function zoomMenu(){
  const sizes=[[1,'Einpassen'],[1.5,'1,5 ×'],[2,'2 ×'],[3,'3 ×'],[4,'4 ×']];
  if(frame?.oneToOne>1&&frame.oneToOne<=12)sizes.splice(1,0,[frame.oneToOne,'100 % · 1:1']);
  menu('#zoom','zoom',sizes.map(([value,label])=>
    '<button class="menuRow" data-scale="'+value+'">'+label+(magnify===value?ic('check',16):'')+'</button>').join(''));
}
function backgroundOptions(){
  const modes=Object.entries(backdropModes).map(([id,title])=>
    '<button data-background="'+id+'"><span class="sample"></span>'+title+ic('check',16)+'</button>').join('');
  const tones=Object.entries(backdropTones).map(([id,[title,color]])=>
    '<button data-tone="'+id+'" style="--tone:'+color+'" title="'+title+'" aria-label="'+title+'">'+ic('check',15)+'</button>').join('');
  return '<div class="backdropOptions" role="group" aria-label="Hintergrund">'+modes+
    '<div class="toneRow" role="group" aria-label="Hintergrundfarbe"><span>Farbe</span>'+tones+'</div></div>';
}
function backgroundMenu(){
  menu('[data-act=more]','background',menuTitle('Hintergrund','more')+backgroundOptions(),'side');
  bindBackground(fly);
}
function bindBackground(host){
  const options=host.querySelector('.backdropOptions');
  function refresh(){
    const {background,tone}=prefs();
    options.style.setProperty('--swatch',backdropTones[tone][1]);
    for(const button of options.querySelectorAll('button')){
      const data=button.dataset;
      button.setAttribute('aria-pressed',String(data.background===background||data.tone===tone));
    }
    options.querySelector('.toneRow').hidden=background!=='solid';
  }
  options.onclick=ev=>{
    const button=ev.target.closest('button');
    if(!button)return;
    const {background,tone}=button.dataset;
    if(background)setPref('background',background);
    else setPref('tone',tone);
    applyBackground();refresh();
  };
  refresh();
}
function applyBackground(){
  const {background,tone}=prefs(),root=$('#surround');
  root.dataset.modeBg=background;
  root.style.setProperty('--backdropTone',backdropTones[tone][1]);
  if(currentImage&&document.body.classList.contains('editing'))updateSurround($('#photo'));
}
function updateSurround(image){
  // Use only a small, aspect-correct copy of the displayed preview. Never alter photo data.
  if($('#surround').dataset.modeBg==='solid'||!image.width||!image.height)return;
  const canvas=$('#ambience'),scale=160/Math.max(image.width,image.height);
  const w=Math.max(1,Math.round(image.width*scale)),h=Math.max(1,Math.round(image.height*scale));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  canvas.getContext('2d').drawImage(image,0,0,w,h);
  canvas.classList.add('loaded');
}

const toolTabs={
  basic:{name:'Grundlagen',icon:'light',groups:['light','zones','curve','faces','fx','detail']},
  tones:{name:'Farbe und Farbmischer',icon:'color',groups:['mixer','color','split','balance','dusk']},
  mask:{name:'Lokale Maske',icon:'mask',groups:['local']},
  crop:{name:'Zuschneiden',icon:'crop',groups:['crop']},
  creative:{name:'Kreativ',icon:'creative',groups:[...Object.keys(creativeTools),'overlays']},
  all:{name:'Alle Werkzeuge',icon:'sliders',groups:['crop','light','zones','curve','faces','color','mixer','split','balance','dusk','detail','local','fx',...Object.keys(creativeTools),'overlays','analysis']}
};
function activeTab(){
  const key=session.toolTab;
  if(Object.hasOwn(toolTabs,key)&&(!group||toolTabs[key].groups.includes(group)))return key;
  return Object.keys(toolTabs).find(k=>toolTabs[k].groups.includes(group))||'basic';
}
function changeTab(tab){
  if(!Object.hasOwn(toolTabs,tab))return;
  session.toolTab=tab;
  group=tab==='all'?'':toolTabs[tab].groups[0];
  compare=false;
  panel();$('#right').scrollTop=0;paint();save();
  $('#right [data-tab="'+tab+'"]').focus({preventScroll:true});
}
function toolsPanel(){
  const active=activeTab(),tabs=Object.entries(toolTabs);
  let html='<div class="toolTabs" role="group" aria-label="Werkzeugkategorien">'+tabs.map(([key,t])=>
    '<button data-tab="'+key+'" title="'+t.name+'" aria-label="'+t.name+'" aria-pressed="'+(key===active)+'">'+ic(t.icon,20)+'</button>').join('')+'</div>';
  if(active==='creative')html+='<h3 class="creativeTitle">Kreativ</h3>';
  if(group!=='curve'&&!['mask','crop','creative'].includes(active))html+='<canvas id="hist" width="510" height="144" aria-label="RGB-Histogramm"></canvas>';
  for(const k of toolTabs[active].groups){
    html+='<section><div class="heading"><button class="section" data-group="'+k+'" aria-expanded="'+(group===k)+'">'+ic(({zones:'light',dusk:'light',split:'color',balance:'sliders'})[k]||k,17)+ui[k][0]+
      '<i class="dot" aria-hidden="true"></i>'+ic('down',14)+'</button><button class="revert" data-reset-group="'+k+'" title="'+ui[k][0]+' zurücksetzen" aria-label="'+ui[k][0]+' zurücksetzen">'+ic('reset',16)+'</button>'+
      (k==='analysis'?'':toolEye(k))+'</div>'+
      (group===k?'<div class="controls">'+contents(k)+'</div>':'')+'</section>';
  }
  if(active==='all')html+='<button class="outline" data-act="reset">'+ic('reset',16)+'Alle Änderungen zurücksetzen</button>';
  return html;
}

function remember(){
  menu('#presetMenu','personal',menuTitle('Preset speichern','presets')+
    '<form id="presetForm"><input id="presetName" maxlength="45" placeholder="Name des Presets" aria-label="Name des Presets" required>'+
    '<button class="primary">Speichern</button></form><p>Für alle Arbeitstische. Zuschnitt, Masken und Gesichter bleiben pro Foto erhalten.</p>');
  $('#presetForm').onsubmit=ev=>{
    ev.preventDefault();const name=$('#presetName').value.trim();if(!name)return;
    session.presets.push({id:presetId(),name,edit:presetValues(p.e)});
    hideMenu();save();updatePresetCount();toast('Preset gespeichert · '+name);
  };
}
function updatePresetCount(){
  const btn=$('#presetMenu'),preset=activePreset(p.e);
  btn.title='Eigene Presets ('+session.presets.length+')'+(preset?' · '+preset.name:'');
  btn.setAttribute('aria-label',btn.title);
  btn.classList.toggle('hasPreset',!!preset);
}
function presets(removing=-1){
  const list=session.presets.map((s,i)=>i===removing?
    '<div class="removeLook">„'+esc(s.name)+'“ entfernen?<div class="actions"><button data-act="presets">Zurück</button><button data-drop-confirm="'+i+'">Entfernen</button></div></div>':
    '<div class="preset"><button data-preset="'+i+'" aria-pressed="'+(activePreset(p.e)===s)+'">'+presetPreview(s)+'<span>'+esc(s.name)+'</span></button><button data-drop="'+i+'" title="Preset entfernen" aria-label="Preset entfernen">'+ic('trash',15)+'</button></div>').join('');
  menu('#presetMenu','personal',menuTitle('Eigene Presets ('+session.presets.length+')')+
    (activePreset(p.e)?'<button class="menuRow" data-act="clearPreset">'+ic('reset',16)+'Vor dem Preset</button>':'')+
    (list?'<div class="savedList">'+list+'</div>':'<p>Speichere dein erstes Preset für weitere Fotos.</p>')+
    '<button class="menuRow newPreset" data-act="remember">'+ic('plus',17)+'Preset speichern</button>');
  loadPresetPreviews(fly);
}
function applyMany(){
  const list=selected().filter(f=>f!==p);
  if(!list.length){toast('Markiere weitere Fotos mit A oder im Raster.');return}
  const preset=activePreset(p.e);
  if(!preset)return;
  menu('#right [data-act=batch]','batch',menuTitle('Preset übertragen')+
    '<p>„'+esc(preset.name)+'“ mit '+p.e.presetState.strength+' % auf '+list.length+' weitere ausgewählte Fotos anwenden? '+
    'Zuschnitt und Masken bleiben individuell.</p>'+
    '<div class="actions"><button data-act="dismiss">Zurück</button><button class="primary" data-act="apply">Übertragen</button></div>','above');
}

document.addEventListener('contextmenu',ev=>{
  const tile=ev.target.closest('#strip .tile,#grid .tile');
  const anchor=tile?.closest('#grid')?tile.querySelector('[data-go]'):tile||ev.target.closest('#picture');
  if(!anchor)return;
  ev.preventDefault();
  if(busy||dlg.open||drag||stroke||!project)return;
  const photo=tile?project.photos[anchor.dataset.go]:p;
  if(!photo)return;
  const rect=anchor.getBoundingClientRect();
  const edge=anchor.closest('#strip')?'thumbnail':{x:ev.clientX-rect.left,y:ev.clientY-rect.top};
  exportMenu({photo,anchor,edge});
});
async function photoAction(command){
  const f=delivery?.single?.photo;
  if(!f||busy)return;
  const path=command==='copy_path',share=command==='share_image';
  const args=path?{id:f.id}:{id:f.id,edit:engineEdit(f,f.e),quality:prefs().quality,suffix:prefs().suffix};
  hideMenu();
  busy=true;freezeWorkspace(true);
  const pending=setTimeout(()=>toast(share?'Teilen wird vorbereitet …':'Wird kopiert …'),350);
  try{
    await invoke(command,args);
    if(share)$('#toast').hidden=true;
    else toast(path?'Bildpfad kopiert':'Bild kopiert');
  }finally{
    clearTimeout(pending);busy=false;freezeWorkspace(false);
  }
}
function exportMenu(single=null){
  const files=single?[single.photo]:selected();
  if(!files.length&&p?.remote&&!$('#canvasArea').hidden&&hasEdits(p))files.push(p);
  const n=files.length;
  const title=single?single.photo.name:n?n+(n===1?' Foto ausgewählt':' Fotos ausgewählt'):'Exportieren';
  const disabled=n?'':' disabled';
  const hint=n?'':$('#canvasArea').hidden?'<p>Markiere Fotos im Raster, um sie zu exportieren.</p>':
    '<button class="menuRow newPreset" data-act="includeCurrent">'+ic('heart')+'Aktuelles Foto auswählen</button>';
  const size=single?17:23;
  const actions='<button class="menuRow destination" data-act="import"'+disabled+'><img width="'+size+'" height="'+size+'" alt="" src="immich-logo.svg">'+(n&&files.every(f=>f.remote)?'In Immich speichern':'In Immich importieren')+ic('right',14)+'</button>'+
      '<button class="menuRow destination" data-act="export"'+disabled+'>'+ic('download',size)+'Lokal herunterladen'+ic('right',14)+'</button>'+hint;
  const extras=single?'<button class="menuRow destination" data-act="upscaleMenu"'+(single.photo.missing?' disabled':'')+'>'+ic('stars',size)+'KI-Vergrößerung'+ic('right',14)+'</button>'+
    '<hr><button class="menuRow" data-act="copyImage">'+ic('copy',size)+'Bild kopieren</button>'+
    '<button class="menuRow" data-act="copyPath" '+(single.photo.remote?'disabled title="Immich-Fotos haben keinen lokalen Dateipfad"':single.photo.variant?'disabled title="KI-Kopien haben keinen eigenen Dateipfad"':'title="Pfad zur Originaldatei kopieren"')+'>'+ic('path',size)+'Bildpfad kopieren</button>'+
    '<button class="menuRow" data-act="shareImage" title="App zum Teilen auswählen">'+ic('send',size)+'Teilen …</button>'+
    (localPhoto(single.photo)?'<hr><button class="menuRow" data-act="trashPhoto">'+ic('trash',size)+'Bild entfernen …</button>':''):'';
  const more=!single&&project.photos.filter(f=>!f.flag&&(f.variant||hasEdits(f))).length;
  menu(single?.anchor||'#share',single?'photoExport':'export',menuTitle(title)+actions+extras+(more?'<button class="menuRow newPreset" data-act="include">'+ic('plus',16)+'Bearbeitete hinzufügen ('+more+')</button>':''),single?.edge);
  if(single)fly.querySelector('.flyTitle strong').title=title;
  delivery={single,files};
}
function singleSummary(f,description){
  const format=f.upscale?'KI · '+f.upscale+'× · JPEG '+prefs().quality+' %':f.raw?'RAW → JPEG '+prefs().quality+' %':hasEdits(f)?'Bearbeitet · JPEG '+prefs().quality+' %':f.variant?'KI-Kopie':'Original';
  return '<div class="singleSummary"><div class="previews"></div><div><strong title="'+esc(f.name)+'">'+esc(f.name)+'</strong><span>'+(description||format)+'</span></div></div>';
}
async function overview(local=false){
  const {single,files:picks}=delivery;
  const n=picks.filter(f=>f.raw||f.variant||hasEdits(f)).length;
  if(!picks.length){exportMenu();return}
  delivery.local=local;
  delivery.tagsOnly=false;
  const tagged=picks.some(f=>f.tags.length);
  const remote=!local&&server;
  const fromImmich=remote&&picks.every(f=>f.remote===remote.account);
  const canStack=fromImmich&&picks.every(f=>hasEdits(f));
  const check=remote?picks.filter(f=>!f.remote):[];
  const confirm=local?'Zielordner wählen':fromImmich?'In Immich speichern':server?'Jetzt importieren':'Immich einrichten';
  const info=local?(single?'<p>Volle Auflösung. Vorhandene Dateien bleiben erhalten.</p>':'<p>Volle Auflösung. Gleiche Dateinamen erhalten eine Nummer. Tags bleiben in PicO.</p>'):
    remote?'<p>Ziel · '+esc(server.base)+'</p>'+
      (tagged?(server.tags?'<label class="opt"><input id="sendTags" type="checkbox"'+(prefs().tags?' checked':'')+'>'+(fromImmich?'PicO-Tags ergänzen':'Tags auch bei vorhandenen Fotos ergänzen')+'</label>':'<p class="note">Die Verbindung erlaubt nur Fotos. Tags bleiben lokal.</p>'):'')+
      '<p>Originale können Standortdaten enthalten.</p>':
      '<p>Verbinde PicO mit Immich. Danach kannst du den Import hier bestätigen.</p>';
  const summary=single?singleSummary(single.photo):
    '<div class="previews"></div><strong>'+esc(project.name)+' · <span id="exportCount">'+picks.length+(picks.length===1?' Foto':' Fotos')+'</span></strong>'+
    '<div id="outputCounts"><div class="row">Unveränderte Originale <b>'+(picks.length-n)+'</b></div><div class="row">Entwickelt oder KI-Kopie <b>'+n+'</b></div>'+
    (picks.some(f=>f.raw||hasEdits(f))?'<div class="row">JPEG-Qualität <b>'+prefs().quality+' %</b></div>':'')+'</div>';
  const versionPicker=canStack?'<div class="immSave"><select id="immSaveMode" aria-label="In Immich speichern"><option value="version">Als Hauptbild stapeln</option><option value="copy">Als Kopie speichern</option></select>'+
    '<div id="immStackNote"><p>Das Original bleibt im Stapel. Das neue Bild wird zum Titelbild.</p>'+
    '<label class="opt"><input type="checkbox" id="immAlbums">Alben übernehmen, auch geteilte</label>'+
    (server.tags?'<label class="opt"><input type="checkbox" id="immSourceTags">Immich-Tags übernehmen</label>':'')+'</div></div>':'';
  const formats=local?'<label class="exportScale">Auflösung<select id="exportScale">'+
    '<option value="1">'+(picks.some(f=>f.upscale)?'Aktuelle Größe':'Originalgröße')+'</option><option value="2">KI · 2×</option><option value="4">KI · 4×</option></select></label>'+
    '<label class="opt"><input type="checkbox" id="exportTiff">Als TIFF exportieren</label>':'';
  menu(single?.anchor||'#share',single?'photoDelivery':'delivery',menuTitle(local?'Lokal herunterladen':fromImmich?'In Immich speichern':'In Immich importieren','destinations')+summary+versionPicker+
    formats+
    '<div class="deliveryInfo">'+(check.length?'<p role="status">PicO prüft frühere Uploads …</p>':info)+'</div>'+
    '<button class="primary deliver" data-act="'+(local||remote?'transfer':'settings')+'"'+(check.length?' disabled':'')+'>'+confirm+'</button>',single?.edge);
  thumbList(picks);
  if(canStack){
    const select=$('#immSaveMode');
    select.onchange=()=>{
      $('#immStackNote').hidden=select.value!=='version';
      $('#fly .deliver').textContent=select.value==='version'?'Als Hauptbild speichern':'Als Kopie speichern';
      placeMenu();
    };
    select.onchange();
  }
  if(local){
    const format=$('.singleSummary span'),label=format?.textContent,scale=$('#exportScale'),tiff=$('#exportTiff');
    const details=fly.querySelector('.deliveryInfo'),button=fly.querySelector('.deliver');
    scale.onchange=tiff.onchange=()=>{
      const factor=Number(scale.value),ai=factor>1;
      const type=tiff.checked?'TIFF · 8 Bit':'JPEG '+prefs().quality+' %';
      if(format)format.textContent=ai?type:tiff.checked?'TIFF · verlustfrei':label;
      else $('#outputCounts').hidden=tiff.checked||ai;
      button.disabled=false;
      if(!ai){details.innerHTML=info;return}
      const sizes=picks.filter(f=>f.w&&f.h).map(f=>{
        const {cw,ch}=cropInfo({width:f.w,height:f.h},f.e);
        return [Math.max(1,Math.round(cw))*factor,Math.max(1,Math.round(ch))*factor];
      });
      const large=sizes.filter(([w,h])=>tooLargeForUpscale(w,h)).length;
      const size=picks.length===1&&sizes.length?'ca. '+sizes[0].join(' × ')+' px':'';
      const output=[size,format?'':type].filter(Boolean).join(' · ');
      const note=large?(picks.length>1?large+' von '+picks.length+' zu groß. ':'')+
        'Max. 120 MP und 65.535 px pro Seite. Wähle einen kleineren Ausschnitt oder eine geringere Auflösung.':
        'LocalSR Photo S · '+upscaleDevices[prefs().hardware]+'. Große Fotos können mehrere Minuten dauern.';
      details.innerHTML=(output?'<p>'+output+'</p>':'')+'<p role="status">'+note+'</p>';
      button.disabled=large>0;
    };
  }
  if(check.length)await reviewUploads(check,picks,remote,info);
}
async function reviewUploads(check,picks,remote,info){
  const details=fly.querySelector('.deliveryInfo'),button=fly.querySelector('.deliver');
  const matches=new Map(),duplicates=new Map(),errors=new Map(),unmatched=[];
  const images=[...fly.querySelectorAll('.previews img')],previews=fly.querySelector('.previews');
  const single=picks.length===1,summary=$('#exportCount');
  delivery.matches=matches;
  delivery.duplicates=duplicates;
  const inspect=async f=>{
    const {tags,base}=await invoke('immich_status',{id:f.id,edit:engineEdit(f,f.e),account:remote.account,quality:prefs().quality});
    if(tags!=null)duplicates.set(f,tags);
    else if(base&&hasEdits(f))matches.set(f,base);
    else if(!base)unmatched.push(f);
  };
  for(const [i,f] of check.entries()){
    if(!single)details.firstChild.textContent='Prüfe frühere Uploads · '+(i+1)+' / '+check.length;
    try{await inspect(f)}catch(error){errors.set(f,String(error))}
    if(!details.isConnected)return;
  }
  details.innerHTML='<div class="revisionCheck"></div>'+info;
  const review=details.firstChild;
  function render(){
    if(single&&duplicates.size){
      const f=picks[0],tags=duplicates.get(f);
      const missing=remote.tags&&f.tags.some(tag=>!tags.includes(tag));
      details.innerHTML='<p>Ziel · '+esc(remote.base)+'</p><p class="alreadySent" role="status">Diese Fassung wurde bereits an Immich übertragen.</p>';
      delivery.tagsOnly=missing;
      button.textContent=missing?'Nur Tags ergänzen':'Schließen';
      if(!missing)button.dataset.act='dismiss';
      button.disabled=false;
      return;
    }
    const count=matches.size,known=duplicates.size,fresh=picks.length-count-known-errors.size;
    const revision=$('#immRevision')?.value,withNew=$('#immNew')?.checked,withKnown=$('#immKnown')?.checked;
    const label=n=>n+(n===1?' Foto':' Fotos');
    const counts=$('#outputCounts');
    if(counts&&(known||count||errors.size))counts.hidden=true;
    review.innerHTML=(count?'<div class="immSave"><strong class="alreadySent">'+label(count)+' seit dem Upload bearbeitet</strong>'+
      '<div class="revisionNames">'+[...matches.keys()].map(f=>esc(f.name)).join('<br>')+'</div>'+
      '<select id="immRevision" aria-label="Bearbeitete Fotos mit früherem Upload">'+(single?'<option value="">Aktion wählen …</option>':'')+
      '<option value="version">Als Hauptbild stapeln</option><option value="copy">Separat hochladen</option><option value="skip">Überspringen</option></select>'+
      '<p id="revisionHint"></p></div>':'')+
      (count&&fresh?'<label class="opt"><input id="immNew" type="checkbox" checked>'+label(fresh)+' ohne früheren Upload</label>':'')+
      (known?'<p>'+label(known)+' bereits übertragen. PicO lädt diese Fassungen nicht erneut hoch.</p>'+
        '<label class="opt"><input id="immKnown" type="checkbox">Auch diese Fotos prüfen'+(remote.tags&&picks.some(f=>duplicates.has(f)&&f.tags.length)?' und ggf. Tags ergänzen':'')+'</label>':'')+
      (errors.size?'<p role="alert">Nicht geprüft und ausgelassen<br>'+[...errors].map(([f,e])=>esc(f.name)+' · '+esc(e)).join('<br>')+'</p>':'');
    const select=$('#immRevision'),includeKnown=$('#immKnown'),includeNew=$('#immNew');
    if(select&&!single)select.value=revision||(remote.stacking?'version':'copy');
    if(includeNew)includeNew.checked=withNew!==false;
    if(includeKnown)includeKnown.checked=!!withKnown;
    function update(){
      const include=f=>!errors.has(f)&&(duplicates.has(f)?includeKnown.checked:matches.has(f)?select.value!=='skip':includeNew?.checked!==false);
      const files=delivery.queue=picks.filter(include);
      for(const img of images){
        img.hidden=!include(img.photo);
        img.classList.toggle('revised',matches.has(img.photo));
      }
      previews.hidden=!files.length;
      const total=files.length,upload=total-(includeKnown?.checked?known:0);
      if(summary&&!single)summary.textContent=upload+' von '+label(picks.length)+' zum Upload';
      if(select)$('#revisionHint').textContent=select.value==='copy'?'Die neue Fassung erscheint als eigenes Foto.':
        select.value==='skip'?'Die Änderungen bleiben in PicO.':'Beim Stapeln bleibt die vorige Fassung erhalten.';
      button.disabled=!!select&&!select.value;
      button.dataset.act=total?'transfer':'dismiss';
      button.textContent=!total?'Schließen':!upload?'Vorhandene Fotos prüfen':single?'Jetzt importieren':
        label(upload)+(select?.value==='version'&&upload===count?' importieren und stapeln':' importieren');
      placeMenu();
    }
    review.onchange=update;
    update();
  }
  render();
  if(!unmatched.length)return;
  const lookup=document.createElement('button');
  lookup.className='outline';
  lookup.textContent='Originale in Immich suchen ('+unmatched.length+')';
  lookup.title='Nur Prüfsummen der Originaldateien an Immich senden';
  details.insertBefore(lookup,review.nextSibling);
  lookup.onclick=async()=>{
    button.disabled=lookup.disabled=true;
    review.inert=true;
    lookup.textContent='Immich prüft die Originale …';
    let found=0;
    try{
      for(let start=0;start<unmatched.length;start+=100){
        const batch=unmatched.slice(start,start+100);
        const bases=await invoke('immich_originals',{account:remote.account,ids:batch.map(f=>f.id)});
        if(!details.isConnected)return;
        for(const [i,base] of bases.entries()){
          if(!base)continue;
          found++;
          const f=batch[i];
          if(hasEdits(f))matches.set(f,base);
          else if(!f.raw)duplicates.set(f,[]);
        }
      }
      lookup.replaceWith(document.createTextNode('Originale geprüft · '+found+' gefunden'));
    }catch(error){lookup.replaceWith(document.createTextNode('Abgleich fehlgeschlagen · '+error))}
    finally{if(details.isConnected){review.inert=false;render()}}
  };
}
function freezeWorkspace(locked){
  $('header').inert=locked;
  $('#layout').inert=locked;
}

function closeNoticeCard(card){
  if(!card||card.inert)return;
  if(card.contains(document.activeElement))$(card.id==='updateToast'?'header [data-act=settings]':'#share').focus({preventScroll:true});
  card.inert=true;
  if(matchMedia('(prefers-reduced-motion: reduce)').matches)card.remove();
  else card.classList.add('leaving');
}
function mountNotice(card){
  card.classList.add('noticeCard');
  card.onanimationend=e=>{
    if(e.animationName==='deliveryTimer')closeNoticeCard(card);
    if(e.animationName==='deliveryOut')card.remove();
  };
  document.getElementById(card.id)?.remove();
  $('#deliveryNotice').append(card);
}
function closeDeliveryToast(){closeNoticeCard($('#deliveryToast'))}
function showDeliveryToast(local,destination,rows,openCount){
  const failed=rows.filter(r=>r.failed).length;
  const repeated=local?0:rows.filter(r=>!r.failed&&r.result.startsWith('schon')).length;
  const sent=rows.length-failed-repeated;
  const tagged=!local&&rows.some(r=>!r.failed&&r.result.includes('Tags ergänzt'));
  const warning=failed>0||openCount>0;
  const target=local?'Lokaler Export':'Immich';
  const title=warning?target+' · '+(openCount?'Angehalten':failed+' Fehler'):
    sent?sent+(sent===1?' Foto':' Fotos')+(local?' lokal exportiert':' an Immich übertragen'):
    repeated+(repeated===1?' Foto bereits in Immich':' Fotos bereits in Immich');
  const stats=[];
  if(warning)stats.push(sent+(local?' exportiert':' übertragen'));
  if(repeated&&(sent||warning))stats.push(repeated+' bereits vorhanden');
  if(openCount&&failed)stats.push(failed+' Fehler');
  if(openCount)stats.push(openCount+' offen');
  if(tagged)stats.push('Tags ergänzt');

  const card=document.createElement('div');
  card.id='deliveryToast';
  card.className=warning?'attention':'success';
  card.innerHTML='<div class="deliveryHeadline">'+ic(warning?'info':'pick',24)+
    '<strong>'+esc(title)+'</strong></div>'+
    '<button class="noticeClose" data-act="closeDelivery" aria-label="Meldung schließen">'+ic('cross',16)+'</button>'+
    '<details><summary>'+(stats.length?'<span>'+stats.join(' · ')+'</span>':'')+
    '<span>Details '+ic('down',13)+'</span></summary>'+
    '<div class="results"><p>'+esc(destination)+'</p>'+
    rows.map(r=>{
      const source='<b>'+esc(r.f.name)+'</b>';
      if(!local||r.failed)return '<div class="'+(r.failed?'note':'')+'">'+source+'<span>'+esc(r.result)+'</span></div>';
      const name=esc(r.result);
      return '<button data-open-export="'+name+'" title="In der Standard-App öffnen" aria-label="'+name+' öffnen">'+
        source+'<span>'+name+'</span>'+(r.device?' · '+esc(r.device):'')+'</button>';
    }).join('')+
    (failed&&!local?'<p>Beim Wiederholen überspringt PicO bestätigte Uploads und versucht fehlende Tags erneut.</p>':'')+
    '</div></details>';
  mountNotice(card);
}


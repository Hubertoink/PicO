'use strict';

let upscaleSerial=0;
const hasEdits=f=>!!f.upscale||changed(f.e);
const originalSize=f=>[f.w/(f.upscale||1),f.h/(f.upscale||1)];
const tooLargeForUpscale=(w,h)=>w*h>120000000||Math.max(w,h)>65535;

function setWorkingSize(f,size){
  const [w,h,factor]=size||originalSize(f);
  f.w=w;f.h=h;
  if(factor)f.upscale=factor;
  else delete f.upscale;
}
// The database is authoritative even if the app closed between accepting
// the pixels and saving the editor session, or a folder was scanned again.
async function syncUpscales(photos){
  const sizes=await invoke('upscale_sizes');
  for(const f of photos)if(f.upscale||sizes[f.id])setWorkingSize(f,sizes[f.id]);
}
function refreshWorkingPhoto(f,size){
  editorPreviews.clear();
  setWorkingSize(f,size);
  thumbs.delete(f.id);loading.delete(f.id);
  if(mode()==='grid')$('#grid [data-go="'+f.idx+'"]')?.closest('.tile').replaceWith(tile(f,true));
  else if(f===p)show(true);
  else $('#strip [data-go="'+f.idx+'"]')?.replaceWith(tile(f,false));
  save();
  toast(size?'KI-Vergrößerung übernommen · '+f.w+' × '+f.h+' px':'Original wiederhergestellt');
}
function upscaleMenu(){
  const {single}=delivery,f=single.photo;
  const [w,h]=originalSize(f);
  const label=f.upscale?'KI · '+f.upscale+'×':'Original';
  const options=[2,4].map(factor=>{
    const disabled=tooLargeForUpscale(w*factor,h*factor);
    return '<option value="'+factor+'"'+(disabled||factor===f.upscale?' disabled':'')+'>'+factor+'×'+
      (disabled?' · zu groß':factor===f.upscale?' · aktiv':'')+'</option>';
  }).join('');
  menu(single.anchor,'photoDelivery',menuTitle('KI-Vergrößerung','destinations')+
    singleSummary(f,label+' · '+f.w+' × '+f.h+' px')+
    '<label class="exportScale">Vergrößerung<select id="workingScale">'+options+'</select></label>'+
    '<p id="workingSize" role="status"></p><p>PicO vergrößert das Original lokal und wendet deine Bearbeitungen danach an. Die Originaldatei bleibt erhalten.</p>'+
    (f.raw?'<p>Die KI arbeitet mit 8 Bit. Zum Entwickeln in 16 Bit kannst du zum RAW zurückkehren.</p>':'')+
    '<button class="primary deliver" data-act="startUpscale">Vergrößern und vergleichen</button>'+
    (f.upscale?'<button class="menuRow" data-act="resetUpscale">'+ic('reset',16)+'Zurück zum Original</button>':''),single.edge);
  thumbList([f]);
  const select=$('#workingScale'),start=$('[data-act=startUpscale]');
  select.onchange=()=>{
    const factor=+select.value;
    start.disabled=!factor;
    $('#workingSize').textContent=factor?w*factor+' × '+h*factor+' px · '+upscaleDevices[prefs().hardware]:
      'Keine weitere Vergrößerung möglich. Maximal 120 MP und 65.535 px pro Seite.';
  };
  select.onchange();
}
function resetUpscale(){
  const {single}=delivery,f=single.photo;
  if(busy||!f.upscale)return;
  menu(single.anchor,'photoDelivery',menuTitle('Zurück zum Original?','upscaleMenu')+
    '<p>PicO entfernt die KI-Vergrößerung von „'+esc(f.name)+'“. Deine Bearbeitungen bleiben erhalten.</p>'+
    '<button class="primary deliver" id="restoreOriginal">Original verwenden</button>',single.edge);
  $('#restoreOriginal').onclick=async()=>{
    busy=true;freezeWorkspace(true);hideMenu();
    try{
      await invoke('reset_upscale',{id:f.id});
      refreshWorkingPhoto(f,null);
    }catch(err){problem(err)}
    finally{busy=false;freezeWorkspace(false)}
  };
}
// Keep the editor mounted so the same photo, zoom, panels and grid scroll
// position are available immediately when the comparison ends.
async function startUpscale(){
  const {photo:f,anchor}=delivery.single,factor=+$('#workingScale').value;
  if(!factor||busy)return;
  const id=f.id,serial=++upscaleSerial,edit=engineEdit(f,f.e);
  const finish=accept=>invoke('finish_upscale',{id,serial,accept});
  const [w,h]=originalSize(f),{cw,ch}=cropInfo({width:w*factor,height:h*factor},f.e);
  const view=$('#upscaleView'),info=$('#upscaleInfo'),actions=$('#upscaleActions');
  const grid=mode()==='grid',strip=$('#strip'),glow=$('#aiGlow');
  const priorName=$('#name').textContent,scroll=strip.scrollLeft;
  const locked=$$('header nav,#nameButton,#layout>aside,#rail,#film>button,#strip,#overview').filter(el=>!el.inert);
  const urls=[];
  const photoUrl=bytes=>{
    const url=URL.createObjectURL(new Blob([bytes],{type:'image/jpeg'}));
    urls.push(url);return url;
  };
  busy=true;cancelled=false;
  hideFloating();
  $('#toast').hidden=true;
  for(const el of locked)el.inert=true;
  view.hidden=info.hidden=actions.hidden=false;
  document.body.classList.add('upscaling');
  $('#name').textContent=f.name;
  if(grid){
    $('#canvasArea').hidden=false;
    strip.replaceChildren(...filtered().map(photo=>tile(photo,false)));
  }
  const active=strip.querySelector('.active'),target=strip.querySelector('[data-go="'+f.idx+'"]');
  active?.classList.remove('active');
  target?.classList.add('active');
  if(grid)target?.scrollIntoView({block:'nearest',inline:'center'});
  view.innerHTML=comparisonView();
  info.innerHTML='<strong>'+ic('stars',16)+'KI-Vergrößerung · '+factor+'×</strong>'+
    '<span role="status">Vorschau wird geladen …</span><progress></progress>';
  actions.innerHTML='<button id="discardUpscale" title="Abbrechen (Esc)">Abbrechen</button>'+
    '<button class="primary" id="acceptUpscale" hidden>'+ic('check',16)+'Übernehmen</button>';
  const wipe=view.querySelector('.wipe'),before=$('#beforePhoto'),after=$('#afterPhoto');
  const bar=info.querySelector('progress'),label=info.querySelector('[role=status]');
  const choices=view.querySelector('.chooseView'),discard=$('#discardUpscale'),accept=$('#acceptUpscale');
  $('.topActions').append(choices);
  wipe.append(glow);
  glow.hidden=false;
  view.setAttribute('aria-busy','true');
  wipe.style.setProperty('--ratio',cw/ch);
  wipe.style.setProperty('--pos','100%');
  wipe.style.visibility='hidden';
  choices.hidden=$('#split').hidden=view.querySelector('.divider').hidden=true;
  discard.focus({preventScroll:true});
  discard.onclick=()=>{
    cancelled=true;discard.disabled=true;label.textContent='Wird abgebrochen …';
    invoke('stop_upscale').catch(err=>toast(String(err)));
  };
  const escape=ev=>{
    if(ev.key!=='Escape')return;
    ev.preventDefault();ev.stopPropagation();
    if(!ev.repeat)discard.click();
  };
  window.addEventListener('keydown',escape,true);
  let size,disconnect;
  try{
    before.src=photoUrl(await invoke('preview',{id,size:8192,edit}));
    await before.decode();
    if(cancelled)return;
    wipe.style.visibility='';
    updateSurround(before);
    label.textContent='LocalSR wird vorbereitet …';
    const progress=new window.__TAURI__.core.Channel();
    progress.onmessage=([done,total,device])=>{
      if(cancelled)return;
      bar.value=done/total;
      label.textContent=done===total?'Vergleich wird vorbereitet …':device.toUpperCase()+' · '+Math.floor(100*done/total)+' %';
    };
    const result=await invoke('prepare_upscale',{id,serial,factor,edit,hardware:prefs().hardware,progress});
    if(cancelled)return;
    after.src=photoUrl(result);
    await after.decode();
    if(cancelled)return;
    disconnect=initComparison();
    glow.hidden=bar.hidden=true;
    view.setAttribute('aria-busy','false');
    label.title='Auflösung vor dem Zuschnitt';
    label.textContent=f.w+' × '+f.h+' → '+w*factor+' × '+h*factor+' px';
    choices.hidden=$('#split').hidden=accept.hidden=false;
    discard.textContent='Verwerfen';discard.title='Verwerfen (Esc)';
    accept.title='In PicO übernehmen. Die Originaldatei bleibt erhalten.';
    while(await new Promise(resolve=>{
      discard.onclick=()=>resolve(false);
      accept.onclick=()=>resolve(true);
    })){
      discard.disabled=accept.disabled=true;
      accept.textContent='Wird gespeichert …';
      try{size=await finish(true);break}
      catch(err){
        toast(String(err));accept.textContent='Übernehmen';
        discard.disabled=accept.disabled=false;
      }
    }
  }catch(err){
    if(!cancelled)throw err;
  }finally{
    window.removeEventListener('keydown',escape,true);
    disconnect?.();
    for(const url of urls)URL.revokeObjectURL(url);
    glow.hidden=true;
    view.removeAttribute('aria-busy');
    $('#picture .sourceInfo').before(glow);
    choices.remove();
    for(const el of [view,info,actions]){el.replaceChildren();el.hidden=true}
    target?.classList.remove('active');
    active?.classList.add('active');
    if(grid){
      $('#canvasArea').hidden=true;
      strip.replaceChildren();
    }
    strip.scrollLeft=scroll;
    $('#name').textContent=priorName;
    document.body.classList.remove('upscaling');
    for(const el of locked)el.inert=false;
    busy=false;
    updateNav();
    if(!grid)fit();
    if(mode()!=='grid'&&currentImage)updateSurround($('#photo'));
    if(anchor.isConnected)anchor.focus({preventScroll:true});
    if(!size)await finish(false);
  }
  if(size)refreshWorkingPhoto(f,size);
}

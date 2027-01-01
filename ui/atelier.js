// The same tag has the same color in every folder, including after a restart.
const tagPalette=['#ffbbbe','#ffceaa','#f9e2a2','#c6e8aa','#a4e7ca','#a9e3ea','#b8d7ff','#cdbfff','#e5bff3','#f7bedd'];
function tagColor(name){
  const key='@'+name.normalize('NFC').toLocaleLowerCase('de');
  const colors=session.tagColors??={};
  if(!Number.isInteger(colors[key])||!tagPalette[colors[key]]){
    const used=new Set(Object.values(colors));
    const remaining=tagPalette.map((_,i)=>i).filter(i=>!used.has(i));
    colors[key]=remaining.length?remaining[Math.floor(Math.random()*remaining.length)]:Math.floor(Math.random()*tagPalette.length);
  }
  return tagPalette[colors[key]];
}
function categoryKeys(name){
  if(name==='kiFocus')return [activeMaskLayer()+'_strength'];
  if(name==='curve')return ['curve'];
  if(name==='faces')return ['faces','face_light','face_size'];
  if(name==='overlays')return overlayKeys;
  if(name==='look')return ['look','amount','lab',...lutKeys];
  if(Object.hasOwn(creativeTools,name))return creativeKeys.filter(k=>creativeOwner(k)===name);
  if(name==='crop')return ['turn','zoom','angle','ratio','x','y'];
  if(name==='mixer')return mixKeys;
  if(name==='local')return maskKeys;
  if(name==='fine')return lutKeys;
  return ui[name].slice(1).map(row=>row[0]);
}
function nonDefault(k){
  return Array.isArray(defaults[k])?p.e[k].length>0:p.e[k]!==defaults[k];
}
function categoryDefaults(name){
  const values=neutral();
  return Object.fromEntries(categoryKeys(name).map(k=>[k,values[k]]));
}
function resetSlider(k){
  if($('#templateStrength')&&$('#fineControls #control-'+k))resetTemplateTuning(k);
  else resetControls({[k]:defaults[k]});
}
function resetCategory(name){
  if(name==='fine'&&$('#templateStrength')){resetTemplateTuning();return}
  const values=categoryDefaults(name);
  if(name==='look')adjust(values);
  else resetControls(values,name);
}
function resetControls(values,category){
  const prev=p.e;
  p.e={...prev,...values};
  compare=false;
  commit(prev);
  // Removing a mask, face list or overlay stack changes the available tools.
  // Keep the section itself mounted so its opening animation never replays.
  const controls=$('#right .controls');
  if(controls&&category===group&&['local','faces','overlays'].includes(group)){
    controls.innerHTML=contents(group);
    if(group==='faces')initFaceTools();
    if(group==='overlays')positionLayerBox();
  }else{
    for(const input of $$('#right input[data-k]')){
      const k=input.dataset.k;
      if(!Object.hasOwn(values,k)||prev[k]===p.e[k])continue;
      if(maskPrefixes.includes(k)){
        input.closest('.slider').remove();
        for(const button of $$('.maskAdjust [data-act=blur],.maskAdjust [data-act=focus]'))button.setAttribute('aria-pressed','false');
        continue;
      }
      returnThumb(input,p.e[k]);
      $('#v'+k).textContent=display(k,p.e[k]);
    }
    if($('#maskLayers'))syncMaskRows();
    if('ratio' in values)for(const b of $$('[data-ratio]'))b.setAttribute('aria-pressed',+b.dataset.ratio===p.e.ratio);
    if('curve' in values)$('#curveGraph')?.redraw();
    if($('#overlayStack')){
      const opacity=$('#overlayStack [aria-pressed=true] small');
      if(opacity)opacity.textContent=display('overlay_opacity',p.e.overlay_opacity);
      positionLayerBox();
    }
  }
  paint();drawLooks();
}

// Only the large preview reads this state. Edits, history and exports stay intact.
let mutedTool='',eyePress=null;
function toolName(name){
  if(name==='kiFocus')return 'KI-Fokus';
  if(name==='fine')return 'Feinabstimmung';
  if(name==='look')return 'Look';
  return ui[name][0];
}
function toolEye(name){
  const label=toolName(name)+' ausblenden';
  return '<button class="toolEye" data-preview="'+name+'" aria-pressed="false" aria-label="'+label+'" title="'+label+' · Klicken oder gedrückt halten">'+ic('eye',17)+ic('eyeOff',17)+'</button>';
}
function previewEdit(e,name){
  if(name==='fine'&&activeTemplate(e))return withTemplateStrength(e,e.templateState.strength??100,{});
  return {...(name==='look'?templateBase(e):e),...categoryDefaults(name)};
}
function previewWithout(name){
  if(mutedTool===name)return;
  mutedTool=name;
  if(name)compare=false;
  for(const eye of $$('[data-preview]')){
    const active=eye.dataset.preview===name;
    eye.setAttribute('aria-pressed',active);
    eye.title=toolName(eye.dataset.preview)+(active?' wieder einblenden':' ausblenden · Klicken oder gedrückt halten');
  }
  paint();
}
function endToolPreview(){
  eyePress=null;
  previewWithout('');
}
document.addEventListener('pointerdown',ev=>{
  if(ev.button===1&&ev.target.closest('#picture'))return;
  const eye=ev.target.closest('[data-preview]');
  if(!eye){
    if(mutedTool){
      // The first click on an unmasked or uncropped preview must not draw or drag.
      if(ev.target.closest('#stage'))ev.stopPropagation();
      endToolPreview();
    }
    return;
  }
  if(ev.button!==0||!ev.isPrimary||busy||stroke||drag)return;
  eye.setPointerCapture(ev.pointerId);
  eyePress={id:ev.pointerId,start:ev.timeStamp,eye};
  previewWithout(mutedTool===eye.dataset.preview?'':eye.dataset.preview);
},true);
document.addEventListener('pointerup',ev=>{
  if(eyePress?.id!==ev.pointerId)return;
  const {start,eye}=eyePress;
  eyePress=null;
  if(ev.timeStamp-start>=250||!eye.contains(document.elementFromPoint(ev.clientX,ev.clientY)))endToolPreview();
},true);
for(const event of ['pointercancel','lostpointercapture']){
  document.addEventListener(event,ev=>{if(eyePress?.id===ev.pointerId)endToolPreview()},true);
}
window.addEventListener('blur',endToolPreview);
document.addEventListener('visibilitychange',()=>{if(document.hidden)endToolPreview()});
document.addEventListener('focusin',ev=>{
  if(mutedTool&&!ev.target.closest('[data-preview]'))endToolPreview();
});
document.addEventListener('keydown',ev=>{
  if(!mutedTool||ev.target.closest('[data-preview]')&&['Enter',' '].includes(ev.key))return;
  if(ev.key==='Escape')ev.preventDefault();
  endToolPreview();
},true);
function indicateChanges(){
  if(!p||$('#canvasArea').hidden)return;
  syncCreative();
  const editing=toolTabs.all.groups.some(group=>categoryKeys(group).some(nonDefault));
  $('[data-mode=edit]').classList.toggle('hasEdit',editing);
  const template=$('#templateStrength')&&activeTemplate(p.e),tuning=p.e.templateState?.tuning??{};
  for(const tab of $$('#right [data-tab]')){
    const name=tab.dataset.tab;
    const modified=name!=='all'&&toolTabs[name].groups.some(key=>categoryKeys(key).some(nonDefault));
    tab.classList.toggle('hasChanges',modified);
  }
  for(const header of $$('#right [data-group]')){
    const name=header.dataset.group;
    const modified=categoryKeys(name).some(nonDefault);
    header.closest('section').classList.toggle('edited',modified);
    header.setAttribute('aria-label',ui[name][0]+(modified?', geändert':''));
  }
  for(const input of $$('#right input[data-k]')){
    const modified=template&&input.closest('#fineControls')?Object.hasOwn(tuning,input.dataset.k):nonDefault(input.dataset.k);
    input.closest('.slider').classList.toggle('edited',modified);
  }
  for(const swatch of $$('#right [data-band]')){
    swatch.classList.toggle('tuned',['h','s','l'].some(k=>nonDefault(k+swatch.dataset.band)));
  }
  $('#right [data-act=bandreset]')?.toggleAttribute('disabled',!['h','s','l'].some(k=>nonDefault(k+band)));
  $('#right [data-act="rotate"]')?.classList.toggle('rotated',nonDefault('turn'));
  const tuned=template?Object.keys(tuning).length>0:lutKeys.some(nonDefault);
  $('#right .fine')?.classList.toggle('tuned',tuned);
  $('#right [data-reset-group=fine]')?.toggleAttribute('hidden',!tuned);
  const lookChanged=!!p.e.templateState||!!p.e.look||nonDefault('amount')||lutKeys.some(nonDefault);
  $('#right .activeLook')?.classList.toggle('changed',lookChanged);
  $('[data-mode=looks]').classList.toggle('hasEdit',lookChanged);
}
function bindZoom(element,zoom){
  element.addEventListener('wheel',ev=>{
    if(ev.defaultPrevented||!ev.deltaY)return;
    // Keep Ctrl+wheel on the surrounding stage, plain wheel on photos only.
    if(!ev.ctrlKey&&!ev.target.closest('#picture,.wipe'))return;
    ev.preventDefault();
    const delta=ev.deltaY*(ev.deltaMode===1?16:ev.deltaMode===2?500:1);
    zoom(Math.exp(-limit(delta,-240,240)*.002),ev);
  },{passive:false});
  element.addEventListener('pico-pinch',ev=>zoom(ev.detail.factor,ev.detail));
}
// GTK supplies cumulative scale and logical widget coordinates. Lock the target
// and the anchor for one gesture, even when the picture moves under the pointer.
let pinchTarget=null;
window.picoPinch=(phase,scale,clientX,clientY)=>{
  if(phase==='begin'){
    const target=document.elementFromPoint(clientX,clientY)?.closest('#stage,.wipe');
    pinchTarget=target?{target,clientX,clientY,photo:currentImage,scale:1}:null;
    return;
  }
  const start=pinchTarget;
  if(phase!=='update'||!start?.target.isConnected||start.photo!==currentImage){
    pinchTarget=null;return;
  }
  if(!Number.isFinite(scale)||scale<=0)return;
  const factor=scale/start.scale;
  start.scale=scale;
  start.target.dispatchEvent(new CustomEvent('pico-pinch',{detail:{factor,clientX:start.clientX,clientY:start.clientY}}));
};
function zoomPhoto(ratio,ev){
  if(!currentImage||dlg.open||!$('#upscaleView').hidden||$('#canvasArea').hidden||drag||stroke)return;
  const next=limit(magnify*ratio,1,12);
  if(next===magnify)return;
  const box=$('#stage').getBoundingClientRect();
  const x=ev.clientX-box.x-box.width/2,y=ev.clientY-box.y-box.height/2;
  const factor=next/magnify;
  const left=parseFloat($('#picture').style.left)||0;
  offset={x:x-(x-left)*factor,y:y-(y-offset.y)*factor,free:next>1&&!!offset.free};
  magnify=next;fit();
  if(openMask()&&paintMode!=='pan')cursor(ev);
}
bindZoom(document.getElementById('stage'),zoomPhoto);


'use strict';
// The active layer keeps the original slider keys. Its neighbours are immutable,
// ordered bottom to top, so undo, saved looks and batch edits can share them.
const overlayDefaults={overlay:0,overlay_hidden:false,overlay_opacity:60,overlay_mode:1,overlay_scale:100,overlay_x:50,overlay_y:50,overlay_free:false,overlay_rotate:0,overlay_angle:0,overlay_flip:false,overlay_fade:0};
const layerKeys=Object.keys(overlayDefaults);
const overlayKeys=[...layerKeys,'overlay_below','overlay_above'];
const visibleOverlay=e=>!!(e.overlay&&e.overlay_opacity&&!e.overlay_hidden);
function hasOverlay(e){
  return visibleOverlay(e)||e.overlay_below.some(visibleOverlay)||e.overlay_above.some(visibleOverlay);
}
function overlayStack(e){
  if(!e.overlay)return [];
  const active=Object.fromEntries(layerKeys.map(k=>[k,e[k]]));
  return [...e.overlay_below,active,...e.overlay_above];
}
function selectOverlay(layers,index){
  if(!layers.length)return categoryDefaults('overlays');
  return {...layers[index],overlay_below:layers.slice(0,index),overlay_above:layers.slice(index+1)};
}
let addOverlayTo=null;
function layerAction(action,index){
  const layers=overlayStack(p.e);
  let active=p.e.overlay_below.length;
  if(action==='add'){
    addOverlayTo=addOverlayTo===p.e?null:p.e;
    panel();return;
  }
  addOverlayTo=null;
  if(action==='select'){
    // Selecting a layer changes neither the image nor the undo history.
    p.e={...p.e,...selectOverlay(layers,index)};
    browsePhoto=null;panel();save();return;
  }
  if(action==='toggle'){
    layers[index]={...layers[index],overlay_hidden:!layers[index].overlay_hidden};
  }else if(action==='remove'){
    layers.splice(index,1);
    if(index<active||active===layers.length)active--;
  }else if(action==='up'||action==='down'){
    const next=active+(action==='up'?1:-1);
    if(!layers[next])return;
    [layers[active],layers[next]]=[layers[next],layers[active]];
    active=next;
  }
  browsePhoto=null;
  adjust(selectOverlay(layers,active));
}
const blendModes=['Normal','Negativ multiplizieren','Weiches Licht','Ineinanderkopieren','Multiplizieren'];
let textures=[],templates=[],browsePack='',browsePhoto=null;
async function loadPacks(){
  [textures,templates]=await invoke('list_extras');
}
// The photo owns the displaced values and refinements. The imported template
// stays immutable, including when a strength change is undone or restored.
const activeTemplate=e=>e.templateState&&templates.find(t=>t.digest===e.templateState.digest);
function templateBase(e){
  if(!e.templateState)return e;
  const {templateState,...rest}=e;
  const {base,tuning={}}=templateState;
  // Hand-adjusted controls survive switching to another look.
  for(const k of Object.keys(base))if(!Object.hasOwn(tuning,k))rest[k]=base[k];
  return rest;
}
function templateRows(template){
  const edit=template.edit;
  const rows=presetRows().filter(([k])=>Object.hasOwn(edit,k)).map(([k,label,min,max])=>{
    const zone=k.startsWith('cb_')?k[3]:k.startsWith('zones_')||k.startsWith('pivot_')?k.split('_')[1][0]:null;
    const prefix=zone?{s:'Schatten',m:'Mitteltöne',l:'Lichter',h:'Lichter'}[zone]:
      k.startsWith('split_s')?'Schatten':k.startsWith('split_h')?'Lichter':null;
    const name=({split_amount:'Split Toning',dusk_amount:'Dämmerung',split_balance:'Balance'})[k]||label;
    return [k,prefix?prefix+' · '+name:name,min,max];
  });
  if(edit.look)rows.unshift(['amount','Filterstärke',0,100],...lutRows);
  return rows;
}
// Scale effect strengths, not their hue, placement or grain size. A new
// colour table or toning effect starts at zero even if its idle dial is nonzero.
function templateStart(k,base,edit){
  if(k==='amount'&&base.look!==edit.look)return 0;
  if(k==='split_amount'&&!base.split_ssat&&!base.split_hsat)return 0;
  if(k==='dusk_amount'&&!base.dusk_density&&!base.dusk_temp&&!base.dusk_tint&&!base.dusk_glow)return 0;
  return base[k];
}
const templateScales=k=>(scalable(k)&&!lutKeys.includes(k))||k==='split_amount'||k==='dusk_amount';
function templateValues(base,template,strength,tuning){
  if(!strength)return base;
  const values={look:template.edit.look||0};
  for(const [k,,lo,hi] of templateRows(template)){
    // Older versions removed manually refined keys from the stored base.
    if(!Object.hasOwn(base,k))continue;
    const target=tuning[k]??template.edit[k]??defaults[k];
    const start=templateStart(k,base,template.edit);
    values[k]=templateScales(k)?limit(Math.round(start+(target-start)*strength/100),lo,hi):target;
  }
  if(!template.edit.look&&base.look){
    values.look=strength<100?base.look:0;
    values.amount=strength<100?Math.round(base.amount*(1-strength/100)):base.amount;
  }
  return values;
}
function withTemplateStrength(e,strength,tuning=e.templateState.tuning||{}){
  const template=activeTemplate(e),state=e.templateState;
  // Photos saved before the global slider did not store the previous LUT amount.
  const base=state.base.look&&!template.edit.look&&state.base.amount==null?{...state.base,amount:e.amount}:state.base;
  return {...e,...templateValues(base,template,strength,tuning),templateState:{...state,base,strength,tuning}};
}
function tuneTemplate(prev,e){
  const state=e.templateState;
  if(!state||prev.templateState!==state)return;
  const {strength=100}=state,template=activeTemplate(e);
  const base={...state.base},tuning={...state.tuning};
  const original=template&&templateValues(base,template,strength,{});
  for(const k of Object.keys(base)){
    if(prev[k]===e[k])continue;
    if(!template){delete base[k];continue}
    if(!strength){base[k]=e[k];continue}
    if(original[k]===e[k]){delete tuning[k];continue}
    const start=templateStart(k,base,template.edit);
    // Store the full-strength equivalent so dragging back and forth never
    // compounds rounding or loses a manual change made below 100%.
    tuning[k]=templateScales(k)?start+(e[k]-start)*100/strength:e[k];
  }
  e.templateState={...state,base,tuning};
}
function templateEdit(index){
  return applyTemplateValues(templateBase(p.e),templates[index]);
}
function applyTemplateValues(base,{digest,edit}){
  const patch={...(edit.look?categoryDefaults('look'):{look:0}),...edit};
  const displaced=presetValues(base,Object.keys(patch));
  if(base.look&&!edit.look)displaced.amount=base.amount;
  return {...base,...patch,templateState:{digest,base:displaced,strength:100,tuning:{}}};
}
function syncTemplateStrength(animate=false){
  const value=p.e.templateState.strength??100,input=$('#templateStrength');
  if(animate)returnThumb(input,value);
  else input.value=value;
  input.style.setProperty('--level',value/1.5+'%');
  $('#templatePercent').textContent=value+' %';
  for(const control of $$('#fineControls input'))control.disabled=value===0;
}
function setTemplateStrength(value){
  mark??=p.e;
  p.e=withTemplateStrength(mark,value);
  compare=false;
  syncTemplateStrength();syncLookValues(false);
  indicateChanges();requestLiveEdit();
}
function resetTemplateStrength(){
  const prev=p.e;
  p.e=withTemplateStrength(prev,100);
  compare=false;
  syncTemplateStrength(true);syncLookValues(true);
  commit(prev);paint();
}
function resetTemplateTuning(key){
  const prev=p.e,{strength=100,tuning}=prev.templateState,next=key?{...tuning}:{};
  if(key)delete next[key];
  p.e=withTemplateStrength(prev,strength,next);
  compare=false;
  commit(prev);refreshEdit(prev);
}
function applyTemplate(index){
  const prev=p.e;
  p.e=templateEdit(index);compare=false;
  commit(prev);
  refreshEdit(prev);
}
function packSelection(target){
  if(target.id==='texturePack'){
    browsePack=target.value;panel();
    $('#textures').scrollTop=0;
  }else if(target.id==='blendMode')adjust({overlay_mode:+target.value});
  else return false;
  return true;
}
function overlayRecipe(item){
  const key=item.collection.toLowerCase();
  const recipe={...overlayDefaults,overlay:item.id,overlay_free:true};
  if(/film.?grain|körnung/.test(key))return {...recipe,overlay_mode:2,overlay_opacity:75};
  if(/planet|sky.?object/.test(key))return {...recipe,overlay_scale:25,overlay_opacity:95,overlay_y:18};
  if(/skies|cloud|himmel|panorama|van gogh/.test(key))return {...recipe,overlay_mode:0,overlay_opacity:78,overlay_fade:65,overlay_y:0,overlay_free:false};
  if(key==='eigene overlays')return {...recipe,overlay_mode:0};
  return recipe;
}
function useOverlay(id){
  const item=textures.find(t=>t.id===id);
  if(!item)return;
  browsePack=item.collection;browsePhoto=p;
  if(addOverlayTo===p.e){
    addOverlayTo=null;
    const layers=overlayStack(p.e);
    layers.push(overlayRecipe(item));
    adjust(selectOverlay(layers,layers.length-1));return;
  }
  if(p.e.overlay===id)return;
  const previous=textures.find(t=>t.id===p.e.overlay);
  if(previous?.collection===item.collection)adjust({overlay:id,overlay_hidden:false});
  else adjust(overlayRecipe(item));
}
function overlayList(adding){
  const layers=overlayStack(p.e),active=p.e.overlay_below.length;
  if(!layers.length)return '';
  const button=(action,label,icon,i=active,disabled=false)=>
    '<button data-layer-action="'+action+'" data-index="'+i+'" title="'+esc(label)+'" aria-label="'+esc(label)+'"'+(disabled?' disabled':'')+'>'+ic(icon,15)+'</button>';
  const rows=layers.map((layer,i)=>{
    const item=textures.find(t=>t.id===layer.overlay),name=item?.name||'Overlay fehlt';
    const label='Ebene '+(i+1)+' · '+name;
    return '<div class="overlayRow'+(layer.overlay_hidden?' hiddenLayer':'')+'">'+
      '<button data-layer-action="select" data-index="'+i+'" title="'+esc(label)+'" aria-pressed="'+(i===active&&!adding)+'">'+
      (item?'<img alt="" src="data:image/jpeg;base64,'+item.thumb+'">':ic('image',18))+
      '<span>'+esc(name)+'</span><small>'+layer.overlay_opacity+' %</small></button>'+
      button('toggle',label+(layer.overlay_hidden?' einblenden':' ausblenden'),layer.overlay_hidden?'eyeOff':'eye',i)+
      button('remove',label+' entfernen','trash',i)+'</div>';
  }).reverse().join('');
  return '<div class="overlayToolbar"><button data-layer-action="add" aria-pressed="'+adding+'">'+
    ic(adding?'cross':'plus',15)+(adding?'Abbrechen':'Ebene hinzufügen')+'</button>'+
    button('up','Ebene nach oben','direction',active,adding||active===layers.length-1)+
    button('down','Ebene nach unten','direction',active,adding||active===0)+'</div>'+
    '<div id="overlayStack" role="group" aria-label="Overlay-Ebenen">'+rows+'</div>';
}
function overlayForm(){
  if(!textures.length)return '<p>Importiere Filmkorn, Lichtreflexe oder eigene Bilder über die Einstellungen.</p>'+
    '<button class="outline" data-act="packSettings">'+ic('gear',15)+'Paket-Import öffnen</button>';
  const adding=addOverlayTo===p.e;
  const selected=textures.find(t=>t.id===p.e.overlay);
  const groups=[...new Set(textures.map(t=>t.collection))];
  if(browsePhoto!==p||!groups.includes(browsePack))browsePack=selected?.collection||groups[0];
  browsePhoto=p;
  const choices=textures.filter(t=>t.collection===browsePack);
  const pack='<div class="collection textureChoice"><select id="texturePack" aria-label="Overlay-Sammlung">'+
    groups.map(name=>'<option '+(name===browsePack?'selected':'')+' value="'+esc(name)+'">'+esc(name)+' ('+textures.filter(t=>t.collection===name).length+')</option>').join('')+
    '</select></div>';
  const list='<div id="textures">'+choices.map(t=>'<button data-texture="'+t.id+'" aria-pressed="'+(!adding&&t.id===p.e.overlay)+'" title="'+esc(t.name)+'" aria-label="'+esc(t.name)+'"><img alt="" src="data:image/jpeg;base64,'+t.thumb+'"></button>').join('')+'</div>';
  const picker=overlayList(adding)+(adding?'<p class="addHint">Wähle ein Overlay für die neue oberste Ebene.</p>':'')+pack+list;
  if(adding)return picker;
  if(!selected)return picker+'<p>Wähle ein Overlay für das aktuelle Foto.</p>';
  const tools='<div class="textureActions"><span title="'+esc(selected.name)+'">'+esc(selected.name)+'</span>'+
    '<button data-placement="turn" title="Overlay um 90° drehen">'+ic('rotate',16)+'</button>'+
    '<button data-placement="flip" aria-pressed="'+p.e.overlay_flip+'" title="Overlay spiegeln">'+ic('flip',16)+'</button></div>'+
    '<div class="collection"><select id="blendMode" aria-label="Mischmodus">'+blendModes.map((name,i)=>'<option value="'+i+'" '+(i===p.e.overlay_mode?'selected':'')+'>'+name+'</option>').join('')+'</select></div>'+
    slider(['overlay_opacity','Deckkraft',0]);
  const pos='<details id="placement"><summary>Position, Größe und Drehung'+ic('down',14)+'</summary>'+
    slider(['overlay_angle','Drehung',-180,180])+slider(['overlay_scale','Größe',5,300])+slider(['overlay_x','Horizontal',0])+slider(['overlay_y','Vertikal',0])+
    slider(['overlay_fade','Nach unten ausblenden',0])+'<p>Am Eckgriff skalieren, daneben drehen. Umschalt rastet in 15°-Schritten ein.</p></details>';
  return picker+tools+pos;
}
function goToOverlays(){
  session.toolTab='creative';group='overlays';
  if(mode()==='edit'){compare=false;panel();paint();save()}
  else switchMode('edit');
  $('#right [data-group=overlays]')?.parentElement.parentElement.scrollIntoView({block:'nearest'});
}

// Coordinates are fractions of the rendered crop, independent of display zoom.
// Layer::origin in overlay.rs uses the same interval for preview and export.
function layerRange(extent){
  const margin=Math.min(.025,extent/2);
  return {start:margin-extent,span:1+extent-2*margin};
}
function layerOrigin(extent,value,free){
  const {start,span}=layerRange(extent);
  return free?start+span*value/100:(1-extent)*value/100;
}
function layerPosition(extent,start){
  const range=layerRange(extent);
  return Math.round(limit((start-range.start)/range.span)*100000)/1000;
}
function layerRect(item,e){
  const photo=$('#photo');
  const [w,h]=item.dimensions;
  const ratio=(e.overlay_rotate%2?h/w:w/h)*photo.height/photo.width;
  const width=Math.max(1,ratio)*e.overlay_scale/100;
  const height=Math.max(1,1/ratio)*e.overlay_scale/100;
  return {width,height,x:layerOrigin(width,e.overlay_x,e.overlay_free),y:layerOrigin(height,e.overlay_y,e.overlay_free)};
}
// Only the active layer and its background are cached for pointer interaction.
// Effects that depend on the combined pixels still go through the full renderer.
let layerSample=null,layerBase=null;
function preparePlacement(item){
  if(layerSample?.item!==item){
    const sample=layerSample={item};
    invoke('overlay_sample',{id:item.id}).then(async ([w,h,png])=>{
      if(sample!==layerSample)return;
      item.dimensions=[w,h];
      positionLayerBox();
      const img=new Image();
      img.src='data:image/png;base64,'+png;
      await img.decode();sample.image=img;
    }).catch(err=>{if(sample===layerSample)toast(String(err))});
  }
  // A layer above the selection needs to blend against its new position.
  if(p.e.aging||p.e.aura||p.e.gradient||p.e.overlay_above.some(visibleOverlay)){layerBase=null;return}
  const edit={...p.e,...overlayDefaults},key=JSON.stringify(edit);
  if(layerBase?.photo===p&&layerBase.key===key)return;
  const base=layerBase={photo:p,key};
  if(!changed(edit)){base.image=currentImage;return}
  getImage(p,1800,edit).then(img=>{base.image=img}).catch(()=>{ /* The standard preview remains available. */ });
}
function drawPlacement(){
  const img=layerSample?.image,base=layerBase?.image,e=p.e;
  if(!img||!base||layerBase.photo!==p||layerSample.item.id!==e.overlay)return false;
  const canvas=$('#photo'),ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
  if(base.width!==w||base.height!==h)return false;
  const r=layerRect(layerSample.item,e),rotated=e.overlay_rotate%2;
  const width=r.width*w,height=r.height*h;
  ctx.drawImage(base,0,0);
  ctx.save();
  ctx.globalAlpha=e.overlay_opacity/100;
  ctx.globalCompositeOperation=['source-over','screen','soft-light','overlay','multiply'][e.overlay_mode];
  const draw=dst=>{
    dst.save();
    dst.translate(r.x*w+width/2,r.y*h+height/2);
    dst.rotate(e.overlay_angle*Math.PI/180);
    if(e.overlay_flip)dst.scale(-1,1);
    dst.rotate(e.overlay_rotate*Math.PI/2);
    const [dw,dh]=rotated?[height,width]:[width,height];
    dst.drawImage(img,-dw/2,-dh/2,dw,dh);
    dst.restore();
  };
  if(e.overlay_fade){
    const layer=drag.surface??=surface(w,h),dst=layer.getContext('2d');
    dst.clearRect(0,0,w,h);draw(dst);
    const end=h*e.overlay_fade/100;
    const mask=dst.createLinearGradient(0,end/2,0,end);
    for(let i=0;i<=12;i++){
      const t=1-i/12;
      mask.addColorStop(i/12,'rgba(0,0,0,'+t*t*(3-2*t)+')');
    }
    dst.globalCompositeOperation='destination-in';dst.fillStyle=mask;dst.fillRect(0,0,w,h);
    dst.globalCompositeOperation='source-over';ctx.drawImage(layer,0,0);
  }else draw(ctx);
  ctx.restore();return true;
}
function positionLayerBox(){
  const box=$('#layerBox');
  const item=mode()==='edit'&&group==='overlays'&&currentImage&&!compare&&!mutedTool&&addOverlayTo!==p.e&&visibleOverlay(p.e)&&textures.find(t=>t.id===p.e.overlay);
  if(!item){box.hidden=true;layerBase=null;return}
  if(!drag?.layer)preparePlacement(item);
  if(!item.dimensions){box.hidden=true;return}
  const r=layerRect(item,p.e);
  const pic=$('#picture').getBoundingClientRect(),stage=$('#stage').getBoundingClientRect();
  if(!pic.width||!pic.height){box.hidden=true;return}
  box.style.transform='rotate('+p.e.overlay_angle+'deg)';
  if(p.e.overlay_angle){
    // Use the physical center for rotation, even for an oversized texture.
    const w=r.width*pic.width,h=r.height*pic.height;
    const cx=pic.left+r.x*pic.width+w/2,cy=pic.top+r.y*pic.height+h/2;
    const a=p.e.overlay_angle*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
    box.hidden=false;
    box.classList.toggle('compact',Math.min(w,h)<27);
    Object.assign(box.style,{left:r.x*100+'%',top:r.y*100+'%',width:r.width*100+'%',height:r.height*100+'%'});
    for(const handle of box.children){
      const name=handle.dataset.corner||handle.dataset.spin;
      const u=name.endsWith('w')?-w/2:w/2,v=name.startsWith('n')?-h/2:h/2;
      const x=cx+u*c-v*s,y=cy+u*s+v*c;
      // Keep clipped handles inside the viewport, including at high zoom.
      const dx=limit(x,stage.left+8,stage.right-8)-x,dy=limit(y,stage.top+8,stage.bottom-8)-y;
      handle.style.translate=(dx*c+dy*s)+'px '+(dy*c-dx*s)+'px';
    }
    return;
  }
  for(const handle of box.children)handle.style.translate='';
  // Keep the handles within reach even if the layer covers more than the photo.
  const x=Math.max(0,r.x,(stage.left+5-pic.left)/pic.width);
  const y=Math.max(0,r.y,(stage.top+5-pic.top)/pic.height);
  const w=Math.min(1,r.x+r.width,(stage.right-5-pic.left)/pic.width)-x;
  const h=Math.min(1,r.y+r.height,(stage.bottom-5-pic.top)/pic.height)-y;
  box.hidden=w<=0||h<=0;
  if(box.hidden)return;
  box.classList.toggle('compact',Math.min(w*pic.width,h*pic.height)<27);
  Object.assign(box.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'});
}
function startPlacement(ev){
  const item=textures.find(t=>t.id===p.e.overlay);
  if(!item?.dimensions)return;
  const box=$('#layerBox'),visible=box.getBoundingClientRect();
  const pic=$('#picture').getBoundingClientRect(),corner=ev.target.dataset.corner;
  const west=corner?.endsWith('w'),north=corner?.startsWith('n');
  ev.preventDefault();
  ev.currentTarget.setPointerCapture(ev.pointerId);
  box.classList.add('moving');
  if(corner)ev.target.classList.add('held');
  const spin=!!ev.target.dataset.spin;
  const rect=layerRect(item,p.e);
  const cx=pic.left+(rect.x+rect.width/2)*pic.width,cy=pic.top+(rect.y+rect.height/2)*pic.height;
  if(spin)box.classList.add('spinning');
  drag={layer:true,pointer:ev.pointerId,owner:p,x:ev.clientX,y:ev.clientY,e:p.e,
    rect,pic,corner,spin,cx,cy,angle:Math.atan2(ev.clientY-cy,ev.clientX-cx),
    anchorX:((west?visible.right:visible.left)-pic.left)/pic.width,
    anchorY:((north?visible.bottom:visible.top)-pic.top)/pic.height,
    vx:(west?-1:1)*visible.width,vy:(north?-1:1)*visible.height};
  if(corner&&p.e.overlay_angle){
    const handle=ev.target.getBoundingClientRect();
    const u=handle.left+handle.width/2-cx,v=handle.top+handle.height/2-cy;
    drag.anchorX=(cx-u-pic.left)/pic.width;drag.anchorY=(cy-v-pic.top)/pic.height;
    drag.vx=u*2;drag.vy=v*2;
  }
}
function movePlacement(ev){
  const d=drag;
  if(ev.pointerId!==d.pointer||p!==d.owner)return;
  const dx=ev.clientX-d.x,dy=ev.clientY-d.y;
  if(!d.moved&&Math.hypot(dx,dy)<2)return;
  d.moved=true;
  const r=d.rect;
  if(d.spin){
    const angle=Math.atan2(ev.clientY-d.cy,ev.clientX-d.cx);
    let value=d.e.overlay_angle+(angle-d.angle)*180/Math.PI;
    value=ev.shiftKey?Math.round(value/15)*15:Math.round(value*10)/10;
    value=+(((value+540)%360)-180).toFixed(1);
    p.e={...d.e,overlay_angle:value};
    $('#spinValue').textContent=display('overlay_angle',value);
    $('#spinValue').hidden=false;
    syncPlacement();return;
  }
  let scale=d.e.overlay_scale,x=r.x+dx/d.pic.width,y=r.y+dy/d.pic.height;
  if(d.corner){
    // Project the pointer onto the diagonal. The opposite corner stays fixed.
    const change=(dx*d.vx+dy*d.vy)/(d.vx*d.vx+d.vy*d.vy);
    scale=Math.round(limit(scale*(1+change),5,300)*100)/100;
    const factor=scale/d.e.overlay_scale;
    x=d.anchorX+(r.x-d.anchorX)*factor;
    y=d.anchorY+(r.y-d.anchorY)*factor;
  }
  const factor=scale/d.e.overlay_scale;
  p.e={...d.e,overlay_free:true,overlay_scale:scale,
    overlay_x:layerPosition(r.width*factor,x),overlay_y:layerPosition(r.height*factor,y)};
  syncPlacement();
}
function syncPlacement(){
  positionLayerBox();
  for(const key of ['overlay_scale','overlay_x','overlay_y','overlay_angle']){
    const slider=$('#control-'+key);
    slider.value=p.e[key];$('#v'+key).textContent=display(key,p.e[key]);
    slider.closest('.slider').classList.toggle('edited',nonDefault(key));
  }
  requestPaint();
}
function finishPlacement(cancel=false){
  const d=drag;
  if(!d?.layer)return;
  drag=null;
  $('#layerBox').classList.remove('moving','spinning');
  $('#spinValue').hidden=true;
  $('#layerBox .held')?.classList.remove('held');
  const stage=$('#stage');
  if(stage.hasPointerCapture(d.pointer))stage.releasePointerCapture(d.pointer);
  if(d.owner!==p||!d.moved)return;
  if(cancel){p.e=d.e;panel()}else commit(d.e);
  positionLayerBox();paint();
}
let importedCollection='',importedTemplatePack='';
// The session save queue serializes local edits and library snapshots. Only
// library changes trigger a write, never navigation or adjustments to a photo.
let personalLibrary={},libraryKey='',libraryWarning='',packRevision=0;
const currentLibraryKey=()=>JSON.stringify([packRevision,session.presets,session.favorites]);
async function openPersonalLibrary(){
  try{
    personalLibrary=await invoke('personal_library',{write:false,revision:null});
  }catch(error){libraryWarning=String(error)}
}
async function updatePersonalLibrary(force=false){
  if(!force&&!personalLibrary.revision)return;
  const key=currentLibraryKey();
  if(!force&&(key===libraryKey||libraryWarning))return;
  try{
    personalLibrary=await invoke('personal_library',{write:true,revision:personalLibrary.revision||null});
    libraryKey=key;libraryWarning='';
  }catch(error){
    libraryWarning=String(error);
    toast('Bibliothek lokal gespeichert · OneDrive-Sicherung prüfen');
  }
  showLibraryStatus();
}
function showLibraryStatus(){
  const area=$('#personalLibrary');
  if(!area)return;
  const linked=!!personalLibrary.revision;
  const text=libraryWarning||(linked?'Änderungen und neue Importe werden automatisch gesichert. Eine leere Installation lädt deine Bibliothek beim Start.':
    'Sichere deine LUTs, Vorlagen, Overlays, Presets und Favoriten in OneDrive. Fotos und Projekte bleiben lokal.');
  area.innerHTML='<h4>Persönliche Bibliothek</h4><small>'+esc(text)+'</small>'+
    '<small>Über „Dateien auswählen“ kannst du eine weitere .picolib mit deiner Bibliothek zusammenführen. Dafür brauchst du kein OneDrive.</small>'+
    (personalLibrary.path?'<small class="libraryPath">'+esc(personalLibrary.path)+'</small>'+
    '<button type="button" class="outline" id="backupLibrary">'+ic('save',16)+(linked?'Jetzt sichern':'Automatische Sicherung aktivieren')+'</button>':'');
  const button=area.querySelector('button');
  if(button)button.onclick=async()=>{
    button.disabled=true;button.textContent='Wird gesichert …';
    await save();
    waitSave=waitSave.then(()=>updatePersonalLibrary(true));
    await waitSave;
    if(!libraryWarning)toast('Persönliche Bibliothek gesichert');
  };
}
function showImportedLooks(pack){
  dlg.close();spektra=false;favoritesOnly=false;collection=pack;presetInspector=null;
  if(mode()==='looks'){panel();drawLooks()}
  else switchMode('looks');
  $('#packs')?.focus();
}
function packPage(panel){
  const counts=[['LUTs',session.custom.length],['Vorlagen',templates.length],['Overlays',textures.length],
    ['Eigene Presets',session.presets.length],['Favoriten',session.favorites.length]];
  panel.innerHTML='<h3>Paket-Import</h3>'+
    '<p>Wähle eine PicO-Bibliothek (.picolib), einzelne Dateien oder ZIP-Pakete aus. PicO ergänzt deine Bibliothek und überspringt Duplikate.</p>'+
    '<div class="packPicker"><button class="primary" data-act="cube">'+ic('folderPlus',19)+'Dateien auswählen</button>'+
    '<small>Mehrfachauswahl · bis 64 MiB je Datei, außer .picolib</small></div>'+
    '<div id="packReport" role="status"></div>'+
    '<div class="prefBlock"><h4>Auf diesem Gerät</h4>'+counts.map(([name,n])=>'<div class="row">'+name+'<b>'+n+'</b></div>').join('')+
    '<small>Farbfilter und Vorlagen findest du unter „Looks“, Bilder unter „Kreativ → Overlays“.</small></div>'+
    '<div class="prefBlock" id="personalLibrary" role="status"></div>'+
    '<div class="prefNote">'+ic('info',17)+'<span>PICOLIB, ZIP, CUBE, LNPC, LMPS, LTC, SALPK, SAL, LMP, XMP, JPEG, PNG und WebP. Deine Fotos und Projekte bleiben beim Import unverändert.</span></div>';
  showLibraryStatus();
}
const isLibrary=file=>/\.picolib$/i.test(file.name);
async function importLibrary(file,index){
  const chunk=4*1024*1024;
  try{
    for(let start=0;start<file.size;start+=chunk){
      const bytes=await file.slice(start,start+chunk).arrayBuffer();
      await invoke('library_chunk',bytes);
      $('progress').value=index+(start+bytes.byteLength)/file.size;
    }
  }catch(error){
    await invoke('import_library',{cancel:true});
    throw error;
  }
  $('#progress').textContent=file.name+' · Bibliotheken zusammenführen …';
  $('progress').removeAttribute('value');
  return invoke('import_library',{cancel:false});
}
async function importPacks(files){
  if(!files.length)return;
  busy=true;
  const entries=[],assets=[],failures=[];
  let dupe=0,skip=0,presets=0,updated=0,unsupported=0,own=0,favorites=0,converted=0;
  try{
    dialog('Pakete einlesen','<p id="progress"></p><progress value="0" max="'+files.length+'"></progress>',false);
    if(files.some(isLibrary)){
      await save();
      if(saveError)throw Error('Lokale Bibliothek konnte nicht gesichert werden. '+saveError);
    }
    for(const [i,file] of files.entries()){
      $('#progress').textContent=file.name;
      try{
        const library=isLibrary(file);
        if(!library&&file.size>64*1024*1024)throw Error('Datei größer als 64 MiB');
        const result=library?await importLibrary(file,i):await invoke('import_luts',{name:file.name,value:await readData(file)});
        entries.push(...result.entries);assets.push(...result.overlays);
        dupe+=result.duplicates;presets+=result.templates;
        if(library){
          session.presets.push(...result.presets);own+=result.presets.length;
          session.favorites.push(...result.favorites);favorites+=result.favorites.length;
        }else{
          converted+=result.templates+result.updated;
          presets+=result.updated;updated+=result.updated;
          skip+=result.skipped;unsupported+=result.unsupported;
          if(!result.entries.length&&!result.overlays.length&&!result.templates&&!result.updated&&!result.duplicates&&!result.skipped&&!result.unsupported)
            failures.push(file.name+' · Keine unterstützte LUT, Vorlage oder Bilddatei gefunden.');
        }
      }catch(e){failures.push(file.name+' · '+String(e))}
      $('progress').value=i+1;
    }
    dlg.close();
    session.custom.push(...entries);
    const previousTemplates=templates;
    if(assets.length||presets)await loadPacks();
    if(own||favorites||personalLibrary.revision&&(entries.length||assets.length||presets)){
      packRevision++;
      await save();
    }
    const editing=!!p&&!$('#canvasArea').hidden;
    importedCollection=entries.length?styledLook(entries[0]).collection:'';
    if(presets){
      const first=templates.find((t,i)=>!previousTemplates[i]||JSON.stringify(t.edit)!==JSON.stringify(previousTemplates[i].edit));
      const packs=[...new Set(templates.map(t=>t.collection))];
      importedTemplatePack='@template:'+Math.max(0,packs.indexOf(first?.collection));
    }
    if(editing&&assets.length){
      browsePack=textures.find(t=>t.id===assets[0]).collection;
      browsePhoto=p;
    }
    if(editing&&(mode()==='looks'||mode()==='edit'&&group==='overlays')){
      panel();drawLooks();
      if(assets.length&&$('#textures'))$('#textures').scrollTop=0;
    }else if(editing&&own)updatePresetCount();
    const count=entries.length+assets.length+presets-updated+own+favorites;
    const summary=count+' neu · '+(updated?updated+' aktualisiert · ':'')+dupe+' bereits vorhanden · '+(skip+unsupported)+' übersprungen';
    settings('packs');
    const rows=[[entries.length,'LUTs','toLuts'],[presets,'Vorlagen','toTemplates'],[assets.length,'Overlays','toOverlays'],
      [own,'Eigene Presets'],[favorites,'Favoriten']]
      .filter(([n])=>n).map(([n,name,action])=>'<div class="row">'+name+' · '+n+
        (editing&&action?'<button data-act="'+action+'">'+name+' anzeigen'+ic('right',13)+'</button>':'')+'</div>').join('');
    $('#packReport').innerHTML='<strong>'+summary+'</strong>'+rows+
      failures.map(msg=>'<p class="note">'+esc(msg)+'</p>').join('')+
      (converted?'<small>Vorlagen aus anderen Programmen werden angenähert. KI-Funktionen, Masken und Himmelaustausch bleiben außen vor.</small>':'')+
      (unsupported?'<p class="note">'+unsupported+' Vorlagen oder Profile ohne übertragbare Regler.</p>':'')+
      (skip?'<p class="note">'+skip+' Dateien konnten nicht gelesen werden.</p>':'');
  }finally{busy=false}
}


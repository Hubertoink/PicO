'use strict';

// Presets are shared by all projects. The base belongs to one photo and travels
// with its edit through undo/redo. Never snapshot local masks or crop geometry.
const presetKeys=()=>[...lookKeys,...categoryKeys('light'),...categoryKeys('detail')];
const presetValues=(e,keys=presetKeys())=>Object.fromEntries(keys.map(k=>[k,e[k]]));
const presetId=()=>crypto.getRandomValues(new Uint32Array(4)).join('-');
const activePreset=e=>e.presetState&&session.presets.find(s=>s.id===e.presetState.id);
let presetInspector=null;
function presetBase(e){
  if(!activePreset(e))return presetValues(e);
  return {...presetValues(defaults),...e.presetState.base};
}
function presetState(preset,base,strength=100,tuning={}){
  const sparse=Object.fromEntries(Object.entries(base).filter(([k,v])=>Array.isArray(v)?v.length:v!==defaults[k]));
  return {id:preset.id,base:sparse,strength,tuning};
}
function presetTarget(preset,base,tuning){
  // Legacy AI looks use relative deltas, older manual ones have only colour keys.
  return {...base,...preset.edit,...(preset.deltas?gradeValues(base,preset.deltas,100):{}),...tuning};
}
function mixCurve(a,b,t){
  if(a===b)return a;
  let curve=null;
  for(let i=0;i<4;i++){
    const left=a?.[i],right=b?.[i];
    if(!left&&!right)continue;
    const xs=new Set([...(left||[]),...(right||[])].map(([x])=>x));
    const from=curveFunction(left),to=curveFunction(right);
    const points=[...xs].sort((a,b)=>a-b).map(x=>[x,limit(Math.round(from(x)+(to(x)-from(x))*t),0,255)]);
    curve=setCurveChannel(curve,i,points);
  }
  return curve;
}
function mixOverlays(a,b,t){
  const before=overlayStack(a),after=overlayStack(b),layers=after.length?after:before;
  if(!layers.length)return {};
  const stack=layers.map((layer,i)=>{
    const start=before[i]?.overlay===layer.overlay?before[i].overlay_opacity:0;
    const end=after[i]?.overlay_opacity??0;
    return {...layer,overlay_opacity:limit(Math.round(start+(end-start)*t),0,100)};
  });
  return selectOverlay(stack,(after.length?b:a).overlay_below.length);
}
// Use the same bounds as the sliders. Scale effect amounts, never IDs, seeds,
// hue angles, blend modes, overlay placement or grain size.
let adjustmentRows;
function presetRows(){
  if(adjustmentRows)return adjustmentRows;
  const rows=['light','color','detail','fx',...Object.keys(toneTools),...Object.keys(creativeTools)].flatMap(g=>
    ui[g].slice(1).map(([k,label,min=-100,max=100])=>[k,creativeTools[k]?.[0]??label,min,max]));
  adjustmentRows=rows.concat(mixKeys.map(k=>[k,bands[+k[1]]+' · '+({h:'Farbton',s:'Sättigung',l:'Helligkeit'})[k[0]],k[0]==='h'?-45:-100,k[0]==='h'?45:100]));
  return adjustmentRows;
}
const fixedOptions=['radius','threshold','grain_size','grain_roughness',...toneOptions];
function scalable(k){
  return creativeOwner(k)===k&&!fixedOptions.includes(k);
}
function blendPreset(base,target,strength){
  if(!strength)return base;
  if(strength===100)return target;
  const t=strength/100,mix=(a,b,lo=0,hi=100)=>limit(Math.round(a+(b-a)*t),lo,hi);
  const edit={...target,curve:mixCurve(base.curve,target.curve,t),...mixOverlays(base,target,t)};
  for(const [k,,lo,hi] of presetRows()){
    if(scalable(k))edit[k]=mix(base[k],target[k],lo,hi);
  }
  for(const [key,components] of [['split_amount',['split_ssat','split_hsat']],['dusk_amount',['dusk_density','dusk_temp','dusk_tint','dusk_glow']]]){
    const from=components.some(k=>base[k])?base[key]:0,to=components.some(k=>target[k])?target[key]:0;
    if(!from&&!to)continue;
    if(!to&&t<1)for(const k of components)edit[k]=base[k];
    if(from&&to){
      for(const k of components)edit[k]=mix(base[k],target[k],k==='dusk_temp'||k==='dusk_tint'?-100:0);
    }
    edit[key]=mix(from,to);
  }
  if(target.look)edit.amount=mix(base.look===target.look?base.amount:0,target.amount);
  else if(base.look&&t<1)Object.assign(edit,presetValues(base,categoryKeys('look')),{amount:mix(base.amount,0)});
  return edit;
}
function withPreset(e,preset,strength=100,tuning={}){
  e=templateBase(e);
  const base=presetBase(e),target=presetTarget(preset,base,tuning);
  return {...e,...blendPreset(base,target,strength),presetState:presetState(preset,base,strength,tuning)};
}
// Keep per-photo manual refinements separate from the shared preset.
function tunePreset(prev,e){
  if(!activePreset(e)||prev.presetState!==e.presetState)return;
  const state=e.presetState,base=presetBase(e),tuning={...state.tuning};
  const rows=presetRows(),factor=state.strength/100;
  let modified=false;
  for(const k of presetKeys()){
    if(prev[k]===e[k]||e.templateState&&Object.hasOwn(e.templateState.base,k))continue;
    modified=true;
    const row=rows.find(([key])=>key===k);
    if(k==='amount'&&factor&&e.look){
      const start=e.look===base.look?base.amount:0;
      tuning[k]=limit(Math.round(start+(e[k]-start)/factor),0,100);
    }else tuning[k]=row&&scalable(k)&&factor?limit(Math.round(base[k]+(e[k]-base[k])/factor),row[2],row[3]):e[k];
  }
  if(modified)e.presetState={...state,tuning};
}
function choosePreset(index){
  hideMenu();
  const preset=session.presets[index],prev=p.e;
  const same=activePreset(prev)===preset;
  presetInspector=p;favoritesOnly=false;collection='';compare=false;
  if(!same||prev.templateState||Object.keys(prev.presetState.tuning).length){
    p.e=withPreset(prev,preset,same?prev.presetState.strength:100);
    commit(prev);
  }
  panel();$('#right').scrollTop=0;paint();drawLooks();
}
function presetStrength(value,reset=false){
  const preset=activePreset(p.e);
  if(!preset)return;
  mark??=p.e;
  p.e=withPreset(mark,preset,value,mark.presetState.tuning);
  // A template applied on top has its own strength and adjustments.
  const template=activeTemplate(mark);
  if(template){
    const {strength=100,tuning}=mark.templateState;
    p.e=withTemplateStrength(applyTemplateValues(p.e,template),strength,tuning);
  }
  compare=false;
  $('#presetPercent').textContent=value+' %';
  const strength=$('#presetStrength');
  if(reset)returnThumb(strength,value);
  strength.style.setProperty('--level',value/1.5+'%');
  const keys=presetKeys();
  for(const input of $$('#right [data-k]')){
    const k=input.dataset.k;
    if(!keys.includes(k))continue;
    if(reset)returnThumb(input,p.e[k]);
    else input.value=p.e[k];
    $('#v'+k).textContent=display(k,p.e[k]);
  }
  $('#curveGraph')?.redraw?.();
  indicateChanges();requestLiveEdit();
}
function finishStrength(reset=false){
  if(!mark)return;
  const before=mark;mark=null;
  commit(before);
  // Changing the active look or the overlay stack can replace the available controls.
  if(reset&&!$('#textures')&&(!$('#looks')||before.look===p.e.look)){
    drawLooks();
    return;
  }
  const scroll=$('#right').scrollTop;
  panel();drawLooks();$('#right').scrollTop=scroll;
  $('#presetStrength')?.focus({preventScroll:true});
}
function presetPreview(preset){
  return '<span class="presetPreview" data-swatch="'+session.presets.indexOf(preset)+'">'+ic('magic',16)+'</span>';
}
async function loadPresetPreviews(root){
  const photo=p;
  for(const box of root.querySelectorAll('[data-swatch]')){
    const preset=session.presets[+box.dataset.swatch];
    if(!box.isConnected||photo!==p||!preset)return;
    try{
      const img=await getImage(photo,420,withPreset(photo.e,preset));
      img.alt='';
      if(box.isConnected&&photo===p)box.replaceChildren(img);
    }catch{ /* Keep the fallback icon for an unavailable preview. */ }
  }
}
function strengthSlider(kind,strength=100){
  const id=kind+'Strength',reset=kind==='preset'?'resetStrength':'resetTemplateStrength';
  return '<div class="slider strength">'+sliderLabel(id,'Gesamtstärke')+'<div class="value">'+
    '<button data-act="'+reset+'" title="Gesamtstärke auf 100 % zurücksetzen">'+ic('reset',14)+'</button>'+
    '<output id="'+kind+'Percent" for="'+id+'">'+strength+' %</output></div>'+
    '<input id="'+id+'" aria-labelledby="label-'+id+'" type="range" min="0" max="150" value="'+strength+'" style="--level:'+strength/1.5+'%"></div>';
}
function presetBar(){
  const preset=activePreset(p.e),strength=p.e.presetState?.strength;
  const saveButton='<button data-act="remember" title="Aktuelle Bearbeitung als Preset speichern">'+ic('save',15)+'Speichern</button>';
  return '<div id="personal"'+(preset?' class="hasPreset"':'')+'>'+
    (preset?'<div class="presetTitle">Eigene Presets'+saveButton+'</div>':'')+
    '<button data-act="presets" aria-haspopup="true">'+(preset?presetPreview(preset):'')+
    '<span id="presetCount">'+(preset?esc(preset.name):'Eigene Presets ('+session.presets.length+')')+'</span>'+ic('down',14)+'</button>'+
    (preset?strengthSlider('preset',strength):saveButton)+'</div>';
}
function presetAdjustments(){
  const state=p.e.presetState,base=presetBase(p.e),target=presetTarget(activePreset(p.e),base,state.tuning);
  const controls=presetRows().filter(([k])=>scalable(k)&&(target[k]!==base[k]||target[k]!==defaults[k]));
  if(target.look)controls.push(['amount','Filterstärke',0,100]);
  for(const [k,name] of [['split_amount','Split Toning'],['dusk_amount','Dämmerung']]){
    if(target[k]&&(k==='split_amount'?target.split_ssat||target.split_hsat:target.dusk_temp||target.dusk_tint||target.dusk_glow||target.dusk_density))
      controls.push([k,name,0,100]);
  }
  const extras=[target.curve&&'Gradationskurve',hasOverlay(target)&&'Overlays',target.look&&lookInfo().find(l=>l.id===target.look)?.name].filter(Boolean);
  return '<div id="presetAdjustments">'+controls.map(slider).join('')+
    (extras.length?'<p>'+esc(extras.join(' · '))+'</p>':'')+
    (!controls.length&&!extras.length?'<p>Keine abweichenden Reglerwerte.</p>':'')+'</div>';
}
function removePreset(index){
  const [removed]=session.presets.splice(index,1);
  for(const project of session.projects)for(const photo of project.photos){
    if(photo.e.presetState?.id===removed.id)delete photo.e.presetState;
  }
  hideMenu();save();panel();drawLooks();presets();
}

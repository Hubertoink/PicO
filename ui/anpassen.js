'use strict';
// A preview is always computed from a snapshot of the editor. Only Apply commits edits.
let gradeJob=null,gradeSerial=0;
const visionModels={'gpt-6.2-sol':'GPT-6.2 Sol','gpt-6.3-astra':'GPT-6.3 Astra'};
const gradeIdeas=[
  ['Verträumt','Verträumt, mit weichem Licht, sanften Pastellfarben und einem zarten Leuchten.'],
  ['Analogfilm','Wie ein feiner Analogfilm mit leicht angehobenen Schwarztönen und dezenter Körnung.'],
  ['Goldene Stunde','Ein warmes goldenes Abendlicht mit natürlichen Farben und weichen Schatten.'],
  ['Kino','Filmischer Look mit kühlen Schatten, warmen Lichtern und satten, natürlichen Farben.'],
  ['VHS','Kräftiger VHS-Look mit prismatischer Aura an den Seiten und einem dunkelblauen Verlauf von unten.'],
  ['Verlauf','Dunkle den oberen Bildrand mit einem schwarzen Verlauf ab, der zur Bildmitte sanft ausläuft.']
];
function gradeControls(){
  const controls={};
  for(const name of ['light','color','detail','fx',...Object.keys(creativeTools)]){
    for(const [key,title,lo=-100,hi=100] of ui[name].slice(1)){
      if(!['radius','threshold','tone_protect','grain_size','grain_roughness'].includes(key))controls[key]={title,lo,hi};
    }
  }
  for(const [i,band] of bands.entries()){
    for(const [prefix,title,range] of [['h','Farbton',45],['s','Sättigung',100],['l','Helligkeit',100]]){
      controls[prefix+i]={title:band+' · '+title,lo:-range,hi:range};
    }
  }
  controls.age_style={title:'Vorlage',lo:0,hi:ageStyles.length-1};
  for(const k of gradKeys)controls[k]={title:'Verlaufsfarbe',lo:0,hi:255};
  return controls;
}
function gradeValues(base,deltas,strength){
  const result={};
  if(!strength)return result;
  const curve=suggestedCurve(base.curve,deltas,strength);
  if(curve!==base.curve)result.curve=curve;
  for(const [key,{lo,hi}] of Object.entries(gradeControls())){
    if(!Number.isInteger(deltas[key]))continue;
    const owner=creativeOwner(key);
    // Scale new effects via their master slider. A VHS preset, hue or direction
    // must not turn into a different style, colour or angle at half strength.
    const fixed=owner!==key&&(!base[owner]||['age_style','grad_angle',...gradKeys].includes(key));
    const value=limit(base[key]+Math.round(deltas[key]*(fixed?1:strength/100)),lo,hi);
    if(value!==base[key])result[key]=value;
  }
  for(const k of Object.keys(result)){
    const owner=creativeOwner(k);
    if(owner!==k&&!(result[owner]??base[owner]))delete result[k];
  }
  return result;
}
function gradeRow(k,base,controls){
  if(k==='curve')return '<label class="curveProposal"><input type="checkbox" checked data-apply-key="curve"><span>Gradationskurve</span><canvas aria-label="Vorgeschlagene Kurve" id="gradeCurve" width="128" height="76"></canvas></label>';
  const creative=Object.hasOwn(creativeTools,k);
  const title=creative?creativeTools[k][0]:controls[k].title;
  return '<label class="proposedValue"><input type="checkbox" checked data-apply-key="'+k+'"><span>'+title+'</span><span class="oldValue">'+display(k,base[k])+'</span>'+ic('right',13)+'<output id="change-'+k+'"></output>'+
    (creative?'<small id="effect-'+k+'"></small>':'')+'</label>';
}
function gradeSummary(k,e){
  if(!e[k])return 'Aus';
  if(k==='skylight')return 'Farbkorrektur '+e.skylight_correction;
  if(k==='bleach')return 'Kontrast '+e.bleach_contrast+' · Lokal '+e.bleach_local+' · Sättigung '+e.bleach_sat;
  if(k==='aging')return ageStyles[e.age_style]+' · Spuren '+e.age_wear+' · Licht '+e.age_light;
  if(k==='aura')return 'Rand '+e.aura_width+' % · Wölbung '+e.aura_warp+' · Licht '+e.aura_glow;
  return gradHex(e).toUpperCase()+' · '+e.grad_angle+'° · Beginn '+e.grad_start+' % · Länge '+e.grad_length+' %';
}
// Only eligible colour filters enter the candidate list. Templates can change
// unrelated sliders, so they stay in the manual gallery.
function gradeCollections(){
  const groups=new Map(),sets=[];
  for(const item of lookInfo()){
    if(!item.id)continue;
    if(session.favorites.includes(item.id)){
      if(!groups.has(null))groups.set(null,[]);
      groups.get(null).push(item.id);
    }
    if(!groups.has(item.collection))groups.set(item.collection,[]);
    groups.get(item.collection).push(item.id);
  }
  for(const [name,ids] of groups){
    for(let i=0;i<ids.length;i+=32){
      const filters=ids.slice(i,i+32);
      const count=ids.length<=32?ids.length:(i+1)+'–'+(i+filters.length);
      sets.push({label:(name??'♥ Favoriten')+' ('+count+')',filters});
    }
  }
  return sets;
}
function aiTabs(retouch=false){
  return '<div class="aiTabs" role="group" aria-label="KI-Werkzeuge">'+
    '<button data-act="gradeForm" aria-pressed="'+!retouch+'" '+(!retouch?'disabled':'')+'>'+ic('sliders',16)+'Anpassen</button>'+
    '<button data-act="retouch" aria-pressed="'+retouch+'" '+(retouch?'disabled':'')+'>'+ic('magic',16)+'Retusche</button></div>';
}
function gradePanel(){
  const job=gradeJob={source:p,base:{...p.e},wish:'',revision:0,pack:0,looks:false};
  gradeForm(job);
}
function gradeForm(job){
  clearTimeout(job.settle);
  job.revision++;job.preview=null;job.after=null;compare=false;
  const sets=gradeCollections();
  $('#right').innerHTML=aiTabs()+'<div class="gradeForm">'+
    '<button class="outline" id="lightOnly" disabled>'+ic('light',18)+'Licht optimieren</button>'+
    '<small>Belichtung, Tonwerte und RGB-Kurve.</small>'+
    '<label for="styleWish">Eigener Wunsch</label>'+
    '<textarea id="styleWish" rows="3" maxlength="700" placeholder="Leer lassen für natürliches Licht und ausgewogene Farben …"></textarea>'+
    '<div class="gradeIdeas">'+gradeIdeas.map(([label],i)=>'<button data-idea="'+i+'">'+label+'</button>').join('')+'</div>'+
    '<label class="gradeToggle">Looks mitverwenden<input id="allowLooks" type="checkbox" role="switch"></label>'+
    '<div id="filterChoice" hidden><select id="gradeCollection" aria-label="Filter für die KI">'+sets.map(({label},i)=>'<option value="'+i+'">'+esc(label)+'</option>').join('')+'</select>'+
    '<small>Optionaler Filtervorschlag anhand von Stilbeschreibungen oder Farbproben.</small></div>'+
    '<label class="gradeModel">Modell<select id="visionModel">'+Object.entries(visionModels).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join('')+'</select></label>'+
    '<small>Beide Aktionen senden Vorschau (bis 1024 px, ohne EXIF), Regler und ggf. Wunsch an OpenAI. Es fallen API-Kosten an.</small>'+
    '<div id="gradeError" role="alert"></div><button id="gradeKey" class="outline" hidden>OpenAI einrichten</button>'+
    '<button class="primary" id="analyzeLook" disabled>'+ic('stars',17)+'Analysieren</button></div>';
  $('#right').scrollTop=0;
  const wish=$('#styleWish'),select=$('#visionModel'),allow=$('#allowLooks'),pack=$('#gradeCollection');
  select.value=Object.hasOwn(visionModels,session.visionModel)?session.visionModel:'gpt-6.2-sol';
  select.onchange=()=>{session.visionModel=select.value;save()};
  pack.value=job.pack;pack.onchange=()=>job.pack=+pack.value;
  allow.checked=job.looks;
  allow.onchange=()=>{job.looks=allow.checked;$('#filterChoice').hidden=!job.looks};
  allow.onchange();
  const syncWish=()=>{
    job.wish=wish.value;
    for(const b of $$('[data-idea]'))b.setAttribute('aria-pressed',gradeIdeas[b.dataset.idea][1]===wish.value);
  };
  wish.value=job.wish;wish.oninput=syncWish;syncWish();
  for(const b of $$('[data-idea]'))b.onclick=()=>{
    wish.value=b.getAttribute('aria-pressed')==='true'?'':gradeIdeas[b.dataset.idea][1];
    syncWish();wish.focus();
  };
  $('#gradeKey').onclick=()=>settings('openai');
  $('#analyzeLook').onclick=()=>analyzeLook(job,select.value,false,job.looks?sets[job.pack].filters:[]);
  $('#lightOnly').onclick=()=>analyzeLook(job,select.value,true,[]);
  gradeStatus(job);
}
async function gradeStatus(job){
  try{
    const status=await invoke('ai_status');
    if(job!==gradeJob||!$('#analyzeLook'))return;
    $('#analyzeLook').disabled=$('#lightOnly').disabled=!status.available;
    $('#gradeKey').hidden=status.available;
    $('#analyzeLook').hidden=!status.available;
    $('#visionModel').value=session.visionModel||'gpt-6.2-sol';
  }catch(err){
    if(job===gradeJob&&$('#gradeError'))$('#gradeError').textContent=String(err);
  }
}
document.querySelector('dialog').addEventListener('close',()=>{
  if(gradeJob&&$('#analyzeLook'))gradeStatus(gradeJob);
});
function lockGrade(locked){
  busy=locked;
  $('#aiGlow').hidden=!locked;
  $('#picture').setAttribute('aria-busy',String(locked));
  for(const el of $$('header,#layout > :not(#right)'))el.inert=locked;
}
function aiWaiting(message,buttonId){
  $('#right').innerHTML='<div class="gradeForm aiWaiting"><strong role="status">'+ic('stars',18)+message+'</strong>'+
    '<small>Dein Original bleibt erhalten. Beim Abbrechen können bereits API-Kosten angefallen sein.</small>'+
    '<button id="'+buttonId+'" class="outline">Anfrage abbrechen</button></div>';
  $('#right').scrollTop=0;
  return $('#'+buttonId);
}
async function analyzeLook(job,model,light,filters){
  if(job!==gradeJob||busy)return;
  job.model=model;
  const serial=job.serial=++gradeSerial;
  const current=Object.fromEntries(Object.keys(gradeControls()).filter(k=>job.base[k]!==0).map(k=>[k,job.base[k]]));
  Object.assign(current,curveOffsets(job.base.curve));
  lockGrade(true);
  aiWaiting(visionModels[model]+' analysiert dein Foto …','cancelGrade').onclick=()=>{
    invoke('cancel_adjustment',{serial}).catch(()=>{});
    job.serial=null;lockGrade(false);gradeForm(job);
  };
  try{
    const img=await getImage(job.source,1800,job.base);
    if(job.serial!==serial)return;
    job.before=img;
    const scale=Math.min(1,1024/Math.max(img.width,img.height));
    const canvas=surface(img.width*scale,img.height*scale);
    canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
    const image=canvas.toDataURL('image/jpeg',.9);
    const advice=await invoke('ai_adjust',{serial,model,image,wish:light?'':job.wish.trim(),current,lut:!!(job.base.look&&job.base.amount),light,filters});
    if(job!==gradeJob||job.serial!==serial)return;
    if(!advice.look&&!Object.keys(gradeValues(job.base,advice.deltas,100)).length)throw new Error(advice.reason||'Keine sinnvolle Änderung verfügbar.');
    job.advice=advice;
    reviewLook(job);
  }catch(error){
    if(job!==gradeJob||job.serial!==serial)return;
    gradeForm(job);
    $('#gradeError').textContent=error.message||String(error);
  }finally{if(job.serial===serial)lockGrade(false)}
}
function reviewLook(job){
  const {advice,base}=job,controls=gradeControls();
  const keys=[...new Set(Object.keys(gradeValues(base,advice.deltas,100)).map(creativeOwner))];
  const title=advice.title||'Mein Look';
  const filter=advice.look&&lookInfo().find(item=>item.id===advice.look.id);
  $('#right').innerHTML='<div class="ptitle">KI-Vorschlag<button id="revise" title="Wunsch ändern">'+ic('left',16)+'Zurück</button></div>'+
    '<div class="proposed"><h3>'+esc(title)+'</h3><p class="reason">'+esc(advice.reason)+'</p>'+
    '<div class="gradeView"><button data-split="100">Vorher</button><button data-split="50">Vergleich</button><button data-split="0">Nachher</button></div>'+
    '<div class="blend">'+sliderLabel('gradeMix','Stärke')+'<output id="mixValue" for="gradeMix"></output><input id="gradeMix" aria-labelledby="label-gradeMix" type="range" min="0" max="100" value="100"></div>'+
    '<div class="adjustmentList">'+(filter?'<label class="proposedValue filterRow"><input type="checkbox" checked id="useFilter"><span>Filter · '+esc(filter.name)+'</span><output id="filterAmount"></output></label>':'')+keys.map(k=>gradeRow(k,base,controls)).join('')+'</div>'+
    '<label class="saveGrade"><input id="keepGrade" type="checkbox">Als Preset speichern</label>'+
    '<input id="gradeTitle" aria-label="Name des Looks" hidden maxlength="50" value="'+esc(title)+'">'+
    '<div id="gradeError" role="alert"></div>'+
    '<div class="gradeActions"><button id="discardGrade">Verwerfen</button><button id="applyGrade" class="primary" disabled>'+ic('check',16)+'Übernehmen</button></div></div>';
  $('#right').scrollTop=0;
  for(const button of $$('.gradeView button'))button.onclick=()=>{
    job.split=+button.dataset.split;compare=false;
    for(const b of $$('.gradeView button'))b.setAttribute('aria-pressed',b===button);
    paint();
  };
  $('.gradeView [data-split="0"]').click();
  $('#discardGrade').onclick=()=>switchMode('edit');
  $('#revise').onclick=()=>{gradeForm(job);paint()};
  $('#keepGrade').onchange=()=>{
    $('#gradeTitle').hidden=!$('#keepGrade').checked;
    if(!$('#gradeTitle').hidden)$('#gradeTitle').select();
  };
  const refresh=event=>{
    const mix=+$('#gradeMix').value;
    $('#mixValue').textContent=mix+' %';
    const selected=new Set($$('[data-apply-key]:checked').map(box=>box.dataset.applyKey));
    const active=Object.fromEntries(Object.entries(advice.deltas).filter(([k])=>selected.has(curveControls.has(k)?'curve':creativeOwner(k))));
    const patch=gradeValues(base,active,mix);
    for(const k of keys){
      if(k==='curve'){drawGradeCurve(patch.curve===undefined?base.curve:patch.curve);continue}
      $('#change-'+k).textContent=display(k,patch[k]??base[k]);
      if(Object.hasOwn(creativeTools,k))$('#effect-'+k).textContent=gradeSummary(k,{...base,...patch});
    }
    if(filter){
      const amount=$('#useFilter').checked?Math.round(advice.look.amount*mix/100):0;
      if(amount)Object.assign(patch,categoryDefaults('look'),{look:filter.id,amount});
      $('#filterAmount').textContent=amount?amount+' %':'Aus';
    }
    if(job.split===100)$('.gradeView [data-split="0"]').click();
    $('#applyGrade').disabled=true;
    const live=event?.type==='input';
    clearTimeout(job.settle);
    if(live)job.settle=setTimeout(()=>{if(job===gradeJob&&$('#gradeMix'))refresh()},180);
    job.preview={patch,revision:++job.revision,live};
    renderGrade(job);
  };
  $('#gradeMix').oninput=$('#gradeMix').onchange=refresh;
  for(const box of $$('[data-apply-key],#useFilter'))box.onchange=refresh;
  $('#applyGrade').onclick=()=>applyGrade(job);
  refresh();
}
// Collapse bursts of slider changes into the most recent preview. No network here.
async function renderGrade(job){
  if(job.rendering)return;
  job.rendering=true;
  try{
    while(job===gradeJob&&job.preview){
      const {patch,revision,live}=job.preview;
      job.preview=null;
      try{
        const values=Object.keys(patch);
        const after=values.length?await getImage(job.source,live?720:1800,{...job.base,...patch}):job.before;
        if(job!==gradeJob||job.revision!==revision&&(!live||!job.preview?.live))continue;
        job.after=after;job.patch=patch;
        paint();
        $('#gradeError').textContent='';
        $('#applyGrade').disabled=live||!values.length;
      }catch(err){
        if(job===gradeJob&&job.revision===revision)$('#gradeError').textContent=String(err);
      }
    }
  }finally{job.rendering=false}
}
function applyGrade(job){
  if(job!==gradeJob||busy||$('#applyGrade').disabled)return;
  if(p!==job.source||JSON.stringify(job.base)!==JSON.stringify(p.e)){
    problem('Das Foto hat sich geändert. Bitte öffne die Anpassung erneut.');return;
  }
  if($('#keepGrade').checked){
    const name=$('#gradeTitle').value.trim();
    if(!name){$('#gradeTitle').focus();return}
    const deltas={},edit={};
    for(const [k,val] of Object.entries(job.patch)){
      if(k==='curve'||categoryKeys('look').includes(k))edit[k]=val;
      else if(creativeKeys.includes(k)){
        for(const key of categoryKeys(creativeOwner(k)))edit[key]=job.patch[key]??job.base[key];
      }else deltas[k]=val-job.base[k];
    }
    const preset={id:presetId(),name,deltas,edit};
    session.presets.push(preset);
    job.patch.presetState=presetState(preset,presetValues(p.e));
  }
  gradeJob=null;session.mode='edit';updateNav();
  group=[...Object.keys(creativeTools),'curve','light','color','mixer','detail','fx'].find(g=>categoryKeys(g).some(k=>k in job.patch))||group;
  if(Object.hasOwn(creativeTools,group))session.toolTab='creative';
  adjust(job.patch);
  $('#right .section[aria-expanded=true]')?.parentElement.scrollIntoView({block:'nearest'});
  toast('Anpassung übernommen · Strg+Z zum Rückgängigmachen');
}


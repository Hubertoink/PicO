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
      if(!['radius','threshold'].includes(key))controls[key]={title,lo,hi};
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
  const creative=Object.hasOwn(creativeTools,k);
  const title=creative?creativeTools[k][0]:controls[k].title;
  return '<label class="proposedValue"><input type="checkbox" checked data-apply-key="'+k+'"><span>'+title+'</span><span class="oldValue">'+display(k,base[k])+'</span>'+ic('right',13)+'<output id="change-'+k+'"></output>'+
    (creative?'<small id="effect-'+k+'"></small>':'')+'</label>';
}
function gradeSummary(k,e){
  if(!e[k])return 'Aus';
  if(k==='aging')return ageStyles[e.age_style]+' · Spuren '+e.age_wear+' · Licht '+e.age_light;
  if(k==='aura')return 'Rand '+e.aura_width+' % · Wölbung '+e.aura_warp+' · Licht '+e.aura_glow;
  return gradHex(e).toUpperCase()+' · '+e.grad_angle+'° · Beginn '+e.grad_start+' % · Länge '+e.grad_length+' %';
}
async function gradeDialog(){
  if(!project||!p||busy||dlg.open)return;
  const job=gradeJob={source:p,base:{...p.e},wish:'',serial:++gradeSerial};
  busy=true;
  dialog('KI anpassen','<p>Vorschau wird lokal vorbereitet …</p><progress></progress>',false);
  try{
    const img=await getImage(job.source,1800,job.base);
    const scale=Math.min(1,1024/Math.max(img.width,img.height));
    const canvas=surface(img.width*scale,img.height*scale);
    canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
    job.frame=canvas.toDataURL('image/jpeg',.9);
    job.resolution=canvas.width+' × '+canvas.height;
    const before=surface(img.width,img.height);
    before.getContext('2d').drawImage(img,0,0);
    job.before={url:before.toDataURL('image/png'),w:img.width,h:img.height};
    await gradeForm(job);
  }finally{busy=false}
}
async function gradeForm(job){
  job.revision=(job.revision||0)+1;
  job.preview=null;
  dialog('KI anpassen',
    '<div class="retouchGrid gradeGrid"><div class="sourceFrame"><img id="sendPhoto" alt="Dieses JPEG wird zur Analyse gesendet"><div class="sourceInfo"><span>'+esc(job.source.name)+'</span><span>'+job.resolution+' px · ohne EXIF</span></div></div>'+
    '<div class="retouchForm"><label for="styleWish">Welchen Look möchtest du?</label>'+
    '<textarea id="styleWish" rows="3" maxlength="700" placeholder="Zum Beispiel verträumt, mit weichem Licht und warmen Hauttönen …"></textarea>'+
    '<div class="examples gradeIdeas">'+gradeIdeas.map(([label],i)=>'<button data-idea="'+i+'">'+label+'</button>').join('')+'</div>'+
    '<p class="notice">Lass das Feld leer für eine natürliche Korrektur von Licht und Farbe.</p>'+
    '<div class="outputSettings"><label for="visionModel">Modell</label><select id="visionModel">'+Object.entries(visionModels).map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join('')+'</select></div>'+
    '<div id="keySlot"></div>'+
    '<p class="notice">„Analysieren“ sendet die gezeigte Vorschau, die Reglerwerte und deinen Wunsch an OpenAI. Die Analyse kostet API-Guthaben. PicO berechnet den Look lokal in deinen Werkzeugen.</p>'+
    '<div id="genError" role="alert"></div><div class="actions"><button data-act="close">Abbrechen</button><button class="primary" id="analyzeLook" disabled>'+ic('magic')+'Analysieren</button></div></div></div>');
  $('#sendPhoto').src=job.frame;
  const wish=$('#styleWish'),select=$('#visionModel');
  select.value=Object.hasOwn(visionModels,session.visionModel)?session.visionModel:'gpt-6.2-sol';
  select.onchange=()=>{session.visionModel=select.value;save()};
  const syncWish=()=>{
    job.wish=wish.value;
    for(const b of $$('[data-idea]'))b.setAttribute('aria-pressed',gradeIdeas[b.dataset.idea][1]===wish.value);
  };
  wish.value=job.wish;wish.oninput=syncWish;syncWish();
  for(const b of $$('[data-idea]'))b.onclick=()=>{
    wish.value=b.getAttribute('aria-pressed')==='true'?'':gradeIdeas[b.dataset.idea][1];
    syncWish();wish.focus();
  };
  $('#analyzeLook').onclick=()=>analyzeLook(job,select.value);
  await editKeyForm();
  if(job===gradeJob&&dlg.open)wish.focus();
}
async function analyzeLook(job,model){
  if(job!==gradeJob||!job.available||busy)return;
  job.model=model;
  const current=Object.fromEntries(Object.keys(gradeControls()).filter(k=>job.base[k]!==0).map(k=>[k,job.base[k]]));
  const form=$('.gradeGrid .retouchForm');
  busy=true;form.hidden=true;$('.dialogtitle button').hidden=true;
  form.insertAdjacentHTML('afterend','<div class="waitRetouch"><b>'+visionModels[model]+' analysiert dein Foto</b><progress></progress><p>PicO wartet auf die Einstellungen. Dein Bild bleibt bis zum Übernehmen unverändert.</p><button id="cancelGrade" class="outline">Anfrage abbrechen</button></div>');
  $('#cancelGrade').onclick=()=>{
    invoke('cancel_adjustment',{serial:job.serial}).catch(()=>{});
    gradeJob=null;busy=false;dlg.close();
  };
  try{
    const advice=await invoke('ai_adjust',{serial:job.serial,model,image:job.frame,wish:job.wish.trim(),current,lut:!!(job.base.look&&job.base.amount)});
    if(job!==gradeJob)return;
    if(!Object.keys(gradeValues(job.base,advice.deltas,100)).length)throw new Error(advice.reason||'Keine sinnvolle Änderung verfügbar. Probiere einen anderen Wunsch.');
    job.advice=advice;
    reviewLook(job);
  }catch(error){
    if(job!==gradeJob)return;
    form.hidden=false;$('.waitRetouch')?.remove();$('.dialogtitle button').hidden=false;
    $('#genError').textContent=error.message||String(error);
  }finally{if(job===gradeJob)busy=false}
}
function reviewLook(job){
  const {advice,base,before}=job,controls=gradeControls();
  const keys=[...new Set(Object.keys(gradeValues(base,advice.deltas,100)).map(creativeOwner))];
  const title=advice.title||'Mein Look';
  dialog('Anpassung prüfen',
    '<div class="gradeReview"><div class="gradeCompare">'+comparisonView()+'</div>'+
    '<div class="proposed"><div class="modelName">'+ic('magic')+visionModels[job.model]+'</div><h3>'+esc(title)+'</h3><p class="reason">'+esc(advice.reason)+'</p>'+
    '<label class="blend"><span>Stärke</span><output id="mixValue" for="gradeMix"></output><input id="gradeMix" type="range" min="0" max="100" value="100"></label>'+
    '<div class="adjustmentList">'+keys.map(k=>gradeRow(k,base,controls)).join('')+'</div>'+
    '<label class="saveGrade"><input id="keepGrade" type="checkbox">Als eigenen Look speichern</label>'+
    '<input id="gradeTitle" aria-label="Name des Looks" hidden maxlength="50" value="'+esc(title)+'">'+
    '<div id="genError" role="alert"></div></div></div>'+
    '<div class="actions gradeActions"><button id="revise">'+ic('left',15)+'Wunsch ändern</button><button data-act="close">Verwerfen</button><button id="applyGrade" class="primary" disabled>'+ic('check',16)+'Übernehmen</button></div>');
  initComparison(before,before);
  $('[data-split="0"]').click();
  $('#keepGrade').onchange=()=>{
    $('#gradeTitle').hidden=!$('#keepGrade').checked;
    if(!$('#gradeTitle').hidden)$('#gradeTitle').select();
  };
  $('#revise').onclick=()=>gradeForm(job).catch(problem);
  const refresh=()=>{
    const mix=+$('#gradeMix').value;
    $('#mixValue').textContent=mix+' %';
    const selected=new Set($$('[data-apply-key]:checked').map(box=>box.dataset.applyKey));
    const active=Object.fromEntries(Object.entries(advice.deltas).filter(([k])=>selected.has(creativeOwner(k))));
    const patch=gradeValues(base,active,mix);
    for(const k of keys){
      $('#change-'+k).textContent=display(k,patch[k]??base[k]);
      if(Object.hasOwn(creativeTools,k))$('#effect-'+k).textContent=gradeSummary(k,{...base,...patch});
    }
    if($('#split').value==='100')$('[data-split="0"]').click();
    $('#applyGrade').disabled=true;
    job.preview={patch,revision:++job.revision};
    renderGrade(job);
  };
  $('#gradeMix').oninput=refresh;
  for(const box of $$('[data-apply-key]'))box.onchange=refresh;
  $('#applyGrade').onclick=()=>applyGrade(job);
  refresh();
}
// Collapse bursts of slider changes into the most recent preview. No network here.
async function renderGrade(job){
  if(job.rendering)return;
  job.rendering=true;
  try{
    while(job===gradeJob&&job.preview){
      const {patch,revision}=job.preview;
      job.preview=null;
      try{
        const values=Object.keys(patch);
        let url=job.before.url;
        if(values.length){
          const image=await getImage(job.source,1800,{...job.base,...patch});
          if(job!==gradeJob||job.revision!==revision)continue;
          const frame=surface(image.width,image.height);
          frame.getContext('2d').drawImage(image,0,0);
          url=frame.toDataURL('image/jpeg',.98);
        }
        const loaded=new Image();loaded.src=url;await loaded.decode();
        if(job!==gradeJob||job.revision!==revision||!dlg.open)continue;
        $('#afterPhoto').src=url;
        job.patch=patch;
        $('#genError').textContent='';
        $('#applyGrade').disabled=!values.length;
      }catch(err){
        if(job===gradeJob&&job.revision===revision&&dlg.open)$('#genError').textContent=String(err);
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
      if(creativeKeys.includes(k)){
        for(const key of categoryKeys(creativeOwner(k)))edit[key]=job.patch[key]??job.base[key];
      }else deltas[k]=val-job.base[k];
    }
    session.presets.push({name,deltas,edit});
  }
  gradeJob=null;dlg.close();
  if(mode()==='edit'){
    group=[...Object.keys(creativeTools),'light','color','mixer','detail','fx'].find(g=>categoryKeys(g).some(k=>k in job.patch))||group;
    if(Object.hasOwn(creativeTools,group))session.toolTab='creative';
  }
  adjust(job.patch);
  $('#right .section[aria-expanded=true]')?.parentElement.scrollIntoView({block:'nearest'});
  toast('Anpassung übernommen · Strg+Z zum Rückgängigmachen');
}
document.querySelector('dialog').addEventListener('close',()=>{
  if(!document.querySelector('dialog').open){
    gradeJob=null;
    if(document.querySelector('.gradeGrid,.gradeReview'))document.querySelector('.modal').replaceChildren();
  }
});


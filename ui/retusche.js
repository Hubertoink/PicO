// The preview and API request share one in-memory JPEG, prepared in Rust.
let retouchJob=null;
const retouchPrompts=[
  ['Hautretusche','Entferne kleine Hautunreinheiten und schärfe die Hautdetails dezent. Erhalte Poren, Sommersprossen, Gesichtszüge und die natürliche Hautstruktur.'],
  ['T-Shirt umfärben','Ändere nur die Farbe des T-Shirts. Erhalte Stoffstruktur, Falten, Aufdruck und Schatten.'],
  ['Hintergrund','Zeichne nur den Hintergrund sanft und natürlich weich. Lasse das Hauptmotiv und die feinen Konturen der Haare unverändert.']
];
async function retouchPanel(){
  if(!gradeJob||!p||busy||dlg.open||mode()!=='ai')return;
  const job=retouchJob={source:p,draft:gradeJob.retouch??={prompt:'',quality:'high',shirt:false,color:''}};
  compare=false;paint();
  lockGrade(true);
  $('#right').innerHTML='<div class="gradeForm aiWaiting"><strong role="status">'+ic('magic')+'Foto wird lokal vorbereitet …</strong><small>PicO entfernt die Kameradaten für die Anfrage.</small></div>';
  try{
    const preview=await invoke('retouch_prepare',{id:p.id,edit:engineEdit(p,p.e)});
    if(job!==retouchJob){
      invoke('retouch_discard',{serial:preview.serial}).catch(()=>{});return;
    }
    job.preview=preview;
    const img=$('#sendPhoto');
    img.src=preview.url;
    await img.decode();
    if(job!==retouchJob)return;
    const info=$('.sourceInfo');
    info.firstElementChild.textContent=job.source.name;
    info.lastElementChild.textContent=preview.w+' × '+preview.h+' px';
    $('#aiSource').hidden=info.hidden=false;
    retouchForm(job);
  }catch(err){
    if(job!==retouchJob)return;
    discardRetouch();gradeForm(gradeJob);
    $('#gradeError').textContent=String(err);
  }finally{lockGrade(false)}
}
function retouchForm(job){
  const {draft,preview}=job;
  $('#right').innerHTML=aiTabs(true)+'<div class="gradeForm retouchForm">'+
    '<label for="instructions">Was möchtest du ändern?</label>'+
    '<div class="gradeIdeas">'+retouchPrompts.map(([title],i)=>'<button data-example="'+i+'">'+title+'</button>').join('')+'</div>'+
    '<label id="shirtTarget" hidden>Zielfarbe<input id="shirtColor" maxlength="80" autocomplete="off" placeholder="Farbname oder Hexcode"></label>'+
    '<textarea id="instructions" maxlength="2400" rows="5" placeholder="Wähle eine Vorlage oder beschreibe deine Änderung …"></textarea>'+
    '<label class="gradeModel">Qualität<select id="quality"><option value="high">Hoch</option><option value="max">Maximal</option></select></label>'+
    '<div class="gradeModel">Ausgabe<span>'+preview.size+' px</span></div>'+
    '<div class="gradeModel">Modell<span>GPT-Image-2.6 Sunburst</span></div>'+
    '<small>OpenAI erhält das gezeigte JPEG ohne EXIF und deinen Text. Es fallen API-Kosten an. Prüfe vor dem Speichern der Kopie auch andere Bilddetails.</small>'+
    '<div id="genError" role="alert"></div><button id="imageKey" class="outline" hidden>OpenAI einrichten</button>'+
    '<button class="primary" data-act="generate" disabled>'+ic('magic')+'An OpenAI senden</button></div>';
  $('#right').scrollTop=0;
  const input=$('#instructions'),quality=$('#quality');
  quality.value=draft.quality;quality.onchange=()=>draft.quality=quality.value;
  const color=$('#shirtColor');
  color.value=draft.color;input.value=draft.prompt;
  color.oninput=input.oninput=()=>{
    draft.color=color.value;
    draft.prompt=input.value;
    $('#shirtTarget').hidden=!draft.shirt;
    input.maxLength=draft.shirt?2290:2400;
    for(const b of $$('[data-example]')){
      const active=b.dataset.example==='1'?draft.shirt:!draft.shirt&&draft.prompt===retouchPrompts[b.dataset.example][1];
      b.setAttribute('aria-pressed',active);
    }
    $('[data-act=generate]').disabled=!job.available||!retouchInstruction(draft);
  };
  for(const button of $$('[data-example]'))button.onclick=()=>{
    const active=button.getAttribute('aria-pressed')==='true';
    draft.shirt=!active&&button.dataset.example==='1';
    input.value=active?'':retouchPrompts[button.dataset.example][1];
    input.oninput();
    if(draft.shirt)color.select();else input.focus();
  };
  input.oninput();
  $('#imageKey').onclick=()=>settings('openai');
  retouchStatus(job);
}
async function retouchStatus(job){
  const key=$('#imageKey');
  try{
    const status=await invoke('ai_status');
    if(job!==retouchJob||!key.isConnected)return;
    job.available=status.available;
    key.hidden=status.available;
    $('[data-act=generate]').hidden=!status.available;
    $('#instructions').oninput();
  }catch(err){
    if(key.isConnected)$('#genError').textContent=String(err);
  }
}
function retouchInstruction(draft){
  const text=draft.prompt.trim();
  if(!draft.shirt)return text;
  const color=draft.color.trim();
  return color&&text?text+'\nFärbe das T-Shirt in '+color+'.':'';
}
async function generateRetouch(){
  const job=retouchJob;
  if(!job||busy||!job.available)return;
  const prompt=retouchInstruction(job.draft),{quality}=job.draft;
  if(!prompt)return;
  lockGrade(true);
  aiWaiting('Sunburst retuschiert …','stopImage').onclick=async()=>{
    $('#stopImage').disabled=true;
    await discardRetouch();
    lockGrade(false);
    retouchPanel();
  };
  try{
    const result=await invoke('retouch_generate',{serial:job.preview.serial,prompt:prompt.trim(),quality});
    if(job!==retouchJob)return;
    job.result=result;retouchComparison(job);
  }catch(err){
    if(job!==retouchJob)return;
    retouchForm(job);
    $('#genError').textContent=String(err);
  }finally{if(job===retouchJob)lockGrade(false)}
}
function retouchComparison(job){
  const {preview,result}=job;
  dialog('Änderung prüfen',
    comparisonView()+
    '<p class="reviewNote">Kontrolliere besonders Gesichter, Schrift und feine Details. Die KI-Kopie ('+result.size+' px) wird als eigenes Foto mit den gleichen Tags lokal gespeichert. Das Ausgangsfoto bleibt erhalten.</p><div id="genError" role="alert"></div>'+
    '<div class="actions"><button data-act="close">Verwerfen</button><button class="primary" data-act="acceptCopy">'+ic('plus')+'Als Kopie übernehmen</button></div>');
  $('#beforePhoto').src=preview.url;$('#afterPhoto').src=result.url;
  $('.wipe').style.setProperty('--ratio',result.w/result.h);
  dlg.addEventListener('close',initComparison(),{once:true});
}
function comparisonView(){
  return '<div class="comparePane"><div class="wipe" title="Strg + Mausrad zum Zoomen"><img id="afterPhoto" alt="KI-Vorschlag"><div class="beforeClip"><img id="beforePhoto" alt="Bisheriger Bildstand"></div><span class="divider"></span><input id="split" type="range" min="0" max="100" value="50" aria-label="Anteil vorher"></div></div>'+
    '<div class="chooseView"><button data-split="100">Vorher</button><button data-split="50" aria-pressed="true">'+ic('compare',15)+'Vergleichen</button><button data-split="0">Nachher</button><span class="line"></span><button id="reviewZoom" title="Mit Strg + Mausrad zoomen oder zum Einpassen klicken">Strg + Mausrad</button></div>';
}
function initComparison(){
  const wipe=$('.wipe');
  let scale=1,tx=0,ty=0,pan=null;
  const move=()=>{
    for(const image of wipe.querySelectorAll('img'))image.style.transform='translate('+tx+'px,'+ty+'px) scale('+scale+')';
  };
  const zoom=(next,x,y)=>{
    const project=(offset,pos,length)=>limit(pos-(pos-offset)*next/scale,length*(1-next),0);
    tx=project(tx,x,wipe.clientWidth);ty=project(ty,y,wipe.clientHeight);
    scale=next;
    move();
    $('#reviewZoom').textContent=next===1?'Strg + Mausrad':'Einpassen · '+next.toLocaleString('de-DE',{maximumFractionDigits:1})+'×';
  };
  bindZoom(wipe,(factor,ev)=>{
    const box=wipe.getBoundingClientRect();
    zoom(limit(scale*factor,1,12),ev.clientX-box.x,ev.clientY-box.y);
  });
  wipe.onpointerdown=ev=>{
    if(ev.button!==1||scale===1)return;
    ev.preventDefault();wipe.setPointerCapture(ev.pointerId);
    pan={id:ev.pointerId,x:ev.clientX-tx,y:ev.clientY-ty};
    wipe.style.cursor='grabbing';
  };
  wipe.onpointermove=ev=>{
    if(pan?.id!==ev.pointerId)return;
    tx=limit(ev.clientX-pan.x,wipe.clientWidth*(1-scale),0);
    ty=limit(ev.clientY-pan.y,wipe.clientHeight*(1-scale),0);
    move();
  };
  wipe.onlostpointercapture=()=>{pan=null;wipe.style.cursor=''};
  $('#reviewZoom').onclick=()=>zoom(scale===1?2:1,wipe.clientWidth/2,wipe.clientHeight/2);
  const observer=new ResizeObserver(()=>{if(wipe.isConnected&&scale>1)zoom(1,0,0)});
  observer.observe(wipe);
  const split=$('#split'),update=()=>{
    wipe.style.setProperty('--pos',split.value+'%');
    $('.divider').hidden=+split.value===0||+split.value===100;
    const active=+split.value>0&&+split.value<100?'50':split.value;
    for(const b of $$('.chooseView [data-split]'))b.setAttribute('aria-pressed',String(b.dataset.split===active));
  };
  split.oninput=update;
  for(const b of $$('.chooseView [data-split]'))b.onclick=()=>{split.value=b.dataset.split;update()};
  update();
  return ()=>observer.disconnect();
}
async function acceptRetouch(){
  const job=retouchJob;
  if(!job?.result||busy)return;
  busy=true;
  const buttons=$$('.modal button');for(const b of buttons)b.disabled=true;
  try{
    const copy=await invoke('retouch_accept',{serial:job.preview.serial});
    const photo={...copy,e:neutral(),tags:[...job.source.tags],flag:0};
    project.photos.splice(project.photos.indexOf(job.source)+1,0,photo);
    project.filter=0;dlg.close();choose(photo);
    toast('KI-Kopie im Arbeitstisch gespeichert');
  }catch(e){
    $('#genError').textContent=String(e);
    for(const b of buttons)b.disabled=false;
  }finally{busy=false}
}
function discardRetouch(){
  const job=retouchJob;retouchJob=null;
  if(!job)return;
  $('#aiSource').hidden=$('.sourceInfo').hidden=true;
  $('#sendPhoto').removeAttribute('src');
  if(job.preview)return invoke('retouch_discard',{serial:job.preview.serial}).catch(()=>{});
}
document.querySelector('dialog').addEventListener('close',()=>{
  if(document.querySelector('dialog').open)return;
  if($('.modal .comparePane')){
    $('.modal').replaceChildren();
    if(retouchJob?.result){
      retouchJob.result=null;
      retouchForm(retouchJob);
    }
  }else if(retouchJob&&$('#imageKey'))retouchStatus(retouchJob);
});


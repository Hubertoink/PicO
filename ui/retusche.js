// The preview and API request share one in-memory JPEG, prepared in Rust.
let retouchJob=null;
const retouchPrompts=[
  ['Hautretusche','Entferne nur die kleinen Hautunreinheiten. Erhalte Poren, Sommersprossen, Gesichtszüge und die natürliche Hautstruktur.'],
  ['T-Shirt umfärben','Ändere ausschließlich die Farbe des blauen T-Shirts in Gelb. Erhalte Stoffstruktur, Falten, Aufdruck und Schatten.'],
  ['Hintergrund','Zeichne nur den Hintergrund sanft und natürlich weich. Lasse das Hauptmotiv und die feinen Konturen der Haare unverändert.']
];
async function retouchDialog(){
  if(!project||!p||busy||dlg.open)return;
  const source=p;
  busy=true;
  dialog('Foto vorbereiten','<p>PicO berechnet den aktuellen Bildstand und entfernt die Kameradaten für die Anfrage.</p><progress></progress>',false);
  try{
    const preview=await invoke('retouch_prepare',{id:source.id,edit:engineEdit(source,source.e)});
    const job=retouchJob={preview,source};
    dialog('KI-Retusche',
      '<div class="retouchGrid"><div class="sourceFrame"><img id="sendPhoto" alt="Foto für die Anfrage"><div class="sourceInfo"><span>'+esc(source.name)+'</span><span>'+preview.w+' × '+preview.h+' px</span></div></div>'+
      '<div class="retouchForm"><div class="modelName">'+ic('magic')+'GPT-Image-2.6 Sunburst</div>'+
      '<label for="instructions">Was möchtest du ändern?</label>'+
      '<textarea id="instructions" maxlength="2400" rows="4" placeholder="Beschreibe dein Motiv und was sich ändern soll …" autofocus></textarea>'+
      '<div class="examples">'+retouchPrompts.map(([title],i)=>'<button data-example="'+i+'">'+title+'</button>').join('')+'</div>'+
      '<div class="outputSettings"><label for="quality">Qualität</label><select id="quality"><option value="high">Hoch</option><option value="max">Maximal</option></select></div>'+
      '<div class="outputSettings">Ausgabe<span>'+preview.size+' px</span></div>'+
      '<div id="keySlot"></div><p class="notice">Mit „An OpenAI senden“ überträgst du das gezeigte JPEG ohne EXIF und deinen Text an OpenAI. Die Anfrage kostet API-Guthaben. Die KI kann auch andere Bilddetails verändern.</p>'+
      '<div id="genError" role="alert"></div><div class="actions"><button data-act="close">Abbrechen</button><button class="primary" data-act="generate" disabled>'+ic('magic')+'An OpenAI senden</button></div></div></div>');
    $('#sendPhoto').src=preview.url;
    $('#instructions').oninput=validatePrompt;
    for(const button of $$('.examples button'))button.onclick=()=>{
      $('#instructions').value=retouchPrompts[+button.dataset.example][1];validatePrompt();$('#instructions').focus();
    };
    await editKeyForm();
    if(retouchJob===job)$('#instructions').focus();
  }finally{busy=false}
}
function validatePrompt(){
  if($('#analyzeLook'))$('#analyzeLook').disabled=!gradeJob?.available;
  if($('#instructions'))$('[data-act=generate]').disabled=!retouchJob?.available||!$('#instructions').value.trim();
}
async function editKeyForm(){
  const job=gradeJob||retouchJob,status=await invoke('ai_status');
  if(!job||job!==(gradeJob||retouchJob)||!$('#keySlot'))return;
  job.available=status.available;
  $('#keySlot').innerHTML=status.available?
    '<div class="keyOK">'+ic('check',14)+(status.saved?'API-Schlüssel gespeichert':'API-Schlüssel verfügbar')+(status.saved?'<button data-act="removeKey">Entfernen</button>':'')+'</div>':
    '<form id="imageKey"><input type="password" id="imageToken" aria-label="OpenAI-API-Schlüssel" autocomplete="new-password" placeholder="OpenAI-API-Schlüssel" required><button>Speichern</button></form><small>'+keyStorageNote()+'</small>';
  validatePrompt();
  if($('#imageKey'))$('#imageKey').onsubmit=async ev=>{
    ev.preventDefault();const key=$('#imageToken').value.trim();$('#imageToken').value='';
    if(!key)return;
    try{await invoke('ai_key',{key});await editKeyForm()}catch(e){if($('#genError'))$('#genError').textContent=String(e)}
  };
}
async function generateRetouch(){
  const job=retouchJob;
  if(!job||busy||!job.available)return;
  const prompt=$('#instructions').value.trim(),quality=$('#quality').value;
  if(!prompt)return;
  const form=$('.retouchForm');
  busy=true;form.hidden=true;
  $('.dialogtitle button').hidden=true;
  form.insertAdjacentHTML('afterend','<div class="waitRetouch"><b>Sunburst bearbeitet dein Foto</b><progress></progress><p>Das kann einige Minuten dauern. Dein Foto bleibt unverändert. Beim Abbrechen können bereits API-Kosten angefallen sein.</p><button class="outline" id="stopImage">Anfrage abbrechen</button></div>');
  $('#stopImage').onclick=()=>{busy=false;discardRetouch();dlg.close()};
  try{
    const result=await invoke('retouch_generate',{serial:job.preview.serial,prompt,quality});
    if(job!==retouchJob)return;
    job.result=result;retouchComparison(job);
  }catch(err){
    if(job!==retouchJob)return;
    form.hidden=false;$('.waitRetouch')?.remove();$('.dialogtitle button').hidden=false;
    $('#genError').textContent=String(err);
  }finally{if(job===retouchJob)busy=false}
}
function retouchComparison(job){
  const {preview,result}=job;
  dialog('Änderung prüfen',
    comparisonView()+
    '<p class="reviewNote">Kontrolliere besonders Gesichter, Schrift und feine Details. Die KI-Kopie ('+result.size+' px) wird als eigenes Foto mit den gleichen Tags lokal gespeichert. Das Ausgangsfoto bleibt erhalten.</p><div id="genError" role="alert"></div>'+
    '<div class="actions"><button data-act="close">Verwerfen</button><button class="primary" data-act="acceptCopy">'+ic('plus')+'Als Kopie übernehmen</button></div>');
  initComparison(preview,result);
}
function comparisonView(){
  return '<div class="comparePane"><div class="wipe" title="Strg + Mausrad zum Zoomen"><img id="afterPhoto" alt="KI-Vorschlag"><div class="beforeClip"><img id="beforePhoto" alt="Bisheriger Bildstand"></div><span class="divider"></span><input id="split" type="range" min="0" max="100" value="50" aria-label="Anteil vorher"></div></div>'+
    '<div class="chooseView"><button data-split="100">Vorher</button><button data-split="50" aria-pressed="true">'+ic('compare',15)+'Vergleichen</button><button data-split="0">Nachher</button><span class="line"></span><button id="reviewZoom" title="Mit Strg + Mausrad zoomen oder zum Einpassen klicken">Strg + Mausrad</button></div>';
}
function initComparison(preview,result){
  const wipe=$('.wipe');
  wipe.style.aspectRatio=result.w+' / '+result.h;
  wipe.style.width='min(100%,'+(46*result.w/result.h)+'vh)';
  $('#beforePhoto').src=preview.url;$('#afterPhoto').src=result.url;
  let scale=1,tx=0,ty=0;
  const zoom=(next,x,y)=>{
    const project=(offset,pos,length)=>limit(pos-(pos-offset)*next/scale,length*(1-next),0);
    tx=project(tx,x,wipe.clientWidth);ty=project(ty,y,wipe.clientHeight);
    scale=next;
    for(const image of $$('.wipe img'))image.style.transform='translate('+tx+'px,'+ty+'px) scale('+next+')';
    $('#reviewZoom').textContent=next===1?'Strg + Mausrad':'Einpassen · '+next.toLocaleString('de-DE',{maximumFractionDigits:1})+'×';
  };
  wipe.addEventListener('wheel',ev=>{
    if(!ev.ctrlKey)return;
    ev.preventDefault();
    const box=wipe.getBoundingClientRect();
    const delta=ev.deltaY*(ev.deltaMode===1?16:ev.deltaMode===2?500:1);
    zoom(limit(scale*Math.exp(-limit(delta,-240,240)*.002),1,12),ev.clientX-box.x,ev.clientY-box.y);
  },{passive:false});
  $('#reviewZoom').onclick=()=>zoom(scale===1?2:1,wipe.clientWidth/2,wipe.clientHeight/2);
  new ResizeObserver(()=>{if(wipe.isConnected&&scale>1)zoom(1,0,0)}).observe(wipe);
  const split=$('#split'),update=()=>{
    wipe.style.setProperty('--pos',split.value+'%');
    $('.divider').hidden=+split.value===0||+split.value===100;
    for(const b of $$('[data-split]'))b.setAttribute('aria-pressed',String(b.dataset.split===split.value));
  };
  split.oninput=update;
  for(const b of $$('[data-split]'))b.onclick=()=>{split.value=b.dataset.split;update()};
  update();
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
    project.filter=0;retouchJob=null;dlg.close();choose(photo);
    toast('KI-Kopie im Arbeitstisch gespeichert');
  }catch(e){
    $('#genError').textContent=String(e);
    for(const b of buttons)b.disabled=false;
  }finally{busy=false}
}
function discardRetouch(){
  const job=retouchJob;retouchJob=null;
  if(job)invoke('retouch_discard',{serial:job.preview.serial}).catch(()=>{});
}
document.querySelector('dialog').addEventListener('close',()=>{
  if(!document.querySelector('dialog').open){
    discardRetouch();
    if(document.querySelector('.retouchGrid,.comparePane'))document.querySelector('.modal').replaceChildren();
  }
});


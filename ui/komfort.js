'use strict';

function updateNav(){
  const nav=$('header nav');
  for(const button of nav.children)button.setAttribute('aria-pressed',mode()===button.dataset.mode);
  const active=nav.querySelector('[aria-pressed=true]');
  if(!active?.offsetWidth)return;
  nav.style.setProperty('--pos',active.offsetLeft+'px');
  nav.style.setProperty('--width',active.offsetWidth+'px');
}

function setDockVisible(visible){
  const toggle=$('#toggleDock');
  document.body.classList.toggle('dockHidden',!visible);
  toggle.setAttribute('aria-expanded',String(visible));
  toggle.title=visible?'Werkzeuge ausblenden':'Werkzeuge einblenden';
  toggle.setAttribute('aria-label',toggle.title);
}
document.getElementById('toggleDock').onclick=()=>setDockVisible(document.body.classList.contains('dockHidden'));
matchMedia('(max-width:947px)').addEventListener('change',()=>setDockVisible(true));

function switchMode(next){
  setDockVisible(true);
  const previous=mode();
  if(previous===next)return;
  session.mode=next;
  if(currentImage&&previous!=='grid'&&next!=='grid'&&!$('#canvasArea').hidden){
    // Keep the zoom and the loaded image while changing the tools.
    compare=false;stroke=null;lookJob++;
    updateNav();panel();paint();drawLooks();
    $('#right').scrollTop=0;
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      $('#right').animate([{opacity:.55,transform:'translateX(7px)'},{opacity:1,transform:'none'}],{duration:210,easing:'ease-out'});
  }else show();
  save();
}

const dateStyles={iso:'JJJJ-MM-TT',compact:'JJJJMMTT',de:'TT.MM.JJJJ'};
const upscaleDevices={auto:'Automatisch',npu:'NPU · AMD Ryzen AI',gpu:'GPU · DirectX',cpu:'CPU'};
let hardwareResults=null;
const separators={'_':'Unterstrich  _','-':'Bindestrich  –',' ':'Leerzeichen'};
const backdropModes={solid:'Einfarbig',blur:'Foto weichzeichnen',checker:'Schachbrett'};
const backdropTones={black:['Schwarz','#101012'],coal:['Anthrazit','#202023'],slate:['Graphit','#323236'],grey:['Grau','#505054']};
function prefs(){
  const v=session.prefs||{};
  return {
    accent:/^#[0-9a-f]{6}$/i.test(v.accent)?v.accent.toLowerCase():'#ffa365',
    ...(v.omarchy===false?{omarchy:false}:{}),
    autoUpdate:v.autoUpdate===true,
    quality:Number.isInteger(v.quality)&&v.quality>=60&&v.quality<=100?v.quality:96,
    hardware:appInfo?.system==='linux'?'cpu':Object.hasOwn(upscaleDevices,v.hardware)?v.hardware:'auto',
    suffix:v.suffix!==false,tags:v.tags!==false,
    background:Object.hasOwn(backdropModes,v.background)?v.background:'solid',
    tone:Object.hasOwn(backdropTones,v.tone)?v.tone:'coal',
    date:Object.hasOwn(dateStyles,v.date)?v.date:'iso',
    sep:Object.hasOwn(separators,v.sep)?v.sep:'_'
  };
}
function setPref(key,value){
  session.prefs={...prefs(),[key]:value};
  if(key==='quality')filmUploads.refresh();
  return save();
}
function options(values,selected){
  return Object.entries(values).map(([v,name])=>'<option value="'+esc(v)+'"'+(selected===v?' selected':'')+'>'+esc(name)+'</option>').join('');
}
function dateParts(f){
  // The catalog stores local capture time, with the file time as fallback.
  const parts=f?.date?.match(/^(\d\d)\.(\d\d)\.(\d{4}) · (\d\d):(\d\d)$/);
  if(!parts)return {};
  const [,day,month,year,h,m]=parts;
  const date={iso:year+'-'+month+'-'+day,compact:year+month+day,de:day+'.'+month+'.'+year}[prefs().date];
  return {date,time:h+'-'+m};
}

const prefPages={
  immich:['Immich','<img width="20" height="20" alt="" src="immich-logo.svg">',immichPage],
  openai:['OpenAI',ic('ai',20),openAIPage],
  export:['Export',ic('download',20),exportPage],
  names:['Dateinamen',ic('pencil',20),namesPage],
  background:['Darstellung',ic('sliders',20),backgroundPage],
  packs:['Paket-Import',ic('stack',20),packPage],
  updates:['Updates',ic('rotate',20),updatesPage],
  contributors:['Contributors',ic('contributors',20),contributorsPage]
};
function contributorsPage(panel){
  const github=(id,path)=>'<button class="creditLink" data-repository="'+id+'">'+ic('github',18)+'github.com/'+path+'</button>';
  panel.innerHTML='<h3>Contributors</h3><p>Die Menschen und Projekte hinter PicO und Spektra.</p>'+
    '<div class="prefBlock credit"><strong>PicO</strong><small>Entwicklung · Hubertoink</small>'+
    github('pico','Hubertoink/PicO')+'</div>'+
    '<div class="prefBlock credit"><strong>spektrafilm</strong><small>Entwicklung und Filmprofile · Andrea Volpato</small>'+
    github('spektrafilm','andreavolpato/spektrafilm')+
    '<p>Spektra berechnet die Filmlooks in Rust mit unveränderten Film- und Papierprofilen aus spektrafilm. Die Farbabstimmung und die Schwarz-Weiß-Umsetzung stammen von PicO.</p>'+
    '<details><summary>Profile und abgeleitete Farbtabellen · CC BY-SA 4.0</summary><pre></pre></details></div>';
  for(const button of panel.querySelectorAll('[data-repository]')){
    button.onclick=()=>invoke('contributor_link',{project:button.dataset.repository}).catch(problem);
  }
  const details=panel.querySelector('details'),text=details.querySelector('pre');
  details.ontoggle=async()=>{
    if(!details.open||text.textContent)return;
    try{
      const response=await fetch('SPEKTRAFILM_LICENSE.txt');
      if(!response.ok)throw Error();
      text.textContent=await response.text();
    }catch{text.textContent='https://github.com/andreavolpato/spektrafilm/blob/main/SPEKTRAFILM_LICENSE.txt'}
  };
}
function settings(page='immich'){
  const items=Object.entries(prefPages).map(([key,[label,icon]])=>
    '<button id="pref-'+key+'" data-page="'+key+'" aria-controls="prefPanel">'+icon+label+'</button>');
  dialog('Einstellungen','<div class="preferences"><div class="prefRail" role="group" aria-label="Einstellungen">'+
    '<div class="title">Verbindungen</div>'+items.slice(0,2).join('')+
    '<div class="title">Vorgaben</div>'+items.slice(2,5).join('')+
    '<div class="title">PicO</div>'+items.slice(5).join('')+
    '</div><div id="prefPanel" role="region"></div></div>');
  $('#modalTitle').insertAdjacentHTML('afterbegin',ic('gear',22));
  function select(key){
    for(const btn of $$('.prefRail button'))btn.setAttribute('aria-pressed',String(btn.dataset.page===key));
    const panel=$('#prefPanel');
    panel.replaceChildren();
    prefPages[key][2](panel);
    panel.setAttribute('aria-labelledby','pref-'+key);
    panel.scrollTop=0;
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      panel.animate([{opacity:.5,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:160,easing:'ease-out'});
  }
  for(const btn of $$('.prefRail button'))btn.onclick=()=>{
    if(btn.getAttribute('aria-pressed')!=='true')select(btn.dataset.page);
  };
  select(page);
}
async function credentialAction(task){
  if(busy)return;
  busy=true;
  const controls=$$('dialog :is(button,input,select):enabled');
  controls.forEach(b=>b.disabled=true);
  try{await task()}
  catch(error){$('#authError').textContent=String(error)}
  finally{busy=false;controls.forEach(b=>b.disabled=false)}
}
async function updateImmichConnection(next){
  const old=server?.account;
  server=next;
  if(old!==server?.account&&project){
    if(canOpenProject(project))drawFolders();
    else{
      session.mode='grid';
      await activate(session.projects.find(canOpenProject)?.id);
    }
  }
  filmUploads.refresh();
}
function immichPermissions(){
  const permissions=[
    ['Bibliothek öffnen','asset.read','asset.view','asset.download'],
    ['Fotos pro Tag zählen','user.read'],
    ['Alben anzeigen','album.read'],
    ['Personen anzeigen','person.read'],
    ['Tags anzeigen','tag.read'],
    ['Tags ergänzen','tag.create','tag.asset'],
    ['Stapel erstellen','stack.create'],
    ['Alben übernehmen','asset.copy']
  ];
  return '<div class="immPermissions">'+
    '<div class="uploadRight">'+ic('key',17)+'Für den Foto-Upload erforderlich <code>asset.upload</code></div>'+
    '<details><summary>Weitere Berechtigungen nach Funktion'+ic('down',16)+'</summary>'+
    '<dl>'+permissions.map(([label,...keys])=>'<div><dt>'+label+'</dt><dd>'+
      keys.map(key=>'<code>'+key+'</code>').join(' ')+'</dd></div>').join('')+'</dl></details></div>';
}
function immichPage(panel){
  panel.innerHTML='<div class="immHeading"><h3>Immich</h3>'+
    (server?'<div class="verified">'+ic('pick',16)+'Gespeichert · Immich '+Number(server.major)+' · '+(server.tags?'mit Tags':'ohne Tag-Rechte')+'</div>':'')+
    '</div><p>Verbinde PicO mit deiner Immich-Bibliothek.</p>'+
    '<form id="credentials" autocomplete="off"><label>Serveradresse<input id="address" type="url" placeholder="https://immich.example.org" value="'+esc(server?.base||'')+'" required></label>'+
    '<label>API-Schlüssel<input type="password" id="secret" autocomplete="new-password" required></label>'+
    immichPermissions()+
    '<label class="opt" id="warn" hidden><input type="checkbox" id="http"><span id="httpNote"></span></label>'+
    '<div id="authError" role="alert"></div><div class="actions">'+(server?'<button type="button" data-act="disconnect">Trennen</button>':'')+'<button class="primary">Prüfen und speichern</button></div></form>'+
    keyNote()+'<div id="immCache"><label for="cacheLimit">Lokaler Immich-Cache</label><div><select id="cacheLimit" aria-label="Speicherlimit für Immich">'+
    [[0,'Aus'],[256,'256 MB'],[1024,'1 GB'],[4096,'4 GB'],[8192,'8 GB']].map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('')+
    '</select><button class="outline">'+ic('trash',16)+'Cache leeren</button></div><small role="status"></small></div>';
  immichCacheOptions(panel);
  const address=$('#address'),secret=$('#secret'),http=$('#http');
  const savedAddress=()=>!!server&&address.value.trim()===server.base;
  const updateButton=()=>{
    $('#credentials .primary').textContent=savedAddress()&&!secret.value?'Verbindung prüfen':'Prüfen und speichern';
  };
  function check(){
    const saved=savedAddress(),plain=/^http:/i.test(address.value.trim());
    // A stored HTTP endpoint has already passed the explicit confirmation in connect().
    // Reuse it only for that address, including port and API path.
    $('#warn').hidden=!plain;
    http.checked=plain&&saved;
    http.disabled=!plain||saved;
    http.required=plain&&!saved;
    $('#httpNote').textContent=saved?
      'HTTP für diese Adresse bestätigt. Schlüssel und Fotos werden unverschlüsselt übertragen. „Trennen“ hebt die Freigabe auf.':
      'Ich vertraue dem lokalen Netz für diese Adresse. Über HTTP werden Schlüssel und Fotos unverschlüsselt übertragen.';
    secret.required=!saved;
    secret.placeholder=saved?'Gespeichert · zum Ändern erneut eingeben':'Schlüssel einfügen';
    updateButton();
  }
  address.oninput=check;secret.oninput=updateButton;check();
  if(server)$('[data-act=disconnect]').onclick=()=>credentialAction(async()=>{
    await invoke('disconnect');await updateImmichConnection(null);immichPage(panel);
  });
  $('#credentials').onsubmit=ev=>{
    ev.preventDefault();
    const args={address:address.value.trim(),key:secret.value,acceptHttp:http.checked};
    secret.value='';updateButton();$('#authError').textContent='Verbindung wird geprüft …';
    credentialAction(async()=>{
      await updateImmichConnection(await invoke('connect',args));dlg.close();toast('Immich verbunden · '+(server.tags?'mit Tags':'ohne Tag-Rechte'));
    });
  };
}
function keyNote(){
  return '<div class="prefNote">'+ic('key')+'<span>'+keyStorageNote()+'</span></div>';
}
function openAIPage(panel){
  panel.innerHTML='<h3>OpenAI</h3><p>Ein Schlüssel für „KI anpassen“ und Retusche. Bilder werden erst nach deiner Bestätigung gesendet. Dabei können API-Kosten entstehen.</p>'+
    '<form id="credentials" autocomplete="off"><div class="verified" id="aiState" role="status">Status wird geladen …</div>'+
    '<label>API-Schlüssel<input type="password" id="openAISecret" autocomplete="new-password" placeholder="Schlüssel einfügen" required></label>'+
    '<div id="authError" role="alert"></div><div class="actions"><button type="button" id="clearAI" hidden>Entfernen</button><button class="primary">Schlüssel speichern</button></div></form>'+
    keyNote()+'<div class="prefBlock"><label for="defaultVision">Modell für „KI anpassen“</label><select id="defaultVision">'+
    options(visionModels,session.visionModel)+'</select><small>PicO merkt sich auch die letzte Auswahl im KI-Bereich.</small></div>';
  const badge=$('#aiState'),input=$('#openAISecret'),clear=$('#clearAI');
  let version=0;
  function showState(state){
    badge.innerHTML=state.saved?ic('pick')+'Schlüssel gespeichert':state.available?ic('pick')+'Über OPENAI_API_KEY verfügbar':'Kein Schlüssel gespeichert';
    input.placeholder=state.saved?'Zum Ändern erneut eingeben':'Schlüssel einfügen';
    clear.hidden=!state.saved;
  }
  invoke('ai_status').then(state=>{if(!version)showState(state)}).catch(()=>badge.textContent='Status nicht verfügbar');
  function changeKey(key){
    version++;input.value='';$('#authError').textContent='';
    credentialAction(async()=>showState(await invoke('ai_key',{key})));
  }
  $('#credentials').onsubmit=ev=>{
    ev.preventDefault();
    if(!input.value.trim()){$('#authError').textContent='Bitte einen Schlüssel eingeben.';return}
    changeKey(input.value.trim());
  };
  clear.onclick=()=>changeKey('');
  $('#defaultVision').onchange=ev=>{session.visionModel=ev.target.value;save()};
}
function exportPage(panel){
  const config=prefs();
  panel.innerHTML='<h3>Export</h3><p>Diese Vorgaben gelten für den lokalen Export und den Import nach Immich.</p>'+
    '<div class="prefBlock"><div class="qualityLabel"><label for="jpegQuality">JPEG-Qualität</label><output for="jpegQuality" id="jpegValue"></output>'+
    '<button id="defaultQuality" title="Auf 96 % zurücksetzen" aria-label="Auf 96 % zurücksetzen">'+ic('reset')+'</button></div>'+
    '<input type="range" min="60" max="100" step="1" id="jpegQuality" value="'+config.quality+'">'+
    '<div class="scale"><span>Kleinere Datei</span><span>Höchste Qualität</span></div>'+
    '<small>Diese Qualität gilt für bearbeitete und vergrößerte JPEG-Ausgaben. Unveränderte Originale behalten ihr Format und ihre Qualität.</small></div>'+
    '<div class="prefBlock"><label class="opt"><input type="checkbox" id="useSuffix" '+(config.suffix?'checked':'')+'>„-PicO“ an bearbeitete Dateinamen anhängen</label>'+
    '<samp id="exportExample"></samp></div>'+
    '<div class="prefBlock"><label class="opt"><input type="checkbox" id="defaultTags" '+(config.tags?'checked':'')+'>Tags beim Immich-Import vorauswählen</label>'+
    '<small>Du kannst die Auswahl vor jedem Import ändern.</small></div>'+
    '<div class="prefBlock"><label for="upscaleHardware">KI-Vergrößerung und KI-Fokus</label>'+
    '<select id="upscaleHardware">'+options(upscaleDevices,config.hardware)+'</select>'+
    '<button class="outline" id="hardwareTest">Hardware testen</button>'+
    '<small>PicO misst die Zeit pro Testkachel. Automatisch wählt für jedes Modell das schnellste geprüfte Gerät. Bei Ausfall springt ein anderes Gerät ein.</small>'+
    '<samp id="hardwareReport" role="status" hidden></samp></div>'+autoSaveNote();
  const hardware=$('#upscaleHardware'),test=$('#hardwareTest'),report=$('#hardwareReport');
  if(appInfo.system==='linux')hardware.closest('.prefBlock').hidden=true;
  const showResults=()=>{
    if(!hardwareResults)return;
    report.hidden=false;
    const labels={upscale:'Vergrößerung · 192 × 192',defocus:'Fehlfokus · 256 × 256',motion:'Bewegung · 256 × 256'};
    report.textContent=Object.entries(labels).map(([task,label])=>{
      const rows=hardwareResults.filter(r=>r.task===task);
      const available=rows.filter(r=>r.ms!=null).sort((a,b)=>a.ms-b.ms);
      const selected=available.find(r=>r.device===hardware.value)||available[0];
      return label+'\nAktiv · '+selected.device.toUpperCase()+'\n'+rows.map(r=>
        r.device.toUpperCase()+' · '+(r.error||r.ms.toLocaleString('de-DE',{maximumFractionDigits:2})+' ms')).join('\n');
    }).join('\n\n');
  };
  const refreshFocus=()=>{
    if(!p||!maskPrefixes.some(k=>p.e[k+'_focus']))return;
    editorPreviews.clear();fullPreview=null;detailCache=[];editRevision++;paint();updateThumb(p);
  };
  hardware.onchange=()=>{setPref('hardware',hardware.value);showResults();refreshFocus()};
  test.onclick=async()=>{
    test.disabled=true;
    report.hidden=false;report.textContent='PicO prüft Vergrößerung, Fehlfokus und Bewegung …';
    try{
      hardwareResults=await invoke('test_hardware');
      showResults();refreshFocus();
    }catch(e){report.textContent=String(e)}
    finally{test.disabled=false}
  };
  showResults();
  const range=$('#jpegQuality'),suffix=$('#useSuffix');
  function update(){
    $('#jpegValue').value=range.value+' %';
    $('#defaultQuality').disabled=+range.value===96;
    $('#exportExample').textContent='DSCF0123'+(suffix.checked?'-PicO':'')+'.jpg';
  }
  range.oninput=update;range.onchange=()=>setPref('quality',+range.value);
  $('#defaultQuality').onclick=()=>{range.value=96;update();range.onchange()};
  suffix.onchange=()=>{setPref('suffix',suffix.checked);update()};
  $('#defaultTags').onchange=ev=>setPref('tags',ev.target.checked);
  update();
}
function autoSaveNote(){
  return '<div class="prefNote">'+ic('check')+'Änderungen werden automatisch gespeichert.</div>';
}
function backgroundPage(panel){
  panel.innerHTML='<h3>Darstellung</h3>'+omarchy.controls()+
    '<div id="manualAccent"><h4>Akzentfarbe</h4>'+accentChoices()+'</div>'+
    '<h4>Hintergrund</h4><p>Wähle die Fläche hinter dem Foto für „Bearbeiten“ und „Looks“. Die Einstellung gilt für alle Ordner und hat keinen Einfluss auf den Export.</p>'+
    backgroundOptions()+'<p>Du kannst den Hintergrund auch direkt über die drei Punkte links im Editor wechseln.</p>'+autoSaveNote();
  bindAccent(panel);omarchy.bind();bindBackground(panel);
}
function namesPage(panel){
  panel.innerHTML='<h3>Dateinamen</h3><p>Klicke oben neben dem PicO-Logo auf den Dateinamen, um Datum, Uhrzeit oder eine Nummer einzufügen.</p>'+
    '<div class="prefBlock"><label for="dateStyle">Datumsformat</label><select id="dateStyle">'+options(dateStyles,prefs().date)+'</select>'+
    '<label for="nameSeparator">Trennzeichen</label><select id="nameSeparator">'+options(separators,prefs().sep)+'</select>'+
    '<small>PicO verwendet das Aufnahmedatum, ersatzweise das Dateidatum.</small></div>'+
    '<div class="prefBlock"><label>Beispiel mit Datum und Nummer</label><samp id="dateExample"></samp>'+
    '<small>Bestehende Namen ändern sich erst, wenn du ein Foto umbenennst.</small></div>'+autoSaveNote();
  const update=()=>$('#dateExample').textContent=[dateParts({date:'14.07.2026 · 12:00'}).date,'001','Sommer.jpg'].join(prefs().sep);
  $('#dateStyle').onchange=ev=>{setPref('date',ev.target.value);update()};
  $('#nameSeparator').onchange=ev=>{setPref('sep',ev.target.value);update()};
  update();
}

function showName(){
  if(retouchJob?.source===p)$('.sourceInfo span').textContent=p.name;
  $('#name').textContent=p.name;
  $('#nameButton').disabled=!!p.remote;
  $('#nameButton').title=p.remote?p.location:p.location+' · Dateiname ändern';
  $('#nameButton').setAttribute('aria-label',p.name+' umbenennen');
}
function placeRename(){
  const anchor=$('#nameButton').getBoundingClientRect();
  dlg.style.setProperty('--anchor',anchor.left+anchor.width/2+'px');
  dlg.style.setProperty('--under',anchor.bottom+5+'px');
}
function renameDialog(){
  if(!p||p.remote||dlg.open||busy||$('#canvasArea').hidden)return;
  const f=p,old=f.name,split=old.lastIndexOf('.'),stem=old.slice(0,split),ext=old.slice(split);
  const {date,time}=dateParts(f),serial=String(f.idx+1).padStart(3,'0'),sep=prefs().sep;
  const tools=[
    ['date','Datum',date,'Datum voranstellen'],
    ['time','Zeit',time,'Uhrzeit voranstellen'],
    ['number','Nummer',serial,'Position im Ordner voranstellen']
  ].filter(([, ,v])=>v);
  const previous=f.previousName?.endsWith(ext)?f.previousName.slice(0,-ext.length):null;
  placeRename();
  dialog('Foto umbenennen','<form id="renameForm" autocomplete="off">'+
    '<div class="nameField"><input id="newName" autofocus aria-label="Dateiname ohne Endung" spellcheck="false" required maxlength="'+(255-ext.length)+'"><span>'+esc(ext)+'</span></div>'+
    '<div class="nameTools">'+tools.map(([key,label,v,title])=>'<button type="button" data-prefix="'+key+'" title="'+title+' · '+esc(v)+'">'+ic(key,16)+label+'</button>').join('')+
    '<button type="button" id="tidyName" aria-label="Wortabstände vereinheitlichen" title="Leerzeichen durch das Trennzeichen ersetzen">'+ic('cleaner',17)+'</button></div>'+
    '<samp id="fullName" aria-live="polite"></samp>'+
    '<small>'+(f.variant?'Der Name ändert sich nur für die lokale KI-Kopie.':'Die Datei wird im Quellordner umbenannt.')+'</small>'+
    '<div id="authError" role="alert"></div><div class="actions">'+
    (previous?'<button type="button" id="previousName" title="'+esc(f.previousName)+'">'+ic('undo',16)+'Voriger Name</button>':'')+
    '<button class="primary" id="renameSubmit">Umbenennen</button></div></form>');
  const input=$('#newName'),submit=$('#renameSubmit'),error=$('#authError');
  // Keep the order date, time, number independent of the order of the clicks.
  function parts(){
    const active=new Set();
    let tail=input.value;
    for(const [key,,value] of tools){
      if(tail.startsWith(value+sep)){
        active.add(key);
        tail=tail.slice(value.length+sep.length);
      }
    }
    return {active,tail};
  }
  function preview(){
    const base=input.value;
    $('#fullName').textContent=base+ext;
    submit.disabled=!base.trim()||base===stem;
    error.textContent='';
    const {active}=parts();
    for(const [key] of tools){
      const btn=$('[data-prefix='+key+']');
      btn.setAttribute('aria-pressed',String(active.has(key)));
    }
  }
  function change(base){
    input.value=base;preview();input.focus();
  }
  for(const [key] of tools){
    $('[data-prefix='+key+']').onclick=()=>{
      const {active,tail}=parts();
      if(active.has(key))active.delete(key);else active.add(key);
      const prefixes=tools.filter(([k])=>active.has(k)).map(([,,v])=>v);
      change([...prefixes,tail].join(sep));
    };
  }
  $('#tidyName').onclick=()=>change(input.value.trim().replace(/\s+/g,sep));
  if(previous)$('#previousName').onclick=()=>change(previous);
  input.oninput=preview;
  change(stem);input.select();
  $('#renameForm').onsubmit=async ev=>{
    ev.preventDefault();
    if(busy||submit.disabled)return;
    const base=input.value;
    busy=true;
    const controls=$$('dialog :is(button,input):enabled');
    controls.forEach(b=>b.disabled=true);
    try{
      await save();
      if(saveError)throw new Error(saveError);
      const result=await invoke('rename_photo',{id:f.id,expected:old,stem:base});
      for(const pr of session.projects){
        for(const item of pr.photos.filter(x=>x.id===f.id)){
          if(!item.variant)item.location=item.location.slice(0,-old.length)+result;
          item.previousName=old;item.name=result;
        }
      }
      const nextPairs=rawCompanions(project.photos);
      if(nextPairs.size!==companions.size||nextPairs.get(f)!==companions.get(f)){
        if(!project.filter&&!f.raw&&nextPairs.has(f))project.expandPairs=true;
        show();
      }else{
        showName();sidebar(false);
        const tile=$('#strip .active');
        if(tile){tile.title=result;tile.querySelector('img').alt=result}
      }
      await save();dlg.close();
    }catch(err){
      error.textContent=String(err);
    }finally{
      busy=false;controls.forEach(b=>b.disabled=false);
      if(dlg.open)input.focus();
    }
  };
}
window.addEventListener('resize',()=>{if(document.querySelector('dialog[open] #renameForm'))placeRename()});
const modalElement=document.querySelector('dialog');
let backdropDown=false;
function onBackdrop(event){
  const box=modalElement.getBoundingClientRect();
  return event.target===modalElement&&(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom);
}
modalElement.addEventListener('pointerdown',e=>{backdropDown=onBackdrop(e)});
modalElement.addEventListener('click',e=>{
  if(backdropDown&&!busy&&onBackdrop(e)&&$('#renameForm,.preferences'))dlg.close();
});
modalElement.addEventListener('close',()=>{
  if(!dlg.open&&$('#renameForm,.preferences'))$('.modal').replaceChildren();
});


'use strict';
let appInfo,availableUpdate=null,checkingUpdate=false,updateText='';
function keyStorageNote(){
  return appInfo.system==='linux'?'PicO speichert den Schlüssel über Secret Service im entsperrten Systemschlüsselbund.':'PicO speichert den Schlüssel in der Windows-Anmeldeinformationsverwaltung.';
}
function updateHeadline(){
  return '<span class="deliveryHeadline">'+ic('rotate',23)+'<strong>PicO '+esc(availableUpdate)+' ist verfügbar</strong></span>';
}
function notifyUpdate(){
  const card=document.createElement('div');
  card.id='updateToast';card.className='success';
  card.innerHTML=updateHeadline()+
    '<button class="noticeClose" aria-label="Meldung schließen">'+ic('cross',16)+'</button>'+
    '<button class="updateLink">Update ansehen '+ic('right',13)+'</button>';
  card.querySelector('.noticeClose').onclick=()=>closeNoticeCard(card);
  card.querySelector('.updateLink').onclick=()=>{
    if(busy||dlg.open)return;
    card.remove();settings('updates');
  };
  mountNotice(card);
}
function showUpdateState(){
  document.body.classList.toggle('hasUpdate',!!availableUpdate);
  const el=$('#updateState');
  if(!el)return;
  el.textContent=checkingUpdate?'Suche nach Updates …':updateText||'Du kannst jederzeit auf GitHub nach einer neuen Version suchen.';
  if(!checkingUpdate&&availableUpdate&&updateText.startsWith('PicO '+availableUpdate)){
    el.innerHTML='<span class="noticeCard" style="display:block">'+updateHeadline()+'</span>';
  }
  $('#updateCheck').disabled=checkingUpdate;
  $('#updateInstall').hidden=!availableUpdate||!appInfo.installable;
  $('#updateInstall').disabled=checkingUpdate;
}
async function checkUpdates(background=false){
  if(checkingUpdate)return;
  checkingUpdate=true;showUpdateState();
  try{
    availableUpdate=await invoke('check_update');
    updateText=availableUpdate?'PicO '+availableUpdate+' ist verfügbar.':'PicO ist auf dem neuesten Stand.';
    $('#updateToast')?.remove();
    if(availableUpdate&&background)notifyUpdate();
  }catch(error){availableUpdate=null;updateText=String(error)}
  finally{checkingUpdate=false;showUpdateState()}
}
async function installUpdate(){
  if(!availableUpdate||busy||checkingUpdate)return;
  const version=availableUpdate;
  busy=true;
  const buttons=$$('dialog :is(button,input):enabled');
  buttons.forEach(b=>b.disabled=true);
  const state=$('#updateState'),progress=$('#updateProgress');
  state.textContent='Arbeitsstand wird gespeichert …';
  let stop;
  try{
    await save();
    if(saveError)throw new Error('Arbeitsstand konnte nicht gesichert werden. Installation abgebrochen.');
    stop=await window.__TAURI__.event.listen('update-progress',({payload})=>{
      progress.value=payload;
      state.textContent=payload===100?'Signatur prüfen und installieren …':'Download · '+payload+' %';
    });
    state.textContent='Update wird geladen …';progress.hidden=false;
    await invoke('install_update',{version});
    updateText='PicO wird neu gestartet …';
  }catch(err){updateText=String(err)}
  finally{
    stop?.();progress.hidden=true;progress.removeAttribute('value');
    busy=false;buttons.forEach(b=>b.disabled=false);showUpdateState();
  }
}
function updatesPage(panel){
  $('#updateToast')?.remove();
  panel.innerHTML='<h3>Updates</h3><div class="updateCard"><img src="icon.svg" width="36" height="36" alt="">'+
    '<div><b>PicO '+esc(appInfo.version)+'</b><small>'+(appInfo.system==='linux'?'Linux · '+(appInfo.installable?'AppImage':'lokaler Build'):'Windows · x64')+'</small></div></div>'+
    '<p role="status" id="updateState"></p><progress id="updateProgress" max="100" hidden></progress>'+
    '<div class="actions"><button id="updateCheck" class="outline">Nach Updates suchen</button><button class="primary" id="updateInstall" hidden>Installieren und neu starten</button></div>'+
    '<div class="prefBlock"><label class="opt"><input id="autoUpdate" type="checkbox" '+(prefs().autoUpdate?'checked':'')+'>Beim Start nach Updates suchen</label>'+
    '<small>Die Prüfung ruft die Versionsliste von GitHub ab. Deine Fotos bleiben lokal.</small></div>'+
    '<div class="prefNote">'+ic('info')+'<span>'+(appInfo.installable?'PicO lädt Updates erst nach deinem Klick, sichert den Arbeitsstand und prüft die Signatur vor der Installation.':'Für die direkte Installation starte PicO als AppImage.')+'</span></div>';
  $('#autoUpdate').onchange=ev=>setPref('autoUpdate',ev.target.checked);
  $('#updateCheck').onclick=()=>checkUpdates();
  $('#updateInstall').onclick=installUpdate;
  showUpdateState();
}

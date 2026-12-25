'use strict';

function cameraPopup(html){
  menu(project?'#sideCamera':'#startCamera','camera',html,'side');
}
function cameraBusy(value){
  busy=value;
  freezeWorkspace(value);
  $('#welcome').inert=value;
}
const fileCount=n=>n+(n===1?' Foto':' Fotos');
const compactSize=n=>n?(n/1048576).toLocaleString('de-DE',{maximumFractionDigits:0})+' MB':'';
function cameraError(err){
  cameraPopup(menuTitle('Kamera')+'<p class="cameraWarning">'+esc(err)+'</p>'+cameraTools());
  bindCameraTools();
}
function cameraTools(){
  return '<div class="cameraTools"><button id="chooseCard">'+ic('card',17)+'DCIM wählen</button>'+
    '<button id="detectCamera">'+ic('sync',17)+'Neu suchen</button></div>';
}
function bindCameraTools(){
  $('#chooseCard').onclick=()=>cameraMenu('card');
  $('#detectCamera').onclick=()=>cameraMenu('detect');
}
async function cameraMenu(action,index=0){
  if(busy||!ready)return;
  cameraBusy(true);
  try{
    cameraPopup('<div class="cameraWait">'+ic('camera',22)+'Kamera wird gesucht …</div><progress></progress>');
    const dev=await invoke('camera_devices',{action});
    if(index>=dev.labels.length)index=0;
    let summary,notice=dev.hint;
    if(dev.labels.length){
      $('.cameraWait').textContent='Aufnahmen werden abgeglichen …';
      try{summary=await invoke('camera_scan',{index})}catch(err){notice=String(err)}
    }
    const label=dev.labels[index]||'Keine Kamera gefunden';
    const name=label.split(/[\\/]/).at(-1)?.toUpperCase()==='DCIM'?'Speicherkarte':label;
    const source=dev.labels.length>1?
      '<select id="cameraSource" aria-label="Kamera">'+dev.labels.map((v,i)=>'<option value="'+i+'"'+(i===index?' selected':'')+'>'+esc(v)+'</option>').join('')+'</select>':
      '<b title="'+esc(label)+'">'+esc(name)+'</b>';
    const n=summary?.fresh||0;
    const stats=summary?[
      summary.total-n+' bekannt',summary.skipped?summary.skipped+' übersprungen':'',compactSize(summary.bytes)
    ].filter(Boolean).join(' · '):'';
    const limits=[1,5,10,25,50].filter(k=>k<n);
    const destination=dev.target.split(/[\\/]/).filter(Boolean).slice(-2).join(' › ');
    cameraPopup(menuTitle('Kamera abgleichen')+
      '<div class="cameraSource">'+ic('camera',24)+'<div>'+source+
      (summary?'<small>'+esc(stats)+'</small>':'')+'</div></div>'+
      (notice?'<p class="cameraWarning">'+esc(notice)+'</p>':
      !summary?'<p>Schalte die Kamera ein und verbinde sie per USB. Alternativ kannst du den DCIM-Ordner der Speicherkarte öffnen.</p>':
      n?'<div class="cameraCount"><strong>'+n+(n===1?' neues Foto':' neue Fotos')+'</strong>'+
        (limits.length?'<select id="cameraLimit" aria-label="Anzahl der neuesten Fotos"><option value="'+n+'">Alle neuen</option>'+
          limits.map(k=>'<option value="'+k+'">'+(k===1?'Nur das neueste':'Neueste '+k)+'</option>').join('')+'</select>':'')+'</div>':
        '<p class="cameraDone">'+ic('pick',18)+(summary.total?'Alles abgeglichen':'Keine unterstützten Fotos in DCIM')+'</p>')+
      '<button class="cameraTarget" title="'+esc(dev.target)+'" id="cameraTarget">'+ic('folder',18)+'<span><small>Speicherort</small>'+esc(destination)+'</span>'+ic('pencil',15)+'</button>'+
      (n?'<p>PicO öffnet die Kopien als neuen Arbeitstisch. Auf der Kamera bleibt alles erhalten.</p><button id="cameraSync" class="primary deliver"></button>':'')+
      (dev.last?'<button id="cameraLast" title="'+esc(dev.last)+'" class="menuRow">'+ic('photos',17)+'Letzten Import öffnen'+ic('right',14)+'</button>':'')+
      cameraTools());
    bindCameraTools();
    if($('#cameraSource'))$('#cameraSource').onchange=e=>cameraMenu('select',+e.target.value);
    $('#cameraTarget').onclick=()=>cameraMenu('target',index);
    if($('#cameraLast'))$('#cameraLast').onclick=async()=>{
      if(busy)return;
      cameraBusy(true);
      try{await openWorkspace(await invoke('camera_last'))}catch(err){cameraError(err)}finally{cameraBusy(false)}
    };
    if(n){
      const limit=()=>Number($('#cameraLimit')?.value||n);
      const syncButton=()=>$('#cameraSync').innerHTML=ic('download',18)+fileCount(limit())+' kopieren';
      syncButton();
      if($('#cameraLimit'))$('#cameraLimit').onchange=syncButton;
      $('#cameraSync').onclick=()=>copyCamera(summary.token,limit());
    }
  }catch(err){cameraError(err)}finally{cameraBusy(false)}
}

function cameraProgress(total){
  cameraPopup('<div class="syncPool" role="progressbar" aria-label="Kameraimport" aria-valuemin="0" aria-valuemax="'+total+'" aria-valuenow="0">'+
    '<div class="syncFill"><div class="syncSurface"></div></div></div>'+
    '<div class="syncHeading">'+ic('camera',21)+'<b id="syncProgress">Kamera wird vorbereitet …</b><span id="syncPercent">0 %</span></div>'+
    '<p id="syncFile">Bitte die Kamera angeschlossen lassen.</p>'+
    '<button class="outline" id="cameraStop">Anhalten</button>');
}
function setCameraLevel(done,total,name){
  const pool=$('.syncPool');
  if(!pool)return;
  const percent=Math.min(100,done*100/total);
  pool.setAttribute('aria-valuenow',done);
  pool.style.setProperty('--remaining',(100-percent)+'%');
  $('#syncPercent').textContent=Math.floor(percent)+' %';
  $('#syncProgress').textContent=done===total?'Abgleich abgeschlossen':'Foto '+(done+1)+' von '+total;
  if(name)$('#syncFile').textContent=name;
}
async function copyCamera(token,limit){
  if(busy)return;
  cameraBusy(true);
  let stop;
  try{
    cameraProgress(limit);
    $('#cameraStop').onclick=async e=>{
      e.currentTarget.disabled=true;
      e.currentTarget.textContent='Wird angehalten …';
      await invoke('camera_stop');
    };
    await save();
    if(saveError)throw saveError;
    stop=await window.__TAURI__.event.listen('camera-progress',({payload:[i,total,name]})=>{
      setCameraLevel(i,total,name);
    });
    const report=await invoke('camera_sync',{token,limit});
    if(!report.stopped&&!report.errors.length){
      $('#cameraStop').disabled=true;
      setCameraLevel(limit,limit);
      if(!matchMedia('(prefers-reduced-motion: reduce)').matches)await new Promise(resolve=>setTimeout(resolve,420));
    }
    if(report.folder)await openWorkspace(report.folder);
    else hideMenu();
    const status=[report.stopped?'Angehalten':'',fileCount(report.copied)+' kopiert',
        report.duplicates?report.duplicates+' bereits bekannt':''].filter(Boolean).join(' · ');
    if(report.errors.length)cameraError(status+' · '+report.errors.join(' · '));
    else toast(status);
  }catch(err){cameraError(err)}
  finally{stop?.();cameraBusy(false)}
}

const discardedPhotos=()=>project.photos.filter(f=>!f.missing&&f.flag===2);
const canTrashPhoto=f=>!!f&&!f.missing&&(f.imported||f.variant);
function drawDiscard(){
  const n=discardedPhotos().length;
  if(!n)return;
  const filter=$('#filters [data-filter="2"]'),row=document.createElement('div');
  row.id='discardRow';
  filter.replaceWith(row);row.append(filter);
  const label=fileCount(n)+' aus „'+esc(project.name)+'“ in den Papierkorb verschieben';
  row.insertAdjacentHTML('beforeend','<button id="trashBatch" data-act="trashBatch" title="'+label+'" aria-label="'+label+'" aria-haspopup="true">'+ic('trash',17)+'</button>');
}
function confirmTrash(batch){
  if(busy)return;
  const files=batch?discardedPhotos():[p].filter(canTrashPhoto);
  if(!files.length)return;
  const anchor=batch?$('#trashBatch'):$('#strip .tile.active');
  if(!anchor)return;
  const folder=project.id,originals=files.filter(f=>!f.imported&&!f.variant).length;
  const missing=batch?project.photos.filter(f=>f.flag===2&&f.missing).length:0;
  if(!batch){
    anchor.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    menu(anchor,'trashPhoto','<div class="actions"><button id="confirmTrash" aria-label="'+esc(files[0].name)+' in den Papierkorb">'+ic('trash',16)+'In den Papierkorb</button></div>','thumbnail');
  }else{
    menu(anchor,'discard',menuTitle('In den Papierkorb?')+
      '<div class="previews"></div><b>'+esc(fileCount(files.length)+' aus „'+project.name+'“')+'</b>'+
      '<p>Alle aussortierten Fotos dieses Ordners sind betroffen, auch außerhalb der Suche.</p>'+
      (originals?'<p class="cameraWarning">Darunter '+originals+(originals===1?' Originaldatei':' Originaldateien')+' aus dem Quellordner.</p>':'')+
      '<p>Die Dateien landen im Papierkorb. Ihre Bearbeitungen werden aus PicO entfernt. Kamera und Immich bleiben unverändert.</p>'+
      (files.some(f=>f.imported)?'<p>Beim nächsten Abgleich überspringt PicO diese Kameraimporte.</p>':'')+
      (missing?'<p>'+missing+' fehlend · werden übersprungen</p>':'')+
      '<div class="actions"><button data-act="dismiss">Abbrechen</button><button id="confirmTrash">'+ic('trash',16)+'Verschieben</button></div>','side');
    thumbList(files.slice(0,8));
  }
  $('#confirmTrash').onclick=async()=>{
    if(busy||project.id!==folder||(!batch&&p!==files[0]))return;
    cameraBusy(true);
    fly.querySelector('.actions').innerHTML='<span role="status">Wird in den Papierkorb verschoben …</span>';
    fly.inert=true;
    try{
      await save();
      if(saveError)throw saveError;
      const {removed,error}=await invoke('camera_trash',{ids:files.map(f=>f.id),rejectedIn:batch?folder:null});
      const ids=new Set(removed);
      for(const folder of session.projects){
        const prev=folder.photos[folder.index];
        folder.photos=folder.photos.filter(f=>!ids.has(f.id));
        const retained=folder.photos.indexOf(prev);
        folder.index=retained>=0?retained:Math.max(0,Math.min(folder.index,folder.photos.length-1));
        if(folder.filter&&!folder.photos.some(f=>f.flag===folder.filter))folder.filter=0;
      }
      session.projects=session.projects.filter(f=>f.photos.length);
      hideMenu();
      if(!project.photos.length){
        session.mode='grid';
        await activate(session.projects[0]?.id);
      }else{
        ids.forEach(id=>{thumbs.delete(id);edits.delete(id)});
        p=project.photos[project.index];show();await save();
      }
      if(error)problem((files.filter(f=>ids.has(f.id)).length)+' von '+fileCount(files.length)+' im Papierkorb. '+error);
      else toast(fileCount(files.length)+' im Papierkorb');
    }catch(err){problem(err)}
    finally{fly.inert=false;cameraBusy(false)}
  };
}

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
const compactSize=n=>n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toLocaleString('de-DE',{maximumFractionDigits:1})+' MB';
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
const cameraDestination=path=>path.split(/[\\/]/).filter(Boolean).slice(-2).join(' › ');
async function changeCameraTarget(){
  if(busy)return;
  const button=$('#cameraTarget');
  cameraBusy(true);
  try{
    const {target}=await invoke('camera_devices',{action:'target'});
    button.title=target;
    button.querySelector('#cameraPath').textContent=cameraDestination(target);
  }catch(err){toast(String(err))}
  finally{cameraBusy(false)}
}
// Match unambiguous companions in the same folder only. Both keep their own id and history.
function rawCompanions(files){
  const groups=new Map(),pairs=new Map();
  for(const f of files){
    if(f.variant||f.missing)continue;
    const name=f.path||f.location||f.name;
    if(!f.raw&&!/\.jpe?g$/i.test(name))continue;
    const stem=name.replace(/\.[^.]+$/,'');
    if(!groups.has(stem))groups.set(stem,[]);
    groups.get(stem).push(f);
  }
  for(const group of groups.values()){
    const [a,b]=group;
    if(group.length===2&&!!a.raw!==!!b.raw){pairs.set(a,b);pairs.set(b,a)}
  }
  return pairs;
}
function cameraSelection(summary){
  const {shots,fresh,token}=summary,list=$('#cameraDays'),picker=$('#cameraLimit');
  const pairs=rawCompanions(shots),index=new Map(shots.map((s,i)=>[s,i]));
  const mate=i=>index.get(pairs.get(shots[i]));
  const selected=shots.map(s=>!s.known);
  const days=[],format=new Intl.DateTimeFormat('de-DE',{weekday:'short',day:'numeric',month:'short',year:'numeric'});
  shots.forEach((shot,i)=>{
    if(days.at(-1)?.day!==shot.day)days.push({day:shot.day,ids:[],newCount:0});
    const group=days.at(-1);
    group.ids.push(i);
    if(!shot.known)group.newCount++;
  });
  list.innerHTML=days.map(({day,ids,newCount},i)=>{
    const date=day?format.format(new Date(day+'T12:00:00')):'Ohne Datum';
    const info=fileCount(ids.length)+' · '+(newCount?newCount+' neu':ids.length===1?'bekannt':'alle bekannt');
    return '<div class="cameraDay"><div class="cameraDayHead">'+
      '<input type="checkbox" data-day="'+i+'" aria-label="'+date+' · '+info+'">'+
      '<button data-expand="'+i+'" aria-expanded="false" aria-controls="dayFiles'+i+'">'+
      '<span>'+date+'<small>'+info+'</small></span><output></output>'+ic('down',15)+'</button></div>'+
      '<div class="cameraFiles" id="dayFiles'+i+'" hidden></div></div>';
  }).join('');
  const boxes=[...list.querySelectorAll('[data-day]')];
  const totals=[...list.querySelectorAll('output')];
  const sync=$('#cameraSync');
  function update(){
    let count=0,bytes=0,repeats=0;
    days.forEach(({ids},i)=>{
      let n=0;
      for(const id of ids)if(selected[id]){
        n++;bytes+=shots[id].size;
        if(shots[id].known)repeats++;
      }
      count+=n;
      boxes[i].checked=n===ids.length;
      boxes[i].indeterminate=n>0&&n<ids.length;
      totals[i].textContent=n+' / '+ids.length;
      totals[i].setAttribute('aria-label',n+' von '+ids.length+' ausgewählt');
    });
    for(const box of list.querySelectorAll('[data-shot]'))box.checked=selected[+box.dataset.shot];
    for(const box of list.querySelectorAll('[data-pair]')){
      const id=+box.dataset.pair,other=mate(id);
      box.checked=selected[id]&&selected[other];
      box.indeterminate=selected[id]!==selected[other];
    }
    sync.disabled=!count;
    sync.innerHTML=ic('download',18)+fileCount(count)+' kopieren'+(bytes?' · '+compactSize(bytes):'');
    $('#cameraNote').textContent=repeats?fileCount(repeats)+(repeats===1?' wird':' werden')+' erneut kopiert.':
      'Die Originale bleiben auf der Kamera.';
    $('#cameraNote').classList.toggle('cameraWarning',!!repeats);
    if(!count)picker.value='none';
    else if(!repeats&&count===fresh)picker.value='new';
    else if(count===shots.length)picker.value='all';
  }
  picker.onchange=()=>{
    const mode=picker.value;
    let remaining=mode==='new'?fresh:Number(mode)||0;
    shots.forEach((s,i)=>{
      const other=mate(i),shared=other<i&&selected[other];
      selected[i]=mode==='all'||(!s.known&&(remaining>0||shared));
      if(selected[i]&&!shared)remaining--;
    });
    update();
  };
  list.onchange=({target})=>{
    picker.value='custom';
    if(target.hasAttribute('data-day')){
      for(const id of days[+target.dataset.day].ids)selected[id]=target.checked;
    }else if(target.hasAttribute('data-pair')){
      const id=+target.dataset.pair;
      selected[id]=selected[mate(id)]=target.checked;
    }else selected[+target.dataset.shot]=target.checked;
    update();
  };
  // Populate only expanded days. Even a full memory card starts with a short list.
  list.onclick=({target})=>{
    const button=target.closest('[data-expand]');
    if(!button)return;
    const i=+button.dataset.expand,files=$('#dayFiles'+i);
    files.hidden=!files.hidden;
    button.setAttribute('aria-expanded',String(!files.hidden));
    if(files.hidden){files.replaceChildren();return}
    const row=id=>{
      const {path,time,known}=shots[id];
      return '<label title="'+esc(path)+'"><input type="checkbox" data-shot="'+id+'"'+(selected[id]?' checked':'')+'>'+
        '<span>'+esc(path.split('/').at(-1))+'</span>'+(known?'<small>Bekannt</small>':'')+'<time>'+esc(time)+'</time></label>';
    };
    files.innerHTML=days[i].ids.map(id=>{
      const other=mate(id);
      if(other==null||shots[other].day!==shots[id].day)return row(id);
      if(id>other)return '';
      return '<div class="cameraPair"><label><input type="checkbox" data-pair="'+id+'"><span>RAW + JPEG</span></label>'+
        row(id)+row(other)+'</div>';
    }).join('');
    update();
  };
  sync.onclick=()=>copyCamera(token,shots.map((_,i)=>i).filter(i=>selected[i]));
  update();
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
      fileCount(summary.total),summary.total-n+' bekannt',summary.skipped?summary.skipped+' übersprungen':''
    ].filter(Boolean).join(' · '):'';
    const limits=[1,5,10,25,50].filter(k=>k<n);
    const destination=cameraDestination(dev.target);
    cameraPopup(menuTitle('Kamera abgleichen')+
      '<div class="cameraSource">'+ic('camera',24)+'<div>'+source+
      (summary?'<small>'+esc(stats)+'</small>':'')+'</div></div>'+
      (notice?'<p class="cameraWarning">'+esc(notice)+'</p>':
      !summary?'<p>Schalte die Kamera ein und verbinde sie per USB. Alternativ kannst du den DCIM-Ordner der Speicherkarte öffnen.</p>':
      !summary.total?'<p class="cameraDone">Keine unterstützten Fotos in DCIM</p>':
      '<div class="cameraCount">'+(n?'<strong>'+n+(n===1?' neues Foto':' neue Fotos')+'</strong>':'<strong class="cameraDone">Alles abgeglichen</strong>')+
        '<select id="cameraLimit" aria-label="Fotoauswahl">'+(n?'<option value="new">Alle neuen</option>':'')+
          (n<summary.total?'<option value="all">Alle Fotos</option>':'')+'<option value="none">Keine</option>'+
          limits.map(k=>'<option value="'+k+'">'+(k===1?'Nur das neueste':'Neueste '+k)+'</option>').join('')+
          '<option disabled hidden value="custom">Eigene Auswahl</option></select></div>'+
      '<div id="cameraDays" role="group" aria-label="Fotos nach Aufnahmetag"></div>')+
      '<button class="cameraTarget" title="'+esc(dev.target)+'" id="cameraTarget">'+ic('folder',18)+'<span><small>Speicherort</small><span id="cameraPath">'+esc(destination)+'</span></span>'+ic('pencil',15)+'</button>'+
      (summary?.total?'<p id="cameraNote" role="status"></p><button id="cameraSync" class="primary deliver"></button>':'')+
      (dev.last?'<button id="cameraLast" title="'+esc(dev.last)+'" class="menuRow">'+ic('photos',17)+'Letzten Import öffnen'+ic('right',14)+'</button>':'')+
      cameraTools());
    bindCameraTools();
    if($('#cameraSource'))$('#cameraSource').onchange=e=>cameraMenu('select',+e.target.value);
    $('#cameraTarget').onclick=changeCameraTarget;
    if($('#cameraLast'))$('#cameraLast').onclick=async()=>{
      if(busy)return;
      cameraBusy(true);
      try{await openWorkspace(await invoke('camera_last'))}catch(err){cameraError(err)}finally{cameraBusy(false)}
    };
    if($('#cameraDays'))cameraSelection(summary);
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
async function copyCamera(token,selection){
  const limit=selection.length;
  if(busy||!limit)return;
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
    const report=await invoke('camera_sync',{token,selection});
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

const localPhoto=f=>!!f&&!f.missing&&!f.remote;
const discardedPhotos=()=>project.photos.filter(f=>localPhoto(f)&&f.flag===2);
const canTrashPhoto=f=>localPhoto(f)&&(f.imported||f.variant);
function drawDiscard(){
  const n=discardedPhotos().length;
  if(!n)return;
  const filter=$('#filters [data-filter="2"]'),row=document.createElement('div');
  row.id='discardRow';
  filter.replaceWith(row);row.append(filter);
  const label=fileCount(n)+' aus „'+esc(project.name)+'“ in den Papierkorb verschieben';
  row.insertAdjacentHTML('beforeend','<button id="trashBatch" data-act="trashBatch" title="'+label+'" aria-label="'+label+'" aria-haspopup="true">'+ic('trash',17)+'</button>');
}
function confirmTrash({batch=false,single=null}={}){
  if(busy)return;
  const file=single?.photo||p;
  if(!batch&&!(single?localPhoto(file):canTrashPhoto(file)))return;
  const files=batch?discardedPhotos():[file];
  if(!files.length)return;
  const anchor=batch?(flyAnchor||$('#trashBatch')):single?.anchor||$('#strip .tile.active');
  if(!anchor)return;
  const folder=project.id,originals=files.filter(f=>!f.imported&&!f.variant).length;
  if(single){
    menu(anchor,'discard',menuTitle('Bild entfernen?')+
      '<div class="singleSummary"><div class="previews"></div><b>'+esc(file.variant?file.name:file.location||file.name)+'</b></div>'+
      (originals?'<p class="cameraWarning">Die Originaldatei wird aus dem Quellordner in den Papierkorb verschoben.</p>':
        '<p>'+(file.variant?'Die KI-Kopie landet als JPEG':'Die lokale Kamerakopie landet')+' im Papierkorb. Das Original bleibt erhalten.</p>')+
      '<p>Die Bearbeitungen in PicO gehen verloren.</p>'+
      '<div class="actions"><button data-act="dismiss">Abbrechen</button><button id="confirmTrash" aria-label="'+esc(file.name)+' in den Papierkorb">'+ic('trash',16)+'In den Papierkorb</button></div>',single.edge);
    thumbList(files);
  }else if(!batch){
    anchor.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    menu(anchor,'trashPhoto','<div class="actions"><button id="confirmTrash" aria-label="'+esc(files[0].name)+' in den Papierkorb">'+ic('trash',16)+'In den Papierkorb</button></div>','thumbnail');
  }else{
    const missing=project.photos.filter(f=>f.flag===2&&f.missing).length;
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
    if(busy||project?.id!==folder)return;
    if(!batch&&(!project.photos.includes(file)||(!single&&p!==file)))return;
    cameraBusy(true);
    fly.querySelector('.actions').innerHTML='<span role="status">Wird in den Papierkorb verschoben …</span>';
    fly.inert=true;
    try{
      await save();
      if(saveError)throw saveError;
      const {removed,error}=await invoke('camera_trash',{
        ids:files.map(f=>f.id),rejectedIn:batch?folder:null,originalIn:single&&originals?folder:null
      });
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

'use strict';

// The browser is separate from the local selection. No asset query runs on entry.
function browseImmich(){
  if(!ready||busy)return;
  if(!server){settings('immich');return}
  const account=server.account;
  const tabs=[
    ['day','date','Aufnahmetag'],['tags','tag','Schlagwörter'],['albums','folder','Alben'],
    ['people','faces','Personen'],['favorite','heart','Favoriten'],['recent','time','Neue Uploads'],['all','photos','Alle Fotos']
  ];
  dialog('Immich','<div id="immBrowser"><div class="immRail"><small>Bibliothek</small>'+
    tabs.map(([key,icon,title])=>'<button data-imm-tab="'+key+'">'+ic(icon,18)+title+'</button>').join('')+
    '<button data-act="settings" class="immSettings">'+ic('gear',17)+'Verbindung</button></div>'+
    '<section id="immPage"></section></div>');
  $('#modalTitle').insertAdjacentHTML('afterbegin','<img width="23" height="23" src="immich-logo.svg" alt="">');
  const box=$('#immPage');
  let tab,epoch=0,month=new Date(),query,heading,seen=new Map(),picked=new Map(),observer;
  const formatDay=iso=>new Date(iso+'T12:00:00').toLocaleDateString('de-DE',{day:'numeric',month:'long',year:'numeric'});
  const api=q=>invoke('immich_query',{account,query:q});
  const alive=id=>dlg.open&&box.isConnected&&id===epoch;
  const urls=new Set();
  function cleanup(){
    epoch++;
    observer?.disconnect();
    for(const url of urls)URL.revokeObjectURL(url);
    urls.clear();
  }
  dlg.addEventListener('close',cleanup,{once:true});
  function reset(){
    cleanup();
    picked.clear();seen.clear();
    box.replaceChildren();
    return epoch;
  }
  function showError(err){
    const status=$('#immStatus');
    if(!status)return;
    const permission={albums:'album.read',people:'person.read',tags:'tag.read'};
    status.textContent=String(err)+' '+(String(err).includes('403')?'Benötigtes Recht · '+($('#immGrid')?'asset.read':permission[tab]||'asset.read'):'');
  }
  function navigate(key){
    tab=key;
    for(const b of $$('[data-imm-tab]'))b.setAttribute('aria-pressed',String(b.dataset.immTab===tab));
    if(key==='day')calendar();
    else if(['albums','people','tags'].includes(key))directory();
    else results({kind:key},key==='recent'?'Uploads der letzten 30 Tage':tabs.find(t=>t[0]===key)[2]);
  }
  for(const b of $$('[data-imm-tab]'))b.onclick=()=>navigate(b.dataset.immTab);
  const isoMonth=d=>d.getFullYear()+'-'+num(d.getMonth()+1);
  async function calendar(){
    const id=reset(),year=month.getFullYear(),m=month.getMonth(),prefix=isoMonth(month);
    const total=new Date(year,m+1,0).getDate(),offset=(new Date(year,m,1).getDay()+6)%7;
    const today=new Date(),now=isoMonth(today)+'-'+num(today.getDate());
    box.innerHTML='<div class="immHead"><h3>Aufnahmetag</h3><button id="immToday">Heute</button></div>'+
      '<div class="immMonth"><button id="immPrev" aria-label="Vorheriger Monat">'+ic('left')+'</button>'+
      '<label>'+esc(month.toLocaleDateString('de-DE',{month:'long',year:'numeric'}))+ic('down',15)+
      '<input type="month" aria-label="Monat und Jahr" id="immMonth" value="'+prefix+'"></label>'+
      '<button id="immNext" aria-label="Nächster Monat">'+ic('right')+'</button></div>'+
      '<div class="immCalendar" style="--weeks:'+Math.ceil((offset+total)/7)+'">'+
      ['Mo','Di','Mi','Do','Fr','Sa','So'].map(day=>'<small>'+day+'</small>').join('')+
      Array.from({length:total},(_,i)=>{
        const date=prefix+'-'+num(i+1);
        return '<button data-imm-day="'+date+'" '+(i===0?'style="grid-column:'+(offset+1)+'" ':'')+(date===now?'aria-current="date"':'')+' aria-label="'+formatDay(date)+'"><b>'+(i+1)+'</b><span></span></button>';
      }).join('')+'</div><div id="immStatus" role="status">Wähle einen Tag, um die Fotos zu sehen.</div>';
    $('#immMonth').onchange=e=>{if(e.target.value){month=new Date(e.target.value+'-01T12:00:00');calendar()}};
    $('#immPrev').onclick=()=>{month=new Date(year,m-1,1);calendar()};
    $('#immNext').onclick=()=>{month=new Date(year,m+1,1);calendar()};
    $('#immToday').onclick=()=>{month=new Date();calendar()};
    for(const btn of $$('[data-imm-day]'))btn.onclick=()=>results({kind:'day',day:btn.dataset.immDay},formatDay(btn.dataset.immDay));
    if(server.major<3)return;
    try{
      const data=await api({kind:'calendar',value:prefix});
      if(!alive(id))return;
      const counts=new Map(data.days.map(d=>[d.date,d.count]));
      for(const b of $$('[data-imm-day]')){
        const count=counts.get(b.dataset.immDay);
        if(!count)continue;
        b.classList.add('hasMedia');
        b.querySelector('span').textContent=count.toLocaleString('de-DE');
        b.setAttribute('aria-label',formatDay(b.dataset.immDay)+' · '+count+' Medien');
      }
      $('#immStatus').textContent='Anzahl der Medien pro Tag · Wähle einen Tag, um die Fotos zu sehen.';
    }catch(err){
      if(alive(id))$('#immStatus').textContent=String(err).includes('403')?'Für Tageszahlen fehlt user.read. Du kannst trotzdem einen Tag öffnen.':'Tageszahlen nicht verfügbar. Wähle einen Tag, um Fotos zu suchen.';
    }
  }
  async function directory(){
    const id=reset(),kind={tags:'tag',albums:'album',people:'person'}[tab];
    box.innerHTML='<div class="immHead"><h3>'+tabs.find(t=>t[0]===tab)[2]+'</h3>'+
      '<input type="search" id="immFind" placeholder="Filtern …" aria-label="Liste filtern"></div>'+
      '<div class="immScroll"><div id="immList"></div><button id="immMore" hidden>Weitere laden</button></div><div id="immStatus" role="status"></div>';
    const list=$('#immList'),find=$('#immFind'),more=$('#immMore'),status=$('#immStatus');
    const filter=()=>{
      for(const b of list.children)b.hidden=!b.textContent.toLocaleLowerCase().includes(find.value.trim().toLocaleLowerCase());
      status.textContent=list.querySelector('button:not([hidden])')?'':'Keine Einträge gefunden.';
    };
    find.oninput=filter;
    async function read(page){
      more.hidden=true;status.textContent='Wird geladen …';
      try{
        const data=await api({kind:tab,page});
        if(!alive(id))return;
        for(const row of data.items.sort((a,b)=>a.name.localeCompare(b.name,'de'))){
          const button=document.createElement('button');
          button.innerHTML=ic(tabs.find(t=>t[0]===tab)[1])+'<span>'+esc(row.name)+'</span><small>'+(Number.isInteger(row.count)?row.count:'')+'</small>'+ic('right',14);
          button.onclick=()=>results({kind,value:row.id},row.name);
          list.append(button);
        }
        more.hidden=!data.page;more.onclick=()=>read(data.page);
        filter();
      }catch(err){if(alive(id))showError(err)}
    }
    await read(1);
  }
  function results(q,label){
    const id=reset();
    query=q;heading=label;
    const back=['albums','people','tags','day'].includes(tab);
    box.innerHTML='<div class="immHead">'+(back?'<button id="immBack" aria-label="Zurück">'+ic('left')+'</button>':'')+
      '<h3 title="'+esc(label)+'">'+esc(label)+'</h3>'+(tab!=='day'?'<label>Aufnahmetag <input type="date" id="immDate" value="'+(q.day||'')+'"></label>':'')+'</div>'+
      '<div class="immScroll"><div id="immGrid"></div><button id="immMore" hidden>Weitere Fotos laden</button></div>'+
      '<div id="immStatus" role="status"></div><div class="immFoot"><button id="immSelect">Alle geladenen auswählen</button>'+
      '<span id="immCount"></span><button class="primary" id="immOpen">Am Arbeitstisch öffnen</button></div>';
    if(back)$('#immBack').onclick=()=>navigate(tab);
    if($('#immDate'))$('#immDate').onchange=ev=>results({...q,day:ev.target.value||null},label);
    const grid=$('#immGrid'),more=$('#immMore'),status=$('#immStatus'),select=$('#immSelect'),open=$('#immOpen');
    let skipped=0,failed=false,loading=false;
    const summary=()=>{
      const count=seen.size;
      select.disabled=!count;open.disabled=!picked.size;
      select.textContent=count&&picked.size===count?'Auswahl aufheben':'Alle geladenen auswählen';
      $('#immCount').textContent=picked.size+' / '+count;
      status.textContent=[loading?'Fotos werden geladen …':count?'Originale werden beim Bearbeiten geladen.':more.hidden?'Keine passenden Fotos.':'Weitere Ergebnisse verfügbar.',
        skipped?skipped+' nicht verfügbar oder nicht unterstützt.':'',failed?'Vorschau fehlt · asset.view prüfen.':''].filter(Boolean).join(' ');
    };
    select.onclick=()=>{
      const all=picked.size===seen.size;
      picked=all?new Map():new Map(seen);
      for(const b of grid.children)b.setAttribute('aria-pressed',String(!all));
      summary();
    };
    open.onclick=async()=>{
      if(!picked.size||busy)return;
      busy=true;box.inert=true;
      const photos=[...picked.values()];
      try{
        const found=await invoke('immich_workspace',{account,photos});
        if(!alive(id))return;
        const old=session.projects.find(x=>x.id===found.id);
        const previous=new Map(old?.photos.map(f=>[f.id,f]));
        found.photos=found.photos.map((f,i)=>({...previous.get(f.id)??{e:neutral(),tags:photos[i].tags,flag:0},...f}));
        for(const f of old?.photos||[])if(f.variant)found.photos.push(f);
        await syncUpscales(found.photos);
        if(!alive(id))return;
        const title=heading+(tab!=='day'&&q.day?' · '+formatDay(q.day):'');
        const next={id:found.id,name:title,path:'Immich · '+title,remote:account,photos:found.photos,filter:0,index:0,expandPairs:!!old?.expandPairs};
        session.projects=[next,...session.projects.filter(x=>x.id!==next.id)];
        session.mode='grid';dlg.close();await activate(next.id);
      }catch(err){if(alive(id))showError(err)}
      finally{busy=false;box.inert=false}
    };
    const queue=[];
    let active=0;
    function pump(){
      while(active<4&&queue.length&&alive(id)){
        const [img,f]=queue.shift();
        active++;
        invoke('immich_thumb',{account,asset:f.asset,checksum:f.checksum}).then(bytes=>{
          if(!alive(id))return;
          const url=URL.createObjectURL(new Blob([bytes]));urls.add(url);
          img.src=url;
        }).catch(()=>{if(alive(id)){failed=true;summary()}}).finally(()=>{active--;pump()});
      }
    }
    observer=new IntersectionObserver(entries=>{
      if(!alive(id))return;
      for(const {target,isIntersecting} of entries)if(isIntersecting){
        observer.unobserve(target);queue.push([target,seen.get(target.parentElement.dataset.asset)]);
      }
      pump();
    },{root:grid.parentNode,rootMargin:'100px'});
    async function read(page,cursor){
      loading=true;more.hidden=true;summary();
      try{
        const data=await api({...query,page,cursor});
        if(!alive(id))return;
        skipped+=data.skipped;
        for(const f of data.items){
          if(seen.has(f.asset))continue;
          seen.set(f.asset,f);
          const b=document.createElement('button');
          b.setAttribute('aria-pressed','false');b.dataset.asset=f.asset;
          b.title=f.name+' · '+f.date;
          b.innerHTML='<img alt=""><span>'+esc(f.name)+'</span><i>'+ic('check',15)+'</i>'+(f.raw?'<small>RAW</small>':'');
          b.onclick=()=>{
            if(picked.has(f.asset))picked.delete(f.asset);else picked.set(f.asset,f);
            b.setAttribute('aria-pressed',String(picked.has(f.asset)));summary();
          };
          grid.append(b);observer.observe(b.querySelector('img'));
        }
        more.hidden=!data.cursor&&!data.page;
        more.onclick=()=>read(data.page,data.cursor);
        loading=false;summary();
      }catch(err){if(alive(id)){loading=false;showError(err)}}
    }
    read();
  }
  navigate('day');
}

function immichCacheOptions(panel){
  const area=panel.querySelector('#immCache');
  const size=area.querySelector('select'),clear=area.querySelector('button'),status=area.querySelector('small');
  async function refresh(limit,erase=false){
    size.disabled=clear.disabled=true;
    try{
      const data=await invoke('immich_cache',{limit,clear:erase});
      if(erase)editorPreviews.clear();
      size.value=String(data.limit);
      status.textContent=(data.used/1048576).toLocaleString('de-DE',{maximumFractionDigits:1})+' MB belegt · Bei Bedarf lädt PicO Fotos erneut. Deine Bearbeitungen bleiben lokal erhalten.';
    }catch(err){status.textContent=String(err)}
    finally{size.disabled=clear.disabled=false}
  }
  size.onchange=()=>refresh(+size.value);
  clear.onclick=()=>refresh(null,true);
  refresh();
}

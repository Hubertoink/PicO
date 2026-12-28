'use strict';

// Keep coordinates out of the saved session and out of requests to other services.
const shotCache=new WeakMap();
function drawShotKeys(){
  for(const [act,flag,on,off] of [['shotPick',1,'Ausgewählt','Auswählen'],['shotReject',2,'Aussortiert','Aussortieren']]){
    const b=$('#shot [data-act='+act+']'),active=p.flag===flag;
    b.setAttribute('aria-pressed',String(active));
    b.querySelector('span').textContent=active?on:off;
    b.title=active?(flag===1?'Auswahl aufheben':'Zurücklegen'):off;
  }
}
function coordinatesOf(info){
  if(!info?.gps)return '';
  const [lat,lon]=info.gps;
  const degrees=n=>Math.abs(n).toLocaleString('de-DE',{minimumFractionDigits:4,maximumFractionDigits:4})+'°';
  return degrees(lat)+(lat<0?' S':' N')+'  '+degrees(lon)+(lon<0?' W':' O');
}
function shotSummary(photo,info){
  const place=info?.city||coordinatesOf(info);
  const title=(photo.upscale?'KI '+photo.upscale+'× · ':'')+photo.w+' × '+photo.h+' px';
  $('#shotSize').innerHTML=ic(photo.variant?'stars':'camera',15)+'<span>'+esc([title,photo.camera].filter(Boolean).join(' · '))+'</span>';
  $('#shotPlace').innerHTML=ic(place?'pin':'date',15)+'<span>'+esc(place||photo.date)+'</span>';
  $('#shotInfo').title=[photo.name,title,photo.camera,photo.date,place,'Bildinformationen öffnen'].filter(Boolean).join(' · ');
}
function showShot(photo){
  shotSummary(photo,shotCache.get(photo));
  if(photo.variant||photo.missing||shotCache.has(photo))return;
  invoke('shot_info',{id:photo.id}).then(info=>{
    shotCache.set(photo,info);
    if(photo!==p||$('#canvasArea').hidden)return;
    shotSummary(photo,info);
    if(!fly.hidden&&flyAnchor===$('#shotInfo'))shotMenu();
  }).catch(()=>{}); // If the original is offline, the session still has size, date and model.
}
function shotMenu(){
  const info=shotCache.get(p)||{};
  const fmt=n=>n.toLocaleString('de-DE',{maximumFractionDigits:2});
  const seconds=info.exposure;
  const shutter=seconds>0&&seconds<.5?'1/'+Math.round(1/seconds)+' s':seconds?fmt(seconds)+' s':'';
  const details=[
    ['Datei',p.name],['Auflösung',p.w+' × '+p.h+' px'],[info.taken?'Aufnahme':'Datum',p.date],
    ['Aufnahmeort',info.city],['GPS',coordinatesOf(info)],
    ['Kamera',p.camera],['Objektiv',info.lens],['Brennweite',info.focal&&fmt(info.focal)+' mm'],
    ['Blende',info.aperture&&'ƒ/'+fmt(info.aperture)],['Belichtung',shutter],['ISO',info.iso]
  ].filter(([,v])=>v);
  menu('#shotInfo','shot',menuTitle('Bildinformationen')+'<dl>'+details.map(([key,value])=>
    '<dt>'+key+'</dt><dd>'+esc(value)+'</dd>').join('')+'</dl>','above');
}

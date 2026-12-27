'use strict';
// A stored region uses the same original-image coordinates as a brush stroke.
// Face crops are drawn from the open preview and never written to disk.
function faceForm(){
  const n=p.e.faces.length;
  const hint=n?'Zum Verschieben ins Gesicht greifen, zum Vergrößern am Rand ziehen. Ein Klick auf die Vorschau schaltet das Gesicht ein oder aus.':'Erkennung auf diesem Gerät. Mit + kannst du ein Gesicht selbst markieren.';
  return '<div id="faceTools"><button class="outline" id="detectFaces">'+ic('faces',17)+(n?'Neu erkennen':'Gesichter aufhellen')+'</button>'+
    '<button class="outline" id="manualFace" title="Gesicht von Hand markieren" aria-label="Gesicht von Hand markieren" aria-pressed="false">'+ic('plus',17)+'</button></div>'+
    '<p id="faceStatus" role="status">'+hint+'</p>'+
    (n?'<div id="faceList">'+p.e.faces.map((face,i)=>'<button data-face="'+i+'" title="Gesicht '+(i+1)+'" aria-label="Gesicht '+(i+1)+' aufhellen" aria-pressed="'+!face.off+'"><canvas width="96" height="96"></canvas>'+ic('check',13)+'</button>').join('')+'</div>'+
      slider(['face_light','Aufhellung',0,100])+slider(['face_size','Bereich',50,175])+
      (p.e.faces.some(f=>f.fitted)?'<small class="localHint">Über 100 % reicht die Aufhellung näher an die erkannte Kontur.</small>':''):'');
}
function faceHint(x,y,diameter,contour=[]){
  const hint=$('#faceHint'),photo=$('#photo');
  const side=Math.min(photo.width,photo.height)*diameter;
  hint.classList.toggle('traced',contour.length>0);
  if(contour.length){
    Object.assign(hint.style,{left:'0',top:'0',width:'100%',height:'100%'});
    hint.querySelector('polygon').setAttribute('points',contour.map(pair=>pair.join(',')).join(' '));
    for(const dir of ['l','r']){
      const [u,v]=contour.reduce((a,b)=>(dir==='l'?a[0]<b[0]:a[0]>b[0])?a:b);
      hint.style.setProperty('--'+dir+'x',u*100+'%');
      hint.style.setProperty('--'+dir+'y',v*100+'%');
    }
  }else Object.assign(hint.style,{left:x*100+'%',top:y*100+'%',width:side/photo.width*100+'%',height:1.16*side/photo.height*100+'%'});
  hint.hidden=false;
}
function drawFaceTiles(){
  const photo=$('#photo');
  for(const button of $$('[data-face]')){
    const face=coordinates(p,p.e).project(p.e.faces[+button.dataset.face]);
    const [x,y]=face.points[0],side=1.25*face.radius*Math.min(photo.width,photo.height);
    const ctx=button.querySelector('canvas').getContext('2d');
    ctx.clearRect(0,0,96,96);
    ctx.drawImage(photo,x*photo.width-side/2,y*photo.height-side/2,side,side,0,0,96,96);
    button.onmouseenter=button.onfocus=()=>{
      const scale=faceScale(face,p.e.face_size);
      faceHint(x,y,face.radius*scale,scaledOutline(face.points,scale));
    };
    button.onmouseleave=button.onblur=()=>$('#faceHint').hidden=true;
  }
}
function initFaceTools(){
  hideFaceHint();$('#picture').classList.remove('addFace');
  if(!$('#detectFaces'))return;
  drawFaceTiles();
  const detect=$('#detectFaces'),add=$('#manualFace'),status=$('#faceStatus');
  detect.onclick=async()=>{
    const photo=p,edit=p.e;
    const crop=Object.fromEntries(categoryKeys('crop').map(k=>[k,edit[k]]));
    detect.disabled=add.disabled=true;status.textContent='Suche im aktuellen Ausschnitt …';
    $('#picture').classList.remove('addFace');add.setAttribute('aria-pressed','false');
    try{
      const found=await invoke('find_faces',{id:p.id,crop});
      if(!detect.isConnected||photo!==p||edit!==p.e)return;
      if(!found.length){status.textContent='Kein Gesicht erkannt. Markiere es mit + direkt im Bild.';return}
      const {store}=coordinates(p,edit);
      const faces=found.map(({bounds:[x,y,d],contour})=>store({points:[[x,y],...contour],radius:d,fitted:contour.length>0}));
      adjust({faces,face_light:edit.face_light||50,face_size:100});
    }catch(error){status.textContent=String(error)}
    finally{detect.disabled=add.disabled=false}
  };
  const initial=status.textContent;
  add.onclick=()=>{
    if(p.e.faces.length>=32){status.textContent='Maximal 32 Bereiche pro Bild.';return}
    const active=$('#picture').classList.toggle('addFace');
    add.setAttribute('aria-pressed',active);
    status.textContent=active?'Klicke auf die Gesichtsmitte oder ziehe von dort bis zum Rand des Gesichts.':initial;
  };
  for(const b of $$('[data-face]'))b.onclick=()=>{
    const i=+b.dataset.face;
    adjust({faces:p.e.faces.map((f,j)=>j===i?{...f,off:!f.off}:f)});
  };
}
function hideFaceHint(){
  $('#faceHint').hidden=true;
  $('#stage').style.removeProperty('cursor');
}
function contourHit(contour,x,y,box){
  let inside=false;
  for(let i=0;i<contour.length;i++){
    const [a,b]=contour[i],[u,v]=contour[(i+1)%contour.length];
    if((b>y)!==(v>y)&&x<a+(u-a)*(y-b)/(v-b))inside=!inside;
    const dx=(u-a)*box.width,dy=(v-b)*box.height,px=(x-a)*box.width,py=(y-b)*box.height;
    const t=limit((px*dx+py*dy)/(dx*dx+dy*dy||1));
    if(Math.hypot(px-dx*t,py-dy*t)<=7)return 'edge';
  }
  return inside?'body':null;
}
function hitFace(ev,box){
  const {project}=coordinates(p,p.e);
  const x=(ev.clientX-box.left)/box.width,y=(ev.clientY-box.top)/box.height;
  const short=Math.min(box.width,box.height);
  let nearest=null;
  for(const [index,stored] of p.e.faces.entries()){
    if(stored.off)continue;
    const face=project(stored),[cx,cy]=face.points[0];
    const scale=faceScale(face,p.e.face_size);
    const d=face.radius*scale,r=d*short/2;
    const dx=(x-cx)*box.width,dy=(y-cy)*box.height/1.16;
    const distance=Math.hypot(dx,dy);
    const contour=scaledOutline(face.points,scale);
    const hit=contour.length?contourHit(contour,x,y,box):distance>r+7?null:distance>Math.max(r-7,r*.55)?'edge':'body';
    if(!hit||nearest&&nearest.distance<=distance)continue;
    const resize=hit==='edge';
    const cursor=resize?['ew','nwse','ns','nesw'][(Math.round(Math.atan2(dy,dx)*4/Math.PI)+4)%4]+'-resize':'grab';
    nearest={index,x:cx,y:cy,d,distance,resize,cursor,contour,scale,points:face.points};
  }
  return nearest;
}
function hoverFace(ev){
  if(mode()!=='edit'||group!=='faces'||!p||!p.e.faces.length)return;
  if(compare||mutedTool||$('#picture.addFace')||ev.shiftKey){hideFaceHint();return}
  const hit=hitFace(ev,$('#picture').getBoundingClientRect());
  if(!hit){hideFaceHint();return}
  $('#stage').style.cursor=hit.cursor;
  faceHint(hit.x,hit.y,hit.d,hit.contour);
}
function startFace(ev){
  const box=$('#picture').getBoundingClientRect();
  const x=(ev.clientX-box.left)/box.width,y=(ev.clientY-box.top)/box.height;
  const add=!!$('#picture.addFace');
  if(add&&(x<0||x>1||y<0||y>1))return false;
  const hit=add?{x,y,d:.2}:hitFace(ev,box);
  if(!hit)return false;
  ev.preventDefault();ev.currentTarget.setPointerCapture(ev.pointerId);
  drag={face:true,pointer:ev.pointerId,owner:p,base:p.e,box,hit,add,startX:ev.clientX,startY:ev.clientY};
  if(!add)$('#stage').style.cursor=hit.resize?hit.cursor:'grabbing';
  faceHint(hit.x,hit.y,hit.d,hit.contour);
  return true;
}
function moveFace(ev){
  const {pointer,box,hit,add,startX,startY,base}=drag;
  if(pointer!==ev.pointerId||drag.owner!==p)return;
  const dx=ev.clientX-startX,dy=ev.clientY-startY;
  let {x,y,d}=hit;
  const short=Math.min(box.width,box.height);
  if(add){
    const r=Math.hypot(dx,dy);
    d=r<4 ? .2 : limit(2*r/short,.03,1.5);
  }else if(hit.resize){
    const r=Math.hypot(ev.clientX-box.left-x*box.width,(ev.clientY-box.top-y*box.height)/1.16);
    d=limit(hit.contour.length?d*r/Math.max(hit.distance,1):d+2*(r-hit.distance)/short,.015,Math.max(d,2));
  }else{
    x=limit(x+dx/box.width);y=limit(y+dy/box.height);
  }
  const outline=add?[]:scaledOutline(hit.points,d/hit.d,x,y);
  faceHint(x,y,d,add?[]:scaledOutline([[x,y],...outline],hit.scale));
  if(add){drag.hit.d=d;return}
  if(!drag.preview&&Math.hypot(dx,dy)<2)return;
  const region=coordinates(p,base).store({points:[[x,y],...outline],radius:d/hit.scale});
  drag.preview={...base,faces:base.faces.map((f,i)=>i===hit.index?{...f,...region}:f)};
  requestPaint();
}
function endFace(cancel=false){
  const d=drag;drag=null;hideFaceHint();
  const stage=$('#stage');
  if(stage.hasPointerCapture(d.pointer))stage.releasePointerCapture(d.pointer);
  if(d.owner!==p||p.e!==d.base||!$('#manualFace'))return;
  if(cancel){if(d.preview)paint();return}
  if(!d.add){
    if(d.preview)adjust({faces:d.preview.faces});
    return;
  }
  const {x,y,d:diameter}=d.hit;
  const face=coordinates(p,p.e).store({points:[[x,y]],radius:diameter*100/p.e.face_size});
  adjust({faces:[...p.e.faces,face],face_light:p.e.face_light||50});
}
document.getElementById('stage').addEventListener('pointerleave',()=>{if(!drag&&group==='faces')hideFaceHint()});
window.addEventListener('blur',()=>{if(drag?.face)endFace(true)});
document.addEventListener('keydown',e=>{
  if(drag?.face){
    if(e.key==='Escape')endFace(true);
    e.preventDefault();return;
  }
  if(e.key==='Escape'&&$('#picture.addFace')){
    $('#manualFace')?.click();e.preventDefault();
  }
},true);

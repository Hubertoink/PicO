'use strict';
// A stored region uses the same original-image coordinates as a brush stroke.
// Face crops are drawn from the open preview and never written to disk.
function faceForm(){
  const n=p.e.faces.length;
  const hint=n?'Doppelklick auf die Linie setzt einen Punkt. Ziehe ihn zum Anpassen oder doppelklicke darauf zum Entfernen. Ziehe innen zum Verschieben und am Rand zum Skalieren.':'Erkennung auf diesem Gerät. Mit + kannst du ein Gesicht selbst markieren.';
  return '<div id="faceTools"><button class="outline" id="detectFaces">'+ic('faces',17)+(n?'Neu erkennen':'Gesichter aufhellen')+'</button>'+
    '<button class="outline" id="manualFace" title="Gesicht von Hand markieren" aria-label="Gesicht von Hand markieren" aria-pressed="false">'+ic('plus',17)+'</button></div>'+
    '<p id="faceStatus" role="status">'+hint+'</p>'+
    (n?'<div id="faceList">'+p.e.faces.map((face,i)=>'<button data-face="'+i+'" title="Gesicht '+(i+1)+'" aria-label="Gesicht '+(i+1)+' aufhellen" aria-pressed="'+!face.off+'"><canvas width="96" height="96"></canvas>'+ic('check',13)+'</button>').join('')+'</div>'+
      slider(['face_light','Aufhellung',0,100])+slider(['face_size','Bereich',50,175])+
      (p.e.faces.some(f=>f.fitted)?'<small class="localHint">Über 100 % reicht die Aufhellung näher an die erkannte Kontur.</small>':''):'');
}
function faceHint(x,y,diameter,contour=[],pins=[],active=-1){
  const hint=$('#faceHint'),photo=$('#photo');
  const side=Math.min(photo.width,photo.height)*diameter;
  hint.classList.toggle('traced',contour.length>0);
  const dots=hint.querySelectorAll('.facePin');
  for(let i=pins.length;i<dots.length;i++)dots[i].remove();
  pins.forEach((index,i)=>{
    const dot=dots[i]||document.createElement('span');
    dot.className='facePin'+(index===active?' active':'');
    dot.style.left=contour[index][0]*100+'%';
    dot.style.top=contour[index][1]*100+'%';
    if(!dots[i])hint.append(dot);
  });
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
      faceHint(x,y,face.radius*scale,faceOutline(face.points,scale,face.pins),pinIndices(face.pins));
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
// Indices of user pins refer to the displayed polygon, excluding the stored center.
function contourHit(contour,x,y,box,pins){
  let inside=false,edge=null,pin=null;
  for(const index of pins){
    const [u,v]=contour[index];
    const distance=Math.hypot((u-x)*box.width,(v-y)*box.height);
    if(distance<=8&&(!pin||distance<pin.distance))pin={index,distance};
  }
  if(pin)return {pin:pin.index};
  for(let i=0;i<contour.length;i++){
    const [a,b]=contour[i],[u,v]=contour[(i+1)%contour.length];
    if((b>y)!==(v>y)&&x<a+(u-a)*(y-b)/(v-b))inside=!inside;
    const dx=(u-a)*box.width,dy=(v-b)*box.height,px=(x-a)*box.width,py=(y-b)*box.height;
    const t=limit((px*dx+py*dy)/(dx*dx+dy*dy||1));
    const gap=Math.hypot(px-dx*t,py-dy*t);
    if(gap<=7&&(!edge||gap<edge.gap))edge={gap,insert:i+1,t,point:[a+(u-a)*t,b+(v-b)*t]};
  }
  return edge||(inside?{}:null);
}
function faceOval(x,y,r,box){
  return Array.from({length:36},(_,i)=>{
    const a=i*Math.PI/18;
    return [x+Math.cos(a)*r/box.width,y+Math.sin(a)*r*1.16/box.height];
  });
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
    const contour=faceOutline(face.points,scale,face.pins);
    const pins=pinIndices(face.pins);
    const hit=contourHit(contour.length?contour:faceOval(cx,cy,r,box),x,y,box,pins);
    if(!hit)continue;
    const resize=hit.insert!=null,priority=hit.pin!=null?2:resize?1:0;
    if(nearest&&(nearest.priority>priority||nearest.priority===priority&&nearest.distance<=distance))continue;
    const cursor=resize?['ew','nwse','ns','nesw'][(Math.round(Math.atan2(dy,dx)*4/Math.PI)+4)%4]+'-resize':'grab';
    nearest={...hit,index,x:cx,y:cy,d,distance,priority,resize,cursor,contour,scale,pins,points:face.points};
  }
  return nearest;
}
function hoverFace(ev){
  if(mode()!=='edit'||group!=='faces'||!p||!p.e.faces.length)return;
  if(compare||mutedTool||$('#picture.addFace')||ev.shiftKey){hideFaceHint();return}
  const hit=hitFace(ev,$('#picture').getBoundingClientRect());
  if(!hit){hideFaceHint();return}
  $('#stage').style.cursor=hit.cursor;
  faceHint(hit.x,hit.y,hit.d,hit.contour,hit.pins,hit.pin);
}
// Detect the second press before release, so double-click-and-drag works too.
let faceTap=null;
function startFace(ev){
  const box=$('#picture').getBoundingClientRect();
  const x=(ev.clientX-box.left)/box.width,y=(ev.clientY-box.top)/box.height;
  const add=!!$('#picture.addFace');
  if(add&&(x<0||x>1||y<0||y>1))return false;
  const hit=add?{x,y,d:.2}:hitFace(ev,box);
  const last=faceTap;faceTap=null;
  if(!hit)return false;
  const double=!add&&last&&last.edit===p.e&&last.index===hit.index&&ev.timeStamp-last.time<480&&
    Math.hypot(last.x-ev.clientX,last.y-ev.clientY)<6;
  if(double&&hit.pin!=null&&hit.pin===last.pin){
    ev.preventDefault();
    const face=p.e.faces[hit.index];
    const pins=face.pins.filter((_,i)=>hit.pins[i]!==hit.pin);
    const points=face.fromOval&&!pins.length?face.points.slice(0,1):face.points.filter((_,i)=>i!==hit.pin+1);
    const updated={...face,points,pins};
    if(!pins.length){delete updated.pins;delete updated.fromOval}
    adjust({faces:p.e.faces.map((f,i)=>i===hit.index?updated:f)});
    hoverFace(ev);
    return true;
  }
  ev.preventDefault();ev.currentTarget.setPointerCapture(ev.pointerId);
  drag={face:true,pointer:ev.pointerId,owner:p,base:p.e,box,hit,add,startX:ev.clientX,startY:ev.clientY};
  if(double&&hit.resize&&last.pin==null){
    if(hit.contour.length>=128){
      $('#faceStatus').textContent='Maximale Punktzahl erreicht. Entferne einen Punkt per Doppelklick.';
    }else{
      if(!hit.contour.length){
        const r=hit.d*Math.min(box.width,box.height)/2;
        hit.points.push(...faceOval(hit.x,hit.y,r/hit.scale,box));
        drag.fromOval=true;
      }
      const positions=[...(p.e.faces[hit.index].pins||[])];
      const k=hit.pins.filter(i=>i<hit.insert).length;
      const left=hit.pins[k-1]===hit.insert-1?positions[k-1]:hit.insert-1-k;
      const right=hit.pins[k]===hit.insert?positions[k]:hit.insert-k;
      positions.splice(k,0,left+(right-left)*limit(hit.t,.0001,.9999));
      drag.positions=positions;
      hit.pin=hit.insert;
      hit.points.splice(hit.pin+1,0,hit.point.map((v,i)=>hit.points[0][i]+(v-hit.points[0][i])/hit.scale));
      hit.pins=pinIndices(positions);
      hit.resize=false;
      drag.inserted=true;
    }
  }
  if(!add)$('#stage').style.cursor=hit.resize?hit.cursor:'grabbing';
  if(drag.inserted)moveFace(ev);
  else faceHint(hit.x,hit.y,hit.d,hit.contour,hit.pins,hit.pin);
  return true;
}
function moveFace(ev){
  const {pointer,box,hit,add,startX,startY,base}=drag;
  if(pointer!==ev.pointerId||drag.owner!==p)return;
  const dx=ev.clientX-startX,dy=ev.clientY-startY;
  drag.dx=dx;drag.dy=dy;
  let {x,y,d}=hit;
  const short=Math.min(box.width,box.height);
  if(add){
    const r=Math.hypot(dx,dy);
    d=r<4 ? .2 : limit(2*r/short,.03,1.5);
    faceHint(x,y,d);drag.hit.d=d;return;
  }
  if(!drag.inserted&&!drag.preview&&Math.hypot(dx,dy)<2)return;
  let points;
  if(hit.pin!=null){
    points=hit.points.slice();
    points[hit.pin+1]=points[hit.pin+1].map((v,i)=>{
      const origin=points[0][i],delta=i?dy/box.height:dx/box.width;
      const displayed=limit(origin+(v-origin)*hit.scale+delta);
      return origin+(displayed-origin)/hit.scale;
    });
  }else if(hit.resize){
    const r=Math.hypot(ev.clientX-box.left-x*box.width,(ev.clientY-box.top-y*box.height)/1.16);
    d=limit(hit.contour.length?d*r/Math.max(hit.distance,1):d+2*(r-hit.distance)/short,.015,Math.max(d,2));
  }else{
    x=limit(x+dx/box.width);y=limit(y+dy/box.height);
  }
  points??=[[x,y],...scaledOutline(hit.points,d/hit.d,x,y)];
  const pins=drag.positions||base.faces[hit.index].pins;
  faceHint(x,y,d,faceOutline(points,hit.scale,pins),hit.pins,hit.pin);
  const region=coordinates(p,base).store({points,radius:d/hit.scale});
  if(pins)region.pins=pins;
  if(drag.fromOval)region.fromOval=true;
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
    else if(d.hit.resize||d.hit.pin!=null)faceTap={edit:d.base,index:d.hit.index,pin:d.hit.pin,x:d.startX,y:d.startY,time:performance.now()};
    hoverFace({clientX:d.startX+(d.dx||0),clientY:d.startY+(d.dy||0)});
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

'use strict';
// A stored region uses the same original-image coordinates as a brush stroke.
// Face crops are drawn from the open preview and never written to disk.
function faceForm(){
  const n=p.e.faces.length;
  return '<div id="faceTools"><button class="outline" id="detectFaces">'+ic('faces',17)+(n?'Neu erkennen':'Gesichter aufhellen')+'</button>'+
    '<button class="outline" id="manualFace" title="Gesicht von Hand markieren" aria-label="Gesicht von Hand markieren" aria-pressed="false">'+ic('plus',17)+'</button></div>'+
    '<p id="faceStatus" role="status">'+(n?'Klicke auf ein Gesicht, um es ein- oder auszuschalten.':'Erkennung auf diesem Gerät. Mit + kannst du ein Gesicht selbst markieren.')+'</p>'+
    (n?'<div id="faceList">'+p.e.faces.map((face,i)=>'<button data-face="'+i+'" title="Gesicht '+(i+1)+'" aria-label="Gesicht '+(i+1)+' aufhellen" aria-pressed="'+!face.off+'"><canvas width="96" height="96"></canvas>'+ic('check',13)+'</button>').join('')+'</div>'+
      slider(['face_light','Aufhellung',0,100])+slider(['face_size','Bereich',50,175]):'');
}
function faceHint(x,y,diameter){
  const hint=$('#faceHint'),photo=$('#photo');
  const side=Math.min(photo.width,photo.height)*diameter;
  Object.assign(hint.style,{left:x*100+'%',top:y*100+'%',width:side/photo.width*100+'%',height:1.16*side/photo.height*100+'%'});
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
    button.onmouseenter=button.onfocus=()=>faceHint(x,y,face.radius*p.e.face_size/100);
    button.onmouseleave=button.onblur=()=>$('#faceHint').hidden=true;
  }
}
function initFaceTools(){
  $('#faceHint').hidden=true;$('#picture').classList.remove('addFace');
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
      const faces=found.map(([x,y,d])=>store({points:[[x,y]],radius:d}));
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
function startFace(ev){
  const box=$('#picture').getBoundingClientRect();
  const x=(ev.clientX-box.left)/box.width,y=(ev.clientY-box.top)/box.height;
  if(x<0||x>1||y<0||y>1)return;
  ev.preventDefault();ev.currentTarget.setPointerCapture(ev.pointerId);
  drag={face:true,pointer:ev.pointerId,owner:p,x,y,box,d:.2};
  faceHint(x,y,.2);
}
function moveFace(ev){
  const {pointer,box,x,y}=drag;
  if(pointer!==ev.pointerId)return;
  const r=Math.hypot(ev.clientX-box.left-x*box.width,ev.clientY-box.top-y*box.height);
  drag.d=r<4 ? .2 : limit(2*r/Math.min(box.width,box.height),.03,1.5);
  faceHint(x,y,drag.d);
}
function endFace(cancel=false){
  const d=drag;drag=null;$('#faceHint').hidden=true;
  if(cancel||d.owner!==p||!$('#manualFace'))return;
  const face=coordinates(p,p.e).store({points:[[d.x,d.y]],radius:d.d*100/p.e.face_size});
  adjust({faces:[...p.e.faces,face],face_light:p.e.face_light||50});
}
window.addEventListener('blur',()=>{if(drag?.face)endFace(true)});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&$('#picture.addFace')){
    if(drag?.face)endFace(true);
    $('#manualFace')?.click();e.preventDefault();
  }
},true);

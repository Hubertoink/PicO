'use strict';
// Store just the anchors. The graph, thumbnail, full preview and export all
// sample the same shape-preserving cubic. Channels follow the RGB master.
const curveIdentity=[[0,0],[255,255]];
const curveNames=['RGB','Rot','Grün','Blau'];
const curveColors=['#eeeef4','#ff797c','#73d595','#81adff'];
function curveFunction(points){
  if(!points)return x=>x;
  const slopes=points.slice(1).map(([x,y],i)=>(y-points[i][1])/(x-points[i][0]));
  const tangent=points.map((_,i)=>{
    if(!i)return slopes[0];
    if(i===slopes.length)return slopes[i-1];
    const a=slopes[i-1],b=slopes[i];
    return a*b>0?2*a*b/(a+b):0;
  });
  return x=>{
    let i=0;
    while(i<points.length-2&&points[i+1][0]<x)i++;
    const [x0,y0]=points[i],[x1,y1]=points[i+1],dx=x1-x0,t=(x-x0)/dx;
    return y0+(y1-y0)*t*t*(3-2*t)+dx*t*(1-t)*((1-t)*tangent[i]-t*tangent[i+1]);
  };
}
function curveTable(curve){
  if(!curve)return [];
  const [master,...colors]=curve.map(curveFunction);
  return Array.from({length:256},(_,x)=>{
    const y=master(x);
    return colors.map(f=>limit(Math.round(f(y)),0,255));
  });
}
function setCurveChannel(curve,channel,points){
  const next=curve?[...curve]:[null,null,null,null];
  next[channel]=points?.length===2&&points.every(([x,y])=>x===y)?null:points;
  return next.some(Boolean)?next:null;
}

// AI receives signed offsets from the diagonal, never arbitrary spline data.
const curveAnchors=['curve','red','green','blue'].map((name,i)=>
  (i?[64,128,192]:[0,64,128,192,255]).map(x=>[name+'_'+x,x]));
const curveControls=new Set(curveAnchors.flat().map(([k])=>k));
function curveOffsets(curve){
  const result={};
  curveAnchors.forEach((anchors,i)=>{
    const sample=curveFunction(curve?.[i]);
    for(const [key,x] of anchors){
      const offset=Math.round(sample(x))-x;
      if(offset)result[key]=offset;
    }
  });
  return result;
}
function suggestedCurve(base,deltas,strength){
  let curve=base;
  curveAnchors.forEach((anchors,i)=>{
    const offsets=anchors.map(([key,x])=>[x,Math.round((deltas[key]||0)*strength/100)]);
    if(!offsets.some(([,v])=>v))return;
    if(i){offsets.unshift([0,0]);offsets.push([255,0])}
    const points=base?.[i]||curveIdentity,original=curveFunction(points),delta=curveFunction(offsets);
    const monotone=points.every(([,v],j)=>!j||v>=points[j-1][1]);
    // Keep existing user knots and avoid tiny extra segments beside them.
    const extra=offsets.filter(([x])=>!points.some(([u])=>Math.abs(u-x)<4));
    let floor=0;
    const updated=[...points,...extra].sort(([x],[y])=>x-y).map(([x])=>{
      const value=limit(Math.round(original(x)+delta(x)),floor,255);
      if(monotone)floor=value;
      return [x,value];
    });
    if(updated.some(([x,y])=>Math.round(original(x))!==y))curve=setCurveChannel(curve,i,updated);
  });
  return curve;
}

function drawGradeCurve(curve){
  const canvas=$('#gradeCurve'),ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,128,76);
  for(let i=0;i<4;i++){
    if(i&&!curve?.[i])continue;
    const sample=curveFunction(curve?.[i]);
    ctx.beginPath();ctx.lineWidth=2.8;ctx.strokeStyle=curveColors[i];
    for(let x=0;x<=255;x++)ctx.lineTo(5+x*118/255,71-sample(x)*66/255);
    ctx.stroke();
  }
}
let curveChannel=0,curvePhoto=null;
function curveForm(){
  if(curvePhoto!==p){curvePhoto=p;curveChannel=0}
  return '<div class="curveTabs" role="group" aria-label="Farbkanal">'+
    curveNames.map((name,i)=>'<button data-curve-channel="'+i+'" style="--ink:'+curveColors[i]+'">'+name+'</button>').join('')+
    '<button id="curveReset" aria-label="Kanal zurücksetzen" title="Kanal zurücksetzen">'+ic('reset',15)+'</button></div>'+
    '<div class="curveGrid"><canvas id="hist" width="510" height="398" aria-hidden="true"></canvas>'+
    '<canvas id="curveGraph" width="550" height="438" tabindex="0" aria-label="Gradationskurve" aria-describedby="curveHelp"></canvas></div>'+
    '<div class="curveValues"><span>Eingang <output id="curveIn"></output></span><span>Ausgang <output id="curveOut"></output></span>'+
    '<button id="curveRemove" aria-label="Punkt entfernen" title="Punkt entfernen · Entf">'+ic('trash',15)+'</button></div>'+
    '<p id="curveHelp">Klicken setzt einen Punkt. Ziehen oder Pfeiltasten zum Anpassen, Doppelklick zum Entfernen.</p>';
}
function initCurve(){
  const graph=$('#curveGraph');
  if(!graph)return;
  const ctx=graph.getContext('2d'),tabs=$$('[data-curve-channel]');
  let selected=0,hover=-1,gesture=null;
  const points=()=>p.e.curve?.[curveChannel]||curveIdentity;
  const xy=([x,y])=>[10+x,209-y*199/255];
  const pos=ev=>{
    const rect=graph.getBoundingClientRect();
    return [(ev.clientX-rect.left)*275/rect.width-10,(209-(ev.clientY-rect.top)*219/rect.height)*255/199];
  };
  const hit=([x,y])=>points().findIndex(([u,v])=>Math.hypot(u-x,(v-y)*199/255)<9);
  function draw(){
    const list=points(),color=curveColors[curveChannel];
    selected=limit(selected,0,list.length-1);
    tabs.forEach((button,i)=>{
      button.setAttribute('aria-pressed',String(i===curveChannel));
      button.classList.toggle('tuned',!!p.e.curve?.[i]);
    });
    $('#curveReset').disabled=!p.e.curve?.[curveChannel];
    $('#curveRemove').disabled=!selected||selected===list.length-1;
    $('#curveIn').textContent=list[selected][0];
    $('#curveOut').textContent=list[selected][1];
    ctx.setTransform(2,0,0,2,0,0);ctx.clearRect(0,0,275,219);
    ctx.lineWidth=1;ctx.strokeStyle='#ffffff21';ctx.beginPath();
    for(let i=0;i<=4;i++){
      const x=10+i*255/4,y=10+i*199/4;
      ctx.moveTo(x,10);ctx.lineTo(x,209);ctx.moveTo(10,y);ctx.lineTo(265,y);
    }
    ctx.stroke();ctx.beginPath();ctx.setLineDash([4,4]);
    ctx.moveTo(10,209);ctx.lineTo(265,10);ctx.strokeStyle='#ffffff55';ctx.stroke();ctx.setLineDash([]);
    const sample=curveFunction(list);
    ctx.beginPath();
    for(let x=0;x<=255;x++)ctx.lineTo(...xy([x,sample(x)]));
    ctx.lineWidth=1.7;ctx.strokeStyle=color;ctx.stroke();
    list.forEach((point,i)=>{
      ctx.beginPath();ctx.arc(...xy(point),i===hover||i===selected?5:3.7,0,2*Math.PI);
      ctx.fillStyle=i===selected?color:'#202024';ctx.fill();
      ctx.strokeStyle=i===selected?'#17171b':color;ctx.stroke();
    });
  }
  function update(list){
    p.e={...p.e,curve:setCurveChannel(p.e.curve,curveChannel,list)};
    compare=false;draw();indicateChanges();requestLiveEdit();
  }
  function move(x,y){
    const list=[...points()];
    const fixed=!selected||selected===list.length-1;
    const u=fixed?list[selected][0]:limit(Math.round(x),list[selected-1][0]+1,list[selected+1][0]-1);
    list[selected]=[u,limit(Math.round(y),0,255)];
    update(list);
  }
  function remove(){
    if(gesture||!selected||selected===points().length-1)return;
    const before=p.e,list=[...points()];
    list.splice(selected,1);selected--;hover=-1;update(list);commit(before);
  }
  for(const [i,button] of tabs.entries())button.onclick=()=>{
    curveChannel=i;selected=0;hover=-1;draw();
  };
  $('#curveReset').onclick=()=>{const before=p.e;selected=0;update(null);commit(before)};
  $('#curveRemove').onclick=remove;
  graph.onpointerdown=ev=>{
    if(gesture||ev.button!==0||!ev.isPrimary)return;
    ev.preventDefault();graph.focus({preventScroll:true});
    const [x,y]=pos(ev),index=hit([x,y]),list=[...points()];
    const u=limit(Math.round(x),1,254);
    if(index<0&&(list.length>=256||list.some(([v])=>v===u)))return;
    graph.setPointerCapture(ev.pointerId);
    selected=index<0?list.findIndex(([v])=>v>u):index;
    hover=selected;
    const [px,py]=index<0?[x,y]:list[index];
    gesture={before:p.e,id:ev.pointerId,dx:px-x,dy:py-y};
    if(index<0){
      list.splice(selected,0,[u,limit(Math.round(y),0,255)]);
      update(list);
    }else draw();
  };
  graph.onpointermove=ev=>{
    const [x,y]=pos(ev);
    if(gesture){
      if(gesture.id===ev.pointerId)move(x+gesture.dx,y+gesture.dy);
      return;
    }
    const over=hit([x,y]);
    if(over!==hover){hover=over;graph.style.cursor=hover<0?'crosshair':'grab';draw()}
  };
  graph.redraw=draw;
  graph.onpointerleave=()=>{if(!gesture){hover=-1;draw()}};
  graph.onlostpointercapture=ev=>{
    if(gesture?.id!==ev.pointerId)return;
    const {before}=gesture;gesture=null;
    if(graph.isConnected)commit(before);
  };
  graph.ondblclick=ev=>{const i=hit(pos(ev));if(i>=0){selected=i;remove()}};
  graph.onkeydown=ev=>{
    if(gesture||ev.ctrlKey||ev.altKey||ev.metaKey)return;
    const dir={ArrowUp:[0,1],ArrowDown:[0,-1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[ev.key];
    if(ev.key==='Delete'||ev.key==='Backspace'){ev.preventDefault();remove();return}
    if(!dir)return;
    ev.preventDefault();
    const [x,y]=points()[selected],step=ev.shiftKey?10:1,before=p.e;
    move(x+step*dir[0],y+step*dir[1]);commit(before);
  };
  draw();
}

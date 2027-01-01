// Coordinates remain relative to the camera image across crop and rotation changes.
const bands=['Rot','Orange','Gelb','Grün','Türkis','Blau','Violett','Magenta'];
const tones=['#f25c54','#f49d48','#dfcc50','#76c97a','#49ccbf','#5d95ef','#a082eb','#e278b3'];
const mixKeys=bands.flatMap((_,i)=>['h','s','l'].map(axis=>axis+i));
const lutKeys=['lut_sat','lut_contrast','protect_dark','protect_light'];
const toneTools={
  dusk:['Dämmerung',['dusk_amount','Stärke',0],['dusk_density','Dichte'],['dusk_temp','Temperatur'],['dusk_tint','Tönung'],
    ['dusk_glow','Abendlicht',0],['dusk_horizon','Horizont',0],['dusk_water','Spiegelung',0]],
  zones:['Tonwertkontrast',
    ['shadow_repair','Schatten aufhellen',0],['shadow_shade','Schattierung'],
    ['zones_shadows','Kontrast',0],['pivot_shadows','Mittelpunkt'],
    ['zones_mids','Kontrast',0],['pivot_mids','Mittelpunkt'],
    ['zones_lights','Kontrast',0],['pivot_lights','Mittelpunkt']],
  split:['Split Toning',['split_amount','Stärke',0],['split_balance','Balance'],
    ['split_shue','Farbton',0,360],['split_ssat','Sättigung',0],
    ['split_hhue','Farbton',0,360],['split_hsat','Sättigung',0]],
  balance:['Farbbalance',...['s','m','h'].flatMap(zone=>[
    ['cb_'+zone+'r','Cyan – Rot'],['cb_'+zone+'g','Magenta – Grün'],['cb_'+zone+'b','Gelb – Blau']
  ])]
};
const toneKeys=Object.values(toneTools).flatMap(rows=>rows.slice(1).map(([k])=>k));
const toneOptions=toneKeys.filter(k=>k.startsWith('split_')||k.startsWith('pivot_')||k.startsWith('dusk_'));
const maskPrefixes=['local','bg_local'];
const maskDefaults=Object.fromEntries(maskPrefixes.flatMap(k=>[
  [k,0],[k+'_ev',0],[k+'_contrast',0],[k+'_sat',0],[k+'_off',false],
  [k+'_focus',''],[k+'_strength',0],[k+'_wide',false]
]));
const maskKeys=['mask','invert','feather',...Object.keys(maskDefaults)];
function maskLayer(e,k){
  if(e[k+'_off'])return {};
  const layer={detail:e[k],ev:e[k+'_ev'],contrast:e[k+'_contrast'],sat:e[k+'_sat']};
  const focus=e[k+'_focus'],strength=e[k+'_strength'];
  if((focus==='defocus'||focus==='motion')&&strength>0){
    Object.assign(layer,{focus,strength,detail:0});
    if(e[k+'_wide'])layer.wide=true;
  }
  return layer;
}
function restoreEdit(saved){
  const e={...neutral(),...saved};
  // Older projects stored one signed effect, even on photos without a selection.
  if(saved?.bg_local==null){
    if(!e.mask.length)Object.assign(e,{local:0,invert:false});
    else if(e.invert)Object.assign(e,{bg_local:e.local,local:0,invert:false});
  }
  return e;
}
const neutral=()=>({
  ...overlayDefaults,overlay_below:[],overlay_above:[],
  ...creativeDefaults,
  ...Object.fromEntries(toneKeys.map(k=>[k,0])),split_amount:50,dusk_amount:70,dusk_horizon:65,dusk_water:50,grain_size:0,grain_roughness:0,
  curve:null,
  faces:[],face_light:0,face_size:100,
  lab:null,look:0,amount:80,tone_protect:0,ev:0,contrast:0,lights:0,darks:0,whites:0,blacks:0,
  heat:0,tint:0,sat:0,vibrance:0,fade:0,glow:0,vignette:0,grain:0,ratio:0,turn:0,angle:0,zoom:100,x:.5,y:.5,
  sharp:0,radius:14,threshold:2,clarity:0,mask:[],invert:false,feather:28,...maskDefaults,
  ...Object.fromEntries([...mixKeys,...lutKeys].map(k=>[k,0]))
});
const defaults=neutral();
const adjustmentKeys=Object.keys(defaults).filter(k=>!['x','y','lab','amount','look','radius','threshold','tone_protect','grain_size','grain_roughness',...toneOptions,...maskKeys,'faces','face_size','face_light',...overlayKeys,...lutKeys].includes(k)&&creativeOwner(k)===k);
const changed=e=>adjustmentKeys.some(k=>e[k]!==defaults[k]) || !!(e.dusk_amount&&(e.dusk_density||e.dusk_temp||e.dusk_tint||e.dusk_glow)) || !!(e.split_amount&&(e.split_ssat||e.split_hsat)) || !!(e.look&&e.amount) || !!(e.mask?.length&&maskPrefixes.some(k=>Object.values(maskLayer(e,k)).some(Boolean))) || hasOverlay(e) || !!(e.face_light&&e.faces?.some(f=>!f.off));
const looks=['Original','Amalfi','Portra','Nordlicht','Salz','Terrakotta','Silber','Nacht'];
const ratios=['Original','1:1','4:5','3:2','16:9','9:16'];
const factors=[0,1,.8,1.5,16/9,9/16];
const limit=(v,min=0,max=1)=>Math.min(max,Math.max(min,v));
function surface(w,h){
  const c=document.createElement('canvas');
  c.width=Math.max(1,Math.round(w)); c.height=Math.max(1,Math.round(h)); return c;
}
function cropInfo(img,e){
  const [iw,ih]=e.turn%2?[img.height,img.width]:[img.width,img.height];
  const angle=(e.angle||0)*Math.PI/1800;
  const scale=1/(Math.cos(angle)+Math.abs(Math.sin(angle))*Math.max(iw/ih,ih/iw));
  const w=iw*scale,h=ih*scale;
  const r=factors[e.ratio]||w/h;
  const cw=Math.min(w,h*r)*100/e.zoom,ch=cw/r;
  return {w,h,cw,ch,left:(w-cw)*e.x,top:(h-ch)*e.y,angle};
}
function coordinates(f,e){
  const {w,h,cw,ch,left,top,angle}=cropInfo({width:f.w,height:f.h},e);
  const a=angle+e.turn*Math.PI/2,c=Math.cos(a),s=Math.sin(a);
  const ratio=Math.min(cw,ch)/Math.min(f.w,f.h);
  return {
    store:path=>({...path,radius:path.radius*ratio,points:path.points.map(([u,v])=>{
      const x=u*cw+left-w/2,y=v*ch+top-h/2;
      return [.5+(x*c+y*s)/f.w,.5+(y*c-x*s)/f.h];
    })}),
    project:path=>({...path,radius:path.radius/ratio,points:path.points.map(([u,v])=>{
      const x=(u-.5)*f.w,y=(v-.5)*f.h;
      return [(x*c-y*s+w/2-left)/cw,(x*s+y*c+h/2-top)/ch];
    })})
  };
}
// New detections are fitted to the visible face. Above 100% bring the
// light closer to that boundary. Manual and legacy regions still scale.
function faceScale(face,size){
  return (face.fitted?Math.min(size,100):size)/100;
}
// Pins are stored inline between the original landmarks. Their fractional
// positions on the original ring let us recompute the arc without drift.
function pinIndices(pins=[]){
  return pins.map((t,i)=>Math.floor(t)+1+i);
}
function faceOutline(points,scale,pins=[]){
  const outline=scaledOutline(points,scale);
  if(!pins.length)return outline;
  const indices=pinIndices(pins);
  const base=outline.filter((_,i)=>!indices.includes(i)),n=base.length;
  const result=outline.map(pair=>pair.slice());
  for(const [k,i] of indices.entries()){
    const t=pins[k],a=Math.floor(t),b=(a+1)%n;
    const offset=outline[i].map((v,c)=>v-(base[a][c]+(base[b][c]-base[a][c])*(t-a)));
    // Blend over four automatic landmarks, stopping at the next user pin.
    for(const step of [-1,1]){
      const next=pins[(k+step+pins.length)%pins.length];
      const span=Math.min(4,((next-t)*step+n)%n||n);
      let j=i;
      for(let d=step<0?t-a:a+1-t;d<span;d++){
        j=(j+step+result.length)%result.length;
        if(indices.includes(j))break;
        const weight=.5+.5*Math.cos(Math.PI*d/span);
        result[j][0]+=offset[0]*weight;
        result[j][1]+=offset[1]*weight;
      }
    }
  }
  return result;
}
function engineEdit(f,e){
  const {project}=coordinates(f,e);
  const faces=e.faces.filter(face=>!face.off).map(project);
  const face_regions=faces.map(face=>[...face.points[0],face.radius*faceScale(face,e.face_size)]);
  const face_contours=faces.map(face=>faceOutline(face.points,faceScale(face,e.face_size),face.pins));
  const face_feathers=faces.map(face=>face.fitted ? .18*(1-Math.max(0,e.face_size-100)/100) : .18);
  const {curve,presetState,templateState,...values}=e;
  if(maskPrefixes.some(k=>e[k+'_focus']&&e[k+'_strength']&&!e[k+'_off']))values.focus_device=prefs().hardware;
  return {...values,curve_lut:curveTable(curve),face_regions,face_contours,face_feathers,hsl:bands.map((_,i)=>['h','s','l'].map(k=>e[k+i]||0)),mask:e.mask.map(project),mask_layers:maskPrefixes.map(k=>maskLayer(e,k))};
}
function scaledOutline(points,scale,x=points[0][0],y=points[0][1]){
  const [cx,cy]=points[0];
  return points.slice(1).map(([a,b])=>[x+(a-cx)*scale,y+(b-cy)*scale]);
}
function measure(canvas){
  const tiny=surface(224,150),ctx=tiny.getContext('2d');
  ctx.drawImage(canvas,0,0,224,150);
  const p=ctx.getImageData(0,0,224,150).data;
  const bins=[0,1,2].map(()=>new Uint32Array(100));
  let dark=0,light=0,total=0;
  for(let i=0;i<p.length;i+=4){
    for(let k=0;k<3;k++)bins[k][p[i+k]*100>>8]++;
    const l=.2126*p[i]+.7152*p[i+1]+.0722*p[i+2];
    total+=l;dark+=l<=5;light+=l>=250;
  }
  const percent=v=>(v*400/p.length).toLocaleString('de-DE',{maximumFractionDigits:1})+' %';
  return {bins,dark:percent(dark),light:percent(light),mean:percent(total/255)};
}
function histogram(canvas,bins){
  const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
  ctx.clearRect(0,0,w,h);ctx.globalCompositeOperation='screen';
  const max=Math.max(1,...bins.map(b=>Math.max(...b.slice(1,-1))));
  for(let k=0;k<3;k++){
    ctx.beginPath();ctx.moveTo(0,h);
    bins[k].forEach((v,i)=>ctx.lineTo(i*w/99,h-1-(h-6)*Math.pow(v/max,.62)));
    ctx.lineTo(w,h);ctx.closePath();
    ctx.fillStyle=['#e6544d9c','#5fc37b99','#589bffb5'][k];ctx.fill();
    ctx.strokeStyle=['#ed6559','#75bc77','#548eff'][k];ctx.lineWidth=1.3;ctx.stroke();
  }
}

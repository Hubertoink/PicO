// Commit the native value immediately. Only the thumb travels, leaving the
// track, keyboard steps and the photo at the final value throughout.
function returnThumb(input,value){
  const from=input.valueAsNumber;
  input.value=value;
  const delta=from-input.valueAsNumber;
  if(!delta||matchMedia('(prefers-reduced-motion: reduce)').matches||!CSS.registerProperty)return;
  const size=parseFloat(getComputedStyle(input).getPropertyValue('--thumb-size'));
  const travel=input.getBoundingClientRect().width-size;
  if(!(travel>0))return;
  const offset=delta*travel/(Number(input.max)-Number(input.min));
  input.animate([{'--reset-offset':offset+'px'},{'--reset-offset':'0px'}],
    {id:'sliderReset',duration:210,easing:'cubic-bezier(.22,.61,.36,1)'});
}

// Keep the range native, including track clicks, keyboard steps and drag capture.
(()=>{
  const panel=document.querySelector('#right'),cursor=document.querySelector('#sliderCursor');
  let active,dragging=false,thumbSize;
  function clear(){
    active?.classList.remove('tracking');
    active=null;
    dragging=false;
    cursor.hidden=true;
  }
  function interrupt(ev){
    if(!ev.target.matches('input[type=range]'))return;
    ev.target.getAnimations().find(a=>a.id==='sliderReset')?.cancel();
  }
  for(const event of ['pointerdown','keydown','input'])panel.addEventListener(event,interrupt,true);
  panel.addEventListener('dblclick',e=>{if(e.target===active)clear()});
  function position(x){
    const rect=active.getBoundingClientRect();
    const min=Number(active.min||0),max=Number(active.max||100);
    const ratio=(active.valueAsNumber-min)/(max-min||1);
    // The native thumb travels between two insets of half its unscaled width.
    const center=rect.left+thumbSize/2+ratio*(rect.width-thumbSize);
    const grip=dragging||Math.abs(x-center)<=thumbSize*.75;
    cursor.dataset.state=dragging?'drag':grip?'grip':'track';
    cursor.style.transform='translate3d('+(grip?center:x)+'px,'+(rect.top+rect.height/2)+'px,0)';
    cursor.hidden=false;
  }
  function hover(e){
    if(e.pointerType!=='mouse'||!e.isPrimary||dragging)return;
    const input=e.target;
    if(!input.matches('input[type=range]:enabled'))return;
    if(input!==active){
      clear();
      active=input;
      thumbSize=parseFloat(getComputedStyle(active).getPropertyValue('--thumb-size'));
      active.classList.add('tracking');
    }
    dragging=e.type==='pointerdown'&&e.button===0;
    position(e.clientX);
  }
  for(const event of ['pointerover','pointermove','pointerdown'])panel.addEventListener(event,hover);
  panel.addEventListener('pointerout',e=>{if(e.target===active&&!dragging)clear()});
  panel.addEventListener('input',e=>{if(dragging&&e.target===active)position()});
  window.addEventListener('pointerup',e=>{
    if(!dragging||e.pointerType!=='mouse')return;
    dragging=false;
    if(document.elementFromPoint(e.clientX,e.clientY)===active)position(e.clientX);
    else clear();
  },true);
  for(const event of ['pointercancel','blur','resize','keydown'])window.addEventListener(event,clear);
  panel.addEventListener('scroll',clear,true);
  new MutationObserver(()=>{if(active&&!active.isConnected)clear()}).observe(panel,{childList:true,subtree:true});
})();

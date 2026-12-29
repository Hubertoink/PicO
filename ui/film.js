'use strict';

let countTimer;
function showFilmPosition(){
  const count=document.getElementById('count');
  clearTimeout(countTimer);
  count.classList.add('visible');
  countTimer=setTimeout(()=>count.classList.remove('visible'),1400);
}

// Check visible thumbnails against local Immich history, one at a time.
const filmUploads=(()=>{
  const strip=document.getElementById('strip'),pending=new Set();
  let cache=new WeakMap(),generation=0,running=false,timer;
  const key=f=>JSON.stringify([server.account,prefs().quality,f.upscale,f.e]);
  function display(tile,f,sent){
    tile.title=f.name+(sent?' · Diese Fassung wurde an Immich übertragen':'');
    tile.querySelector('.immichBadge')?.remove();
    if(sent)tile.insertAdjacentHTML('beforeend','<span class="immichBadge" role="img" aria-label="An Immich übertragen"></span>');
  }
  const visible=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!target.isConnected)visible.unobserve(target);
      if(isIntersecting&&target.isConnected)pending.add(target);
      else pending.delete(target);
    }
    schedule();
  },{root:strip});
  function schedule(){
    clearTimeout(timer);
    if(pending.size)timer=setTimeout(check,450);
  }
  async function check(){
    if(running)return;
    running=true;
    try{
      while(pending.size&&server){
        if(busy||mark||drag||stroke||painting||jobs){schedule();return}
        const tile=pending.values().next().value;
        pending.delete(tile);
        visible.unobserve(tile);
        if(!tile.isConnected)continue;
        const f=tile.querySelector('img').photo,version=key(f),current=generation;
        try{
          const sent=await invoke('immich_badge',{id:f.id,account:server.account,quality:prefs().quality,edit:engineEdit(f,f.e)});
          if(current!==generation||!server||key(f)!==version)continue;
          cache.set(f,{version,sent});
          if(tile.isConnected)display(tile,f,sent);
        }catch{ /* An unavailable source must not interrupt editing. */ }
      }
    }finally{running=false}
  }
  function bind(tile,f){
    if(!server||f.missing)return;
    if(f.remote&&f.remote!==server.account)return;
    if(f.remote&&!hasEdits(f)){display(tile,f,true);return}
    const saved=cache.get(f);
    if(saved&&saved.version===key(f))display(tile,f,saved.sent);
    else visible.observe(tile);
  }
  function reset(){
    generation++;visible.disconnect();pending.clear();clearTimeout(timer);
  }
  function refresh(rows=[]){
    reset();
    cache=new WeakMap();
    for(const {f,failed} of rows)if(!failed)cache.set(f,{version:key(f),sent:true});
    for(const tile of strip.children){
      const f=tile.querySelector('img').photo;
      display(tile,f,false);
      bind(tile,f);
    }
  }
  return {bind,reset,refresh};
})();

(()=>{
  const strip=document.getElementById('strip');
  let press=null,blockClick=false;
  strip.addEventListener('wheel',e=>{
    if(Math.abs(e.deltaY)>Math.abs(e.deltaX)){
      e.preventDefault();
      strip.scrollLeft+=e.deltaY;
    }
  },{passive:false});

  // Keep the native button click until the gesture is clearly horizontal.
  strip.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||press)return;
    blockClick=false;
    press={id:e.pointerId,x:e.clientX,y:e.clientY,left:strip.scrollLeft,
      scroll:strip.scrollWidth>strip.clientWidth+1,source:strip.firstElementChild};
  });
  function move(e){
    if(!press||e.pointerId!==press.id)return;
    if(press.source!==strip.firstElementChild||!(e.buttons&1)){end();return}
    const dx=e.clientX-press.x;
    if(!press.dragging){
      if(Math.abs(dx)<6||Math.abs(dx)<Math.abs(e.clientY-press.y))return;
      strip.setPointerCapture(e.pointerId);
      press.dragging=true;
      blockClick=true;
      strip.classList.add('dragging');
    }
    if(press.scroll){
      strip.scrollLeft=press.left-dx;
    }else{
      // With a short strip there is nothing to scroll. Scrub across its tiles.
      const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('#strip [data-go]');
      if(press.target!==target){
        press.target?.classList.remove('dragTarget');
        press.target=target;
        target?.classList.add('dragTarget');
      }
    }
  }
  function end(e){
    if(!press||e?.pointerId!=null&&e.pointerId!==press.id)return;
    const {dragging,target,id}=press;
    press=null;
    if(!dragging)return;
    strip.classList.remove('dragging');
    target?.classList.remove('dragTarget');
    if(strip.hasPointerCapture(id))strip.releasePointerCapture(id);
    if(e?.type==='pointerup'&&target?.isConnected&&!target.classList.contains('active')){
      choose(project.photos[target.dataset.go]);
    }
  }
  window.addEventListener('pointermove',move);
  for(const name of ['pointerup','pointercancel','blur'])window.addEventListener(name,end);
  strip.addEventListener('lostpointercapture',e=>{if(e.target===strip)end(e)});
  strip.addEventListener('click',e=>{
    if(!blockClick||!e.detail)return;
    blockClick=false;
    e.preventDefault();e.stopPropagation();
  },true);
})();

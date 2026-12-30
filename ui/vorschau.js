'use strict';

// Keep originals and completed editor frames together. Transient slider frames
// must never replace a full preview, including on undo, comparison or navigation.
const editorPreviews=(()=>{
  const recent=new Map(),loading=new Map();
  let pixels=0;
  function clear(){recent.clear();loading.clear();pixels=0}
  function get(photo,edit=null,key=JSON.stringify(edit)){
    const id=[photo.id,photo.upscale||0,packRevision,prefs().hardware,key].join('/');
    const hit=recent.get(id);
    if(hit){
      recent.delete(id);recent.set(id,hit);
      return Promise.resolve(hit);
    }
    if(loading.has(id))return loading.get(id);
    const task=getImage(photo,1800,edit).then(img=>{
      if(loading.get(id)!==task)return img;
      recent.set(id,img);pixels+=img.width*img.height;
      while(pixels>12e6||recent.size>8){
        const [old,image]=recent.entries().next().value;
        pixels-=image.width*image.height;recent.delete(old);
      }
      return img;
    }).finally(()=>{if(loading.get(id)===task)loading.delete(id)});
    loading.set(id,task);
    return task;
  }
  return {get,clear};
})();

// One in-flight frame plus the most recent input. Release invalidates the job
// immediately, even when the native renderer is still finishing an older edit.
let liveEdit=null;
function endLiveEdit(render=false){
  if(!liveEdit)return;
  clearTimeout(liveEdit.timer);
  cancelAnimationFrame(liveEdit.raf);
  liveEdit=null;
  if(render)requestPaint();
}
function requestLiveEdit(key){
  if(!currentImage||compare||mutedTool||key?.startsWith('grain')&&filmPreview.available()){
    requestPaint();return;
  }
  if(!liveEdit){
    editRevision++;
    pending=false;
    cancelAnimationFrame(paintRequest);
    clearTimeout(detailTimer);
    liveEdit={photo:p};
  }
  const job=liveEdit;
  job.key=key;
  job.dirty=true;
  clearTimeout(job.timer);
  job.timer=setTimeout(()=>endLiveEdit(true),180);
  if(!job.busy&&!job.raf)job.raf=requestAnimationFrame(()=>renderLiveEdit(job));
}
async function renderLiveEdit(job){
  job.raf=0;
  if(liveEdit!==job||p!==job.photo)return;
  job.busy=true;job.dirty=false;
  try{
    const edit={...p.e};
    if(job.key==='zoom'||job.key==='angle'){
      drawCrop({cropEdit:edit,e:edit});
      return;
    }
    const img=await getImage(p,720,edit);
    if(liveEdit!==job||p!==job.photo)return;
    if(frame)clearDetail();
    const c=$('#photo');
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
  }catch{
    // Let the exact path report errors or recover from a failed draft.
    if(liveEdit===job)endLiveEdit(true);
  }finally{
    job.busy=false;
    if(liveEdit===job&&job.dirty)renderLiveEdit(job);
  }
}

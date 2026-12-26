'use strict';

// Both the compact selector and the visual browser use the same collection keys.
function lookCatalog(filters){
  function group(items,template){
    const groups=new Map();
    items.forEach((item,i)=>{
      const name=item.collection;
      if(!groups.has(name))groups.set(name,{name,template,key:template?'@template:'+groups.size:name,items:[]});
      groups.get(name).items.push(template?{...item,id:i}:item);
    });
    return [...groups.values()];
  }
  const catalog=[{title:'Farbfilter',groups:group(filters,false)}];
  if(templates.length)catalog.push({title:'Vorlagen mit Reglern',groups:group(templates,true)});
  return catalog;
}

function lookThumbnail(template,id){
  return template?templateEdit(id):{...p.e,amount:95,look:id,mask:[]};
}

const lookShelf=(()=>{
  const shelf=document.getElementById('lookShelf'),list=document.getElementById('shelfCards');
  const visible=new Set();
  let structure,photo,base,loading=false;
  const observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const card=entry.target;
      if(!list.contains(card))continue;
      if(entry.isIntersecting)visible.add(card);
      else visible.delete(card);
    }
    render();
  },{root:list,rootMargin:'100px 0px'});

  // Keep one extra render in flight, even when quickly scrolling through large packs.
  async function render(){
    if(loading||shelf.hidden)return;
    loading=true;
    try{
      while(visible.size&&!shelf.hidden){
        const card=visible.values().next().value;
        visible.delete(card);
        const target=p,revision=base,box=card.querySelector('.shelfImage');
        const edit=lookThumbnail(card.hasAttribute('data-recipe'),+card.dataset.sample);
        let image;
        try{image=await getImage(target,420,edit);image.alt=''}catch{image='–'}
        if(target!==p||revision!==base||!card.isConnected||shelf.hidden)continue;
        box.replaceChildren(image);
        observer.unobserve(card);
        visible.delete(card);
      }
    }finally{loading=false}
  }

  function tile(group){
    // Skip the unfiltered original when choosing a cover for the built-in collection.
    const item=group.items.find(t=>group.template||t.id!==0)??group.items[0];
    const name=esc(group.name),count=group.items.length;
    return '<button class="shelfCard" data-collection="'+esc(group.key)+'" data-sample="'+item.id+'"'+
      (group.template?' data-recipe':'')+' title="'+name+'" aria-pressed="false">'+
      '<span class="shelfImage"></span><span class="shelfCount">'+count+'</span>'+
      '<span class="shelfName">'+name+'</span></button>';
  }
  function refresh(){
    if(shelf.hidden)return;
    const markup=lookShelf.catalog.map(({title,groups})=>
      '<section><h3>'+esc(title)+'</h3><div>'+groups.map(tile).join('')+'</div></section>').join('');
    const rebuild=structure!==markup||photo!==p;
    if(rebuild){
      structure=markup;photo=p;
      list.innerHTML=markup;
      list.scrollTop=0;
    }
    const cards=list.querySelectorAll('.shelfCard');
    let active;
    for(const card of cards){
      const on=!favoritesOnly&&card.dataset.collection===collection;
      if(on&&card.getAttribute('aria-pressed')!=='true')active=card;
      card.setAttribute('aria-pressed',on);
    }
    if(active&&!active.matches(':focus')){
      const gap=active.getBoundingClientRect().top-list.getBoundingClientRect().top;
      if(gap<0||gap+active.offsetHeight>list.clientHeight)list.scrollTop+=gap-28;
    }
    if(rebuild||base!==p.e){
      base=p.e;observer.disconnect();visible.clear();
      for(const card of cards)observer.observe(card);
    }
  }
  function hide(){
    if(shelf.hidden)return;
    shelf.hidden=true;
    observer.disconnect();visible.clear();
    list.replaceChildren();structure=photo=base=null;
  }
  function fit(gap){
    const width=Math.min(292,Math.floor(gap)-20);
    if(width<196){hide();return}
    shelf.style.width=width+'px';
    if(shelf.hidden){shelf.hidden=false;refresh()}
  }
  shelf.addEventListener('click',ev=>{
    const button=ev.target.closest('[data-collection]');
    if(!button||busy)return;
    favoritesOnly=false;
    collection=button.dataset.collection;
    panel();drawLooks();
  });
  return {fit,hide,refresh,catalog:[]};
})();

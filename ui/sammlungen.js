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

// The two locally bundled contact sheets have slightly different row heights.
// Use the central part of each panorama and leave its neighbours clipped out.
function collectionArt(group){
  const name=group.name.toLowerCase();
  const themes=[
    [/^pico$/,0],[/movie color/,1],[/analog|vintage|retro/,2],[/van gogh/,3],
    [/neon/,4],[/lightframes/,5],[/cinematic/,6],[/twilight|sunset/,7],
    [/lightroom|landscape/,8],[/pastel|floral/,9],[/monochrom|black.*white/,10],
    [/moody|nordic/,11],[/street vibe/,12],[/urban jungle/,13],[/love celebration|wedding/,group.template?15:14]
  ];
  const index=themes.find(([pattern])=>pattern.test(name))?.[1];
  if(index==null)return '<span class="shelfImage customCover"></span>';
  const extra=index>=12,edges=extra?[0,313,626,940,1254]:[0,180,351,512,683,852,1024];
  const row=extra?index-12:Math.floor(index/2),height=edges[row+1]-edges[row]-4;
  const full=edges.at(-1),center=extra?55:(index%2)*50+30;
  return '<span class="shelfImage"><img alt="" draggable="false" src="'+(extra?'motive':'sammlungen')+'.jpg" '+
    'style="height:'+full*100/height+'%;top:'+(-100*(edges[row]+2)/height)+'%;transform:translateX(-'+center+'%)"></span>';
}

const lookShelf=(()=>{
  const shelf=document.getElementById('lookShelf'),list=document.getElementById('shelfCards');
  let structure,photo;
  // Unknown imports get a real sample on the current photo instead of a generic cover.
  async function samples(target){
    for(const box of list.querySelectorAll('.customCover')){
      if(!box.isConnected||target!==p)return;
      const card=box.closest('button');
      try{
        const image=await getImage(target,420,lookThumbnail(card.hasAttribute('data-recipe'),+card.dataset.sample));
        image.alt='';image.draggable=false;
        if(box.isConnected&&target===p)box.replaceChildren(image);
      }catch{ /* The collection stays usable even without a preview. */ }
    }
  }
  function tile(group,index,groups){
    const sample=group.items.find(t=>group.template||t.id!==0)??group.items[0];
    const name=esc(group.name),count=group.items.length;
    return '<div class="deckLayer" style="z-index:'+(groups.length-index)+'">'+
      '<button class="shelfCard" data-collection="'+esc(group.key)+'" data-sample="'+sample.id+'" '+
      (group.template?'data-recipe ':'')+'title="'+name+' · '+count+'" aria-pressed="false">'+collectionArt(group)+
      '<span class="shelfName">'+name+'</span><span class="shelfCount">'+count+'</span></button></div>';
  }
  function refresh(){
    if(shelf.hidden)return;
    const markup=lookShelf.catalog.map(({title,groups},i)=>
      '<section aria-label="'+esc(title)+'">'+(i?'<h3>'+esc(title)+'</h3>':'')+
      '<div class="deck">'+groups.map(tile).join('')+'</div></section>').join('');
    if(structure!==markup||photo!==p){
      structure=markup;photo=p;
      list.innerHTML=markup;
      list.scrollTop=0;samples(p);
    }
    for(const card of list.querySelectorAll('.shelfCard')){
      const on=!favoritesOnly&&card.dataset.collection===collection;
      if(on&&card.getAttribute('aria-pressed')!=='true'&&!card.matches(':focus')){
        const gap=card.getBoundingClientRect().top-list.getBoundingClientRect().top;
        if(gap<0||gap+card.offsetHeight>list.clientHeight)list.scrollTop+=gap-12;
      }
      card.setAttribute('aria-pressed',on);
    }
  }
  function hide(){
    if(shelf.hidden)return;
    shelf.hidden=true;
    list.replaceChildren();structure=photo=null;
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
    presetInspector=null;
    collection=button.dataset.collection;
    panel();drawLooks();
  });
  return {fit,hide,refresh,catalog:[]};
})();

'use strict';

// Short content fingerprints are independent of installation order and translated names.
// The source labels and numeric references in the photo database stay unchanged.
const lookStyles=["PicO Originals","Analog Film","Cinematic","Street & Urban","Neon & Night","Portrait & Pastel","Golden Hour","Black & White","Artistic"];
const styleLuts=new Map([
  ['b76c5c0c99cdd234',[1,'Daylight 100']], // K1
  ['a10fd84733c258ce',[1,'Deep Chrome']], // K2
  ['8507e44de7498b52',[1,'Muted Blue']], // K3
  ['a6e30aaadb2bc186',[1,'High Key 200']], // K4
  ['2b6115ecc1e53365',[1,'Pearl 400']], // K6
  ['1d577e1b71f91340',[1,'Soft Print']], // K7
  ['741b6381f4fe8ed7',[1,'Cool Chrome']], // K8
  ['d64af4c2c456b55d',[1,'Vintage Fade']], // K9
  ['28ea2db9cd89dde6',[1,'Silver Mist']], // K10
  ['e85d7fd0d666f7a0',[2]], // Klassiker
  ['eac491fc226b5021',[2]], // Türkis & Orange
  ['0255608088826f28',[2,'Cyber Cinema']], // Cyber
  ['b174880050787614',[2]], // Sitcom
  ['8afa011138ca021c',[2]], // Sanftes Gelb
  ['10638be16e19ad23',[2]], // Shanghai
  ['19b0864a71e800e7',[2]], // Eisig
  ['d742266731aaf2ac',[2]], // Monterey
  ['b54f49dcf14cff7f',[2]], // Tokyo
  ['a5a72ec306ef7037',[3]], // Eastern Palace
  ['eee676d7aed14253',[3]], // Emerald
  ['c9d89dfc34b39196',[3]], // One Accent
  ['1dddce48230d6997',[3]], // Rush Hour
  ['6e050b8b86c77e62',[3,'Teal & Orange']], // Teal   Orange
  ['0bc9f3cd23807022',[3]], // City Portrait
  ['f0cedaf2b2700231',[3]], // Weltstädtisch
  ['1f1507cee814f65a',[3]], // Straßenecken
  ['4236e2ac81353869',[3]], // Schattenlinien
  ['01d6d05e9552d403',[3]], // Beton
  ['6a1173121a786864',[3]], // Freerun
  ['aee2d01648d3860d',[4]], // Die amerikanische Nacht
  ['720fb25ee6a5f0a2',[4]], // Punk
  ['b4228541b16f465d',[4]], // Zweifarbig
  ['f7e07b6bdc1499ab',[4]], // Gotham
  ['f967922c5c9445c7',[4]], // Nachtleben
  ['5e3ea10f2eefe02b',[4]], // Nächte in Shanghai
  ['71403a44c6e82faa',[4]], // Neon
  ['16899f319e255c57',[4,'Cyber Neon']], // Cyber
  ['cebc0b0132431897',[4]], // Rotlicht
  ['5d998e98444d94fc',[4]], // Midnight Avenue
  ['3840f5c746d364dd',[4]], // Stadtlichter
  ['b02586ad137c3444',[5]], // Für immer und ewig
  ['7c1052fc0a4cc163',[5]], // Warme Umarmung
  ['006c0dcfb8f2f1ac',[5]], // Süß
  ['15a4d8eb8e61ce25',[5]], // Romantisches Geschenk
  ['e53b9a182e5e9ac2',[6]], // Sommertag
  ['dd7096acd1ecf979',[6]], // Neon Sonnenuntergang
  ['f06028d903703230',[6]], // Miami Sunset
  ['1949ab8901d79405',[6]], // Summer Nights
  ['46471251ddef95ea',[6]], // Parken
  ['ca577369ac963bc7',[7,'Mono 400']], // K5
  ['e28e432422eee25d',[7]], // After Hours
  ['303c0a3319900864',[7,'Deep Black & White']], // Deep B W
  ['86060f5d58f87a2b',[7]], // Sanfter Kuss
  ['96be232c2a2d8ef3',[8]], // Beijing
  ['ef904d8055f6ac91',[8,'Starry Night']], // Van Gogh
  ['1f23d456f831f6a3',[8]], // Memphis
]);
function styledLook(item){
  const cc0=item.id>=1000000?[5,5,6,7,4,5,5,5][item.id-1000000]:null;
  const match=cc0!=null?[cc0]:styleLuts.get(item.digest?.slice(0,16));
  if(!match)return item;
  const [style,name=item.name]=match;
  return {...item,name,collection:lookStyles[style],source:item.collection};
}
function templateTitle(name){
  if(name==='CINEMATIC COLOR TEMPLATES')return 'Cinematic';
  if(name==='LightroomPresets')return 'Cinematic Lightroom';
  return name;
}

// Both the compact selector and the visual browser use the same collection keys.
// Stable IDs shared with src-tauri/src/spektra.rs, outside the imported LUT range.
const spektraFilms=[
  ['Sommerurlaub','Kodak Gold 200','Goldene Farben für sonnige Tage.'],
  ['Sanft & warm','Kodak Portra 400','Weiche Farben für Porträts und Familie.'],
  ['Lebendige Welt','Fujifilm Velvia 100','Kräftiges Grün und satte Farben für Landschaften.'],
  ['Klare Momente','Fujifilm Provia 100F','Kühle, klare Farben für draußen.'],
  ['Erinnerungen','Kodak Portra 800','Warme Töne mit sanft aufgehellten Schatten.'],
  ['Blaue Stunde','Kodak Vision3 500T','Kühles Licht für Abend und Stadt.'],
  ['Farbenfroh','Kodak Ektar 100','Leuchtende Farben und tiefe Schatten.'],
  ['Zeitlos','Ektachrome 100 · S/W','Schwarz-Weiß mit weichen Tiefen.'],
  ['Zartes Licht','Kodak Portra 160','Feine Hauttöne und sanfte Kontraste.'],
  ['Alltag','Kodak Ultramax 400','Lebendige Farben für unterwegs.'],
  ['Kinolicht','Kodak Vision3 250D','Kino bei Tageslicht.'],
  ['Pastell','Fujifilm Pro 400H','Luftige, kühle Pastelltöne.'],
  ['Reisetagebuch','Kodak Kodachrome 64','Warme, leuchtende Reisefotos.'],
  ['Diaabend','Kodak Ektachrome 100','Klare Farben und ein feines Korn.']
].map(([name,source,note],i)=>({id:2000000+i,name,source,note,collection:'Spektra'}));
const spektraFilm=id=>spektraFilms.find(f=>f.id===id);
let spektra=false;
function filmSwitch(){
  return '<div id="filmSwitch" role="group" aria-label="Look-Auswahl"><i aria-hidden="true"></i>'+
    '<button data-gallery="looks" aria-pressed="'+!spektra+'">'+ic('magic',16)+'Looks</button>'+
    '<button data-gallery="spektra" aria-pressed="'+spektra+'">'+ic('aging',16)+'Spektra</button></div>';
}
function switchGallery(next){
  if(next===spektra&&$('#looks,#labPanel'))return;
  const from=$('#filmSwitch i').getBoundingClientRect().left;
  spektra=next;favoritesOnly=false;presetInspector=null;
  panel();drawLooks();
  const bar=$('#filmSwitch');
  bar.querySelector('[aria-pressed=true]').focus({preventScroll:true});
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const pill=bar.querySelector('i'),shift=from-pill.getBoundingClientRect().left;
    pill.animate([{transform:'translateX('+shift+'px)'},{transform:'translateX(0)'}],
      {duration:245,easing:'cubic-bezier(.2,.8,.2,1)'});
    $('#looks,#labPanel').animate([{opacity:.55,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:185});
  }
  fit();
}

function lookCatalog(filters){
  function group(items,template){
    const groups=new Map();
    items.forEach((item,i)=>{
      const name=template?templateTitle(item.collection):item.collection;
      if(!groups.has(name))groups.set(name,{name,template,key:template?'@template:'+groups.size:name,items:[]});
      groups.get(name).items.push(template?{...item,id:i}:item);
    });
    return [...groups.values()];
  }
  const catalog=[{title:'Farbfilter',groups:group(filters.filter(t=>t.id!==0),false)}];
  if(templates.length)catalog.push({title:'Vorlagen mit Reglern',groups:group(templates,true)});
  return catalog;
}

function filmAmount(id){
  // The monochrome recipe should start without any residual colour.
  return id===2000007?100:defaults.amount;
}
function lookThumbnail(template,id){
  return template?templateEdit(id):{...templateBase(p.e),lab:null,amount:95,look:id,mask:[]};
}

// The two locally bundled contact sheets have slightly different row heights.
// Use the central part of each panorama and leave its neighbours clipped out.
function collectionArt(group){
  const style=group.template?-1:lookStyles.indexOf(group.name);
  if(style>=0){
    const edges=[0,253,463,655,856,1048,1241,1434,1623,1774];
    const height=edges[style+1]-edges[style]-6;
    return '<span class="shelfImage"><img alt="" draggable="false" src="look-stile.png" '+
      'style="height:'+177400/height+'%;top:'+(-100*(edges[style]+3)/height)+'%;transform:translateX(-49%)"></span>';
  }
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
    const art=collectionArt(group);
    return '<div class="deckLayer" style="z-index:'+(groups.length-index)+'">'+
      '<button class="shelfCard" data-collection="'+esc(group.key)+'" data-sample="'+sample.id+'" '+
      (group.template?'data-recipe ':'')+'title="'+name+' · '+count+'" aria-pressed="false">'+
      (appInfo.system==='linux'?'<span class="shelfWindow">'+art+'</span>':art)+
      '<span class="shelfName">'+name+'</span><span class="shelfCount">'+count+'</span></button></div>';
  }
  function refresh(){
    if(shelf.hidden)return;
    shelf.toggleAttribute('data-linux',appInfo.system==='linux');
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
    if(spektra||width<196){hide();return}
    shelf.style.width=width+'px';
    if(shelf.hidden){shelf.hidden=false;refresh()}
  }
  shelf.addEventListener('click',ev=>{
    const button=ev.target.closest('[data-collection]');
    if(!button||busy)return;
    browseLooks(button.dataset.collection);
  });
  return {fit,hide,refresh,catalog:[]};
})();

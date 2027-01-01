'use strict';

const darkroom=(()=>{
  const init=()=>({format:1,push:0,exposure:0,brightness:0,grain:28,size:37,rough:32,color:18,soft:22,clump:25,seed:8129,
    halo:14,spread:28,threshold:65,warmth:78,scatter:8,diffusion:0,paper:0,surface:0,preflash:0,
    yellow:0,magenta:0,coupling:0,cross:0,black:0,white:0,sharp:0});
  const papers=['Passend zum Film','Kodak Portra Endura','Kodak Endura Premier','Kodak Supra Endura','Kodak Ektacolor Edge','Fujifilm Crystal Archive II','Kodak 2383','Kodak 2393'];
  const styles=[
    ['Natürlich',14,28,65,78,8,0],['Kino',46,33,63,90,18,8],['Traum',16,64,43,38,53,56],
    ['Neon',70,48,54,-58,30,4],['Stark',90,72,48,95,38,18]
  ];
  const lightKeys=['halo','spread','threshold','warmth','scatter','diffusion'];
  const groups=[
    ['grain','Filmkorn','fx',[['grain','Stärke'],['size','Korngröße'],['rough','Unregelmäßigkeit'],['color','Farbkorn'],['soft','Weichheit'],['clump','Verklumpung']]],
    ['light','Licht & Halation','light',[['halo','Lichthöfe'],['spread','Radius'],['threshold','Lichtschwelle'],['warmth','Kühl – warm',-100],['scatter','Lichtstreuung'],['diffusion','Diffusion']]],
    ['paper','Fotopapier','stack',[['brightness','Abzugshelligkeit',-100],['preflash','Vorbelichtung']]],
    ['color','Farbentwicklung','mixer',[['yellow','Blau – Gelb',-100],['magenta','Grün – Magenta',-100],['coupling','Farbkopplung',-100],['cross','Farbverschiebung',-100]]],
    ['scan','Scanner','detail',[['black','Schwarzpunkt',-100],['white','Weißpunkt',-100],['sharp','Schärfe',-100]]]
  ];
  let section='',loupeScale=2,point=[.5,.5],onlyStars=false;
  const film=()=>spektraFilm(p.e.look);
  const lab=()=>({...init(),...p.e.lab});
  const isSlide=id=>[2,3,7,12,13].includes(id-2000000);
  const filmPatch=f=>({...categoryDefaults('look'),look:f.id,amount:filmAmount(f.id),lab:init()});
  const snapshot=()=>structuredClone(presetValues(p.e,categoryKeys('look')));
  const apply=patch=>{presetInspector=null;adjust(structuredClone(patch))};
  const item=(act,index,content,title='',extra='')=>'<button type="button" data-dark="'+act+'" data-index="'+index+'" '+
    (title?'title="'+esc(title)+'" aria-label="'+esc(title)+'" ':'')+extra+'>'+content+'</button>';
  const pressed=v=>'aria-pressed="'+!!v+'"';
  const icon=(act,index,key,title,extra)=>item(act,index,ic(key,16),title,extra);
  const entry=(act,index,label,active)=>item(act,index,label,'',pressed(active));
  const buttons=(key,labels,value)=>'<div class="labSegments">'+labels.map((v,i)=>entry(key,i,v,i===value)).join('')+'</div>';
  const fmt=(key,v)=>key==='exposure'?display('ev',v)+' EV':v+' %';
  const standard=k=>k==='amount'?filmAmount(p.e.look):init()[k];
  const val=k=>k==='amount'?p.e.amount:lab()[k];
  function range([k,label,min=0,max=100]){
    const v=val(k);
    return '<div class="slider labRange'+(v===standard(k)?'':' edited')+'"><label id="label-'+k+'" for="control-'+k+'">'+label+'</label>'+
      '<div class="value">'+icon('reset',k,'reset',label+' zurücksetzen')+'<output id="lab-'+k+'">'+fmt(k,v)+'</output></div>'+
      '<input type="range" id="control-'+k+'" data-lab="'+k+'" min="'+min+'" max="'+max+'" value="'+v+'"></div>';
  }
  function select(key,label,options,v){
    return '<label class="labSelect">'+label+'<select data-lab="'+key+'">'+options.map((name,i)=>
      '<option value="'+i+'"'+(v===i?' selected':'')+'>'+name+'</option>').join('')+'</select></label>';
  }
  function block([id,name,glyph,rows]){
    const s=lab(),slide=isSlide(p.e.look);
    let above='';
    if(id==='grain'){
      above='<canvas id="grainLoupe" width="520" height="190" aria-label="Kornlupe"></canvas>'+
        '<div class="labBar">'+buttons('loupe',['100 %','200 %','400 %'],[1,2,4].indexOf(loupeScale))+
        icon('seed',0,'dice','Korn neu verteilen')+'</div><p>Bewege die Maus über das Foto, um Details zu prüfen.</p>';
    }
    if(id==='light')above='<div class="lightStyles">'+styles.map(([v,...values],i)=>entry('style',i,v,lightKeys.every((k,j)=>s[k]===values[j]))).join('')+'</div>';
    if(id==='paper'){
      if(slide){name='Direktscan';above='<p>Dieser Diafilm wird direkt gescannt. Für Papierabzüge wähle einen Negativfilm.</p>';rows=[['brightness','Scanhelligkeit',-100]]}
      else above=select('paper','Material',papers,s.paper)+select('surface','Oberfläche',['Neutral','Matt','Glänzend','Gealtert','Seidenmatt'],s.surface);
    }
    return '<details data-section="'+id+'"'+(section===id?' open':'')+'><summary>'+ic(glyph,17)+name+ic('down',14)+'</summary>'+
      '<div class="labBlock">'+above+rows.map(range).join('')+'</div></details>';
  }
  function html(){
    const f=film(),s=lab();
    const hero=f||spektraFilms[1];
    const hint=f?.id===2000004&&s.push>0?'Portra 800 · eigenes Push-Profil':s.push?'Simulierte Entwicklung · '+(s.push>0?'Push':'Pull'):'Standardentwicklung';
    return '<div id="labPanel">'+lookHeading()+
      item('gallery',0,'<span data-lab-photo="hero"></span><b>'+esc(f?hero.source:'Film auswählen')+'</b><small>'+esc(f?hero.name:'14 Filmvarianten')+'</small>'+ic('down',17),'Filmmaterial auswählen','class="stockHero"')+
      (f?'<p>'+esc(f.note)+'</p>'+range(['amount','Filmstärke'])+
        '<div class="labBar"><strong>Entwicklung</strong>'+toolEye('look')+icon('neutral',0,'reset','Filmeinstellungen zurücksetzen')+'</div>'+
        buttons('push',['−2','−1','Normal','+1','+2'],s.push+2)+'<p class="labHint">'+hint+'</p>'+
        range(['exposure','Filmbelichtung',-200,200])+
        '<div class="labBar"><strong>Filmformat</strong></div>'+buttons('format',['16 mm','35 mm','Mittelformat'],s.format)+
        '<div class="labGroups">'+groups.map(block).join('')+'</div>'+
        item('series',0,ic('stack',16)+'Auf Auswahl anwenden','','class="labWide"'):
        '<p>Wähle einen Film aus, um dein Foto zu entwickeln.</p>'+
        '<div class="labStart">'+[1,0,5].map(i=>item('stock',i,'<span data-lab-photo="stock'+i+'"></span>'+esc(spektraFilms[i].name))).join('')+'</div>')+
      '</div>';
  }
  function mount(scroll){
    const panel=$('#labPanel');
    panel.scrollTop=scroll;
    panel.style.overflowAnchor='none';
    panel.querySelectorAll('details').forEach(el=>{
      el.querySelector('summary').onclick=ev=>{
        ev.preventDefault();
        section=el.open?'':el.dataset.section;
        for(const node of panel.querySelectorAll('details'))node.open=node.dataset.section===section;
        if(section){
          panel.scrollTop+=el.getBoundingClientRect().top-panel.getBoundingClientRect().top-3;
          updateLoupe();
        }
      };
    });
    updateLoupe();
  }
  function input(el){
    const key=el.dataset.lab,v=+el.value;
    mark??=p.e;compare=false;
    p.e=key==='amount'?{...p.e,amount:v}:{...p.e,lab:{...lab(),[key]:v}};
    const box=$('#lab-'+key);
    if(box){
      box.textContent=fmt(key,v);
      el.closest('.slider').classList.toggle('edited',v!==standard(key));
    }
    if(lightKeys.includes(key)){
      const s=lab();
      $$('.lightStyles button').forEach((b,i)=>b.setAttribute('aria-pressed',lightKeys.every((k,j)=>s[k]===styles[i][j+1])));
    }
    indicateChanges();requestLiveEdit();
  }
  function finish(el){
    if(!mark)input(el);
    commit(mark);mark=null;requestPaint();
    const hero=$('[data-lab-photo=hero]');
    if(hero){
      const next=document.createElement('span');
      next.dataset.labPhoto='hero';
      hero.replaceWith(next);loadThumbnails();
    }

  }
  function reset(k){
    const el=$('#labPanel input[data-lab="'+k+'"]');
    returnThumb(el,standard(k));
    input(el);
    finish(el);
  }
  function updateLoupe(){
    const canvas=document.getElementById('grainLoupe'),src=document.getElementById('detailPhoto')||document.getElementById('photo');
    if(!canvas||section!=='grain'||!src.width||!src.height)return;
    const ctx=canvas.getContext('2d'),scale=canvas.width/Math.max(1,canvas.clientWidth)*loupeScale;
    const width=src.naturalWidth||src.width,height=src.naturalHeight||src.height;
    const w=Math.min(width,canvas.width/scale),h=Math.min(height,canvas.height/scale);
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(src,limit(width*point[0]-w/2,0,width-w),limit(height*point[1]-h/2,0,height-h),w,h,0,0,canvas.width,canvas.height);
  }
  document.getElementById('picture').addEventListener('pointermove',ev=>{
    if(section!=='grain'||!document.getElementById('grainLoupe'))return;
    const r=document.getElementById('picture').getBoundingClientRect();
    point=[(ev.clientX-r.left)/r.width,(ev.clientY-r.top)/r.height];updateLoupe();
  });
  async function previews(nodes,editFor){
    const photo=p,base=templateBase(p.e);
    async function worker(){
      while(nodes.length&&p===photo){
        const node=nodes.shift();
        if(!node.isConnected||node.closest('dialog:not([open])'))return;
        try{
          const img=await getImage(photo,420,{...base,...editFor(node)});
          img.alt='';img.draggable=false;
          if(node.isConnected)node.replaceChildren(img);
        }catch{node.textContent='Vorschau fehlt'}
      }
    }
    await Promise.all([worker(),worker()]);
  }
  function loadThumbnails(){
    const nodes=$$('[data-lab-photo]:empty');
    previews(nodes,node=>{
      const id=node.dataset.labPhoto;
      if(id==='hero')return film()?snapshot():filmPatch(spektraFilms[1]);
      return filmPatch(spektraFilms[+id.slice(5)]);
    });
  }
  function changeFilm(f){
    const patch=filmPatch(f),prev=film();
    if(prev){
      patch.lab=lab();
      if(p.e.amount!==filmAmount(prev.id))patch.amount=p.e.amount;
      if(isSlide(f.id)){patch.lab.surface=0;patch.lab.paper=0;patch.lab.preflash=0}
    }
    return patch;
  }
  function gallery(){
    const cards=spektraFilms.map((f,i)=>{
      const star=session.favorites.includes(f.id);
      if(onlyStars&&!star)return '';
      return '<div class="stockCard">'+item('stock',i,'<span data-stock="'+i+'"></span><b>'+esc(f.source)+'</b><small>'+esc(f.note)+'</small>','',pressed(p.e.look===f.id))+
        icon('starFilm',i,'heart',star?'Aus Favoriten entfernen':'Als Favorit markieren','class="favoriteButton" '+pressed(star))+'</div>';
    }).join('');
    dialog('Filmmaterial','<div id="stockGallery"><div class="stockFilter">'+entry('showStars',0,ic('heart',16)+'Favoriten',onlyStars)+
      '<span>Ein Film ist der Startpunkt. Danach kannst du ihn selbst entwickeln.</span></div><div class="stockGrid">'+
      (cards||'<p>Markiere Filme über das Herz als Favoriten.</p>')+'</div></div>');
    previews($$('[data-stock]'),node=>changeFilm(spektraFilms[+node.dataset.stock]));
  }
  function action(b){
    if(busy)return;
    const key=b.dataset.dark,i=+b.dataset.index,s=lab();
    const update=patch=>adjust({lab:{...s,...patch}});
    switch(key){
      case 'gallery':
      case 'favorites':onlyStars=key==='favorites';gallery();break;
      case 'showStars':onlyStars=!onlyStars;gallery();break;
      case 'stock':{
        if(dlg.open)dlg.close();
        apply(changeFilm(spektraFilms[i]));$('#labPanel').scrollTop=0;break;
      }
      case 'starFilm':{
        const id=spektraFilms[i].id,old=session.favorites.includes(id);
        session.favorites=old?session.favorites.filter(v=>v!==id):[...session.favorites,id];
        save();
        if(onlyStars)gallery();
        else{b.setAttribute('aria-pressed',!old);b.title=old?'Als Favorit markieren':'Aus Favoriten entfernen';b.setAttribute('aria-label',b.title)}
        break;
      }
      case 'push':update({push:i-2});break;
      case 'format':update({format:i});break;
      case 'neutral':apply(filmPatch(film()));break;
      case 'reset':reset(b.dataset.index);break;
      case 'style':update(Object.fromEntries(lightKeys.map((k,j)=>[k,styles[i][j+1]])));break;
      case 'seed':update({seed:crypto.getRandomValues(new Uint32Array(1))[0]});break;
      case 'loupe':
        loupeScale=[1,2,4][i];
        for(const btn of document.querySelectorAll('[data-dark=loupe]'))btn.setAttribute('aria-pressed',btn===b);
        updateLoupe();break;
      case 'series':{
        const n=selected().filter(f=>f!==p).length;
        if(!n){toast('Markiere weitere Fotos mit A oder im Raster.');break}
        dialog('Entwicklung übertragen','<p>„'+esc(film().source)+'“ auf '+n+' weitere ausgewählte Fotos anwenden? Vorhandene Looks und Vorlagen werden ersetzt. Zuschnitt, Masken und eigene Korrekturen bleiben erhalten.</p><div class="actions"><button data-act="close">Abbrechen</button>'+item('transfer',0,'Übertragen','','class="primary"')+'</div>');
        break;
      }
      case 'transfer':{
        const recipe=snapshot();let count=0;
        for(const f of selected()){
          if(f===p)continue;
          const prev=f.e,next={...templateBase(prev),...structuredClone(recipe)};
          if(JSON.stringify(prev)===JSON.stringify(next))continue;
          tunePreset(prev,next);
          const h=historyOf(f);h.past.push(prev);h.future.length=0;
          if(h.past.length>50)h.past.shift();
          f.e=next;thumbs.delete(f.id);count++;
        }
        dlg.close();save();show(true);toast('Entwicklung übertragen · '+count);break;
      }
    }
  }
  return {html,mount,updateLoupe,thumbs:loadThumbnails,action,input,finish,reset};
})();

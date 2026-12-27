'use strict';

// Keep PicO's manual accent and the photo surround independent of the desktop.
const omarchy=(()=>{
  const root=document.documentElement;
  let current=null,reading=false;
  // Keep the control available while Omarchy is starting or swapping themes.
  const available=()=>appInfo.system==='linux'||!!current;
  const follows=()=>prefs().omarchy!==false;
  const rgb=hex=>hex.slice(1).match(/../g).map(v=>parseInt(v,16));
  function mix(a,b,t){
    const target=rgb(b);
    return '#'+rgb(a).map((v,i)=>Math.round(v+(target[i]-v)*t).toString(16).padStart(2,'0')).join('');
  }
  function luminance(hex){
    const [r,g,b]=rgb(hex).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
  }
  // Keep the theme's colour intact whenever it is legible on the given surface.
  function readable(color,surface){
    const bg=luminance(surface)+.05,end=bg>.23?'#000000':'#ffffff';
    for(let i=0;i<20;i++){
      const shade=i?mix(color,end,i/20):color,fg=luminance(shade)+.05;
      if(Math.max(bg/fg,fg/bg)>=4.5)return shade;
    }
    return end;
  }
  function apply(){
    const palette=follows()&&current?.palette;
    if(!palette){
      delete root.dataset.omarchy;
      for(const key of Array.from(root.style))if(key.startsWith('--om-'))root.style.removeProperty(key);
      applyAccent();
    }else{
      const {background,foreground,accent,color5}=palette;
      const light=luminance(background)>.18;
      // The editing tools float over arbitrary photos, including bright ones.
      const dark=light?mix(foreground,'#101014',.66):background;
      const glass=mix(dark,'#ffffff',.075);
      const colors={
        bg:background,fg:readable(foreground,background),fill:accent,ink:readable('#151519',accent),
        link:readable(accent,background),dark,glass,text:readable(light?background:foreground,glass),
        changed:readable(color5||accent,glass)
      };
      for(const [k,v] of Object.entries(colors))root.style.setProperty('--om-'+k,v);
      root.style.setProperty('--accent',readable(accent,glass));
      root.toggleAttribute('data-tinted',true);
      root.dataset.omarchy=light?'light':'dark';
    }
    const toggle=document.getElementById('followOmarchy');
    if(!toggle)return;
    toggle.checked=follows();
    $('#manualAccent').hidden=!!palette;
    $('#omarchyName').textContent=palette?
      (current.name?.replace(/[-_]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase())||'Aktives Theme')+' · wechselt automatisch':
      !follows()?'Eigene PicO-Farbe aktiv':current?'Palette nicht lesbar · PicO-Farbe aktiv':'Kein Theme gefunden · PicO-Farbe aktiv';
    $('#omarchyColors').hidden=!palette;
  }
  async function refresh(){
    if(reading||available()&&(!follows()||document.hidden))return;
    reading=true;
    try{
      // Omarchy replaces current/theme wholesale, so always reopen by name.
      const next=await invoke('omarchy_theme');
      if(JSON.stringify(current)===JSON.stringify(next))return;
      current=next;
      apply();
    }catch{ /* A temporarily unavailable theme must never block the editor. */ }
    finally{reading=false}
  }
  async function start(){
    await refresh();
    if(!available())return;
    setInterval(refresh,2000);
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('focus',refresh);
  }
  function controls(){
    if(!available())return '';
    return '<label id="omarchySetting" class="opt"><input type="checkbox" id="followOmarchy">'+
      '<span>Omarchy-Theme übernehmen<small id="omarchyName"></small></span>'+
      '<span id="omarchyColors" aria-hidden="true"><i></i><i></i><i></i></span></label>';
  }
  function bind(){
    if(!available())return;
    $('#followOmarchy').onchange=ev=>{
      setPref('omarchy',ev.target.checked);
      apply();refresh();
    };
    apply();
  }
  return {start,controls,bind};
})();

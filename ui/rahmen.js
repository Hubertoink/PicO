'use strict';

// The window close request goes through PicO's normal save and busy checks.
(()=>{
  const win=window.__TAURI__.window.getCurrentWindow();
  const bar=document.querySelector('#windowBar');
  const maximize=bar.querySelector('[data-window=toggleMaximize]');
  async function sync(){
    const large=await win.isMaximized();
    maximize.title=large?'Wiederherstellen':'Maximieren';
    maximize.setAttribute('aria-label',maximize.title);
    maximize.querySelector('svg').innerHTML=large?
      '<path d="M5 5V3h8v8h-2"/><rect x="3" y="5" width="8" height="8" rx="1"/>':
      '<rect x="3" y="3" width="10" height="10" rx="2"/>';
  }
  bar.querySelector('[data-window=minimize]').onclick=()=>win.minimize();
  maximize.onclick=()=>win.toggleMaximize();
  bar.querySelector('[data-window=close]').onclick=()=>win.close();
  win.onResized(sync);
  sync();
})();

const accentPalette={'#ffa365':'Aprikose','#ff94ad':'Rosé','#c6a5ff':'Lavendel',
  '#86bcff':'Himmelblau','#72d9c1':'Minze','#cedf85':'Limette'};
function applyAccent(value=prefs().accent){
  const root=document.documentElement;
  root.style.setProperty('--accent',value);
  root.toggleAttribute('data-tinted',value!=='#ffa365');
  // Keep even very dark custom shades legible against the dark workspace.
  const rgb=value.slice(1).match(/../g).map(v=>parseInt(v,16));
  const luma=rgb[0]*.299+rgb[1]*.587+rgb[2]*.114;
  if(luma<158){
    const white=(158-luma)/(255-luma);
    root.style.setProperty('--accent','rgb('+rgb.map(v=>Math.round(v+(255-v)*white)).join(',')+')');
  }
}
function accentChoices(){
  return '<div class="accentChoices" role="group" aria-label="Akzentfarbe">'+
    Object.entries(accentPalette).map(([v,label])=>'<button data-accent="'+v+'" style="--swatch:'+v+'" title="'+label+'" aria-label="'+label+'">'+ic('check',16)+'</button>').join('')+
    '<label title="Eigene Farbe" class="customAccent">'+ic('plus',15)+'<input type="color" aria-label="Eigene Akzentfarbe" id="customAccent"></label></div>';
}
function bindAccent(panel){
  const custom=panel.querySelector('#customAccent');
  function select(color){
    for(const btn of panel.querySelectorAll('[data-accent]'))btn.setAttribute('aria-pressed',String(btn.dataset.accent===color));
    custom.value=color;
    custom.parentElement.classList.toggle('chosen',!Object.hasOwn(accentPalette,color));
    custom.parentElement.style.setProperty('--swatch',color);
    applyAccent(color);
  }
  for(const btn of panel.querySelectorAll('[data-accent]'))btn.onclick=()=>{
    select(btn.dataset.accent);
    setPref('accent',btn.dataset.accent);
  };
  custom.oninput=()=>select(custom.value);
  custom.onchange=()=>setPref('accent',custom.value);
  select(prefs().accent);
}

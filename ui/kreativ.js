'use strict';
// A single flat edit snapshot travels through history, presets, previews and exports.
const creativeDefaults={
  aging:0,age_style:0,age_wear:0,age_light:0,age_seed:137,
  aura:0,aura_width:50,aura_warp:35,aura_glow:25,
  skylight:0,skylight_correction:0,
  bleach:0,bleach_contrast:0,bleach_local:0,bleach_sat:0,
  gradient:0,grad_angle:0,grad_start:0,grad_length:60,grad_r:0,grad_g:0,grad_b:0
};
const creativeKeys=Object.keys(creativeDefaults);
const creativeTools={
  aging:['Bildalterung',['aging','Stärke',0],['age_wear','Gebrauchsspuren'],['age_light','Mehr Lichteinfall',0]],
  aura:['Aura',['aura','Stärke',0],['aura_width','Randbreite',5],['aura_warp','Wölbung'],['aura_glow','Leuchten',0]],
  skylight:['Warm Skylight',['skylight','Stärke',0],['skylight_correction','Farbkorrektur']],
  bleach:['Bleach Bypass',['bleach','Stärke',0],['bleach_contrast','Kontrast'],['bleach_local','Lokaler Kontrast'],['bleach_sat','Sättigung']],
  gradient:['Verlauf',['gradient','Deckkraft',0],['grad_angle','Winkel',0,359],['grad_start','Beginn',0,95],['grad_length','Länge',1]]
};
const creativeAmounts={aging:85,aura:65,skylight:35,bleach:35,gradient:55};
const creativeGroups={age:'aging',grad:'gradient',aura:'aura',skylight:'skylight',bleach:'bleach'};
const creativeOwner=k=>creativeGroups[k.split('_',1)[0]]||k;
const ageStyles=['Vintage-Foto','Alte Zeitung','70er-Film','VHS-Kassette','Alter Kassenbon','Gefaltetes Papier','Polaroid','Historisches Archiv'];
const auraStyles=[
  ['Sanft',{aura:35,aura_width:36,aura_warp:20,aura_glow:22}],
  ['Prisma',{aura:85,aura_width:68,aura_warp:12,aura_glow:44}],
  ['Glas',{aura:93,aura_width:57,aura_warp:92,aura_glow:18}]
];
const gradColors=[['Schwarz','#000000'],['Weiß','#ffffff'],['Aprikose','#ff995e'],['Rosé','#eb79a1'],['Violett','#7853b8'],['Nachtblau','#102755']];
const gradKeys=['grad_r','grad_g','grad_b'];
const gradHex=e=>'#'+gradKeys.map(k=>e[k].toString(16).padStart(2,'0')).join('');
const gradRGB=hex=>Object.fromEntries(gradKeys.map((k,i)=>[k,parseInt(hex.slice(1+i*2,3+i*2),16)]));
const enabledCreative=(name,patch)=>({[name]:p.e[name]||creativeAmounts[name],...patch});

function creativeForm(name){
  const values=creativeTools[name].slice(1).map(slider).join('');
  if(name==='skylight')return values+'<p>Hellt die Mitteltöne sanft auf. Ziehe die Farbkorrektur nach rechts für wärmeres Licht.</p>';
  if(name==='bleach')return values+'<p>Kräftige Kontraste und gedämpfte Farben. Lokaler Kontrast betont feine Strukturen.</p>';
  if(name==='aging')return '<div class="agePresets"><select id="ageStyle" aria-label="Vorlage für Bildalterung">'+
    '<option disabled value="">Vorlage wählen</option>'+ageStyles.map((title,i)=>'<option value="'+i+'">'+title+'</option>').join('')+
    '</select><button data-pattern title="Neue Verteilung der Spuren" aria-label="Neue Verteilung der Spuren">'+ic('dice',19)+'</button></div>'+values;
  if(name==='aura')return '<div class="effectChoices">'+auraStyles.map(([label],i)=>'<button data-aura="'+i+'">'+label+'</button>').join('')+
    '</div>'+values+'<p>Farbige Lichtbrechung an den Seiten. Die Mitte bleibt klar.</p>';
  return '<div class="gradientColors" role="group" aria-label="Verlaufsfarbe">'+gradColors.map(([label,hex])=>
    '<button data-ink="'+hex+'" title="'+label+'" aria-label="'+label+'" style="background:'+hex+'"></button>').join('')+
    '<label title="Eigene Farbe">'+ic('plus',14)+'<input type="color" id="gradColor" aria-label="Eigene Verlaufsfarbe" value="'+gradHex(p.e)+'"></label></div>'+
    '<div class="effectChoices">'+['Von oben','Von links','Von unten','Von rechts'].map((title,i)=>
    '<button data-direction="'+(90*i)+'" aria-label="'+title+'" title="'+title+'"><span style="transform:rotate('+(-90*i)+'deg)">'+ic('direction',17)+'</span></button>').join('')+'</div>'+values;
}

function syncCreative(){
  const style=$('#ageStyle');
  if(style)style.value=p.e.aging?String(p.e.age_style):'';
  for(const b of $$('[data-aura]'))b.setAttribute('aria-pressed',Object.entries(auraStyles[+b.dataset.aura][1]).every(([k,v])=>p.e[k]===v));
  for(const b of $$('[data-direction]'))b.setAttribute('aria-pressed',+b.dataset.direction===p.e.grad_angle);
  const color=$('#gradColor');
  if(color){
    const hex=gradHex(p.e);
    if(color.value!==hex)color.value=hex;
    for(const b of $$('[data-ink]'))b.setAttribute('aria-pressed',b.dataset.ink===hex);
    const own=!gradColors.some(([,value])=>value===hex);
    color.parentElement.classList.toggle('customColor',own);
    color.parentElement.style.background=own?hex:'';
    color.parentElement.title='Eigene Farbe · '+hex.toUpperCase();
  }
}
function changeCreative(d){
  if(d.pattern!=null)adjust(enabledCreative('aging',{age_seed:(p.e.age_seed+1)>>>0}));
  else if(d.aura!=null)adjust(auraStyles[+d.aura][1]);
  else if(d.direction!=null)adjust(enabledCreative('gradient',{grad_angle:+d.direction}));
  else if(d.ink)adjust(enabledCreative('gradient',gradRGB(d.ink)));
  else return false;
  return true;
}
// Moving a secondary control enables its effect in the same undo step.
function activateCreative(k){
  if(!creativeKeys.includes(k))return;
  const name=creativeOwner(k);
  if(name===k||p.e[name])return;
  p.e[name]=creativeAmounts[name];
  $('#control-'+name).value=p.e[name];
  $('#v'+name).textContent=display(name,p.e[name]);
}


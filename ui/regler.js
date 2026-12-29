// Keys distinguish controls with identical names in different tools.
const sliderHints={
  ev:'Macht das ganze Foto heller oder dunkler. Ziehe nach rechts, wenn dein Motiv im Gegenlicht zu dunkel wirkt.',
  contrast:'Verstärkt nach rechts den Unterschied zwischen Hell und Dunkel. Ziehe nach links, wenn die Übergänge zu hart wirken.',
  lights:'Verändert vor allem helle Bildbereiche. Ziehe nach links, um feine Strukturen in hellen Wolken besser zu sehen.',
  darks:'Hellt nach rechts dunkle Bereiche auf. So werden etwa Gesichtszüge im Schatten besser sichtbar.',
  whites:'Bestimmt, wie hell die hellsten Stellen werden. Ziehe nach links, wenn Weiß keine Struktur mehr zeigt.',
  blacks:'Bestimmt, wie dunkel die tiefsten Schatten werden. Nach links wirkt Schwarz satter, nach rechts weicher.',
  tone_protect:'Dämpft starke Korrekturen nahe Schwarz und Weiß. Erhöhe den Wert, wenn beim Aufhellen oder Abdunkeln Details verschwinden.',
  heat:'Ziehe nach links für kühleres, bläuliches Licht oder nach rechts für wärmeres Licht. Orientiere dich an einer weißen Fläche.',
  tint:'Gleicht Farbstiche aus. Ziehe bei einem Grünstich nach rechts in Richtung Magenta, bei einem Rosastich nach links.',
  vibrance:'Verstärkt vor allem blasse Farben. Probier diesen Regler, wenn kräftige Farben schon gut aussehen.',
  sat:'Verändert die Intensität aller Farben. Nach rechts werden sie kräftiger, ganz links wird das Bild schwarzweiß.',
  glow:'Lässt helle Bildstellen weich in ihre Umgebung strahlen. Ein kleiner Wert reicht oft schon für sanftes Licht.',
  grain:'Fügt eine körnige Struktur wie bei analogem Film hinzu. Prüfe die Wirkung am besten bei 100 % Ansicht.',
  grain_size:'Bestimmt die Größe der Filmkörner. Erhöhe zuerst das Filmkorn, damit du den Unterschied siehst.',
  grain_roughness:'Verändert die Gleichmäßigkeit des Filmkorns. Ziehe nach rechts für eine rauere Struktur.',
  fade:'Mildert den Kontrast und hebt dunkle Stellen an. Das Bild wirkt matter, ähnlich einem alten Abzug.',
  vignette:'Dunkelt die Bildränder ab und lenkt den Blick zur Mitte. Achte auf Motive nahe den Ecken.',
  sharp:'Betont feine Kanten. Reduziere den Wert, wenn sich helle Säume um Konturen bilden.',
  radius:'Bestimmt, wie breit Kanten beim Schärfen betont werden. Kleine Werte eignen sich für feine Details wie Haare.',
  threshold:'Legt fest, wie stark sich benachbarte Helligkeiten unterscheiden müssen, damit geschärft wird. Höhere Werte schonen glatte Flächen.',
  clarity:'Verstärkt nach rechts den Kontrast zwischen benachbarten Flächen. Nach links wirken Haut und andere Strukturen weicher.',
  angle:'Dreht das Bild in kleinen Schritten. Richte eine waagerechte Linie wie den Horizont gerade aus.',
  zoom:'Vergrößert das Motiv im Ausschnitt. Ziehe anschließend am Foto, um den Bildausschnitt zu verschieben.',
  face_light:'Hellt die ausgewählten Gesichter auf. Beginne mit einem kleinen Wert, damit die Haut natürlich wirkt.',
  face_size:'Legt fest, wie weit die Aufhellung um das Gesicht reicht. Verringere den Wert, wenn der Hintergrund mit aufgehellt wird.',
  brush:'Bestimmt, wie breit du die Maske malst oder radierst. Verwende einen kleinen Pinsel für feine Konturen.',
  feather:'Macht den Übergang zwischen den beiden Maskenbereichen weicher. Erhöhe den Wert bei sichtbaren Rändern.',
  local:'Verstärkt die gewählte Schärfung oder Weichzeichnung in der aktiven Ebene.',
  local_ev:'Hellt nur die aktive Ebene auf oder dunkelt sie ab. So kannst du Motiv und Hintergrund getrennt belichten.',
  local_contrast:'Verstärkt nach rechts die Unterschiede zwischen Hell und Dunkel in der aktiven Ebene.',
  local_sat:'Regelt die Farbkraft der aktiven Ebene. Weniger Sättigung im Hintergrund lässt das Motiv stärker hervortreten.',
  local_strength:'Regelt die Korrektur der Unschärfe in der aktiven Ebene. Prüfe feine Kanten in der Ansicht 1:1.',
  amount:'Mischt den gewählten Farbfilter ins Foto. Bei 0 % siehst du das Bild ohne diesen Filter.',
  lut_sat:'Regelt die Farbkraft des gefilterten Bildes. Verringere den Wert, wenn der Filter zu bunte Farben erzeugt.',
  lut_contrast:'Verändert den Kontrast des gefilterten Bildes. Ziehe nach links, wenn der Filter zu hart wirkt.',
  protect_dark:'Schwächt den Farbfilter in dunklen Bildbereichen ab. So bleibt ihre ursprüngliche Farbe besser erhalten.',
  protect_light:'Schwächt den Farbfilter in hellen Bildbereichen ab. So bleiben etwa weiße Wolken neutraler.',
  presetStrength:'Regelt, wie stark dein Preset wirkt. 100 % entspricht den gespeicherten Werten.',
  templateStrength:'Regelt die Wirkung der Vorlage. Unter 100 % wird sie dezenter, darüber kräftiger.',
  gradeMix:'Bestimmt, wie stark der KI-Vorschlag übernommen wird. Bei 0 % siehst du deinen bisherigen Bildstand.',
  overlay_opacity:'Bestimmt, wie deutlich die Ebene über dem Foto erscheint. Kleine Werte lassen mehr vom Foto durchscheinen.',
  overlay_angle:'Dreht die Ebene über dem Foto. Richte zum Beispiel einen Lichtstrahl an der Lichtquelle aus.',
  overlay_scale:'Vergrößert oder verkleinert die Ebene, während das Foto gleich groß bleibt.',
  overlay_x:'Verschiebt die Ebene seitlich über das Foto.',
  overlay_y:'Verschiebt die Ebene nach oben oder unten.',
  overlay_fade:'Blendet die Ebene zum unteren Rand hin aus. Je höher der Wert, desto länger ist der Übergang.',
  shadow_repair:'Macht Details in sehr dunklen Stellen sichtbar. Verringere den Wert, falls Schwarz grau wirkt.',
  shadow_shade:'Vertieft nach rechts die Schatten. Ziehe nach links, um dunkle Flächen sanft aufzuhellen.',
  dusk_amount:'Mischt die Dämmerungsfarben ins Bild. Probiere einen kleinen Wert für natürliches Abendlicht.',
  dusk_density:'Dunkelt nach rechts die Szene ab. Ziehe nach links für eine hellere Dämmerung.',
  dusk_temp:'Färbt das Abendlicht nach links kühler und nach rechts wärmer.',
  dusk_tint:'Verschiebt die Dämmerungsfarben zwischen Grün und Magenta. Ziehe nach rechts für einen rosigen Himmel.',
  dusk_glow:'Betont den Lichtschein der Dämmerung. Achte besonders auf helle Stellen am Horizont.',
  dusk_horizon:'Legt die Höhe des Horizonts fest, gemessen vom oberen Bildrand. Bei 50 % liegt er in der Mitte.',
  dusk_water:'Überträgt die Abendfarben auf den Bereich unter dem Horizont. Ohne Wasser kannst du den Wert auf 0 % setzen.',
  split_amount:'Mischt die gewählten Farben für Schatten und Lichter ins Bild. Stelle auch die jeweilige Sättigung ein.',
  split_balance:'Verschiebt die Gewichtung der beiden Farben. Links überwiegt die Schattenfarbe, rechts die Lichterfarbe.',
  split_shue:'Wählt die Farbe für dunkle Stellen. Erhöhe die Sättigung der Schatten, um den Farbton zu sehen.',
  split_hhue:'Wählt die Farbe für helle Stellen. Erhöhe die Sättigung der Lichter, um den Farbton zu sehen.',
  split_ssat:'Bestimmt, wie kräftig die Schatten eingefärbt werden. Probiere ein dezentes Blau für kühlere Schatten.',
  split_hsat:'Bestimmt, wie kräftig die Lichter eingefärbt werden. Ein dezenter Orangeton wirkt wie warmes Sonnenlicht.',
  aging:'Mischt den gewählten Alterungsstil ins Foto. Ziehe nach links für einen dezenteren Effekt.',
  age_wear:'Regelt, wie deutlich die Gebrauchsspuren des gewählten Alterungsstils erscheinen.',
  age_light:'Fügt Lichtflecken wie bei undichtem Kameragehäuse hinzu. Kleine Werte wirken dezenter.',
  aura:'Erzeugt farbige Lichtbrechungen an den Bildrändern. Die Mitte bleibt klar.',
  aura_width:'Bestimmt, wie weit der farbige Rand ins Bild hineinreicht.',
  aura_warp:'Verändert die Krümmung der Lichtbrechung am Bildrand.',
  aura_glow:'Lässt die farbigen Ränder der Aura stärker leuchten.',
  skylight:'Hellt die Mitteltöne sanft auf und gibt dem Bild einen wärmeren Lichtcharakter.',
  skylight_correction:'Verschiebt die Farbe des Lichts. Ziehe nach rechts für mehr Wärme.',
  bleach:'Kombiniert kräftige Kontraste mit gedämpften Farben. Ziehe nach rechts für einen markanteren Filmlook.',
  bleach_contrast:'Regelt die Helligkeitsunterschiede im Bleach-Bypass-Effekt. Ziehe nach links für weichere Übergänge.',
  bleach_local:'Betont feine Strukturen im Filmlook. Reduziere den Wert, wenn Haut zu rau wirkt.',
  bleach_sat:'Bestimmt, wie viel Farbe im Filmlook erhalten bleibt. Nach links wirkt er blasser.',
  gradient:'Bestimmt, wie stark die Verlaufsfarbe das Foto überdeckt. Kleine Werte lassen die Bildstruktur durchscheinen.',
  grad_angle:'Dreht die Richtung des Farbverlaufs. Bei 0° beginnt er oben, bei 90° links.',
  grad_start:'Verschiebt den Beginn des Übergangs vom gewählten Bildrand aus weiter ins Foto.',
  grad_length:'Legt fest, über welche Strecke die Farbe ausläuft. Ein langer Verlauf sorgt für einen weicheren Übergang.'
};
function sliderHint(key){
  if(/^[hsl]\d$/.test(key))return {
    h:'Verschiebt den gewählten Farbbereich zu benachbarten Farbtönen. So kann etwa Orange eher rot oder gelb wirken.',
    s:'Regelt nur die Intensität des gewählten Farbbereichs. So kannst du zum Beispiel das Grün einer Wiese abschwächen.',
    l:'Ändert die Helligkeit des gewählten Farbbereichs. Dunkle zum Beispiel das Blau des Himmels ab.'
  }[key[0]];
  if(key.startsWith('cb_')){
    const zone={s:'Schatten',m:'Mitteltöne',h:'Lichter'}[key[3]];
    const [left,right]={r:['Cyan','Rot'],g:['Magenta','Grün'],b:['Gelb','Blau']}[key[4]];
    return 'Färbt die '+zone+' nach links stärker in Richtung '+left+' und nach rechts in Richtung '+right+'.';
  }
  const zone={shadows:'Schatten',mids:'Mitteltöne',lights:'Lichter'}[key.split('_')[1]];
  if(key.startsWith('zones_'))return 'Verstärkt die Helligkeitsunterschiede innerhalb der '+zone+'. So werden dort feine Abstufungen deutlicher.';
  if(key.startsWith('pivot_'))return 'Verschiebt den Helligkeitswert, um den sich der Kontrast der '+zone+' verändert. Erhöhe zuerst den Kontrast in diesem Bereich.';
  return sliderHints[key.replace(/^bg_local/,'local')];
}
function sliderLabel(key,name){
  return '<button type="button" class="sliderLabel" id="label-'+key+'" data-slider-help="'+key+'" aria-controls="fly" aria-expanded="false">'+esc(name)+'</button>';
}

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

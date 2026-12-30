// Run in the isolated desktop fixture with PICO_PERF=1 and --test-name-pattern="Editor performance".
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

export async function profileEditor(page,dir){
  await page.emulateMedia({reducedMotion:'reduce'});
  const large=await page.evaluate(async src=>{
    const img=new Image();img.src=src;await img.decode();
    const c=surface(5400,3600);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    return c.toDataURL('image/jpeg',.94).split(',')[1];
  },'data:image/jpeg;base64,'+fs.readFileSync(path.join(dir,'A.jpg')).toString('base64'));
  fs.writeFileSync(path.join(dir,'B.jpg'),Buffer.from(large,'base64'));
  await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
  await page.waitForFunction(()=>frame&&!painting&&!loading.size);
  const report=await page.evaluate(async()=>{
    const rows=[],now=()=>performance.now();
    const median=values=>{
      values.sort((a,b)=>a-b);
      const m=values.length/2;
      return +((values[Math.floor(m)]+values[Math.ceil(m)-1])/2).toFixed(1);
    };
    async function sample(name,work,count=9){
      await work(0); // Warm caches and JIT, exclude first use.
      const times=[];
      for(let i=1;i<=count;i++){
        const start=now();await work(i);times.push(now()-start);
      }
      rows.push({name,ms:median(times),n:count});
    }
    const small=project.photos.find(f=>f.name==='A.jpg'),large=project.photos.find(f=>f.name==='B.jpg');
    const mask=[{radius:.12,points:[[.4,.4],[.6,.6]],erase:false}];
    const edit={...neutral(),ev:25};
    await sample('Bildwechsel A / B',async i=>{p=i%2?small:large;await show()},10);
    small.e={...edit};large.e={...edit};
    await sample('Bildwechsel A / B bearbeitet',async i=>{p=i%2?small:large;await show()},10);
    small.e=neutral();large.e=neutral();
    p=small;await show();
    await sample('Original 1800',()=>getImage(p,1800));
    await sample('Look 420',()=>getImage(p,420,{...edit,look:2}));
    await sample('Belichtung 1800 bis IPC-Antwort',()=>invoke('preview',{id:p.id,size:1800,edit:engineEdit(p,edit)}));
    for(const [name,patch] of Object.entries({
      Belichtung:{ev:25},Look:{look:2},Begradigen:{angle:35},Farbmischer:{h1:25},
      Details:{sharp:45,clarity:35},Leuchten:{glow:50},Maske:{mask,local_ev:35},
      Weichzeichnen:{mask,bg_local:-35},'KI-Fokus warm':{mask,local_focus:'defocus',local_strength:50},
      Kombination:{look:2,ev:25,sharp:45,clarity:35,glow:50,mask,local_ev:35}
    })){
      const e={...neutral(),...patch};
      await sample(name+' 1800',()=>getImage(p,1800,e));
      await sample(name+' live',()=>getImage(p,720,e));
    }
    await sample('Belichtung B 1800',()=>getImage(large,1800,edit));
    await sample('Belichtung B live',()=>getImage(large,720,edit));
    const cold=now();
    await getImage(large,3600,edit);
    rows.push({name:'Belichtung B 3600 erster Aufruf',ms:+(now()-cold).toFixed(1),n:1});
    await sample('Original B 3600',()=>getImage(large,3600),5);
    await sample('Original B 8192',()=>getImage(large,8192),3);
    await sample('Belichtung B 3600',()=>getImage(large,3600,edit),5);
    await sample('Belichtung B 8192',()=>getImage(large,8192,edit),3);
    await sample('Belichtung inkl. UI',async i=>{p.e={...edit,ev:25+i};await paint()});
    if(filmPreview.available())await sample('Filmkorn inkl. UI',async i=>{p.e={...edit,grain:25+i};await paint()});
    await sample('Histogramm messen',()=>measure($('#photo')),31);
    await sample('Regler-Markierungen',()=>indicateChanges(),31);
    await sample('Ansicht einpassen',()=>fit(),31);
    const paths=Array.from({length:200},(_,i)=>({radius:.01,erase:false,
      points:Array.from({length:80},(_,j)=>[j/80,(i+Math.sin(j/5))/201])}));
    for(const n of [1,50,200]){
      p.e.mask=paths.slice(0,n);
      const c=surface(1100,734);
      await sample('Maske zeichnen '+n+' × 80 Punkte',()=>{
        c.width=1100;drawSelection(c,'#ff3b34',false);
      },15);
      await sample('Rezept für IPC '+n+' × 80 Punkte',()=>JSON.stringify(engineEdit(p,p.e)),15);
    }
    p.e=neutral();await paint();
    return rows;
  });
  console.table(report);
  assert.equal(await page.evaluate(()=>$('#stage').classList.contains('unavailable')),false);
  // Count canvas submissions, not physical monitor refreshes.
  await page.evaluate(()=>{
    const ctx=$('#photo').getContext('2d'),draw=ctx.drawImage.bind(ctx);
    window.draws=0;
    ctx.drawImage=(...args)=>{draws++;return draw(...args)};
  });
  for(const name of ['Belichtung','Zuschnitt','Zuschnitt mit Look','Begradigen','Vergrößerung']){
    const crop=name.startsWith('Zuschnitt');
    if(crop){
      await page.click('[data-tab=crop]');
      await page.evaluate(look=>adjust({zoom:131,x:.5,y:.5,look,ev:look?18:0}),name.endsWith('Look')?2:0);
      await page.waitForFunction(()=>!painting&&!pending&&frame?.edit?.zoom===131&&
        (!p.e.look||cropSource?.image));
    }
    const control={Belichtung:'ev',Begradigen:'angle',Vergrößerung:'zoom'}[name];
    const b=await page.locator(crop?'#picture':'[data-k='+control+']').boundingBox();
    const x=b.x+b.width/2,y=b.y+b.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.evaluate(()=>{window.draws=0;window.t0=performance.now()});
    await page.mouse.move(x+(crop?110:b.width*.42),y-(crop?75:0),{steps:60});
    console.log(name,await page.evaluate(()=>({draws,ms:Math.round(performance.now()-t0)})));
    await page.mouse.up();
    await page.waitForFunction(()=>!drag&&!painting&&!pending&&fullPreview?.key===JSON.stringify(p.e));
  }
}

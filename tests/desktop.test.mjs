// Drives only the isolated WebView2 instance of the fixture build.
import {chromium} from 'playwright-core';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const exe=path.resolve('output/PicO-test.exe');
const files=fs.mkdtempSync(path.resolve('output/check-'));
const photos=path.join(files,'Fotos'),target=path.join(files,'Export');
fs.cpSync('entwurf/fotos',photos,{recursive:true});
fs.copyFileSync(path.join(photos,'3.jpg'),path.join(photos,'Kopie.jpg'));
fs.mkdirSync(target);
const shots=async (p,name)=>{
  await delay(400);
  await p.screenshot({path:'output/'+name+'.jpg',quality:92,timeout:6000});
};
async function run(pass,perform,root=files){
  const profile=path.join(root,'WV'+pass);
  const app=spawn(exe,[],{windowsHide:true,env:{...process.env,PICO_TEST:root,
    WEBVIEW2_USER_DATA_FOLDER:profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=0 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'}});
  let browser,page;
  const errors=[];
  try{
    let port;
    for(let i=0;i<100&&!port;i++){
      await delay(120);
      for(const name of ['DevToolsActivePort','EBWebView/DevToolsActivePort']){
        const loc=path.join(profile,name);if(fs.existsSync(loc))port=Number(fs.readFileSync(loc,'utf8').split('\n')[0]);
      }
    }
    assert(port,'WebView2 not ready at '+profile);
    browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:8000});
    for(let i=0;i<70&&!page;i++){
      page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('tauri.localhost'));
      if(!page)await delay(100);
    }
    assert(page,'no app page');
    page.setDefaultTimeout(7500);
    page.on('pageerror',e=>errors.push(e.stack||e.message));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,200))});
    await page.waitForFunction(()=>typeof ready==='boolean'&&ready,null,{polling:100,timeout:pass==='restoreLibrary'?90000:7500});
    console.log('Webview',page.url(),await page.title(),await page.evaluate(()=>[innerWidth,innerHeight]));
    await perform(page);
    assert.deepEqual(errors,[]);
  }catch(e){
    if(page)console.log(await page.locator('body').innerText({timeout:1500}).catch(()=>''),errors);
    throw e;
  }finally{
    if(page)await page.evaluate(async()=>{
      if(ready)await save();
      await window.__TAURI__.window.getCurrentWindow().destroy();
    }).catch(()=>{});
    for(let i=0;i<40&&app.exitCode==null;i++)await delay(100);
    if(app.exitCode==null)app.kill();
    await browser?.close().catch(()=>{});
  }
}
async function importFiles(p,files){
  await p.click('header [data-act=settings]');
  await p.click('[data-page=packs]');
  const chooser=p.waitForEvent('filechooser');
  await p.click('[data-act=cube]');
  const picker=await chooser;
  if(typeof files==='string'&&fs.statSync(files).size>50*1024*1024){
    // Playwright's remote file transfer stops at 50 MiB. The isolated WebView
    // runs locally, so it can read the same test file directly from disk.
    const cdp=await p.context().newCDPSession(p);
    try{
      const {root}=await cdp.send('DOM.getDocument');
      const {nodeId}=await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector:'#cube'});
      await cdp.send('DOM.setFileInputFiles',{nodeId,files:[path.resolve(files)]});
    }finally{await cdp.detach()}
  }else await picker.setFiles(files);
  await p.waitForSelector('#packReport strong');
}
async function checkDeckMotion(p){
  await p.mouse.move(2,2);
  await p.emulateMedia({reducedMotion:'no-preference'});
  await p.locator('#shelfCards').evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
  const filters=()=>p.locator('#shelfCards .shelfImage').evaluateAll(images=>images.map(img=>getComputedStyle(img).filter));
  const second=p.locator('#shelfCards .shelfCard').nth(1);
  const linux=await p.locator('#lookShelf').evaluate(el=>el.hasAttribute('data-linux'));
  const shaded=()=>second.evaluate(el=>getComputedStyle(el.querySelector('.shelfWindow')||el,'::after').backgroundImage!=='none');
  const windows=()=>p.locator('#shelfCards .shelfWindow').evaluateAll(nodes=>nodes.map(el=>{
    const {top,bottom}=el.getBoundingClientRect();
    return [top,bottom];
  }));
  const before=await windows();
  const box=await second.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
  await p.evaluate(()=>{
    const list=$('#shelfCards'),cards=$$('#shelfCards .shelfCard'),cover=cards[1].querySelector('.shelfImage');
    const fixed=[list,...cards];
    if(list.closest('[data-linux]'))fixed.push(...list.querySelectorAll('.shelfName,.shelfCount,.shelfImage'));
    const rects=()=>fixed.flatMap(el=>{
      const {top,height,left,width}=el.getBoundingClientRect();
      return [top,height,left,width];
    }).concat(list.scrollTop,list.scrollHeight);
    const initial=rects(),width=cover.getBoundingClientRect().width;
    let drift=0,zoom=1,frames=0;
    function sample(){
      drift=Math.max(drift,...rects().map((n,i)=>Math.abs(n-initial[i])));
      zoom=Math.max(zoom,cover.getBoundingClientRect().width/width);
      frames++;
      if(window.endDeckCheck)requestAnimationFrame(sample);
    }
    window.endDeckCheck=()=>{
      delete window.endDeckCheck;
      return {drift,zoom,frames};
    };
    sample();
  });
  await p.mouse.move(x,y);
  assert(await shaded());
  await p.waitForTimeout(430);
  if(linux){
    assert(before.length>2);
    const expected=before.map(([top,bottom],i)=>i===1?[top-3,bottom+3]:[top,bottom]);
    assert.deepEqual(await windows(),expected);
    assert(await second.evaluate(el=>[...el.querySelectorAll('.shelfName,.shelfCount')].every(label=>{
      const style=getComputedStyle(label);
      return style.transform==='none'&&style.visibility==='visible'&&style.opacity==='1';
    })));
  }
  assert(await shaded());
  const [selected,hovered,...others]=await filters();
  assert.equal(selected,'none');
  assert.equal(hovered,'none');
  assert(others.length>0&&others.every(filter=>filter===(linux?'none':'saturate(0.6)')));
  await p.mouse.move(x,y+box.height*.85,{steps:18});
  for(let i=0;i<3;i++){
    await p.mouse.move(x,y-box.height*.8,{steps:3});
    await p.mouse.move(x,y+box.height*.8,{steps:3});
  }
  await p.mouse.move(2,2);
  await p.waitForTimeout(370);
  const result=await p.evaluate(()=>window.endDeckCheck());
  assert(await shaded());
  console.log('Deck motion',result);
  assert(result.frames>5&&result.drift<0.1&&(linux?result.zoom===1:result.zoom>1.01));
  assert((await filters()).every(filter=>filter==='none'));
  assert.deepEqual(await windows(),before);
  await p.emulateMedia({reducedMotion:'reduce'});
  await p.mouse.move(x,y);
  assert.deepEqual(await windows(),before);
  assert(await second.evaluate(b=>b.matches(':hover')&&!b.getAnimations({subtree:true}).length));
  assert(await shaded());
  await p.mouse.move(2,2);
  await p.emulateMedia({reducedMotion:'no-preference'});
}
test('Startup / reveal only the restored workspace or the final welcome page',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/startup-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  await run('startup',async p=>{
    // Hold image decoding while the actual saved session is being restored.
    await p.addInitScript(()=>{
      const decode=HTMLImageElement.prototype.decode;
      const gate=new Promise(resolve=>window.releasePreview=resolve);
      HTMLImageElement.prototype.decode=async function(){
        window.decoding=true;
        await gate;
        return decode.call(this);
      };
      window.sawWelcome=false;
      const watch=new MutationObserver(()=>{
        const welcome=document.querySelector('#welcome');
        if(welcome?.getClientRects().length&&getComputedStyle(welcome).visibility==='visible')window.sawWelcome=true;
      });
      watch.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden']});
    });
    async function restart(target){
      await p.evaluate(()=>save());
      await p.reload();
      await p.waitForFunction(()=>window.decoding);
      assert(await p.isVisible('#startup'));
      assert(await p.isVisible('#windowBar'));
      assert(await p.isHidden('#welcome'));
      assert(await p.isHidden('#layout'));
      assert.deepEqual(await p.evaluate(()=>[window.sawWelcome,ready,document.querySelector('#layout').inert]),[false,false,true]);
      if(target==='grid')await shots(p,'PicO-Start');
      if(target==='edit')assert.equal(await p.locator('#startup').evaluate(el=>el.getAnimations({subtree:true}).length),0);
      await p.evaluate(()=>window.releasePreview());
      await p.waitForSelector('#startup',{state:'detached'});
      assert(await p.evaluate(()=>ready&&!document.querySelector('#layout').inert));
      assert.equal(await p.evaluate(()=>window.sawWelcome),target==='welcome');
    }
    await restart('welcome');
    await p.click('#welcome [data-act=open]');await p.waitForSelector('#grid img[src]');
    await restart('grid');
    assert(await p.isVisible('#grid img[src]'));
    await p.click('#grid [data-go="0"]');await p.waitForSelector('#picture:visible');
    await p.evaluate(()=>adjust({ev:45}));
    await p.emulateMedia({reducedMotion:'reduce'});
    await restart('edit');
    assert(await p.isVisible('#picture'));
    assert(await p.evaluate(()=>p.e.ev===45&&fullPreview?.key===JSON.stringify(p.e)));
  },root);
});

test('Startup / invalid session stays intact and can be retried',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/startup-retry-'));
  await run('retry',async p=>{
    const saved=await p.evaluate(async()=>{
      await save();
      const session=await invoke('read_session');
      await invoke('save_session',{value:'{}'});
      return session;
    });
    await p.reload();
    await p.waitForSelector('#startup.failed button');
    assert(await p.isHidden('#welcome'));
    assert.equal(await p.evaluate(()=>invoke('read_session')),'{}');
    await p.evaluate(value=>invoke('save_session',{value}),saved);
    await p.click('#startup.failed button');
    await p.waitForSelector('#welcome:visible');
    assert(await p.evaluate(()=>ready));
  },root);
});

test('Omarchy / Linux setting remains accessible when theme arrives after startup',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/omarchy-late-'));
  await run('late',async p=>{
    // Exercise the Linux startup path in the isolated Windows WebView fixture.
    await p.evaluate(async()=>{
      if(appInfo.system!=='linux'){appInfo.system='linux';await omarchy.start()}
      settings('background');
    });
    assert(await p.isVisible('#followOmarchy'));
    assert.match(await p.innerText('#omarchyName'),/Kein Theme gefunden/);
    const dir=path.join(root,'.local','state','omarchy','current','theme');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'colors.toml'),'background="#282828"\nforeground="#d4be98"\nblue="#7daea3"\nmagenta="#d3869b"');
    await p.waitForSelector('html[data-omarchy=dark]');
    assert(await p.isHidden('#manualAccent'));
    assert.equal(await p.evaluate(()=>document.documentElement.style.getPropertyValue('--om-fill')),'#7daea3');
  },root);
});
test('Omarchy / live palette swap, invalid file, manual override and unchanged photo',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/omarchy-'));
  const current=path.join(root,'.local','state','omarchy','current'),dir=path.join(current,'theme');
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  const write=(name,background,foreground,accent)=>{
    fs.writeFileSync(path.join(current,'theme.name'),name+'\n');
    fs.writeFileSync(path.join(dir,'colors.toml'),`background="${background}"\nforeground="${foreground}"\naccent="${accent}"\n`);
  };
  const settings=async p=>{
    await p.click('header [data-act=settings]');await p.click('[data-page=background]');
  };
  const palette=p=>p.evaluate(async()=>{
    const button=$('#welcome .primary');
    await Promise.allSettled(button.getAnimations().map(anim=>anim.finished));
    return [document.documentElement.dataset.omarchy,getComputedStyle(document.body).backgroundColor,getComputedStyle(button).backgroundColor];
  });
  write('tokyo-night','#1a1b26','#a9b1d6','#7aa2f7');
  await run('dark',async p=>{
    assert.deepEqual(await palette(p),['dark','rgb(26, 27, 38)','rgb(122, 162, 247)']);
    await shots(p,'Omarchy-Tokyo');
    await settings(p);
    const glass=()=>p.evaluate(()=>{
      const style=getComputedStyle($('dialog'));
      return [style.backgroundImage.includes('linear-gradient'),style.backdropFilter.includes('blur'),style.colorScheme];
    });
    assert.deepEqual(await glass(),[true,true,'dark']);
    assert(await p.isChecked('#followOmarchy'));
    assert(await p.isHidden('#manualAccent'));
    assert.match(await p.innerText('#omarchyName'),/Tokyo Night/);
    fs.renameSync(dir,dir+'-old');fs.mkdirSync(dir);
    write('catppuccin-latte','#eff1f5','#4c4f69','#1e66f5');
    await p.waitForSelector('html[data-omarchy=light]');
    assert.deepEqual(await glass(),[true,true,'light']);
    assert.deepEqual(await palette(p),['light','rgb(239, 241, 245)','rgb(30, 102, 245)']);
    assert.match(await p.innerText('#omarchyName'),/Catppuccin Latte/);
    await shots(p,'Omarchy-Latte');
    const ink=selector=>p.locator(selector).evaluate(el=>getComputedStyle(el).color);
    assert.equal(await ink('dialog [data-act=close]'),'rgb(76, 79, 105)');
    await p.click('dialog [data-act=close]');
    assert.equal(await ink('#welcome h1'),'rgb(76, 79, 105)');
    await p.click('#welcome [data-act=open]');
    await p.waitForSelector('#grid [data-go="0"]');
    assert.equal(await ink('#overview h1'),'rgb(76, 79, 105)');
    await shots(p,'Omarchy-Grid');
    await p.click('#grid [data-go="0"]');await p.waitForSelector('#picture:visible');
    await p.click('[data-mode=looks]');await p.click('[data-look="7"]');
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    const snapshot=()=>p.evaluate(()=>[JSON.stringify(engineEdit(p,p.e)),getComputedStyle($('#surround')).backgroundColor,$('#photo').toDataURL()]);
    const before=await snapshot();
    write('gruvbox','#282828','#d4be98','#7daea3');
    await p.waitForSelector('html[data-omarchy=dark]');
    assert.deepEqual(await snapshot(),before);
    await shots(p,'Omarchy-Gruvbox');
    await settings(p);
    fs.writeFileSync(path.join(dir,'colors.toml'),'accent = "bad"');
    await p.waitForSelector('#manualAccent:visible');
    assert.equal(await p.getAttribute('html','data-omarchy'),null);
    write('tokyo-night','#1a1b26','#a9b1d6','#7aa2f7');
    await p.waitForSelector('html[data-omarchy=dark]');
    await p.uncheck('#followOmarchy');await p.click('[data-accent="#72d9c1"]');
  },root);
  await run('manual',async p=>{
    await settings(p);
    assert.equal(await p.isChecked('#followOmarchy'),false);
    assert.equal(await p.getAttribute('html','data-omarchy'),null);
    assert.equal(await p.getAttribute('[data-accent="#72d9c1"]','aria-pressed'),'true');
    await p.check('#followOmarchy');await p.waitForSelector('html[data-omarchy=dark]');
    assert.equal(await p.evaluate(()=>prefs().accent),'#72d9c1');
  },root);
});
test('Settings / glass drawer, Immich permissions and compact pages',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/settings-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  const {api,seen}=await mockImmich(root);
  try{
    await run('settings',async p=>{
      await p.setViewportSize({width:1320,height:890});
      await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
      await p.waitForSelector('#picture:visible');
      await p.evaluate(()=>{session.prefs={...prefs(),accent:'#86bcff'};applyAccent()});
      await p.click('header [data-act=settings]');
      assert.equal(await p.innerText('.uploadRight code'),'asset.upload');
      await p.fill('#address','http://127.0.0.1:'+api.address().port);
      await p.fill('#secret','fixture-pico');await p.check('#http');
      await p.click('#credentials .primary');await p.waitForSelector('dialog',{state:'hidden'});
      await p.click('header [data-act=settings]');
      await p.waitForSelector('#immCache small:not(:empty)');
      await p.mouse.move(10,450);
      await p.screenshot({path:'output/Einstellungen-Immich.png',animations:'disabled'});
      assert(await p.evaluate(()=>{
        const drawer=$('dialog'),style=getComputedStyle(drawer);
        return style.backgroundImage!=='none'&&style.backdropFilter.includes('blur')&&
          innerWidth-drawer.getBoundingClientRect().right<20;
      }));
      const requests=seen.length;
      await p.focus('.immPermissions summary');await p.keyboard.press('Enter');
      assert.deepEqual(await p.locator('.immPermissions dl code').allTextContents(),[
        'asset.read','asset.view','asset.download','user.read','album.read','person.read',
        'tag.read','tag.create','tag.asset','stack.create','asset.copy']);
      assert(await p.isVisible('.immPermissions dl'));
      assert.equal(await p.inputValue('#secret'),'');
      assert(await p.isChecked('#http'));
      assert.equal(seen.length,requests);
      await p.click('.immHeading h3');
      await p.mouse.move(10,450);
      await p.screenshot({path:'output/Einstellungen-Rechte.png',animations:'disabled'});
      await p.setViewportSize({width:948,height:620});
      for(const page of ['immich','openai','export','names','background','packs','updates','contributors']){
        await p.click('[data-page="'+page+'"]');
        await p.waitForSelector('#prefPanel h3');
        assert(await p.evaluate(()=>['.preferences','.prefRail','#prefPanel'].every(q=>{
          const el=$(q);return el.scrollWidth<=el.clientWidth+1;
        })),page);
        if(page==='immich'){
          await p.locator('#immCache button').scrollIntoViewIfNeeded();
          assert(await p.evaluate(()=>$('#prefPanel').scrollTop>0&&$('dialog').scrollTop===0));
        }
      }
      await p.keyboard.press('Escape');await p.waitForSelector('dialog',{state:'hidden'});
    },root);
  }finally{api.close()}
});
test('Right dock / usable height, filmstrip clearance and visible reject icon',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/dock-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  for(let i=0;i<12;i++)fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos',i+'.jpg'));
  await run('dock',async p=>{
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');await p.click('[data-mode=looks]');
    await p.waitForSelector('#looks img');
    assert.equal(await p.locator('#right [data-act=batch]').count(),0);
    const reject=p.locator('#rail [data-act=reject]');
    const glyph=()=>reject.evaluate(button=>{
      const svg=button.querySelector('svg');
      return svg.getBBox().width>0&&svg.getBBox().height>0?svg.innerHTML:null;
    });
    const normal=await glyph();assert(normal);
    await p.keyboard.press('x');
    const selected=await glyph();assert(selected&&selected!==normal);
    assert.equal(await reject.getAttribute('aria-pressed'),'true');
    await p.mouse.move(10,10);
    for(const [width,height] of [[948,620],[1150,760],[1280,720],[1366,768],[1440,900],[1920,1080]]){
      await p.setViewportSize({width,height});
      await shots(p,'Looks-'+width);
      const layout=await p.evaluate(()=>{
        const box=q=>$(q).getBoundingClientRect(),dock=box('#right'),gallery=box('#looks');
        return {
          top:dock.top-box('header').bottom,bottom:innerHeight-dock.bottom,
          leftGap:box('#film [data-act=prev]').left-box('#shot').right,
          rightGap:dock.left-box('#film [data-act=next]').right,
          visible:$$('#looks [data-look]').filter(b=>b.getBoundingClientRect().bottom<=gallery.bottom+1).length,
          clipped:$('#right').scrollHeight>$('#right').clientHeight+1||box('[data-act=fine]').bottom>dock.bottom
        };
      });
      assert(layout.top>=0&&layout.top<=14&&layout.bottom>=55&&layout.bottom<=65,JSON.stringify(layout));
      assert(layout.leftGap>0&&layout.rightGap>0&&!layout.clipped,JSON.stringify(layout));
      assert(layout.visible>=(height>=768?7:height>=720?6:4),JSON.stringify(layout));
    }
    await reject.click();assert.equal(await glyph(),normal);
    await p.setViewportSize({width:1280,height:720});await p.click('[data-mode=edit]');
    await p.click('[data-tab=all]');
    await p.waitForFunction(()=>$('#right').getBoundingClientRect().bottom>innerHeight-15);
  },root);
});

test('Look shelf / collections only, right-side selection and free space',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/shelf-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  for(const id of [1,2])fs.copyFileSync('entwurf/fotos/'+id+'.jpg',path.join(root,'Fotos',id+'.jpg'));
  await run('shelf',async p=>{
    await p.setViewportSize({width:1640,height:940});
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    p.setDefaultTimeout(30000);
    const xmp={name:'Lichter & Schatten.xmp',mimeType:'application/xml',buffer:Buffer.from('<rdf:Description crs:PresetType="Normal" crs:Shadows2012="35"/>')};
    await importFiles(p,process.env.PICO_TWILIGHT_KIT?[process.env.PICO_TWILIGHT_KIT]:xmp);
    await p.click('dialog [data-act=close]');
    const rect=()=>p.locator('#picture').boundingBox(),before=await rect();
    await p.click('[data-mode=looks]');
    await p.waitForSelector('#lookShelf [data-recipe] img');
    const fits=()=>p.evaluate(()=>{
      const box=q=>$(q).getBoundingClientRect(),s=box('#lookShelf');
      return s.left>box('#rail').right&&s.right<box('#picture').left&&s.bottom<box('#film').top&&
        s.top>box('header').bottom&&$('#shelfCards').scrollWidth<=$('#shelfCards').clientWidth;
    });
    assert(await fits());assert.deepEqual(await rect(),before);
    await checkDeckMotion(p);
    // Exercise the WebKitGTK layout independently of the optional theme palette.
    const system=await p.evaluate(()=>appInfo.system);
    const setPlatform=platform=>p.evaluate(value=>{
      appInfo.system=value;lookShelf.refresh();
      const card=$('#lookShelf .deckLayer+.deckLayer .shelfCard');
      return getComputedStyle(card.parentElement).filter;
    },platform);
    const boundary=slope=>p.evaluate(slope=>{
      const [a,b]=$$('#shelfCards .deck:first-of-type .shelfCard');
      const r=a.getBoundingClientRect();
      return [.08,.5,.92].every(t=>{
        const x=r.left+r.width*t,y=r.bottom-r.width*slope*t;
        const cardAt=dy=>document.elementFromPoint(x,y+dy)?.closest('.shelfCard');
        return cardAt(-3)===a&&cardAt(3)===b;
      });
    },slope);
    assert.match(await setPlatform('windows'),/drop-shadow/);
    assert(await boundary(.08));
    assert.equal(await setPlatform('linux'),'none');
    assert(await fits());
    assert(await boundary(0));
    await checkDeckMotion(p);
    const second=p.locator('#shelfCards .shelfCard').nth(1);
    await second.click();
    assert.equal(await p.inputValue('#packs'),await second.getAttribute('data-collection'));
    await shots(p,'Look-Sammlungen-Linux');
    await p.click('#shelfCards [data-collection="PicO Originals"]');
    await setPlatform(system);
    assert(await p.evaluate(()=>{
      const shelf=getComputedStyle($('#lookShelf')),right=getComputedStyle($('#right'));
      return shelf.backgroundImage!=='none'&&shelf.backgroundImage===right.backgroundImage&&
        shelf.backdropFilter===right.backdropFilter&&shelf.borderRadius===right.borderRadius;
    }));
    assert.equal(await p.innerText('#shelfTitle'),'Sammlungen');
    assert.deepEqual(await p.locator('#lookShelf button').evaluateAll(cards=>cards.map(c=>c.dataset.collection)),
      await p.locator('#packs option').evaluateAll(options=>options.map(o=>o.value)));
    await p.evaluate(()=>window.lookPanelNodes=[$('#filmSwitch'),$('#packs'),$('#looks'),$('#control-amount')]);
    await p.click('#shelfCards [data-collection="Portrait & Pastel"]');
    assert.equal(await p.inputValue('#packs'),'Portrait & Pastel');
    assert.equal(await p.evaluate(()=>changed(p.e)),false);
    await shots(p,'Look-Sammlungen');
    await p.selectOption('#packs','@template:0');
    await p.waitForSelector('#shelfCards [data-recipe][aria-pressed=true]');
    assert(await p.evaluate(()=>window.lookPanelNodes.every(node=>node.isConnected)));
    await p.click('#libraryButton');assert(await p.isHidden('#lookShelf'));
    await p.click('#libraryButton');assert(await p.isVisible('#lookShelf'));
    await p.click('#shelfCards [data-collection="PicO Originals"]');
    await p.click('#looks [data-look="3"]');
    assert.equal(await p.evaluate(()=>p.e.look),3);
    assert(await p.isVisible('#looks [data-look="3"][aria-pressed=true]'));
    await p.click('#shelfCards [data-recipe]');
    assert.equal(await p.evaluate(()=>p.e.look),3);
    assert.equal(await p.locator('#shelfCards [aria-pressed=true]').count(),1);
    assert.equal(await p.inputValue('#packs'),'@template:0');
    await p.click('#looks [data-template="0"]');
    assert(await p.evaluate(()=>Object.entries(templates[0].edit).every(([k,v])=>p.e[k]===v)));
    await p.keyboard.press('Control+z');
    assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.darks]),[3,0]);
    await p.click('#zoom');await p.click('[data-scale="3"]');
    assert(await p.isHidden('#lookShelf'));
    await p.click('#zoom');await p.click('[data-scale="1"]');await p.waitForSelector('#lookShelf');
    await p.setViewportSize({width:1120,height:900});
    await p.waitForFunction(()=>!$('#lookShelf').hidden&&$('#lookShelf').clientWidth<236);
    assert(await fits());
    await p.waitForSelector('#shelfCards [data-recipe] img');
    await shots(p,'Look-Sammlungen-schmal');
    await p.setViewportSize({width:948,height:850});
    await p.waitForSelector('#lookShelf',{state:'hidden'});assert(await p.isVisible('#packs'));
    await p.setViewportSize({width:1640,height:940});await p.waitForSelector('#lookShelf');
    await p.click('#strip [data-go="1"]');await p.waitForSelector('#picture:visible');
    await p.waitForSelector('#lookShelf',{state:'hidden'});
    await p.click('#strip [data-go="0"]');await p.waitForSelector('#lookShelf img');
    await p.click('[data-mode=edit]');assert(await p.isHidden('#lookShelf'));
  },root);
});
test('Global presets / baseline, strength, repeat, history and batch',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/presets-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  for(const id of [1,2])fs.copyFileSync('entwurf/fotos/'+id+'.jpg',path.join(root,'Fotos',id+'.jpg'));
  const choose=async(p,i)=>{await p.click('#presetMenu');await p.click('[data-preset="'+i+'"]')};
  const strength=(p,n)=>p.fill('#presetStrength',String(n));
  const values=p=>p.evaluate(()=>[p.e.ev,p.e.contrast,p.e.grain,p.e.sharp,p.e.ratio,p.e.look,p.e.amount]);
  await run('preset',async p=>{
    await p.setViewportSize({width:1640,height:940});
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await p.click('[data-mode=edit]');
    await p.evaluate(()=>adjust({ev:80,contrast:24,heat:16,grain:32,sharp:36,look:3,amount:60,ratio:1,
      curve:[[[0,0],[128,148],[255,255]],null,null,null]}));
    await p.click('#presetMenu');await p.click('[data-act=remember]');await p.fill('#presetName','Abendlicht');await p.press('#presetName','Enter');
    assert(await p.evaluate(()=>!['ratio','mask','faces','presetState'].some(key=>key in session.presets[0].edit)));
    await p.evaluate(()=>{
      actions.reset();adjust({ev:20,ratio:2});project.photos[1].flag=1;project.photos[1].e.ev=10;
      session.presets.push({name:'Relativ',id:presetId(),deltas:{ev:30,contrast:8},edit:{}});
    });
    await p.click('[data-mode=looks]');
    await choose(p,0);
    assert.deepEqual(await values(p),[80,24,32,36,2,3,60]);
    await strength(p,50);
    assert.deepEqual(await values(p),[50,12,16,18,2,3,30]);
    assert.equal(await p.evaluate(()=>p.e.curve[0][1][1]),138);
    assert.equal(await p.inputValue('#control-ev'),'50');
    await strength(p,0);assert.deepEqual(await values(p),[20,0,0,0,2,0,80]);
    assert.equal(await p.evaluate(()=>p.e.curve),null);
    await strength(p,150);assert.deepEqual(await values(p),[110,36,48,54,2,3,90]);
    await strength(p,75);
    await p.waitForSelector('#personal .presetPreview img');
    await shots(p,'Preset-Staerke');
    await p.fill('#control-contrast','30');
    await strength(p,100);assert.equal(await p.evaluate(()=>p.e.contrast),40);
    await choose(p,1);assert.deepEqual(await values(p),[50,8,0,0,2,0,80]);
    const history=()=>p.evaluate(()=>historyOf(p).past.length);
    const count=await history();await choose(p,1);await choose(p,1);
    assert.equal(await history(),count);assert.deepEqual(await values(p),[50,8,0,0,2,0,80]);
    await strength(p,50);await choose(p,1);assert.deepEqual(await values(p),[35,4,0,0,2,0,80]);
    await p.keyboard.press('Control+z');assert.equal(await p.inputValue('#presetStrength'),'100');
    await p.keyboard.press('Control+y');assert.equal(await p.inputValue('#presetStrength'),'50');
    for(let i=0;i<2;i++){
      await p.click('[data-act=batch]');await p.click('[data-act=apply]');
      assert.equal(await p.evaluate(()=>project.photos[1].e.ev),25);
    }
    await p.click('#strip [data-go="1"]');await p.waitForSelector('#picture:visible');
    assert.equal(await p.inputValue('#presetStrength'),'50');
    await p.click('#strip [data-go="0"]');await p.waitForSelector('#picture:visible');
    await p.click('[data-mode=edit]');await p.waitForSelector('#control-ev');
    const exposure=await p.locator('#control-ev').elementHandle();
    await p.click('[data-act=resetStrength]');
    assert(await exposure.evaluate(el=>el.isConnected));
    assert.equal(await p.inputValue('#presetStrength'),'100');
    assert.equal(await p.inputValue('#control-ev'),'50');
    await p.setViewportSize({width:948,height:620});await p.click('[data-mode=looks]');
    if(!await p.isVisible('#packs'))await p.click('.presetBrowse');
    const gallery=await p.locator('#looks').elementHandle();
    await p.keyboard.press('Control+z');
    assert.equal(await p.inputValue('#presetStrength'),'50');
    await p.keyboard.press('Control+y');
    assert.equal(await p.inputValue('#presetStrength'),'100');
    assert(await gallery.evaluate(el=>el.isConnected));
    assert.equal(await p.locator('#right [data-act=batch]').count(),0);
    await p.click('[data-act=fine]');
    await p.waitForTimeout(300);
    await shots(p,'Preset-Kompakt');
    const dims=await p.evaluate(()=>[$('#right'),...$('#right').children].map(el=>[el.id||el.className,el.clientWidth,el.scrollWidth,el.clientHeight,el.scrollHeight]));
    assert(dims[0][2]<=dims[0][1]+1&&dims[0][4]<=dims[0][3]+1,JSON.stringify(dims));
  },root);
  await run('presetRestore',async p=>{
    await p.waitForSelector('#picture:visible');await p.click('[data-mode=looks]');
    await choose(p,1);assert.deepEqual(await values(p),[50,8,0,0,2,0,80]);
    await p.click('#presetMenu');await p.click('[data-act=clearPreset]');
    assert.deepEqual(await values(p),[20,0,0,0,2,0,80]);
    assert(await p.isHidden('#presetStrength'));
  },root);
});
test('Look selection / keep the gallery, focus and previews through undo, redo and reset',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/look-selection-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  await run('lookSelection',async p=>{
    await p.setViewportSize({width:980,height:640});
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');await p.click('[data-mode=looks]');
    await p.waitForSelector('#looks [data-look="3"] img');
    await p.click('[data-act=fine]');
    await p.evaluate(()=>Promise.all($('#looks').getAnimations().map(anim=>anim.finished)));
    await p.evaluate(()=>{
      const gallery=$('#looks');
      gallery.scrollTop=25;
      window.savedLooks={job:lookJob,scroll:gallery.scrollTop,
        nodes:[$('#filmSwitch'),$('#packs'),gallery,$('#looks img'),$('#control-amount'),$('#fineControls'),...$$('#looks [data-look]')]};
    });
    const check=async(id,strength)=>{
      assert.deepEqual(await p.evaluate(()=>{
        const {nodes,job,scroll}=window.savedLooks;
        return [nodes.every(node=>node.isConnected),lookJob===job,scroll>0&&$('#looks').scrollTop===scroll,
          $('[data-act=fine]').getAttribute('aria-expanded'),$('#control-amount').valueAsNumber,
          $$('#looks [data-look][aria-pressed=true]').map(b=>+b.dataset.look),$('.activeLook span').textContent];
      }),[true,true,true,'true',strength,id?[id]:[],({0:'Original',3:'Nordlicht',4:'Salz'})[id]]);
    };
    await p.click('#looks [data-look="3"]');await check(3,80);
    await p.locator('#control-amount').fill('47');
    await p.click('#looks [data-look="4"]');await check(4,47);
    assert(await p.evaluate(()=>document.activeElement===$('#looks [data-look="4"]')));
    await p.keyboard.press('Control+z');await check(3,47);
    await p.keyboard.press('Control+y');await check(4,47);
    await p.click('#originalLook');await check(0,80);
    await p.click('[data-act=undo]');await check(4,47);
    await p.click('[data-act=redo]');await check(0,80);
    await p.fill('#control-lut_sat','13');
    await p.keyboard.press('Control+z');await check(0,80);
    assert.equal(await p.inputValue('#control-lut_sat'),'0');
    await p.keyboard.press('Control+y');
    assert.equal(await p.inputValue('#control-lut_sat'),'13');
    assert(await p.evaluate(()=>window.savedLooks.nodes.every(node=>node.isConnected)));
    const before=await p.evaluate(()=>lookJob);
    await p.evaluate(()=>adjust({ev:25}));
    assert(await p.evaluate(()=>lookJob)>before);
  },root);
});
test('Spektra / film previews, history, favorites, preset menu and credits',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/spektra-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  fs.copyFileSync('entwurf/fotos/2.jpg',path.join(root,'Fotos','2.jpg'));
  await run('spektra',async p=>{
    await p.setViewportSize({width:1360,height:860});
    await p.emulateMedia({reducedMotion:'no-preference'});
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');await p.click('[data-mode=looks]');
    assert.equal(await p.locator('#right [data-act=presets]').count(),0);
    await p.click('[data-look="3"]');await p.click('[data-gallery=spektra]');
    assert.equal(await p.evaluate(()=>p.e.look),3);
    const choose=async i=>p.click('dialog[open] [data-dark=stock][data-index="'+i+'"]');
    await p.click('.stockHero');
    await p.waitForFunction(()=>document.querySelectorAll('[data-stock] img').length===14);
    await p.hover('#stockGallery .stockFilter');
    await p.waitForFunction(()=>$$('.stockCard .favoriteButton').every(el=>getComputedStyle(el).opacity==='0'));
    await shots(p,'Spektra-Filme');
    await choose(1);
    await shots(p,'Spektra');
    assert.deepEqual(await p.evaluate(()=>$$('#labPanel .ptitle button').map(b=>b.id||b.dataset.act)),['favoriteLooks','originalLook','reset']);
    assert.equal(await p.locator('#labPanel [data-dark=gallery]').count(),1);
    assert.equal(await p.locator('#labPanel [data-dark=savePreset]').count(),0);
    assert.equal(await p.innerText('#label-amount'),'Filmstärke');
    await p.click('[data-act=undo]');
    assert(await p.isVisible('#packs'));
    await p.click('[data-act=redo]');
    assert(await p.isVisible('#labPanel'));
    await p.click('.stockHero');
    const star=p.locator('[data-dark=starFilm][data-index="1"]');
    await p.hover('[data-stock="1"]');
    await p.waitForFunction(()=>getComputedStyle($('[data-dark=starFilm][data-index="1"]')).opacity==='1');
    const unhovered=await star.evaluate(el=>getComputedStyle(el).color);
    await star.hover();
    await p.waitForFunction(color=>getComputedStyle($('[data-dark=starFilm][data-index="1"]')).color!==color,unhovered);
    await star.click();await p.click('[data-dark=showStars]');
    assert.equal(await p.locator('.stockCard').count(),1);
    await p.keyboard.press('Escape');
    await p.click('#favoriteLooks');
    assert.equal(await p.locator('.stockCard').count(),1);
    await p.keyboard.press('Escape');
    await p.click('.stockHero');await choose(7);assert.equal(await p.inputValue('#control-amount'),'100');
    await p.click('.stockHero');await choose(1);assert.equal(await p.inputValue('#control-amount'),'80');
    await p.click('[data-dark=push][data-index="3"]');await p.click('[data-dark=format][data-index="0"]');
    await p.fill('#control-exposure','45');
    await p.click('[data-section=grain] summary');
    await p.fill('#control-grain','70');await p.click('[data-dark=seed]');await p.click('[data-dark=loupe][data-index="2"]');
    await p.waitForFunction(()=>!painting&&!pending&&fullPreview?.key===JSON.stringify(p.e));
    assert(await p.evaluate(()=>$('#grainLoupe').getContext('2d').getImageData(0,0,20,20).data.some(Boolean)));
    await p.evaluate(()=>{const el=$('[data-section=grain]');$('#labPanel').scrollTop+=el.getBoundingClientRect().top-$('#labPanel').getBoundingClientRect().top});
    await shots(p,'Spektra-Korn');
    await p.click('[data-section=light] summary');await p.click('[data-dark=style][data-index="1"]');
    await p.click('[data-section=paper] summary');await p.selectOption('[data-lab=paper]','5');await p.selectOption('[data-lab=surface]','1');
    await p.fill('#control-preflash','21');
    await p.fill('#control-brightness','-100');
    await p.hover('#control-brightness',{position:{x:5,y:8}});
    assert(await p.evaluate(()=>{
      const box=$('#labPanel'),r=box.getBoundingClientRect(),slider=$('#control-brightness').getBoundingClientRect();
      return box.scrollHeight>box.clientHeight&&getComputedStyle(box).scrollbarWidth==='none'&&slider.left-r.left>=8&&r.right-slider.right>=8;
    }));
    await shots(p,'Spektra-Regler');
    await p.click('[data-dark=reset][data-index=brightness]');
    assert.equal(await p.inputValue('#control-brightness'),'0');
    await p.click('[data-section=color] summary');await p.fill('#control-yellow','22');
    await p.click('[data-section=scan] summary');await p.fill('#control-sharp','27');
    await p.fill('#control-black','-50');
    const thumb=await p.evaluate(()=>{
      const panel=$('#labPanel'),scanner=$('[data-section=scan]'),black=$('#control-black'),scroll=panel.scrollTop;
      document.addEventListener('dblclick',()=>{
        window.scanReset=[scanner.isConnected&&scanner.open,black.isConnected,panel.scrollTop===scroll,
          black.getAnimations().some(a=>a.id==='sliderReset'),p.e.lab.black,$('#lab-black').textContent];
      },{once:true});
      const r=black.getBoundingClientRect(),size=parseFloat(getComputedStyle(black).getPropertyValue('--thumb-size'));
      return [r.left+size/2+(r.width-size)/4,r.top+r.height/2];
    });
    await p.mouse.dblclick(...thumb);
    assert.deepEqual(await p.evaluate(()=>window.scanReset),[true,true,true,true,0,'0 %']);
    assert.deepEqual(await p.evaluate(()=>{let s=p.e.lab;return [s.format,s.push,s.exposure,s.grain,s.halo,s.paper,s.surface,s.preflash,s.yellow,s.sharp]}),[0,1,45,70,46,5,1,21,22,27]);
    await p.fill('#control-amount','63');
    assert.equal(await p.locator('#labFooter,[data-dark=variations],[data-dark=compare],[data-dark=save]').count(),0);
    assert(await p.isVisible('#labPanel [data-dark=series]'));
    await p.evaluate(()=>{project.photos[1].flag=1;project.photos[1].e.ev=35});
    await p.click('[data-dark=series]');await p.click('[data-dark=transfer]');
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await p.evaluate(()=>{const f=project.photos[1];return [f.e.ev,f.e.look,f.e.lab.push,f.e.lab.grain,historyOf(f).past.length]}),[35,2000001,1,70,1]);
    await p.click('#presetMenu');await p.click('[data-act=remember]');
    await p.fill('#presetName','Filmporträt');await p.press('#presetName','Enter');
    await p.click('#labPanel [data-act=noLook]');assert.equal(await p.evaluate(()=>p.e.look),0);
    await p.click('#presetMenu');await p.click('[data-preset="0"]');
    assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.amount]),[2000001,63]);
    await p.click('.presetBrowse');
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.click('[data-gallery=looks]');await p.click('[data-gallery=spektra]');
    for(const width of [948,800,540]){
      await p.setViewportSize({width,height:640});
      await shots(p,'Spektra-'+width);
      assert(await p.evaluate(()=>$('#presetMenu').getBoundingClientRect().left>=
        $('header nav').getBoundingClientRect().right && $('#share').getBoundingClientRect().right<=innerWidth));
    }
    await p.setViewportSize({width:1260,height:840});
    await p.click('header [data-act=settings]');await p.click('[data-page=contributors]');
    await shots(p,'Contributors');
    assert.match(await p.innerText('#prefPanel'),/Andrea Volpato/);
    await p.click('.credit summary');
    await p.waitForFunction(()=>$('.credit pre').textContent.includes('Creative Commons'));
    await p.click('[data-repository=spektrafilm]');
    for(let i=0;i<50&&!fs.existsSync(path.join(root,'Opened.txt'));i++)await delay(30);
    assert.equal(fs.readFileSync(path.join(root,'Opened.txt'),'utf8'),'https://github.com/andreavolpato/spektrafilm');
  },root);
  const dest=path.join(root,'Export');
  fs.mkdirSync(dest);
  await run('filmRestore',async p=>{
    await p.waitForSelector('#picture:visible');await p.click('[data-mode=looks]');
    assert(await p.isVisible('[data-gallery=spektra][aria-pressed=true]'));
    assert(await p.evaluate(()=>session.favorites.includes(2000001)&&p.e.lab.grain===70));
    assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.amount]),[2000001,63]);
    await p.click('#strip .active',{button:'right'});
    await p.click('#fly [data-act=export]');await p.click('#fly [data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');
    const files=fs.readdirSync(dest);
    assert.equal(files.length,1);
    const jpeg=fs.readFileSync(path.join(dest,files[0]));
    assert(jpeg.length>1000&&jpeg[0]===255&&jpeg[1]===216);
    assert(!jpeg.equals(fs.readFileSync(path.join(root,'Fotos','1.jpg'))));
  },root);
});
test('Template strength / live controls, edit badges, tuning, undo and restart',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/template-strength-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  const values=p=>p.evaluate(()=>[p.e.ev,p.e.grain,p.e.grain_size,p.e.s2,p.e.vignette,p.e.look,p.e.amount]);
  const strength=(p,n)=>p.fill('#templateStrength',String(n));
  const dots=p=>p.evaluate(()=>['edit','looks'].map(k=>$('[data-mode='+k+']').classList.contains('hasEdit')));
  await run('template',async p=>{
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await importFiles(p,{name:'Kinolicht.xmp',mimeType:'application/xml',buffer:Buffer.from(
      '<rdf:Description crs:PresetType="Normal" crs:Exposure2012="-0.40" crs:GrainAmount="32" crs:GrainSize="24" crs:SaturationAdjustmentYellow="-20"/>')});
    await p.click('dialog [data-act=close]');await p.click('[data-mode=looks]');
    assert.deepEqual(await dots(p),[false,false]);
    await p.click('[data-look="3"]');assert.deepEqual(await dots(p),[false,true]);
    await p.selectOption('#packs','@template:0');await p.click('[data-template="0"]');
    assert.deepEqual(await dots(p),[true,true]);
    assert.deepEqual(await values(p),[-40,32,24,-20,0,0,80]);
    await p.click('[data-act=fine]');
    assert.equal(await p.inputValue('#templateStrength'),'100');
    assert.equal(await p.locator('#fineControls [data-k]').count(),4);
    await strength(p,50);
    assert.deepEqual(await values(p),[-20,16,24,-10,0,3,40]);
    assert.equal(await p.inputValue('#control-grain'),'16');
    assert.equal(await p.innerText('#templatePercent'),'50 %');
    await strength(p,0);assert.deepEqual(await values(p),[0,0,0,0,0,3,80]);
    assert.deepEqual(await dots(p),[false,true]);
    await strength(p,150);assert.deepEqual(await values(p),[-60,48,24,-30,0,0,80]);
    await p.click('[data-act=resetTemplateStrength]');
    assert.equal(await p.inputValue('#templateStrength'),'100');
    await p.fill('#control-ev','-70');await strength(p,50);
    assert.equal(await p.inputValue('#control-ev'),'-35');
    await p.click('[data-reset-key=ev]');assert.equal(await p.inputValue('#control-ev'),'-20');
    await p.keyboard.press('Control+z');assert.equal(await p.inputValue('#control-ev'),'-35');
    await p.click('[data-reset-group=fine]');assert.equal(await p.inputValue('#control-ev'),'-20');
    await p.click('#originalLook');assert.deepEqual(await dots(p),[false,false]);
    assert(await p.isHidden('#fineControls'));
    await p.evaluate(()=>adjust({ev:20,vignette:11}));
    await p.click('[data-template="0"]');await strength(p,50);
    assert.deepEqual(await values(p),[-10,16,24,-10,11,0,80]);
    await p.fill('#control-grain','23');
    await p.mouse.move(2,2);await shots(p,'Vorlage-Staerke');
    await p.click('[data-mode=edit]');await p.click('[data-tab=tones]');
    assert.deepEqual(await dots(p),[true,true]);
    assert.equal(await p.locator('.toolTabs button').count(),6);
    await p.mouse.move(2,2);await shots(p,'Vorlage-Werkzeuge');
    await p.click('[data-tab=basic]');assert.equal(await p.inputValue('#control-ev'),'-10');
    await p.click('[data-mode=looks]');
  },root);
  await run('templateRestore',async p=>{
    await p.waitForSelector('#picture:visible');
    await p.click('[data-mode=looks]');
    assert.equal(await p.inputValue('#templateStrength'),'50');
    assert.deepEqual(await values(p),[-10,23,24,-10,11,0,80]);
    await strength(p,100);assert.deepEqual(await values(p),[-40,46,24,-20,11,0,80]);
    await p.click('#originalLook');assert.deepEqual(await values(p),[20,46,0,0,11,0,80]);
    // A previous release stored just the digest and the displaced controls.
    assert.deepEqual(await p.evaluate(()=>{
      const old={...neutral(),...templates[0].edit,templateState:{digest:templates[0].digest,
        base:{look:3,ev:20,grain:0,grain_size:0,s2:0}}};
      const half=withTemplateStrength(old,50),zero=withTemplateStrength(half,0);
      return [half.ev,half.amount,zero.look,zero.amount];
    }),[-10,40,3,80]);
  },root);
});

test('Template strength / linked filter, split toning and independent personal preset',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/template-lut-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  await run('templateLut',async p=>{
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await p.evaluate(()=>{
      session.presets.push({name:'Licht',id:presetId(),edit:{ev:60,contrast:10}});
      templates.push({name:'Dämmerlicht',collection:'Kino',digest:'test-lut',
        edit:{look:3,amount:80,lut_sat:20,ev:-40,split_hhue:180,split_hsat:70,split_amount:90}});
    });
    await p.click('[data-mode=looks]');await p.click('[data-act=presets]');await p.click('[data-preset="0"]');
    await p.click('.presetBrowse');await p.selectOption('#packs','@template:0');
    await p.click('[data-template="0"]');await p.click('[data-act=fine]');
    const values=()=>p.evaluate(()=>[p.e.ev,p.e.contrast,p.e.look,p.e.amount,p.e.lut_sat,p.e.split_amount,p.e.split_hhue]);
    await p.fill('#templateStrength','50');
    assert.deepEqual(await values(),[10,10,3,40,20,45,180]);
    assert.equal(await p.inputValue('#control-amount'),'40');
    await p.fill('#control-amount','30');
    await p.fill('#presetStrength','50');
    assert.deepEqual(await values(),[-5,5,3,30,20,45,180]);
    assert.equal(await p.inputValue('#templateStrength'),'50');
    await p.fill('#templateStrength','150');assert.deepEqual(await values(),[-75,5,3,90,20,100,180]);
    await p.fill('#templateStrength','0');assert.deepEqual(await values(),[30,5,0,80,0,50,0]);
    await p.click('[data-act=resetTemplateStrength]');assert.deepEqual(await values(),[-40,5,3,60,20,90,180]);
    await p.setViewportSize({width:948,height:620});
    assert(await p.evaluate(()=>$('#right').scrollHeight<=$('#right').clientHeight+1&&$('#fineControls').clientHeight>0));
    await p.mouse.move(2,2);await shots(p,'Vorlage-Kompakt');
  },root);
});

test('Look history / Nacht, Lightroom templates, filter and undo restore the same pixels',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/look-history-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  const dir=process.env.PICO_LUT_CHECK;
  const pack=dir&&fs.readdirSync(dir).find(n=>/^preset_cinematiccolorlooks.*zip$/i.test(n));
  const xmp=(name,settings)=>({name:name+'.xmp',mimeType:'application/xml',
    buffer:Buffer.from('<rdf:Description crs:PresetType="Normal" '+settings+'/>')});
  const waitImage=p=>p.waitForFunction(()=>!painting&&!pending&&fullPreview?.key===JSON.stringify(p.e));
  await run('lookUndo',async p=>{
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');await p.evaluate(()=>adjust({vignette:13}));
    await importFiles(p,pack?path.join(dir,pack):[
      xmp('Dangerous Neon','crs:Exposure2012="-1.70" crs:IncrementalTemperature="-85" crs:IncrementalTint="-67"'),
      xmp('Action Spy','crs:Exposure2012="-0.40" crs:GrainAmount="19"')]);
    await p.click('dialog [data-act=close]');await p.click('[data-mode=looks]');
    const originals=await p.inputValue('#packs');
    await p.click('[data-look="7"]');await p.locator('[data-k=amount]').fill('100');
    await waitImage(p);
    await p.evaluate(()=>window.night=$('#photo').toDataURL());
    const group=await p.evaluate(()=>lookCatalog(lookInfo())[1].groups.find(g=>g.items.some(t=>t.edit.heat===-85)).key);
    await p.selectOption('#packs',group);
    const neon=p.locator('[data-template]').filter({hasText:'Dangerous Neon'});
    const spy=p.locator('[data-template]').filter({hasText:'Action Spy'});
    await p.evaluate(()=>window.templateNodes=[$('#looks'),...$$('#looks [data-template]')]);
    await neon.click();await waitImage(p);
    await p.evaluate(()=>window.neon=$('#photo').toDataURL());
    await spy.click();await p.keyboard.press('Control+z');await waitImage(p);
    assert(await p.evaluate(()=>window.templateNodes.every(node=>node.isConnected)));
    assert.equal(await p.inputValue('#packs'),group);
    assert.equal(await neon.getAttribute('aria-pressed'),'true');
    assert.equal(await p.innerText('.activeLook span'),'Dangerous Neon');
    assert.equal(await p.getAttribute('#originalLook','aria-pressed'),'false');
    assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.ev,p.e.heat,p.e.tint,$('#photo').toDataURL()===window.neon]),[0,-170,-85,-67,true]);
    await p.keyboard.press('Control+z');await waitImage(p);
    const checkNight=async()=>assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.amount,p.e.vignette,$('#photo').toDataURL()===window.night]),[7,100,13,true]);
    await checkNight();
    await p.keyboard.press('Control+y');await waitImage(p);
    assert.equal(await neon.getAttribute('aria-pressed'),'true');
    await spy.click();
    assert.deepEqual(await p.evaluate(()=>[p.e.ev,p.e.heat,p.e.tint]),[-40,0,0]);
    await p.selectOption('#packs',originals);await p.click('[data-look="7"]');await waitImage(p);
    await checkNight();
    await p.keyboard.press('Control+z');
    assert.equal(await spy.getAttribute('aria-pressed'),'true');
  },root);
  await run('lookRestart',async p=>{
    await p.waitForSelector('#picture:visible');
    await p.click('[data-mode=looks]');
    await p.waitForSelector('[data-template][aria-pressed=true]');
    assert.match(await p.innerText('[data-template][aria-pressed=true]'),/Action Spy/);
    await p.evaluate(()=>adjust({ev:12}));
    await p.click('#originalLook');await waitImage(p);
    assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.ev,p.e.grain,p.e.vignette,!!p.e.templateState]),[0,12,0,13,false]);
    await p.keyboard.press('Control+z');await waitImage(p);
    assert.equal(await p.innerText('.activeLook span'),'Action Spy');
  },root);
});
test('Manual library import / file picker, merge, repeat and restart',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/library-import-'));
  const backup=path.join(root,'FotoSoftware','PicO-Bibliothek','Bibliothek.picolib');
  const chosen=path.join(root,'Andere.PICOLIB'),cube=path.join(root,'Extra.cube');
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos','1.jpg'));
  fs.writeFileSync(cube,'LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1');
  await run('source',async p=>{
    await importFiles(p,cube);
    await p.evaluate(async()=>{
      session.favorites.push(8);
      session.presets.push({name:'Sommer',id:'summer',edit:{look:8,amount:75}});
      await save();
    });
    await p.click('#backupLibrary');
    await p.waitForFunction(()=>personalLibrary.revision);
    fs.copyFileSync(backup,chosen);
  },root);
  const target=fs.mkdtempSync(path.resolve('output/library-target-'));
  fs.cpSync(path.join(root,'Fotos'),path.join(target,'Fotos'),{recursive:true});
  fs.writeFileSync(cube,fs.readFileSync(cube,'utf8').replace('0 0 0','0.1 0 0'));
  const check=async p=>assert.deepEqual(await p.evaluate(()=>[
    session.custom.length,session.presets.map(s=>s.edit.look),session.favorites,p.e.ev,p.e.look
  ]),[10,[9],[9],23,0]);
  await run('merge',async p=>{
    assert((await p.getAttribute('#cube','accept')).split(',').includes('.picolib'));
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');await p.evaluate(()=>adjust({ev:23}));
    await importFiles(p,[cube,chosen]);
    assert.match(await p.innerText('#packReport'),/4 neu/);
    await check(p);
    await p.click('dialog [data-act=close]');
    await importFiles(p,chosen);
    assert.match(await p.innerText('#packReport'),/0 neu · 3 bereits vorhanden/);
    await p.click('dialog [data-act=close]');
    await importFiles(p,{name:'kaputt.picolib',mimeType:'application/octet-stream',buffer:Buffer.from('bad')});
    assert.match(await p.innerText('#packReport'),/kaputt.picolib.*Keine lesbare PicO-Bibliothek/);
    await check(p);
  },target);
  await run('mergeRestart',async p=>{
    await p.waitForSelector('#picture:visible');await check(p);
    await p.click('[data-mode=looks]');await p.click('#favoriteLooks');
    await p.waitForSelector('#looks [data-look="9"] img');
    await p.click('[data-act=presets]');await p.click('[data-preset="0"]');
    assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.amount]),[9,75]);
  },target);
});

test('Manual library import / installed library through package picker',{skip:!process.env.PICO_LIBRARY_CHECK},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'PicO-check-'));
  try{
    const file=path.join(root,'Mitgebracht.picolib');
    fs.copyFileSync(process.env.PICO_LIBRARY_CHECK,file);
    await run('manualLibrary',async p=>{
      p.setDefaultTimeout(90000);
      await importFiles(p,file);
      assert.match(await p.innerText('#packReport'),/142 neu/);
      assert.doesNotMatch(await p.innerText('#packReport'),/Vorlagen aus anderen Programmen/);
      assert.deepEqual(await p.evaluate(()=>[session.custom.length,templates.length,textures.length,session.presets.length]),[64,50,35,1]);
      assert.equal(await p.evaluate(()=>templates.filter(t=>t.edit.look&&!session.custom.some(l=>l.id===t.edit.look)).length),0);
      await shots(p,'Bibliothek-Import');
      await p.click('dialog [data-act=close]');
      await importFiles(p,file);
      assert.match(await p.innerText('#packReport'),/0 neu · 142 bereits vorhanden/);
    },root);
    assert.deepEqual(fs.readFileSync(file),fs.readFileSync(process.env.PICO_LIBRARY_CHECK));
  }finally{
    await delay(800);
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('PicO-check-'));
    await fs.promises.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:300});
  }
});

test('Personal library / isolated restore and automatic backup',{skip:!process.env.PICO_LIBRARY_CHECK},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'PicO-check-'));
  try{
    const file=path.join(root,'FotoSoftware','PicO-Bibliothek','Bibliothek.picolib');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.copyFileSync(process.env.PICO_LIBRARY_CHECK,file);
    fs.mkdirSync(path.join(root,'Fotos'));
    fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos/1.jpg'));
    await run('restoreLibrary',async p=>{
      assert.deepEqual(await p.evaluate(()=>[personalLibrary.restored,libraryWarning,session.projects.length,session.custom.length,templates.length,textures.length,session.presets.length]),[true,'',0,64,50,35,1]);
      await p.setViewportSize({width:1640,height:1000});
      await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
      await p.waitForSelector('#picture:visible');await p.click('[data-mode=looks]');
      await p.waitForSelector('#lookShelf img');
      assert.deepEqual(await p.evaluate(()=>lookShelf.catalog[0].groups.map(g=>g.items.length)),[7,9,9,11,12,9,6,5,3]);
      assert.equal(await p.evaluate(()=>templates.filter(t=>t.edit.look&&!session.custom.some(l=>l.id===t.edit.look)).length),0);
      await p.click('[data-collection="Artistic"]');
      await p.waitForSelector('#looks [data-look="28"] img');
      assert.equal(await p.innerText('#looks [data-look="28"] small'),'Starry Night');
      await p.click('[data-look="28"]');
      await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
      await p.click('[data-favorite="28"]');
      await p.evaluate(()=>waitSave);
      assert.equal(await p.evaluate(()=>libraryWarning),'');
      await p.click('#originalLook');assert.equal(await p.evaluate(()=>p.e.look),0);
      assert.equal(await p.inputValue('#packs'),'Artistic');
      await p.click('header [data-act=settings]');await p.click('[data-page=packs]');
      await p.waitForSelector('#backupLibrary');await shots(p,'Bibliothek-Privat');
    },root);
    await run('reopenLibrary',async p=>{
      assert.deepEqual(await p.evaluate(()=>[personalLibrary.restored,libraryWarning,session.favorites.includes(28),textures.length]),[false,'',true,35]);
    },root);
  }finally{
    // Let WebView2 release the isolated profile before cleaning up its files.
    await delay(800);
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('PicO-check-'));
    await fs.promises.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:300});
  }
});
test('Collection covers / installed packs and Love Celebration',{skip:!process.env.PICO_LUT_CHECK},async()=>{
  const root=fs.mkdtempSync(path.resolve('output/covers-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/1.jpg',path.join(root,'Fotos/1.jpg'));
  const packs=fs.readdirSync(process.env.PICO_LUT_CHECK).filter(name=>/^(luminarailooks_|luts_streetvibe|preset_cinematiccolorlooks|Love Celebration\.ltc$)/i.test(name));
  await run('covers',async p=>{
    p.setDefaultTimeout(120000);
    await p.setViewportSize({width:1640,height:940});
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await importFiles(p,packs.map(name=>path.join(process.env.PICO_LUT_CHECK,name)));
    await p.click('dialog [data-act=close]');await p.click('[data-mode=looks]');
    await p.waitForSelector('#lookShelf img');
    assert.equal(await p.locator('#lookShelf .customCover').count(),0);
    assert.equal(await p.locator('#lookShelf [data-collection="Portrait & Pastel"] .shelfCount').innerText(),'9');
    assert.equal(await p.locator('#lookShelf [data-recipe]').count(),8);
    assert.equal(await p.locator('#lookShelf [data-collection]').count(),17);
    assert.equal(await p.locator('#lookShelf [data-recipe]').filter({hasText:'Love Celebration'}).locator('.shelfCount').innerText(),'10');
    assert.equal(await p.evaluate(()=>getComputedStyle($('#shelfCards')).scrollbarWidth),'none');
    await p.evaluate(()=>{setPref('background','blur');applyBackground()});
    await checkDeckMotion(p);
    await shots(p,'Sammlungen-Deck');
    await p.locator('#shelfCards [data-collection="Analog Film"]').hover();
    await shots(p,'Sammlungen-Hover');
    const list=p.locator('#shelfCards'),height=await list.evaluate(el=>el.scrollHeight);
    assert(await list.evaluate(el=>{
      const bottom=node=>node.getBoundingClientRect().bottom;
      if(el.scrollHeight<=el.clientHeight||Math.abs(bottom(el)-bottom(el.parentElement))>1)return false;
      el.scrollTop=el.scrollHeight;
      const gap=bottom(el)-bottom(el.lastElementChild);
      el.scrollTop=0;
      return gap>=7&&gap<=9;
    }));
    await list.hover();
    const offset=await list.evaluate(el=>el.querySelector('h3').getBoundingClientRect().top-el.getBoundingClientRect().top-135);
    await p.mouse.wheel(0,offset);
    await p.waitForFunction(()=>$('#shelfCards').scrollTop>0,null,{timeout:4000});
    await shots(p,'Sammlungen-Glas');
    assert.equal(await list.evaluate(el=>el.scrollHeight),height);
    assert.equal(await p.inputValue('#packs'),'PicO Originals');
    await p.mouse.wheel(0,-height);
    await p.waitForFunction(()=>$('#shelfCards').scrollTop===0,null,{timeout:4000});
    await p.click('#lookShelf [data-collection="Portrait & Pastel"]');
    await p.waitForSelector('#looks img');
    assert.equal(await p.inputValue('#packs'),'Portrait & Pastel');
    assert.equal(await p.locator('#looks [data-look]').count(),9);
    await shots(p,'Sammlungen-Love');
    await p.evaluate(()=>adjust({ev:-12,contrast:12,heat:24,vibrance:16,grain:20}));
    await p.click('#presetMenu');await p.click('[data-act=remember]');await p.fill('#presetName','Abendlicht');await p.press('#presetName','Enter');
    await p.click('[data-act=reset]');
    await p.click('#presetMenu');await p.click('[data-preset="0"]');
    await p.fill('#presetStrength','75');
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e)&&$('#toast').hidden);
    await shots(p,'PicO-Presets');
    await p.click('#presetMenu');await p.click('[data-act=clearPreset]');
    await p.click('#lookShelf [data-collection="Portrait & Pastel"]');
    await p.setViewportSize({width:1120,height:900});
    await p.waitForFunction(()=>$('#lookShelf').clientWidth<236);
    await shots(p,'Sammlungen-Kompakt');
  },root);
});
test('Twilight / mixed Neo kit, grading, export and restore',{skip:!process.env.PICO_TWILIGHT_KIT},async()=>{
  const root=fs.mkdtempSync(path.resolve('output/twilight-'));
  fs.mkdirSync(path.join(root,'Export'));fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/3.jpg',path.join(root,'Fotos','Landscape.jpg'));
  const values=p=>p.evaluate(()=>[p.e.grain,p.e.grain_size,p.e.grain_roughness,p.e.split_shue,p.e.cb_sb,p.e.zones_shadows]);
  await run('kit',async p=>{
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    p.setDefaultTimeout(45000);
    const before=await p.evaluate(()=>session.custom.length);
    await importFiles(p,process.env.PICO_TWILIGHT_KIT);
    assert.match(await p.innerText('#packReport'),/20 neu/);
    assert.deepEqual(await p.evaluate(()=>[session.custom.length,templates.length,textures.length,changed(p.e)]),[before+5,5,10,false]);
    assert(await p.evaluate(()=>templates.every(({edit:e})=>e.grain===26&&e.grain_size===41&&e.grain_roughness===16&&!e.look)));
    await p.click('[data-act=toTemplates]');
    assert.equal(await p.locator('#right .templateNote').count(),0);
    const index=await p.evaluate(()=>templates.findIndex(t=>t.name==='Honigfarbene Schatten'));
    assert(index>=0);
    await p.click('[data-template="'+index+'"]');
    assert.deepEqual(await values(p),[26,41,16,208,0,25]);
    assert.deepEqual(await p.evaluate(()=>[p.e.split_amount,p.e.split_ssat,p.e.split_hhue,p.e.split_hsat,p.e.split_balance,
      p.e.pivot_shadows,p.e.shadow_shade,p.e.darks,p.e.lights,p.e.contrast]),[50,92,48,5,88,53,14,6,-21,31]);
    await p.click('[data-mode=edit]');await p.click('[data-tab=tones]');await p.click('[data-group=split]');
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    await shots(p,'Twilight-Split');
    await p.click('[data-group=balance]');
    assert.equal(await p.locator('[data-k^=cb_]').count(),9);
    await p.fill('#control-cb_sb','40');
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    await shots(p,'Twilight-Balance');
    await p.click('[data-group=dusk]');
    assert.deepEqual(await p.evaluate(()=>[p.e.dusk_amount,p.e.dusk_temp,p.e.dusk_tint,p.e.dusk_water]),[73,49,-28,48]);
    await p.fill('#control-dusk_horizon','55');
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    await shots(p,'Twilight-Daemmerung');
    await p.click('[data-tab=basic]');await p.click('[data-group=zones]');
    await p.fill('#control-zones_shadows','35');
    await p.click('[data-group=fx]');await p.fill('#control-grain_size','65');
    await p.fill('#control-grain_roughness','50');
    assert.deepEqual(await values(p),[26,65,50,208,40,35]);
    await p.click('#picture',{button:'right'});await p.click('#fly [data-act=export]');await p.click('#fly [data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');
    assert.equal(fs.readdirSync(path.join(root,'Export')).length,1);
  },root);
  await run('restore',async p=>{
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await values(p),[26,65,50,208,40,35]);
    assert.equal(await p.evaluate(()=>p.e.dusk_horizon),55);
    await p.click('[data-tab=tones]');await p.click('[data-group=balance]');await p.click('[data-reset-group=balance]');
    assert.deepEqual(await values(p),[26,65,50,208,0,35]);
    await p.keyboard.press('Control+z');
    assert.deepEqual(await values(p),[26,65,50,208,40,35]);
  },root);
});
test('Slider help / contextual hints, keyboard, dismissal and unchanged edits',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/slider-help-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/3.jpg',path.join(root,'Fotos','Foto.jpg'));
  await run('sliderHelp',async page=>{
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    const ev=page.locator('#label-ev'),contrast=page.locator('#label-contrast');
    const hint=page.getByRole('tooltip'),range=page.getByRole('slider',{name:'Belichtung',exact:true});
    await page.waitForSelector('#picture:visible');
    await range.waitFor();
    await page.locator('#right .controls').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    assert.deepEqual(await page.evaluate(()=>[...presetRows().map(row=>row[0]),...lutKeys,...maskPrefixes.flatMap(k=>
      [k,k+'_ev',k+'_sat',k+'_contrast',k+'_strength'])].filter(k=>!sliderHint(k))),[]);
    const positions=()=>page.locator('#right .slider, #right input[type=range], #right .heading').evaluateAll(
      nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
    const before=await positions();
    await ev.click();
    assert.match(await hint.innerText(),/heller oder dunkler/);
    assert.equal(await ev.getAttribute('aria-expanded'),'true');
    const box=await range.boundingBox(),popup=await hint.boundingBox();
    assert(popup.y>box.y+box.height);
    assert.deepEqual(await positions(),before);
    await ev.click();
    assert(await hint.isHidden());
    assert.deepEqual(await positions(),before);
    await contrast.press('Space');
    assert.match(await hint.innerText(),/Hell und Dunkel/);
    await page.keyboard.press('Escape');
    assert(await hint.isHidden());
    assert(await contrast.evaluate(el=>document.activeElement===el));
    assert.equal(await contrast.getAttribute('aria-expanded'),'false');
    await ev.press('Enter');
    assert(await hint.isVisible());
    await page.click('#hist');
    assert(await hint.isHidden());
    assert.equal(await range.inputValue(),'0');
    assert.equal(await page.inputValue('#control-contrast'),'0');
    assert.equal(await page.evaluate(()=>historyOf(p).past.length),0);
    await page.click('[data-group=zones]');
    await page.click('#label-zones_mids');
    assert.match(await hint.innerText(),/Mitteltöne/);
    await page.locator('#right').evaluate(el=>el.scrollTop=el.scrollTop?0:el.scrollHeight);
    await hint.waitFor({state:'hidden'});
  },root);
});
test('Color controls and change indicator belong to the tones tab, not basics',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/color-tab-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/3.jpg',path.join(root,'Fotos','Foto.jpg'));
  await run('colorTab',async page=>{
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.click('[data-tab=basic]');
    assert.equal(await page.locator('[data-group=color]').count(),0);
    await page.click('[data-tab=tones]');await page.click('[data-group=color]');
    assert.deepEqual(await page.locator('#right .controls input[data-k]').evaluateAll(inputs=>inputs.map(i=>i.dataset.k)),
      ['heat','tint','vibrance','sat']);
    await page.fill('#control-heat','25');
    await page.click('[data-tab=basic]');
    assert.deepEqual(await page.locator('.toolTabs .hasChanges').evaluateAll(tabs=>tabs.map(t=>t.dataset.tab)),['tones']);
    await page.click('[data-tab=tones]');await page.click('[data-group=color]');
    assert.equal(await page.inputValue('#control-heat'),'25');
  },root);
});
test('Slider reset / stable panel, single value, group and reduced motion',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/slider-reset-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('entwurf/fotos/3.jpg',path.join(root,'Fotos','Foto.jpg'));
  await run('sliderReset',async page=>{
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');
    await page.click('[data-tab=tones]');await page.click('[data-group=split]');
    await page.fill('#control-split_hhue','164');
    await page.fill('#control-split_amount','18');
    await page.fill('#control-split_balance','-32');
    await page.locator('[data-reset-key=split_hhue]').scrollIntoViewIfNeeded();
    await page.evaluate(async()=>{
      const box=$('#right .controls');
      await Promise.all(box.getAnimations().map(a=>a.finished));
      window.resetNodes=[box,$('#hist'),$('#control-split_hhue'),$('#control-split_amount')];
      window.resetScroll=$('#right').scrollTop;
      window.resetAnimations=()=>box.getAnimations({subtree:true}).filter(a=>a.id==='sliderReset');
      document.addEventListener('click',event=>{
        if(!event.target.closest('[data-reset-key],[data-reset-group]'))return;
        for(const a of resetAnimations()){a.pause();a.currentTime=55}
      });
    });
    await page.click('[data-reset-key=split_hhue]');
    const stable=()=>page.evaluate(()=>resetNodes.every(n=>n.isConnected)&&$('#right').scrollTop===resetScroll&&
      !$('#right .controls').getAnimations().length);
    assert(await stable());
    assert.deepEqual(await page.evaluate(()=>[p.e.split_hhue,$('#control-split_hhue').value,$('#vsplit_hhue').textContent,p.e.split_amount]),[0,'0','0°',18]);
    assert.deepEqual(await page.evaluate(()=>resetAnimations().map(a=>a.effect.target.dataset.k)),['split_hhue']);
    const hue=page.locator('#control-split_hhue');
    assert(await hue.evaluate(el=>parseFloat(getComputedStyle(el).getPropertyValue('--reset-offset'))>0));
    await hue.screenshot({path:'output/Reset-in-Bewegung.png'});
    await hue.press('ArrowRight');
    assert.equal(await page.evaluate(()=>resetAnimations().length),0);
    assert.equal(await hue.inputValue(),'1');
    await page.click('[data-reset-group=split]');
    assert(await stable());
    assert.deepEqual(await page.evaluate(()=>resetAnimations().map(a=>a.effect.target.dataset.k).sort()),['split_amount','split_balance','split_hhue']);
    assert.deepEqual(await page.evaluate(()=>[p.e.split_amount,p.e.split_balance,p.e.split_hhue]),[50,0,0]);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await page.evaluate(()=>[p.e.split_amount,p.e.split_balance,p.e.split_hhue]),[18,-32,1]);
    await page.emulateMedia({reducedMotion:'reduce'});
    await hue.fill('164');
    await hue.dblclick();
    assert.equal(await hue.inputValue(),'0');
    assert.equal(await hue.evaluate(el=>el.getAnimations().length),0);
    assert.equal(await page.evaluate(()=>p.e.split_amount),18);
    await page.click('[data-group=mixer]');
    await page.fill('#control-h1','20');
    await page.fill('#control-s1','-60');
    const swatches=await page.locator('.bands').elementHandle();
    await page.click('[data-act=bandreset]');
    assert(await swatches.evaluate(el=>el.isConnected));
    assert.deepEqual(await page.evaluate(()=>[p.e.h1,p.e.s1,$('#vh1').textContent,$('[data-act=bandreset]').disabled]),[0,0,'0°',true]);
    await page.click('[data-tab=crop]');
    await page.click('[data-ratio="2"]');
    await page.fill('#control-zoom','135');
    const zoom=await page.locator('#control-zoom').elementHandle();
    await page.click('[data-reset-group=crop]');
    assert(await zoom.evaluate(el=>el.isConnected&&el.value==='100'));
    assert.equal(await page.getAttribute('[data-ratio="0"]','aria-pressed'),'true');
  },root);
});

test('Export toast / open the saved copy by mouse and keyboard',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/open-export-'));
  const dest=path.join(root,'Export'),photos=path.join(root,'Fotos'),opened=path.join(root,'Opened.txt');
  fs.mkdirSync(dest);fs.mkdirSync(photos);
  const name='Küste & Meer · 1.jpg',copy='Küste & Meer · 1 (1).jpg';
  fs.copyFileSync('entwurf/fotos/3.jpg',path.join(photos,name));
  fs.copyFileSync('entwurf/fotos/4.jpg',path.join(dest,name));
  await run('openExport',async page=>{
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');
    await page.click('#picture',{button:'right'});await page.click('#fly [data-act=export]');await page.click('#fly [data-act=transfer]');
    await page.click('#deliveryToast.success summary');
    const row=page.getByRole('button',{name:copy+' öffnen',exact:true});
    assert.equal(await row.locator('b').textContent(),name);
    await row.locator('span').click();
    const check=async()=>{
      for(let i=0;i<80&&!fs.existsSync(opened);i++)await delay(50);
      assert.equal(fs.readFileSync(opened,'utf8'),path.join(dest,copy));
    };
    await check();
    await shots(page,'Export-Datei');
    fs.unlinkSync(opened);
    await row.press('Enter');await check();
    fs.renameSync(path.join(dest,copy),path.join(dest,'verschoben.jpg'));
    await row.click();
    await page.locator('#toast').filter({hasText:'nicht mehr verfügbar'}).waitFor();
    await page.evaluate(()=>showDeliveryToast(true,'Test',[{f:{name:'A'},result:'Fehler',failed:true}],0));
    assert.equal(await page.locator('#deliveryToast [data-open-export]').count(),0);
    await page.evaluate(()=>showDeliveryToast(false,'Test',[{f:{name:'B'},result:'hochgeladen',failed:false}],0));
    assert.equal(await page.locator('#deliveryToast [data-open-export]').count(),0);
  },root);
});

test('LocalSR / optional local upscale, PNG to JPEG, cropped TIFF and original',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/localsr-'));
  const dest=path.join(root,'Export'),photos=path.join(root,'Fotos');
  fs.mkdirSync(dest);fs.mkdirSync(photos);
  const source=fs.readFileSync('tests/astronaut.png');
  fs.writeFileSync(path.join(photos,'Foto.png'),source);
  await run('localsr',async page=>{
    await page.click('header [data-act=settings]');
    await page.click('[data-page=export]');
    assert.equal(await page.inputValue('#upscaleHardware'),'auto');
    await page.click('#hardwareTest');
    await page.waitForFunction(()=>!document.querySelector('#hardwareTest').disabled,null,{timeout:120000});
    const report=await page.innerText('#hardwareReport');
    console.log(report);
    const groups=report.split('\n\n');
    assert.equal(groups.length,3);
    for(const [index,name] of ['Vergrößerung','Fehlfokus','Bewegung'].entries()){
      assert(groups[index].startsWith(name));
      assert.match(groups[index],/CPU · \d+(,\d+)? ms/);
      assert.match(groups[index],/NPU · /);
    }
    const fastest=groups[0].match(/Aktiv · (\w+)/)[1];
    await page.selectOption('#upscaleHardware','npu');
    const npuAvailable=/NPU · \d+(,\d+)? ms/.test(groups[0]);
    const selected=(await page.innerText('#hardwareReport')).split('\n\n');
    for(const [i,group] of groups.entries()){
      const expected=/NPU · \d+(,\d+)? ms/.test(group)?'NPU':group.match(/Aktiv · (\w+)/)[1];
      assert(selected[i].includes('Aktiv · '+expected));
    }
    await page.locator('#hardwareReport').scrollIntoViewIfNeeded();
    await shots(page,'LocalSR-Hardware');
    await page.click('dialog [data-act=close]');
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');
    const open=async()=>{
      await page.click('#picture',{button:'right'});
      await page.click('#fly [data-act=export]');
      assert.equal(await page.inputValue('#exportScale'),'1');
    };
    const save=async(expected,filename)=>{
      await page.click('#fly [data-act=transfer]');
      await page.waitForFunction(()=>!busy&&document.querySelector('#deliveryToast'),null,{timeout:60000});
      assert(await page.isVisible('#deliveryToast.success'),await page.textContent('#deliveryToast'));
      if(expected)assert((await page.textContent('#deliveryToast .results')).includes(expected));
      if(filename){
        await page.click('#deliveryToast summary');
        await page.locator('#deliveryToast [data-open-export]').click();
        const opened=path.join(root,'Opened.txt');
        for(let i=0;i<80&&!fs.existsSync(opened);i++)await delay(50);
        assert.equal(fs.readFileSync(opened,'utf8'),path.join(dest,filename));
      }
      await closeNotice(page);
    };
    await open();
    await page.selectOption('#exportScale','2');
    assert.match(await page.textContent('.deliveryInfo'),/1024 × 1024/);
    await shots(page,'LocalSR');
    await page.click('#fly [data-act=transfer]');
    await page.waitForFunction(()=>document.querySelector('#fly progress')?.value>0);
    await page.click('#fly [data-act=stopUpscale]');
    await page.waitForSelector('#deliveryToast.attention');
    assert.match(await page.textContent('.deliveryHeadline'),/Angehalten/);
    assert.deepEqual(fs.readdirSync(dest),[]);
    await closeNotice(page);
    await open();
    await page.selectOption('#exportScale','2');
    await save(npuAvailable?'NPU':'NPU → '+fastest,'Foto-PicO.jpg');
    const jpeg=fs.readFileSync(path.join(dest,'Foto-PicO.jpg'));
    const sof=jpeg.indexOf(Buffer.from([0xff,0xc0]));
    assert(sof>0);
    assert.deepEqual([jpeg.readUInt16BE(sof+7),jpeg.readUInt16BE(sof+5)],[1024,1024]);
    await open();await save();
    assert.deepEqual(fs.readFileSync(path.join(dest,'Foto.png')),source);
    await page.click('header [data-act=settings]');
    await page.click('[data-page=export]');
    assert.equal(await page.inputValue('#upscaleHardware'),'npu');
    await page.selectOption('#upscaleHardware','cpu');
    await page.click('dialog [data-act=close]');
    await page.evaluate(()=>adjust({ratio:2,zoom:200}));
    await open();
    await page.selectOption('#exportScale','4');
    await page.check('#exportTiff');
    assert.match(await page.textContent('.deliveryInfo'),/820 × 1024/);
    await save('CPU');
    const tif=fs.readFileSync(path.join(dest,'Foto-PicO.tif'));
    const ifd=tif.readUInt32LE(4),tags=new Map();
    for(let i=0;i<tif.readUInt16LE(ifd);i++){
      const entry=ifd+2+12*i;
      tags.set(tif.readUInt16LE(entry),tif.readUInt32LE(entry+8));
    }
    assert.deepEqual([tags.get(256),tags.get(257)],[820,1024]);
    await page.click('header [data-act=settings]');
    await page.click('[data-page=export]');
    await page.selectOption('#upscaleHardware','auto');
    await page.click('dialog [data-act=close]');
    await open();
    await page.selectOption('#exportScale','4');
    await page.check('#exportTiff');
    await save(' · '+fastest);
    const automatic=fs.readFileSync(path.join(dest,'Foto-PicO (1).tif'));
    assert.equal(automatic.length,tif.length);
    let squared=0;
    for(let i=0;i<tif.length;i++)squared+=(automatic[i]-tif[i])**2;
    assert(squared/tif.length<(fastest==='NPU'?45:3),'Unexpected deviation from CPU export');
    assert.deepEqual(fs.readFileSync(path.join(photos,'Foto.png')),source);
  },root);
});

test('Working upscale / compare, discard, replace, reopen and restore the original',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/working-upscale-'));
  const dir=path.join(root,'Fotos'),dest=path.join(root,'Export');
  fs.mkdirSync(dir);fs.mkdirSync(dest);
  const source=fs.readFileSync('tests/astronaut.png');
  fs.writeFileSync(path.join(dir,'A.png'),source);
  fs.writeFileSync(path.join(dir,'B.png'),source);
  const menu=async(page,selector)=>{
    await page.click(selector,{button:'right'});
    await page.click('#fly [data-act=upscaleMenu]');
  };
  const compare=async page=>{
    await page.click('[data-act=startUpscale]');
    await page.waitForSelector('#acceptUpscale:enabled',{timeout:90000});
    assert.equal(await page.isVisible('dialog'),false);
    assert.equal(await page.isVisible('#editActions'),false);
    assert(await page.evaluate(()=>$('#stage .wipe').clientHeight>$('#stage').clientHeight*.94&&
      $('#strip').inert&&$('#strip .active')&&$('#film').clientHeight&&$('header nav').clientHeight&&
      getComputedStyle($('#right')).opacity==='0'&&$('#aiGlow').hidden));
  };
  const state=page=>page.evaluate(()=>project.photos.map(f=>[f.w,f.h,f.upscale||1,f.e.zoom,f.e.ev,f.flag]));
  const original=[[512,512,1,100,0,0],[512,512,1,200,70,1]];
  const enlarged=[original[0],[1024,1024,2,200,70,1]];
  await run('workingUpscale',async page=>{
    await page.click('#welcome [data-act=open]');
    await page.click('#grid [data-go="1"]');
    await page.waitForSelector('#picture:visible');
    await page.evaluate(()=>{adjust({zoom:200,ev:70,ratio:2});flag(p,1)});
    await menu(page,'#picture');
    await page.selectOption('#workingScale','4');
    assert.match(await page.innerText('#workingSize'),/2048 × 2048 px/);
    await page.click('[data-act=startUpscale]');
    assert.equal(await page.isVisible('dialog'),false);
    await page.waitForSelector('#stage .wipe #aiGlow:visible');
    assert.equal(await page.isVisible('#toast'),false);
    await page.screenshot({path:'output/KI-Welle.jpg',quality:92});
    await page.click('#discardUpscale');
    await page.waitForSelector('#upscaleView',{state:'hidden',timeout:30000});
    assert.deepEqual(await state(page),original);
    await page.click('[data-mode=looks]');
    await menu(page,'#picture');
    await compare(page);
    assert.deepEqual(await page.evaluate(()=>[$('#beforePhoto').naturalWidth,$('#afterPhoto').naturalWidth]),[205,410]);
    await page.click('.chooseView [data-split="0"]');
    assert.equal(await page.inputValue('#split'),'0');
    await page.click('.chooseView [data-split="50"]');
    await page.hover('.wipe');
    await page.mouse.wheel(0,-120);
    await page.waitForFunction(()=>$('#reviewZoom').textContent.includes('Einpassen'));
    assert(await page.evaluate(()=>magnify===1&&$('#beforePhoto').style.transform===$('#afterPhoto').style.transform));
    await page.mouse.wheel(0,200);
    await page.waitForFunction(()=>!$('#reviewZoom').textContent.includes('Einpassen'));
    await page.click('#reviewZoom');
    const pane=await page.locator('.wipe').boundingBox();
    const transform=()=>page.evaluate(()=>$('#afterPhoto').style.transform);
    const centered=await transform();
    await page.mouse.move(pane.x+pane.width/2,pane.y+pane.height/2);
    await page.mouse.down({button:'middle'});
    await page.mouse.move(pane.x+pane.width/2+55,pane.y+pane.height/2+60);
    await page.mouse.up({button:'middle'});
    assert.notEqual(await transform(),centered);
    assert.equal(await transform(),await page.evaluate(()=>$('#beforePhoto').style.transform));
    await shots(page,'KI-Vergleich');
    await page.click('#discardUpscale');
    await page.waitForSelector('#upscaleView',{state:'hidden'});
    assert.equal(await page.evaluate(()=>mode()),'looks');
    assert.deepEqual(await state(page),original);
    await page.click('#strip [data-go="0"]');
    await menu(page,'#strip [data-go="1"]');
    await compare(page);
    assert.equal(await page.getAttribute('#strip .active','data-go'),'1');
    await shots(page,'KI-Aufloesung');
    await page.setViewportSize({width:948,height:620});
    await shots(page,'KI-Aufloesung-klein');
    assert(await page.evaluate(()=>$('#strip').getBoundingClientRect().right<$('#discardUpscale').getBoundingClientRect().left&&
      $('header nav').getBoundingClientRect().right<$('.chooseView').getBoundingClientRect().left));
    await page.setViewportSize({width:1340,height:820});
    await page.click('#acceptUpscale');
    await page.waitForSelector('#upscaleView',{state:'hidden'});
    assert.equal(await page.evaluate(()=>mode()),'looks');
    assert.equal(await page.evaluate(()=>p.name),'A.png');
    assert.equal(await page.getAttribute('#strip .active','data-go'),'0');
    assert.deepEqual(await state(page),enlarged);
    assert.deepEqual(fs.readdirSync(dest),[]);
  },root);
  await run('workingReopen',async page=>{
    assert.deepEqual(await state(page),enlarged);
    await page.click('#strip [data-go="1"]');
    await page.waitForFunction(()=>$('#photo').width===410&&$('#photo').height===512);
    await page.click('#picture',{button:'right'});
    await page.click('#fly [data-act=export]');
    await page.click('#fly [data-act=transfer]');
    await page.waitForSelector('#deliveryToast.success');
    const jpg=fs.readFileSync(path.join(dest,'B-PicO.jpg'));
    const sof=jpg.indexOf(Buffer.from([0xff,0xc0]));
    assert.deepEqual([jpg.readUInt16BE(sof+7),jpg.readUInt16BE(sof+5)],[410,512]);
    await closeNotice(page);
    await page.keyboard.press('Escape');
    await menu(page,'#grid [data-go="0"]');
    await compare(page);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#upscaleView',{state:'hidden'});
    await page.waitForSelector('#grid [data-go="1"]');
    assert.deepEqual(await state(page),enlarged);
    await menu(page,'#grid [data-go="1"]');
    await page.click('[data-act=resetUpscale]');
    await page.click('#restoreOriginal');
    await page.waitForFunction(()=>!busy);
    assert.deepEqual(await state(page),original);
    await page.click('#grid [data-go="1"]');
    await page.waitForSelector('#picture:visible');
    await page.evaluate(()=>{magnify=1.5;fit()});
    await menu(page,'#picture');
    await page.selectOption('#workingScale','4');
    await compare(page);
    await page.click('#acceptUpscale');
    await page.waitForFunction(()=>!busy&&frame?.width===819&&frame.height===1024);
    assert.deepEqual(await page.evaluate(()=>[mode(),magnify,p.upscale,p.e.ev,p.e.zoom]),['edit',1.5,4,70,200]);
    assert.deepEqual(await page.evaluate(()=>[p.w,p.h]),[2048,2048]);
    assert.deepEqual(fs.readFileSync(path.join(dir,'B.png')),source);
  },root);
});

test('Overlay stack / global import, independent edits, order, export and restore',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/overlays-'));
  const dest=path.join(root,'Export');
  fs.mkdirSync(dest);fs.mkdirSync(path.join(root,'Fotos'));
  fs.copyFileSync('tests/astronaut.png',path.join(root,'Fotos','astronaut.png'));
  const stack=p=>p.evaluate(()=>overlayStack(p.e).map(e=>[e.overlay,e.overlay_opacity,e.overlay_hidden]));
  await run('layers',async p=>{
    const images=await p.evaluate(()=>['red','blue'].map(color=>{
      const c=surface(80,80),ctx=c.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,80,80);
      return c.toDataURL().split(',')[1];
    }));
    await importFiles(p,images.map((img,i)=>({name:i?'Blau.png':'Rot.png',mimeType:'image/png',buffer:Buffer.from(img,'base64')})));
    assert.match(await p.innerText('#packReport'),/2 neu/);
    assert.equal(await p.locator('[data-act=toOverlays]').count(),0);
    await shots(p,'Paketimport');
    await p.click('dialog [data-act=close]');
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await p.click('[data-tab=creative]');await p.click('[data-group=overlays]');
    const action=name=>p.click('[data-layer-action='+name+']');
    const row=(name,index)=>p.click('[data-layer-action='+name+'][data-index="'+index+'"]');
    const setOpacity=value=>p.locator('[data-k=overlay_opacity]').fill(String(value));
    await p.click('[data-texture="1"]');await setOpacity(100);
    await action('add');await p.click('[data-texture="2"]');await setOpacity(50);
    assert.deepEqual(await stack(p),[[1,100,false],[2,50,false]]);
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    const sample=()=>p.evaluate(()=>Array.from($('#photo').getContext('2d').getImageData(80,80,1,1).data));
    const mixed=await sample();
    assert(Math.abs(mixed[0]-128)<4&&Math.abs(mixed[2]-128)<4);
    await shots(p,'Overlayebenen');
    await action('down');
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    assert((await sample())[0]>250);
    await row('toggle',1);
    assert.deepEqual(await stack(p),[[2,50,false],[1,100,true]]);
    await action('up');await row('select',0);await row('toggle',0);
    await setOpacity(70);await row('remove',1);
    assert.deepEqual(await stack(p),[[1,70,false]]);
    await p.keyboard.press('Control+z');await p.keyboard.press('Control+z');
    assert.deepEqual(await stack(p),[[1,100,false],[2,50,false]]);
    await p.click('#picture',{button:'right'});await p.click('#fly [data-act=export]');await p.click('#fly [data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');
    const jpeg=fs.readFileSync(path.join(dest,fs.readdirSync(dest)[0]),'base64');
    const exported=await p.evaluate(async bytes=>{
      const img=new Image();img.src='data:image/jpeg;base64,'+bytes;await img.decode();
      const g=surface(100,100).getContext('2d');g.drawImage(img,0,0);
      return Array.from(g.getImageData(80,80,1,1).data);
    },jpeg);
    assert.deepEqual(exported,mixed);
  },root);
  await run('restore',async p=>{
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await stack(p),[[1,100,false],[2,50,false]]);
    await p.click('[data-mode=looks]');
    await p.click('#presetMenu');await p.click('[data-act=remember]');await p.fill('#presetName','Zwei Ebenen');await p.press('#presetName','Enter');
    await p.click('[data-mode=edit]');
    await p.click('[data-reset-group=overlays]');
    assert.deepEqual(await stack(p),[]);
    assert.equal(await p.evaluate(()=>changed(p.e)),false);
    await p.click('[data-mode=looks]');await p.click('#presetMenu');await p.click('[data-preset="0"]');
    assert.deepEqual(await stack(p),[[1,100,false],[2,50,false]]);
    await p.fill('#presetStrength','50');
    assert.deepEqual(await stack(p),[[1,50,false],[2,25,false]]);
    await p.fill('#presetStrength','100');
    await p.click('[data-mode=edit]');
    await importFiles(p,Array.from({length:8},(_,i)=>'entwurf/fotos/'+i+'.jpg'));
    await p.click('[data-act=toOverlays]');
    assert.equal(await p.locator('#textures button').count(),10);
    await p.locator('[data-k=overlay_opacity]').fill('8');
    await p.click('[data-layer-action=select][data-index="1"]');
    await p.locator('[data-k=overlay_opacity]').fill('6');
    await p.click('[data-layer-action=add]');await p.click('[data-texture="4"]');
    await p.selectOption('#blendMode','2');await p.locator('[data-k=overlay_opacity]').fill('25');
    assert.deepEqual(await stack(p),[[1,8,false],[2,6,false],[4,25,false]]);
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    await shots(p,'Overlay-Stapel');
    await p.setViewportSize({width:948,height:620});
    assert(await p.evaluate(()=>$$('#overlayStack,.overlayRow,#right').every(el=>el.scrollWidth<=el.clientWidth+1)));
    await p.click('[data-layer-action=select][data-index="0"]');
    await p.click('[data-placement=flip]');
    assert.deepEqual(await p.evaluate(()=>overlayStack(p.e).map(x=>x.overlay_flip)),[true,false,false]);
    await p.click('[data-mode=looks]');await p.click('#presetMenu');await p.click('[data-preset="0"]');
    assert.deepEqual(await stack(p),[[1,100,false],[2,50,false]]);
    await importFiles(p,{name:'Schatten.xmp',mimeType:'application/xml',buffer:Buffer.from('<rdf:Description crs:PresetType="Normal" crs:Shadows2012="35" crs:GrainAmount="18"/>')});
    await p.click('[data-act=toTemplates]');
    await p.click('[data-template="0"]');
    assert.deepEqual(await p.evaluate(()=>[p.e.darks,p.e.grain]),[35,18]);
    await p.click('[data-mode=edit]');
    await importFiles(p,{name:'Test.cube',mimeType:'text/plain',buffer:Buffer.from('LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1')});
    await p.click('[data-act=toLuts]');
    await p.waitForSelector('[data-look="8"]');
    assert.equal(await p.evaluate(()=>p.e.look),0);
    assert.deepEqual(await stack(p),[[1,100,false],[2,50,false]]);
  },root);
});
test('RAW / Fuji X-M5 pair, develop, JPEG and TIFF export, restart',{skip:!process.env.PICO_RAW_CHECK},async()=>{
  const root=fs.mkdtempSync(path.resolve('output/raw-ui-')),card=path.join(root,'Camera','DCIM','100_FUJI'),dest=path.join(root,'Export');
  fs.mkdirSync(card,{recursive:true});fs.mkdirSync(dest);
  const raf=fs.readFileSync(path.join(process.env.PICO_RAW_CHECK,'7748.RAF'));
  const start=raf.readUInt32BE(84),jpg=raf.subarray(start,start+raf.readUInt32BE(88));
  const rawPath=path.join(card,'DSCF0001.RAF');
  fs.writeFileSync(rawPath,raf);
  fs.writeFileSync(path.join(card,'DSCF0001.JPG'),jpg);
  await run('raw',async page=>{
    await page.click('#startCamera');
    await page.waitForSelector('#cameraSync');
    await page.click('[data-expand="0"]');
    assert.equal(await page.locator('.cameraPair input:checked').count(),3);
    await shots(page,'RAW-Import');
    await page.uncheck('[data-pair]');
    assert(await page.isDisabled('#cameraSync'));
    await page.check('[data-pair]');
    await page.click('#cameraSync');
    await page.waitForSelector('#grid .rawLabel',{timeout:20000});
    assert.equal(await page.locator('#grid .tile').count(),1);
    await page.click('#rawPairs');
    assert.equal(await page.locator('#grid .tile').count(),2);
    await page.click('#rawPairs');
    // Hold the real result so the loading state is testable even on fast machines.
    const holdPreview=()=>page.evaluate(()=>{
      const get=editorPreviews.get;
      const wait=new Promise(resolve=>{window.releasePreview=resolve});
      editorPreviews.get=async(...args)=>{
        editorPreviews.get=get;
        const image=await get(...args);
        await wait;
        return image;
      };
    });
    await holdPreview();
    await page.click('#grid [data-go]');
    await page.waitForSelector('#rawLoading:visible');
    const stage=await page.locator('#stage').boundingBox(),loader=await page.locator('#rawLoading').boundingBox();
    for(const [axis,size] of [['x','width'],['y','height']]){
      assert(Math.abs(stage[axis]+stage[size]/2-loader[axis]-loader[size]/2)<1);
    }
    await shots(page,'RAW-Ladeanzeige');
    await page.click('[data-mode=grid]');
    assert(await page.evaluate(()=>document.querySelector('#rawLoading').hidden));
    await page.evaluate(()=>window.releasePreview());
    await page.click('#grid [data-go]');
    await page.waitForSelector('#picture:visible',{timeout:20000});
    assert(await page.isHidden('#rawLoading'));
    assert.deepEqual(await page.evaluate(()=>[p.raw,p.camera,p.w,p.h]),[true,'X-M5',6240,4160]);
    const before=await page.evaluate(()=>stats.mean);
    await holdPreview();
    await page.evaluate(()=>adjust({ev:65,heat:30,tint:-10,darks:20,lights:-15}));
    await page.waitForSelector('#rawLoading:visible');
    await page.evaluate(()=>window.releasePreview());
    await page.waitForFunction(()=>!painting&&!pending&&frame?.edit?.ev===65);
    assert(await page.isHidden('#rawLoading'));
    assert.notEqual(await page.evaluate(()=>stats.mean),before);
    await shots(page,'RAW-Entwicklung');
    const exportFile=async tiff=>{
      await page.click('#picture',{button:'right'});
      await page.click('#fly [data-act=export]');
      if(tiff)await page.check('#exportTiff');
      await page.click('#fly [data-act=transfer]');
      await page.waitForFunction(()=>!busy&&document.querySelector('#deliveryToast.success'),null,{timeout:30000});
    };
    await exportFile(true);
    const tif=fs.readFileSync(path.join(dest,'DSCF0001-PicO.tif'));
    assert.equal(tif.readUInt32LE(0),0x002a4949);
    const ifd=tif.readUInt32LE(4),tags=new Map();
    for(let i=0;i<tif.readUInt16LE(ifd);i++){
      const entry=ifd+2+12*i;
      tags.set(tif.readUInt16LE(entry),tif.readUInt32LE(entry+8));
    }
    assert.deepEqual([tags.get(256),tags.get(257)],[6240,4160]);
    assert.deepEqual([0,2,4].map(offset=>tif.readUInt16LE(tags.get(258)+offset)),[16,16,16]);
    await page.evaluate(()=>adjust({look:1,amount:70,ratio:1}));
    await page.waitForFunction(()=>!painting&&!pending&&frame?.edit?.look===1);
    await exportFile(false);
    const exported=fs.readFileSync(path.join(dest,'DSCF0001-PicO.jpg'));
    assert.equal(exported.readUInt16BE(0),0xffd8);
    assert(exported.includes(Buffer.from('X-M5')));
    const sof=exported.indexOf(Buffer.from([0xff,0xc0]));
    assert(sof>0);
    assert.deepEqual([exported.readUInt16BE(sof+5),exported.readUInt16BE(sof+7)],[4160,4160]);
    assert(fs.readFileSync(rawPath).equals(raf));
  },root);
  await run('raw-restart',async page=>{
    await page.waitForSelector('#picture:visible',{timeout:20000});
    assert.deepEqual(await page.evaluate(()=>[p.raw,p.e.ev,p.e.heat,p.e.look,p.e.ratio]),[true,65,30,1,1]);
    for(const [name,count] of [['Separate',2],['DSCF0001',1]]){
      await page.click('#nameButton');
      await page.fill('#newName',name);
      await page.click('#renameSubmit');
      await page.waitForSelector('dialog',{state:'hidden'});
      assert.equal(await page.locator('#strip .tile').count(),count);
    }
    await page.click('[data-mode=grid]');
    await page.click('#sideCamera');
    await page.waitForSelector('.cameraDone');
    assert(await page.isDisabled('#cameraSync'));
  },root);
});

// Opt in to timing measurements. Machine load should never decide a test result.
if(process.env.PICO_PERF==='1')test('Editor performance',async()=>{
  const {profileEditor}=await import('./editor.perf.mjs');
  const root=fs.mkdtempSync(path.resolve('output/profile-')),dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  fs.copyFileSync('entwurf/fotos/0.jpg',path.join(dir,'A.jpg'));
  await run('profile',page=>profileEditor(page,dir),root);
});

test('Live editing / slider drafts, stale results, full resolution, history and navigation cache',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/live-')),dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  for(const name of ['0.jpg','1.jpg'])fs.copyFileSync(path.join('entwurf/fotos',name),path.join(dir,name));
  await run('live',async page=>{
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    const settled=()=>page.waitForFunction(()=>frame?.photo===p&&!liveEdit&&!painting&&!pending&&
      fullPreview?.key===JSON.stringify(p.e));
    await settled();
    await page.evaluate(()=>{
      const source=getImage;
      window.sizes=[];
      getImage=async(f,size,edit)=>{
        sizes.push(size);
        const out=await source(f,size,edit);
        if(size===720&&window.holdDraft)await new Promise(resolve=>{window.resumeDraft=resolve});
        return out;
      };
      window.moveExposure=(value,done=false)=>{
        const el=$('#control-ev');
        el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));
        if(done)el.dispatchEvent(new Event('change',{bubbles:true}));
      };
    });
    await page.evaluate(()=>moveExposure(35));
    await page.waitForFunction(()=>!frame&&liveEdit);
    assert.deepEqual(await page.evaluate(()=>[sizes.filter(n=>n!==420),historyOf(p).past.length]),[[720],0]);
    await page.evaluate(()=>{window.holdDraft=true;moveExposure(-65)});
    await page.waitForFunction(()=>window.resumeDraft);
    await page.evaluate(()=>moveExposure(75,true));await settled();
    const final=await page.evaluate(()=>$('#photo').toDataURL());
    await page.evaluate(()=>window.resumeDraft());
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
    assert.equal(await page.evaluate(()=>$('#photo').toDataURL()),final);
    assert.deepEqual(await page.evaluate(()=>[frame.edit.ev,historyOf(p).past.length,$('#photo').width,currentImage.width]),
      [75,1,1660,1660]);
    await page.evaluate(()=>step(1));await settled();
    await page.evaluate(()=>{sizes.length=0;step(-1)});await settled();
    await page.evaluate(()=>undo(false));await settled();
    await page.evaluate(()=>undo(true));await settled();
    assert.equal(await page.evaluate(()=>$('#photo').toDataURL()),final);
    assert.equal(await page.evaluate(()=>sizes.includes(1800)),false);
  },root);
});

test('Crop drag / local frames, one final render, undo and cancellation',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/crop-')),dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  fs.copyFileSync('entwurf/fotos/0.jpg',path.join(dir,'Photo.jpg'));
  await run('crop',async page=>{
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');await page.click('[data-tab=crop]');
    await page.evaluate(()=>adjust({zoom:160,turn:1,angle:35,look:2}));
    const settled=()=>page.waitForFunction(()=>!painting&&!pending&&frame?.edit?.zoom===160&&
      fullPreview?.key===JSON.stringify(p.e)&&cropSource?.image);
    await settled();
    const before=await page.evaluate(()=>{
      const original=getImage;
      window.renders=0;
      window.sampleCrop=()=>{
        const ctx=surface(48,48).getContext('2d');
        ctx.imageSmoothingQuality='high';
        ctx.drawImage($('#photo'),0,0,48,48);
        return Array.from(ctx.getImageData(0,0,48,48).data);
      };
      getImage=(f,size,edit)=>{
        if(size===1800&&edit)renders++;
        return original(f,size,edit);
      };
      return historyOf(p).past.length;
    });
    const b=await page.locator('#picture').boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2;
    const move=async dx=>{
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+dx,y-40,{steps:10});
      await page.waitForFunction(()=>drag?.cropEdit&&!frame);
      return page.evaluate(()=>sampleCrop());
    };
    const first=await move(30);
    await page.mouse.move(x+60,y-40);
    await page.waitForFunction(first=>sampleCrop().some((v,i)=>v!==first[i]),first);
    const live=await page.evaluate(()=>sampleCrop());
    assert.equal(await page.evaluate(()=>renders),0);
    await page.mouse.up();await settled();
    const final=await page.evaluate(()=>sampleCrop());
    const error=final.reduce((sum,v,i)=>sum+Math.abs(v-live[i]),0)/final.length;
    assert(error<5,'Live and final rotated crops differ by '+error);
    assert.deepEqual(await page.evaluate(()=>[renders,historyOf(p).past.length,p.e.x<.5,p.e.y>.5]),[1,before+1,true,true]);
    await page.keyboard.press('Control+z');await settled();
    assert.deepEqual(await page.evaluate(()=>[p.e.x,p.e.y]),[.5,.5]);
    await move(-35);
    await page.evaluate(()=>$('#stage').dispatchEvent(new PointerEvent('pointercancel',{pointerId:drag.pointer})));
    await page.mouse.up();await settled();
    assert.deepEqual(await page.evaluate(()=>[drag,p.e.x,p.e.y,historyOf(p).past.length]),[null,.5,.5,before]);
  },root);
});

test('Middle mouse / move the view without changing tools, mask, crop or history',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/pan-')),dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  fs.copyFileSync('tests/astronaut.png',path.join(dir,'Portrait.png'));
  await run('pan',async page=>{
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');
    const position=()=>page.evaluate(()=>{
      const {x,y}=$('#picture').getBoundingClientRect();return [x,y];
    });
    const state=()=>page.evaluate(()=>[JSON.stringify(p.e),historyOf(p).past.length,paintMode,magnify,mutedTool]);
    const pan=async(dx,dy)=>{
      const start=await position(),before=await state();
      const box=await page.locator('#stage').boundingBox();
      const x=box.x+box.width/2,y=box.y+box.height/2;
      await page.mouse.move(x,y);await page.mouse.down({button:'middle'});
      assert(await page.evaluate(()=>drag?.middle&&$('#stage').hasPointerCapture(drag.pointer)&&
        $('#tip').hidden&&getComputedStyle($('#picture')).cursor==='grabbing'));
      await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up({button:'middle'});
      assert.deepEqual(await position(),[start[0]+dx,start[1]+dy]);
      assert.deepEqual(await state(),before);
      assert(await page.evaluate(()=>!drag&&!stroke&&!$('#stage').classList.contains('panning')));
    };
    const fitted=await position();
    await page.click('[data-tab=crop]');await page.click('[data-ratio="1"]');
    await page.waitForFunction(()=>!painting&&frame?.edit?.ratio===1);
    await pan(44,-25);
    await page.click('#zoom');await page.click('[data-scale="1"]');
    assert.deepEqual(await position(),fitted);
    await page.click('[data-tab=mask]');
    await page.click('#zoom');await page.click('[data-scale="2"]');
    await pan(-38,24);
    await page.click('#picture');
    await page.waitForSelector('#maskLayers');
    assert.equal(await page.evaluate(()=>p.e.mask.length),1);
    await page.click('[data-tool=erase]');await pan(24,18);
    await page.click('#picture');
    assert.deepEqual(await page.evaluate(()=>p.e.mask.map(s=>s.erase)),[false,true]);
    await page.click('[data-preview=local]');await page.waitForSelector('#before:visible');
    await pan(20,-10);
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!mutedTool&&!painting);
    const box=await page.locator('#stage').boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down({button:'middle'});await page.mouse.move(10,10);
    await page.mouse.up({button:'middle'});
    assert(await page.evaluate(()=>!drag&&!stroke&&p.e.mask.length===2&&paintMode==='erase'));
  },root);
});

test('Film grain / native reference, zoom, panning, detail swap and comparison',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/grain-')),dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  await run('filmGrain',async page=>{
    const data=await page.evaluate(()=>{
      const c=surface(3840,2560),ctx=c.getContext('2d');
      ctx.fillStyle='#808080';ctx.fillRect(0,0,c.width,c.height);
      return c.toDataURL('image/jpeg',1).split(',')[1];
    });
    fs.writeFileSync(path.join(dir,'Grau.jpg'),Buffer.from(data,'base64'));
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');
    await page.evaluate(()=>{
      window.sampleGrain=()=>{
        fit();
        const c=$('#grainView'),ctx=surface(128,128).getContext('2d');
        const x=Math.round((parseFloat(c.style.left)||0)*devicePixelRatio);
        const y=Math.round((parseFloat(c.style.top)||0)*devicePixelRatio);
        ctx.drawImage(c,1856-x,1216-y,128,128,0,0,128,128);
        return ctx.getImageData(0,0,128,128).data.filter((_,i)=>i%4===0);
      };
      adjust({grain:75,grain_size:50,grain_roughness:35});
      magnify=frame.oneToOne;
      window.initialGrain=sampleGrain();
    });
    await page.waitForSelector('#grainView:visible');
    await page.waitForFunction(()=>$('#detailPhoto')?.naturalWidth===3840);
    const result=await page.evaluate(async()=>{
      const delta=(a,b)=>a.reduce((s,n,i)=>s+Math.abs(n-b[i]),0)/a.length;
      const ref=await getImage(p,8192,p.e),ctx=surface(128,128).getContext('2d');
      ctx.drawImage(ref,1856,1216,128,128,0,0,128,128);
      const native=ctx.getImageData(0,0,128,128).data.filter((_,i)=>i%4===0);
      const base=sampleGrain();
      offset={x:65,y:-38};
      const shifted=sampleGrain();
      magnify*=1.38;fit();
      magnify=frame.oneToOne;offset={x:0,y:0};
      const restored=sampleGrain();
      return {native:delta(base,native),swap:delta(base,initialGrain),pan:delta(base,shifted),
        zoom:delta(base,restored),contrast:base.reduce((s,n)=>s+Math.abs(n-128),0)/base.length};
    });
    assert(result.contrast>6&&result.native<3&&result.swap<2&&result.pan<.2&&result.zoom<.2,JSON.stringify(result));
    const zoom=await page.evaluate(()=>{
      const detail=$('#detailPhoto');
      adjust({grain_size:0,grain_roughness:0});
      const changed=sampleGrain().some((n,i)=>n!==initialGrain[i]);
      const retained=detail===$('#detailPhoto');
      // Fractional scales either side of 50% must not wash out fine grain.
      const strengths=[.48,.5,.52].map(scale=>{
        magnify=frame.oneToOne*scale;fit();
        const ctx=surface(180,180).getContext('2d');
        ctx.drawImage($('#grainView'),20,20,180,180,0,0,180,180);
        const pixels=ctx.getImageData(0,0,180,180).data.filter((_,i)=>i%4===0);
        return pixels.reduce((s,n)=>s+Math.abs(n-128),0)/pixels.length;
      });
      return {changed,retained,strengths};
    });
    assert(zoom.changed&&zoom.retained);
    assert(Math.min(...zoom.strengths)>4&&Math.max(...zoom.strengths)/Math.min(...zoom.strengths)<1.25,JSON.stringify(zoom));
    await page.keyboard.down('Space');
    await page.waitForSelector('#grainView',{state:'hidden'});
    await page.keyboard.up('Space');
    await page.waitForSelector('#grainView:visible');
    await page.evaluate(()=>adjust({grain:0}));
    await page.waitForSelector('#grainView',{state:'hidden'});
    await page.evaluate(()=>adjust({grain:50,ratio:1,zoom:200}));
    await page.waitForFunction(()=>frame?.width===1280&&frame.height===1280&&!$('#grainView').hidden);
    await page.evaluate(()=>$('#grainView').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
    await page.waitForFunction(()=>$('#grainView').hidden&&frame?.edit?.grain===50&&!painting);
    assert(await page.evaluate(()=>{
      const data=$('#photo').getContext('2d').getImageData(0,0,128,128).data;
      return data.some((value,i)=>i%4===0&&value>145);
    }));
  },root);
});

test('Photo zoom / mouse wheel, touchpad anchor, 6K detail, edited crop and fit',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/zoom-')),dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  await run('zoom',async page=>{
    // At 1:1, single-pixel stripes must still resolve. An enlarged 1800px preview cannot do this.
    const data=await page.evaluate(()=>{
      const c=surface(6240,4160),ctx=c.getContext('2d');
      ctx.fillStyle='#777';ctx.fillRect(0,0,c.width,c.height);
      for(let x=3072;x<3168;x++){
        ctx.fillStyle=x%2?'white':'black';ctx.fillRect(x,2032,1,96);
      }
      return c.toDataURL('image/jpeg',.98).split(',')[1];
    });
    fs.writeFileSync(path.join(dir,'Detail.jpg'),Buffer.from(data,'base64'));
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.click('#welcome [data-act=open]');
    await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');
    const box=await page.locator('#picture').boundingBox();
    const px=Math.round(box.x+box.width*.55),py=Math.round(box.y+box.height*.45);
    await page.mouse.move(px,py);
    await page.mouse.wheel(0,-200);
    await page.waitForFunction(()=>magnify>1);
    const enlarged=await page.locator('#picture').boundingBox();
    assert(Math.abs((px-enlarged.x)/enlarged.width-(px-box.x)/box.width)<.003);
    assert(Math.abs((py-enlarged.y)/enlarged.height-(py-box.y)/box.height)<.003);
    await page.mouse.wheel(0,240);
    await page.waitForFunction(()=>magnify===1);
    assert(await page.evaluate(()=>{
      const scroll=el=>el.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true}));
      return scroll($('#stage'))&&scroll($('#right'))&&magnify===1&&p.e.zoom===100&&!historyOf(p).past.length;
    }));
    const initial=await page.evaluate(()=>{
      const rect=$('#picture').getBoundingClientRect();
      const x=rect.x+.6*rect.width,y=rect.y+.6*rect.height;
      const layout=()=>[innerWidth,innerHeight,$('header').offsetHeight,$('#right').offsetWidth,visualViewport.scale];
      const before=layout();
      picoPinch('begin',1,x,y);
      picoPinch('update',1.5,x,y);
      picoPinch('update',2.5,x,y);
      picoPinch('end',1,x,y);
      const enlarged=$('#picture').getBoundingClientRect();
      return {before,after:layout(),magnify,x:(x-enlarged.x)/enlarged.width,y:(y-enlarged.y)/enlarged.height};
    });
    assert.deepEqual(initial.before,initial.after);
    assert.equal(initial.magnify,2.5);
    assert(Math.abs(initial.x-.6)<.002&&Math.abs(initial.y-.6)<.002);
    await page.waitForFunction(()=>$('#detailPhoto')?.naturalWidth===3600);
    assert(await page.evaluate(()=>{
      const previous=$('#detailPhoto'),old=magnify;
      magnify=1;fit();
      const hidden=!$('#detailPhoto');
      magnify=old;fit();
      return hidden&&$('#detailPhoto')===previous;
    }));
    await page.click('#zoom');
    await page.getByText('100 % · 1:1',{exact:true}).click();
    await page.waitForFunction(()=>$('#detailPhoto')?.naturalWidth===6240);
    assert.equal(await page.innerText('#zoomText'),'100 %');
    const contrast=await page.evaluate(()=>{
      const detail=$('#detailPhoto'),ctx=surface(2,1).getContext('2d');
      ctx.drawImage(detail,3120,2080,2,1,0,0,2,1);
      const rgba=ctx.getImageData(0,0,2,1).data;
      return [rgba[4]-rgba[0],Math.round(detail.getBoundingClientRect().width*devicePixelRatio),p.e.zoom];
    });
    assert(contrast[0]>220);
    assert.deepEqual(contrast.slice(1),[6240,100]);
    await page.evaluate(()=>adjust({ev:75,zoom:200}));
    await page.waitForFunction(()=>$('#detailPhoto')?.naturalWidth===3120,null,{timeout:20000});
    assert(await page.evaluate(()=>{
      const ctx=surface(1,1).getContext('2d');
      ctx.drawImage($('#detailPhoto'),20,20,1,1,0,0,1,1);
      return ctx.getImageData(0,0,1,1).data[0]>170;
    }));
    await page.evaluate(()=>{
      const {x,y,width,height}=$('#picture').getBoundingClientRect();
      picoPinch('begin',1,x+width/2,y+height/2);
      picoPinch('update',.05,0,0);
      picoPinch('end',1,0,0);
      picoPinch('begin',1,30,20);
      picoPinch('update',4,30,20);
      picoPinch('end',1,30,20);
    });
    // Even at fit, a 2x crop may still need more than the small preview.
    assert.deepEqual(await page.evaluate(()=>[magnify,p.e.zoom]),[1,200]);
    await page.evaluate(()=>undo(false));
    await page.waitForFunction(()=>!painting&&p.e.zoom===100&&frame?.width===6240);
    assert.equal(await page.locator('#detailPhoto').count(),0);
  },root);
});

test('Windows desktop / project, previews, crop, LUT, export and restore',async()=>{
  console.log('Fixture directory',files);
  let pillColor,placement;
  await run(1,async p=>{
    const click=selector=>p.click(selector,{timeout:6200});
    await shots(p,'Willkommen');
    await click('#welcome [data-act=open]');
    await p.waitForFunction(()=>document.querySelectorAll('#grid img[src]').length===9,null,{polling:100});
    await shots(p,'Arbeitstisch');
    await click('#similar');
    await p.waitForSelector('#pairs button');
    await click('[data-act=close]');
    await p.press('#search','t');
    assert.equal(await p.inputValue('#search'),'t');
    await p.fill('#search','');
    await click('#grid [data-go="3"]');
    await p.waitForSelector('#picture:visible');
    await click('#share');
    assert(await p.isDisabled('#fly [data-act=import]'));
    await click('[data-act=includeCurrent]');
    assert(await p.isEnabled('#fly [data-act=export]'));
    await p.keyboard.press('Escape');
    await click('#libraryButton');await click('#tagtitle [data-act=inlineTag]');
    assert(!(await p.locator('dialog').isVisible()));
    await p.fill('#tag','Küste');await p.press('#tag','Enter');
    await click('#libraryButton');await click('#rail [data-act=tag]');
    assert(!(await p.locator('dialog').isVisible()));
    await p.keyboard.press('Escape');
    await p.keyboard.press('t');
    assert(await p.isVisible('#left[data-view=tags] #tag:focus'));
    assert.equal(await p.inputValue('#tag'),'');
    await p.keyboard.type('Test');
    assert.equal(await p.inputValue('#tag'),'Test');
    await p.focus('#rail [data-act=tag]');await p.keyboard.press('Shift+t');
    assert.equal(await p.inputValue('#tag:focus'),'Test');
    await p.keyboard.press('Control+a');await p.keyboard.type('Sommer');await p.keyboard.press('Enter');
    assert.deepEqual(await p.evaluate(()=>p.tags),['Küste','Sommer']);
    assert(await p.isVisible('#tag:focus'));
    await p.hover('#tag');
    assert.equal(await p.locator('#tag').evaluate(el=>getComputedStyle(el).outlineWidth),'1px');
    await shots(p,'Tags');
    await p.keyboard.press('Escape');
    assert(await p.locator('#left').isHidden());
    pillColor=await p.locator('[data-tag="1"]').evaluate(b=>getComputedStyle(b).backgroundColor);
    assert.notEqual(pillColor,await p.locator('[data-tag="0"]').evaluate(b=>getComputedStyle(b).backgroundColor));
    await click('#share');
    assert(!(await p.locator('dialog').isVisible()));
    assert(await p.locator('[data-act=import] img').evaluate(i=>i.complete&&i.naturalWidth>0));
    await p.keyboard.press('Escape');
    await p.mouse.click(310,102);
    await p.waitForSelector('#toast',{state:'hidden'});
    await shots(p,'Bearbeiten');
    await click('[data-tab=basic]');
    await testSliderCursor(p);
    await click('[data-group=faces]');
    await click('#manualFace');await click('#photo');
    assert.equal(await p.locator('[data-face]').count(),1);
    await p.hover('#photo');
    const region=()=>p.evaluate(()=>engineEdit(p,p.e).face_regions[0]);
    const original=await region(),bounds=await p.locator('#photo').boundingBox();
    const centerX=bounds.x+bounds.width*original[0],centerY=bounds.y+bounds.height*original[1];
    await p.mouse.move(centerX,centerY);await p.mouse.down();
    await p.mouse.move(centerX+44,centerY,{steps:5});await p.mouse.up();
    const moved=await region();
    assert(Math.abs((moved[0]-original[0])*bounds.width-44)<1);
    assert.equal(moved[2],original[2]);
    const edge=centerX+44+moved[2]*Math.min(bounds.width,bounds.height)/2;
    await p.mouse.move(edge,centerY);await p.mouse.down();await p.mouse.move(edge+23,centerY);await p.mouse.up();
    assert((await region())[2]>moved[2]);
    await p.keyboard.press('Control+z');assert.deepEqual(await region(),moved);
    await p.mouse.move(centerX+44,centerY);await p.mouse.down();await p.mouse.move(centerX,centerY);
    await p.keyboard.press('Escape');await p.mouse.up();
    assert.deepEqual(await region(),moved);
    await p.locator('#control-face_light').fill('65');
    assert.equal(await p.evaluate(()=>engineEdit(p,p.e).face_regions.length),1);
    await click('[data-face="0"]');
    assert.equal(await p.evaluate(()=>engineEdit(p,p.e).face_regions.length),0);
    await click('[data-reset-group=faces]');await click('[data-tab=basic]');
    await testSurround(p);
    await testExportHover(p);
    await testToolPreview(p);
    await testCreative(p);
    await testPreferences(p);
    await testRename(p);
    // Vision suggests only editable controls. Network requests are simulated in this build.
    await click('#grade');
    await p.waitForSelector('#analyzeLook:enabled');
    assert.equal(await p.inputValue('#visionModel'),'gpt-6.2-sol');
    assert.equal(await p.inputValue('#styleWish'),'');
    assert(await p.evaluate(()=>{
      $('#analyzeLook').click();
      return !$('#aiGlow').hidden&&!$('#right progress')&&!!$('#cancelGrade');
    }));
    await p.waitForSelector('#applyGrade:enabled');
    assert(await p.isHidden('#aiGlow'));
    assert.equal(await p.evaluate(()=>gradeJob.patch.darks),15);
    assert.deepEqual(await p.evaluate(()=>curveOffsets(gradeJob.patch.curve)),{curve_64:6,blue_192:-3});
    await p.locator('#gradeMix').fill('50');await p.waitForSelector('#applyGrade:enabled');
    assert.equal(await p.evaluate(()=>curveOffsets(gradeJob.patch.curve).curve_64),3);
    await p.uncheck('[data-apply-key=curve]');await p.waitForSelector('#applyGrade:enabled');
    assert.equal(await p.evaluate(()=>gradeJob.patch.curve),undefined);
    assert.equal(await p.evaluate(()=>p.e.darks),0);
    assert.equal(await p.locator('dialog[open]').count(),0);
    assert(await p.isVisible('header nav #grade[aria-pressed=true]'));
    await click('#revise');await p.check('#allowLooks');
    await click('#lightOnly');await p.waitForSelector('#applyGrade:enabled');
    assert.deepEqual(await p.evaluate(()=>({...gradeJob.patch,curve:curveOffsets(gradeJob.patch.curve)})),{lights:-12,darks:15,curve:{curve_64:6}});
    await click('#revise');await click('[data-idea="0"]');
    await p.selectOption('#gradeCollection',{label:'Portrait & Pastel (5)'});
    await click('#analyzeLook');await p.waitForSelector('#applyGrade:enabled');
    assert.deepEqual(await p.evaluate(()=>[gradeJob.patch.look,gradeJob.patch.amount,p.e.look]),[1000000,42,0]);
    await p.locator('#gradeMix').fill('50');await p.waitForSelector('#applyGrade:enabled');
    assert.equal(await p.evaluate(()=>gradeJob.patch.amount),21);
    await shots(p,'KI-Filter');
    await p.uncheck('#useFilter');await p.waitForSelector('#applyGrade:enabled');
    assert.equal(await p.evaluate(()=>gradeJob.patch.look),undefined);
    await click('#revise');await p.uncheck('#allowLooks');
    assert((await p.inputValue('#styleWish')).includes('Verträumt'));
    await p.selectOption('#visionModel','gpt-6.3-astra');
    await shots(p,'KI-Anpassen');
    await click('#analyzeLook');await p.waitForSelector('#applyGrade:enabled');
    await click('[data-split="50"]');await shots(p,'KI-Vorschlag');
    await p.locator('#gradeMix').fill('0');assert(await p.isDisabled('#applyGrade'));
    await p.locator('#gradeMix').fill('50');
    await p.uncheck('[data-apply-key=heat]');await p.waitForSelector('#applyGrade:enabled');
    await click('#applyGrade');
    assert.deepEqual(await p.evaluate(()=>[p.e.glow,p.e.ev,p.e.heat,p.e.clarity,project.photos.length]),[20,7,0,-12,9]);
    await p.keyboard.press('Control+z');assert(await p.evaluate(()=>!changed(p.e)));
    await p.keyboard.press('Control+y');assert.equal(await p.evaluate(()=>p.e.glow),20);
    await p.keyboard.press('Control+z');
    await p.waitForSelector('#toast',{state:'hidden'});
    const stage=await p.locator('#stage').boundingBox();
    await p.mouse.move(stage.x+stage.width*.60,stage.y+stage.height*.45);
    await p.keyboard.down('Control');
    await p.mouse.wheel(0,-200);
    await p.waitForFunction(()=>magnify>1,null,{polling:100});
    assert(await p.evaluate(()=>offset.x<0&&p.e.zoom===100));
    await p.mouse.wheel(0,320);
    await p.keyboard.up('Control');
    await p.waitForFunction(()=>magnify===1,null,{polling:100});
    const toolPosition=await p.locator('.toolTabs').boundingBox();
    await click('[data-tab=all]');await click('[data-group=analysis]');await p.waitForSelector('#metrics b');
    await click('[data-tab=crop]');
    assert.equal((await p.locator('.toolTabs').boundingBox()).y,toolPosition.y);
    await p.locator('[data-k=zoom]').fill('131');
    await p.locator('[data-k=angle]').fill('15');
    await click('[data-reset-key=angle]');
    assert.deepEqual(await p.evaluate(()=>[p.e.angle,p.e.zoom]),[0,131]);
    await p.mouse.move(900,600);await shots(p,'Aenderungen');
    assert.equal(await p.locator('#vzoom').evaluate(el=>getComputedStyle(el).color),'rgb(255, 178, 203)');
    assert.equal(await p.locator('#strip .active .modified').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 178, 203)');
    await click('[data-group=crop]');
    assert(await p.locator('[data-group=crop] .dot').isVisible());
    assert.equal(await p.locator('[data-group=crop] .dot').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 178, 203)');
    await click('[data-group=crop]');await click('[data-reset-group=crop]');
    assert.equal(await p.evaluate(()=>p.e.zoom),100);
    assert(!await p.locator('[data-reset-group=crop]').isVisible());
    await p.keyboard.press('Control+z');
    assert.equal(await p.evaluate(()=>p.e.zoom),131);
    await p.keyboard.press('Control+y');
    await click('[data-tab=tones]');await click('[data-band="5"]');
    await p.locator('[data-k=h5]').fill('-14');await p.locator('[data-k=s5]').fill('32');
    await p.locator('[data-k=l5]').fill('-9');await p.mouse.move(900,600);await shots(p,'Farbmischer');
    await click('[data-tab=basic]');await click('[data-group=detail]');await p.locator('[data-k=sharp]').fill('44');
    await p.locator('[data-k=clarity]').fill('12');
    await shots(p,'Details');
    await click('[data-mode=looks]');
    await p.selectOption('#packs',{label:'Portrait & Pastel (5)'});
    await p.hover('[data-look="1000000"]');await click('[data-favorite="1000000"]');
    assert.equal(await p.evaluate(()=>p.e.look),0);
    await click('#favoriteLooks');
    assert.equal(await p.locator('#looks [data-look]').count(),1);
    assert.deepEqual(await p.evaluate(()=>gradeCollections().find(set=>set.label.includes('Favoriten')).filters),[1000000]);
    await click('[data-look="1000000"]');await click('#favoriteLooks');
    await testFineAnimation(p);
    const viewport=await p.evaluate(()=>({width:innerWidth,height:innerHeight}));
    await p.setViewportSize({width:948,height:620});
    const fixed=()=>p.evaluate(()=>['#right','#packs','#looks','#control-amount','[data-act=fine]'].map(q=>{
      const el=$(q);return [el.getBoundingClientRect().top,el.scrollTop];
    }));
    await p.waitForFunction(()=>$('#fineControls').scrollHeight>$('#fineControls').clientHeight);
    await p.evaluate(()=>Promise.all($('#looks').getAnimations().map(anim=>anim.finished)));
    const top=await fixed();
    await p.hover('#fineControls');await p.mouse.wheel(0,480);
    await p.waitForFunction(()=>$('#fineControls').scrollTop>=$('#fineControls').scrollHeight-$('#fineControls').clientHeight-1);
    assert.deepEqual(await fixed(),top);
    const fineOffset=await p.evaluate(()=>$('#fineControls').scrollTop);
    await p.hover('#looks');await p.mouse.wheel(0,240);
    await p.waitForFunction(()=>$('#looks').scrollTop>0);
    assert.equal(await p.evaluate(()=>$('#fineControls').scrollTop),fineOffset);
    assert(await p.evaluate(()=>$('#right').scrollHeight<=$('#right').clientHeight+1));
    await p.setViewportSize(viewport);
    await p.evaluate(()=>{$('#looks').scrollTop=0;$('#fineControls').scrollTop=0});
    await p.locator('[data-k=protect_light]').fill('61');
    await p.locator('[data-k=lut_contrast]').fill('11');
    await p.waitForSelector('#looks img');
    await p.mouse.move(900,600);
    await shots(p,'Lightframes');
    await importFiles(p,'src-tauri/lightframes-cc0.zip');
    assert.match(await p.innerText('#packReport'),/8 bereits vorhanden/);
    await click('dialog [data-act=close]');
    await click('[data-mode=edit]');
    await click('[data-tab=mask]');
    await p.waitForSelector('#picture.paint');
    const box=await p.locator('#picture').boundingBox();
    await p.mouse.move(box.x+box.width*.3,box.y+box.height*.45);await p.mouse.down();
    await p.mouse.move(box.x+box.width*.5,box.y+box.height*.55,{steps:10});await p.mouse.up();
    await p.waitForFunction(()=>p.e.mask.length===1,null,{polling:100});
    await click('[data-act=focus]');await p.locator('[data-k=local]').fill('64');
    assert(await p.evaluate(()=>{
      const m=document.querySelector('#mask');
      return !m.hidden && m.getContext('2d').getImageData(.4*m.width,.5*m.height,1,1).data[3]>200;
    }));
    await p.waitForSelector('#toast',{state:'hidden'});await shots(p,'Pinsel');
    await click('[data-act=suggest]');
    await p.waitForSelector('dialog [data-act=close]');
    assert.match(await p.innerText('dialog'),/Keine Person sicher erkannt/);
    await click('dialog [data-act=close]');
    assert.equal(await p.evaluate(()=>p.e.mask.length),1);
    await click('[data-act=invert]');await click('[data-act=blur]');await p.locator('[data-k=local]').fill('45');
    assert.deepEqual(await p.evaluate(()=>[p.e.mask.length,p.e.invert,p.e.local]),[1,true,-45]);
    await click('[data-act=overlay]');await click('[data-act=clearMask]');
    await p.keyboard.press('Control+z');
    assert.equal(await p.evaluate(()=>p.e.mask.length),1);
    await click('[data-tab=crop]');
    await click('[data-ratio="2"]');
    await p.locator('[data-k=angle]').fill('32');
    await click('[data-mode=looks]');
    await p.selectOption('#packs',{label:'PicO Originals (7)'});
    await click('[data-look="3"]');
    await click('#presetMenu');await click('[data-act=remember]');await p.fill('#presetName','Mein Look');await p.press('#presetName','Enter');
    assert.equal(await p.getAttribute('#presetMenu','title'),'Eigene Presets (1)');
    await click('#presetMenu');
    assert(!(await p.locator('dialog').isVisible()));
    await shots(p,'Eigene-Looks');
    await click('[data-drop="0"]');await click('#fly [data-act=presets]');
    await p.keyboard.press('Escape');
    const cube='TITLE "Swap"\nLUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1';
    await importFiles(p,{name:'Test.cube',mimeType:'text/plain',buffer:Buffer.from(cube)});
    assert.equal(await p.evaluate(()=>p.e.look),3);
    await click('[data-act=toLuts]');
    await click('[data-look="8"]');
    await p.keyboard.press('Control+z');
    await p.waitForSelector('[data-look="3"][aria-pressed=true]');
    await shots(p,'Looks');
    await p.keyboard.press('Control+y');
    await click('[data-mode=edit]');
    await click('[data-act=next]');await click('[data-act=pick]');
    await click('#rail [data-act=tag]');await click('[data-suggest-tag="Küste"]');
    assert.deepEqual(await p.evaluate(()=>p.tags),['Küste']);
    await click('#tags [data-tag="0"]');await p.keyboard.press('Escape');
    await click('[data-act=next]');await click('#rail [data-act=reject]');
    assert.equal(await p.getAttribute('#rail [data-act=reject]','aria-pressed'),'true');
    await click('[data-act=prev]');await click('[data-act=prev]');
    await click('#share');await shots(p,'Export');await click('[data-act=export]');
    assert(!(await p.locator('dialog').isVisible()));
    await assertCorner(p,'#fly','.flyTitle [data-act=dismiss]');
    await click('[data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');
    assert.equal(await p.innerText('.deliveryHeadline'),'2 Fotos lokal exportiert');
    assert(await p.isHidden('#fly')&&await p.isHidden('dialog')&&await p.isHidden('.results'));
    assert(await p.evaluate(()=>!busy&&!$('#layout').inert&&!$('header').inert));
    await assertCorner(p,'#deliveryToast','[data-act=closeDelivery]');
    assert(await p.locator('#deliveryToast').evaluate(el=>{
      const box=el.getBoundingClientRect();
      return innerHeight-box.bottom<=40&&innerWidth-box.right<=40;
    }));
    assert.equal(await p.locator('#deliveryToast').evaluate(el=>getComputedStyle(el,'::after').animationPlayState),'paused');
    assert.equal(fs.readdirSync(target).length,2);
    assert.deepEqual(fs.readFileSync(path.join(target,'4.jpg')),fs.readFileSync(path.join(photos,'4.jpg')));
    assert(fs.statSync(path.join(target,'3-PicO.jpg')).size>50000);
    await closeNotice(p);
    await click('#share');await click('[data-act=export]');await click('[data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');assert.equal(fs.readdirSync(target).length,4);
    await p.mouse.move(350,150);
    await p.waitForSelector('#deliveryToast',{state:'detached',timeout:7800});
    await click('#share');await click('[data-act=import]');await shots(p,'Immich');await click('[data-act=dismiss]');
    await click('[data-act=settings]');await shots(p,'Verbindung');await click('[data-act=close]');
    await testImmich(p);
    await click('[data-act=settings]');await click('[data-page=export]');
    await p.fill('#jpegQuality','70');await p.uncheck('#useSuffix');
    await click('[data-act=close]');await click('#share');await click('[data-act=export]');await click('[data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');
    assert(fs.statSync(path.join(target,'3.jpg')).size<fs.statSync(path.join(target,'3-PicO.jpg')).size);
    await closeNotice(p);
    await click('[data-act=settings]');await click('[data-page=export]');
    await p.fill('#jpegQuality','88');await p.check('#useSuffix');
    await click('[data-act=close]');
  });
  await run(2,async p=>{
    await p.waitForSelector('#picture:visible');
    await p.click('header [data-act=settings]');
    const saved=await p.inputValue('#address');
    assert.match(saved,/^http:\/\/127\.0\.0\.1:\d+\/api$/);
    assert(await p.isChecked('#http'));
    assert.equal(await p.inputValue('#secret'),'');
    await p.click('[data-act=disconnect]');
    await p.waitForSelector('[data-act=disconnect]',{state:'detached'});
    await p.fill('#address',saved);
    assert(!(await p.isChecked('#http')));
    await p.click('[data-act=close]');
    assert.deepEqual(await p.evaluate(()=>prefs()),{accent:'#72d9c1',autoUpdate:true,quality:88,hardware:'auto',suffix:true,tags:true,date:'compact',sep:'-',background:'blur',tone:'slate'});
    await p.waitForSelector('body.hasUpdate');
    await p.click('#updateToast .updateLink');
    assert(await p.isVisible('#updateInstall'));
    await p.click('dialog [data-act=close]');
    assert(await p.isVisible('#surround[data-mode-bg=blur] #ambience.loaded'));
    assert.deepEqual(await p.evaluate(()=>session.favorites),[1000000]);
    const state=await p.evaluate(()=>[session.projects.length,p.name,p.tags,p.e.angle,p.e.ratio,p.e.look,selected().length,project.photos[5].flag]);
    assert.deepEqual(state,[1,'3.jpg',['Küste','Sommer'],32,2,8,2,2]);console.log('Reopened',state);
    assert.deepEqual(await p.evaluate(()=>[p.e.h5,p.e.s5,p.e.l5,p.e.sharp,p.e.mask.length,p.e.invert]),[-14,32,-9,44,1,true]);
    assert.equal(await p.locator('[data-tag="1"]').evaluate(b=>getComputedStyle(b).backgroundColor),pillColor);
    await p.click('#libraryButton');await p.click('#left [data-act=open]');
    await p.waitForSelector('#grid .tile');assert.equal(await p.locator('#grid .tile').count(),9);
    await p.click('#grid [data-go="3"]');
    await p.waitForSelector('#picture:visible');
    assert.equal(await p.evaluate(()=>p.e.angle),32);
    await p.click('[data-mode=looks]');
    assert.equal(await p.locator('#right [data-act=batch]').count(),0);
    await p.click('[data-act=presets]');await p.click('[data-preset="0"]');
    assert.equal(await p.evaluate(()=>p.e.look),3);
    await p.click('[data-mode=edit]');
    const preGrade=await p.evaluate(()=>JSON.stringify(p.e));
    await p.click('#grade');
    await p.waitForSelector('#analyzeLook:enabled');
    assert.equal(await p.inputValue('#visionModel'),'gpt-6.3-astra');
    await p.fill('#styleWish','Etwas verträumt und weich');
    await p.click('#analyzeLook');await p.waitForSelector('#applyGrade:enabled');
    await p.click('#discardGrade');
    assert.equal(await p.evaluate(()=>JSON.stringify(p.e)),preGrade);
    await p.click('#grade');await p.click('[data-idea="0"]');
    await p.click('#analyzeLook');await p.waitForSelector('#applyGrade:enabled');
    await p.check('#keepGrade');await p.fill('#gradeTitle','Traumlicht');
    await p.click('#applyGrade');
    assert.deepEqual(await p.evaluate(()=>[p.e.look,p.e.mask.length,p.e.invert,p.e.angle,p.e.ratio,p.e.glow,p.e.s5,p.e.clarity,project.photos.length]),[3,1,true,32,2,40,17,-12,9]);
    await p.click('[data-tab=mask]');
    await p.click('[data-act=clearMask]');
    await p.click('[data-tab=basic]');await p.click('[data-group=fx]');
    assert.equal(await p.locator('[data-act=retouch]').count(),0);
    await p.click('#grade');await p.click('[data-act=retouch]');
    await p.waitForSelector('#instructions');
    assert(!await p.isVisible('dialog'));
    assert.deepEqual(await p.locator('#sendPhoto').boundingBox(),await p.locator('#picture').boundingBox());
    assert((await p.innerText('.sourceInfo')).includes('3.jpg'));
    assert(await p.isDisabled('[data-act=generate]'));
    await p.click('[data-example="1"]');assert((await p.inputValue('#instructions')).includes('T-Shirts'));
    assert(!/blau|gelb/i.test(await p.inputValue('#instructions')));
    assert(await p.isDisabled('[data-act=generate]'));
    await p.fill('#shirtColor','Salbeigrün');
    assert(await p.isEnabled('[data-act=generate]'));
    assert.match(await p.evaluate(()=>retouchInstruction(retouchJob.draft)),/Salbeigrün/);
    await shots(p,'KI-Shirt');
    await p.click('[data-example="1"]');
    assert(await p.isHidden('#shirtColor'));
    await p.fill('#instructions','Ändere nur die Fassade des größten gelben Hauses in ein sanftes Salbeigrün. Behalte das Abendlicht bei.');
    await p.selectOption('#quality','max');
    await shots(p,'KI-Bearbeitung');
    assert(await p.evaluate(()=>{
      $('[data-act=generate]').click();
      return !$('#aiGlow').hidden&&!$('#right progress')&&!!$('#stopImage');
    }));
    await p.waitForSelector('#split');
    assert(await p.isHidden('#aiGlow'));
    const pane=await p.locator('.wipe').boundingBox();
    await p.mouse.move(pane.x+pane.width*.35,pane.y+pane.height*.55);
    await p.keyboard.down('Control');await p.mouse.wheel(0,-200);await p.keyboard.up('Control');
    await p.waitForFunction(()=>document.querySelector('#reviewZoom').textContent.includes('Einpassen'),null,{polling:100});
    assert(await p.evaluate(()=>document.querySelector('#beforePhoto').style.transform===document.querySelector('#afterPhoto').style.transform));
    await p.click('#reviewZoom');await shots(p,'Vergleich-Test');
    const bounds=()=>p.locator('.wipe').boundingBox();
    const fixed=await bounds();
    for(const value of [0,1,37,50,78,99,100]){
      await p.locator('#split').fill(String(value));
      assert.deepEqual(await bounds(),fixed);
      assert.equal(await p.getAttribute('.chooseView [aria-pressed=true]','data-split'),String(value===0||value===100?value:50));
    }
    await p.click('[data-split="100"]');assert.equal(await p.inputValue('#split'),'100');
    await p.click('[data-split="0"]');assert.equal(await p.inputValue('#split'),'0');
    await p.click('[data-act=close]');
    assert.equal(await p.evaluate(()=>project.photos.length),9);
    await p.click('[data-act=gradeForm]');await p.click('[data-act=retouch]');
    await p.click('[data-example="0"]');
    await p.click('[data-act=generate]');await p.waitForSelector('#split');
    await p.locator('#split').fill('42');
    await p.click('[data-act=acceptCopy]');await p.waitForSelector('.active .variantLabel');
    assert.deepEqual(await p.evaluate(()=>[p.variant,p.name,p.flag,p.tags,p.e.zoom,project.photos.length,project.photos[3].e.angle]),[true,'3-KI-01.jpg',0,['Küste','Sommer'],100,10,32]);
    await p.click('#nameButton');await p.fill('#newName','3-KI-Version');await p.press('#newName','Enter');
    await p.waitForSelector('dialog',{state:'hidden'});
    assert.equal(await p.innerText('#name'),'3-KI-Version.jpg');
    assert(!fs.existsSync(path.join(photos,'3-KI-Version.jpg')));
    await p.click('[data-act=pick]');
    await p.click('#share');await p.click('[data-act=export]');await p.click('[data-act=transfer]');await p.waitForSelector('#deliveryToast.success');
    assert(fs.statSync(path.join(target,'3-KI-Version.jpg')).size>50000);
    await closeNotice(p);
    await importFiles(p,[
      {name:'Test.xmp',mimeType:'application/xml',buffer:Buffer.from('<rdf:Description crs:PresetType="Normal" crs:Saturation="20"/>')},
      {name:'Texture.jpg',mimeType:'image/jpeg',buffer:fs.readFileSync(path.join(photos,'2.jpg'))}
    ]);
    await p.waitForSelector('dialog [data-act=toOverlays]');
    assert(await p.evaluate(()=>!changed(p.e)));
    await assertDrawerClose(p);
    await p.click('dialog [data-act=toOverlays]');
    await p.click('#textures button');await p.locator('[data-k=overlay_opacity]').fill('48');
    await p.click('[data-placement=flip]');
    placement=await testPlacement(p);
    await p.click('[data-preview=overlays]');await p.waitForSelector('#before:visible');
    assert.equal(await p.innerText('#before'),'Ohne Overlays');
    assert(await p.isHidden('#layerBox'));
    await p.click('[data-tab=creative]');
    await p.selectOption('#ageStyle','2');
    await p.click('[data-group=gradient]');await p.click('[data-direction="180"]');
  });
  await run(3,async p=>{
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await p.evaluate(()=>[p.variant,project.photos.length]),[true,10]);
    assert.deepEqual(await p.evaluate(()=>[activeTab(),group,p.e.aging,p.e.age_style,p.e.gradient,p.e.grad_angle]),['creative','gradient',85,2,55,180]);
    assert.deepEqual(await p.evaluate(()=>[textures.length,templates.length,p.e.overlay_opacity,p.e.overlay_flip]),[1,1,48,true]);
    assert.deepEqual(await p.evaluate(()=>[p.e.overlay_scale,p.e.overlay_x,p.e.overlay_y]),placement);
    assert(await p.isHidden('#layerBox'));
    await p.click('#libraryButton');await p.click('#left [data-act=open]');
    await p.waitForSelector('#grid .variantLabel');assert.equal(await p.locator('#grid .tile').count(),10);
    assert.equal(await p.evaluate(()=>project.photos[3].e.glow),40);
    assert(await p.evaluate(()=>project.photos.some(f=>f.variant&&f.name==='3-KI-Version.jpg')));
    await p.click('#grid [data-go="1"]');await p.waitForSelector('#picture:visible');
    await p.click('[data-mode=looks]');
    assert.equal(await p.locator('#templateList').count(),0);
    await p.selectOption('#packs','@template:0');
    await p.waitForSelector('[data-template="0"] img');
    const beforeTemplate=await p.evaluate(()=>JSON.stringify(p.e));
    await p.click('[data-template="0"]');
    assert(await p.isVisible('[data-template="0"][aria-pressed=true]'));
    assert(await p.evaluate(()=>Object.entries(templates[0].edit).every(([k,v])=>p.e[k]===v)));
    await p.keyboard.press('Control+z');
    assert.equal(await p.evaluate(()=>JSON.stringify(p.e)),beforeTemplate);
    assert.equal(await p.getAttribute('#presetMenu','title'),'Eigene Presets (2)');await p.click('[data-act=presets]');await p.click('[data-preset="1"]');
    assert.deepEqual(await p.evaluate(()=>[p.e.glow,p.e.ev,p.e.s5,p.e.mask.length,p.e.look]),[40,14,-15,0,0]);
    await p.click('#presetMenu');await p.click('[data-drop="0"]');await p.click('[data-drop-confirm="0"]');
    assert.equal(await p.evaluate(()=>session.presets.length),1);
    assert.equal(await p.innerText('#presetCount'),await p.evaluate(()=>session.presets[0].name));
    await p.keyboard.press('Escape');
    await p.click('#libraryButton');await p.click('#folderList [data-remove="0"]');
    await p.click('#fly[data-menu=removeWorkspace] [data-act=dismiss]');
    await p.click('#folderList [data-remove="0"]');await p.click('#fly [data-confirm]');
    await p.waitForSelector('#welcome:visible');
  });
});

test('AI copy / Delete and menu confirm only the chosen local variant',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/variant-'));
  const dir=path.join(root,'Fotos'),bin=path.join(root,'Bin');
  fs.mkdirSync(dir);
  const source=path.join(dir,'Original.jpg');
  const original=fs.readFileSync('entwurf/fotos/3.jpg');
  fs.writeFileSync(source,original);
  await run('variant',async p=>{
    await p.click('#welcome [data-act=open]');
    await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await p.keyboard.press('Delete');
    assert(await p.isHidden('#confirmTrash'));
    await p.click('#grade');
    await p.click('[data-act=retouch]');
    await p.click('[data-example="0"]');
    await p.click('[data-act=generate]');
    await p.click('[data-act=acceptCopy]');
    await p.waitForSelector('#strip .active .variantLabel');
    await p.click('#strip .active',{button:'right'});
    assert(await p.isDisabled('#fly [data-act=copyPath]'));
    assert(await p.isEnabled('#fly [data-act=copyImage]'));
    assert(await p.isEnabled('#fly [data-act=shareImage]'));
    await p.click('#fly [data-act=trashPhoto]');
    assert.match(await p.innerText('#fly'),/Original-KI-01\.jpg/);
    await p.keyboard.press('Escape');
    await p.click('[data-act=pick]');
    await p.keyboard.press('Delete');
    await p.waitForSelector('#confirmTrash');
    assert.equal(await p.innerText('#fly'),'In den Papierkorb');
    assert.match(await p.getAttribute('#confirmTrash','aria-label'),/Original-KI-01\.jpg/);
    await shots(p,'KI-Papierkorb');
    const tile=await p.locator('#strip .tile.active').boundingBox();
    const popup=await p.locator('#fly').boundingBox();
    assert(Math.abs(tile.y-popup.y-popup.height-12)<2);
    assert(Math.abs(tile.x+tile.width/2-popup.x-popup.width/2)<2);
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(()=>project.photos.length),2);
    assert(!fs.existsSync(bin));
    await p.click('#rail [data-act=more]');
    await p.click('#fly [data-act=trashPhoto]');
    await p.click('#confirmTrash');
    await p.waitForFunction(()=>!busy&&project.photos.length===1&&!p.variant);
    assert.equal(await p.innerText('#name'),'Original.jpg');
    assert.deepEqual(fs.readFileSync(source),original);
    const staged=fs.readdirSync(bin);
    assert.equal(staged.length,1);
    assert.match(staged[0],/^Original-KI-01-.*\.jpg$/);
    assert(fs.statSync(path.join(bin,staged[0])).size>1000);
  },root);
  await run('variant-reopen',async p=>{
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await p.evaluate(()=>[p.name,project.photos.length]),['Original.jpg',1]);
    assert.equal(await p.locator('#strip .variantLabel').count(),0);
  },root);
});

test('Camera days / EXIF groups, individual selection, history and deliberate repeat',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/camera-days-')),dcim=path.join(root,'Camera','DCIM','100_FUJI');
  fs.mkdirSync(dcim,{recursive:true});
  fs.mkdirSync(path.join(root,'Export'));
  // All files have the same modification date, but three different DateTimeOriginal values.
  const names=['24','24','21','20','20'].map((day,i)=>{
    const name='DSCF000'+(i+1)+'.JPG',jpeg=fs.readFileSync(path.join(photos,i+1+'.jpg'));
    const exif=Buffer.concat([Buffer.from('45786966000049492a0008000000010069870400010000001a00000000000000010003900200140000002c00000000000000','hex'),
      Buffer.from('2026:12:'+day+' 14:30:00\0')]);
    fs.writeFileSync(path.join(dcim,name),Buffer.concat([jpeg.subarray(0,2),Buffer.from([255,225,0,exif.length+2]),exif,jpeg.subarray(2)]));
    return name;
  });
  await run('cameraDays',async p=>{
    await p.click('#startCamera');
    await p.waitForSelector('#cameraSync');
    assert.equal(await p.locator('#cameraDays [data-day]:checked').count(),3);
    assert.match(await p.innerText('[data-expand="0"]'),/24\. Dez.*2026/);
    await p.selectOption('#cameraLimit','1');
    assert.match(await p.innerText('#cameraSync'),/1 Foto kopieren/);
    await p.selectOption('#cameraLimit','none');
    assert(await p.isDisabled('#cameraSync'));
    await p.check('[data-day="1"]');
    await p.click('[data-expand="0"]');
    await p.check('[data-shot="0"]');
    assert(await p.evaluate(()=>document.querySelector('[data-day="0"]').indeterminate));
    assert.match(await p.innerText('#cameraSync'),/2 Fotos kopieren/);
    await p.click('#cameraSync');
    await p.waitForFunction(()=>!busy&&project?.photos.length===2);
    assert.deepEqual(await p.evaluate(()=>project.photos.map(f=>f.name).sort()),names.slice(1,3));
    await p.click('#sideCamera');
    await p.waitForSelector('#cameraSync');
    assert.match(await p.innerText('#cameraSync'),/3 Fotos kopieren/);
    assert(!(await p.isChecked('[data-day="1"]')));
    assert(await p.isChecked('[data-day="2"]'));
    await p.click('[data-expand="0"]');
    assert(!(await p.isChecked('[data-shot="0"]')));
    assert(await p.isChecked('[data-shot="1"]'));
    await shots(p,'Kamera-Tagesauswahl');
    await p.setViewportSize({width:1150,height:650});
    await p.waitForFunction(()=>{
      const menu=document.querySelector('#fly'),days=document.querySelector('#cameraDays');
      return menu.getBoundingClientRect().bottom<=innerHeight&&menu.scrollHeight<=menu.clientHeight&&
        days.scrollWidth<=days.clientWidth&&days.scrollHeight>days.clientHeight;
    });
    await p.check('[data-shot="0"]');
    assert.match(await p.innerText('#cameraNote'),/1 Foto wird erneut kopiert/);
    await p.selectOption('#cameraLimit','new');
    assert(!(await p.isChecked('[data-shot="0"]')));
    await p.selectOption('#cameraLimit','none');
    await p.check('[data-shot="0"]');
    await p.click('#cameraTarget');
    await p.waitForFunction(()=>!busy);
    assert.match(await p.innerText('#cameraSync'),/1 Foto kopieren/);
    await p.click('#cameraSync');
    await p.waitForFunction(()=>!busy&&project.photos.length===1);
    assert.equal(await p.evaluate(()=>project.photos[0].name),names[1]);
    assert.deepEqual(fs.readdirSync(dcim).sort(),names);
  },root);
});

test('Camera sync / only new photos, batch trash, restart and individual trash',async()=>{
  // Start without any workspaces even if a previous desktop test stopped mid-edit.
  const files=fs.mkdtempSync(path.resolve('output/camera-sync-'));
  const dcim=path.join(files,'Camera','DCIM','100_FUJI');
  fs.mkdirSync(dcim,{recursive:true});
  const photo=(i)=>fs.copyFileSync(path.join(photos,i+'.jpg'),path.join(dcim,'DSCF000'+i+'.JPG'));
  photo(1);photo(2);photo(3);
  fs.writeFileSync(path.join(dcim,'video.MOV'),'not a photo');
  await run('sync1',async p=>{
    await p.evaluate(()=>cameraProgress(97));
    await p.evaluate(()=>setCameraLevel(27,97,'DSCF0076.JPG'));
    assert.equal(await p.innerText('#syncProgress'),'Foto 28 von 97');
    assert.equal(await p.getAttribute('.syncPool','aria-valuenow'),'27');
    await shots(p,'Kamera-Fortschritt');
    await p.evaluate(()=>setCameraLevel(63,97,'DSCF0040.JPG'));
    await shots(p,'Kamera-Verlauf');
    await p.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await p.evaluate(()=>getComputedStyle($('.syncSurface')).animationName),'none');
    await p.emulateMedia({reducedMotion:'no-preference'});
    await p.evaluate(()=>hideMenu());
    await p.click('#startCamera');
    await p.waitForSelector('#cameraSync');
    assert.match(await p.innerText('#cameraSync'),/3 Fotos kopieren/);
    await shots(p,'Kamera');
    await p.click('#cameraSync');
    await p.waitForSelector('#grid .tile');
    assert.equal(await p.locator('#grid .tile').count(),3);
    assert(await p.evaluate(()=>project.photos.every(f=>f.imported)));
    await p.click('#grid [data-flag="2"][data-idx="0"]');
    await p.click('#grid [data-flag="2"][data-idx="1"]');
    await p.click('#filters [data-filter="2"]');
    await p.hover('#discardRow');await p.click('#trashBatch');
    await shots(p,'Papierkorb');
    await p.click('#fly [data-act=dismiss]');
    assert(!fs.existsSync(path.join(files,'Bin')));
    await p.hover('#discardRow');await p.click('#trashBatch');
    await p.click('#confirmTrash');
    await p.waitForFunction(()=>!busy&&project.photos.length===1);
    assert.equal(fs.readdirSync(path.join(files,'Bin')).length,2);
    assert.equal(fs.readdirSync(dcim).length,4);
    await p.click('#sideCamera');
    await p.waitForSelector('.cameraDone');
    assert.match(await p.innerText('.cameraDone'),/Alles abgeglichen/);
    await p.click('#fly [data-act=dismiss]');
  },files);
  photo(4);
  const file=path.join(dcim,'DSCF0004.JPG'),jpeg=fs.readFileSync(file);
  const xmp=Buffer.from('http://ns.adobe.com/xap/1.0/\0<rdf:Description photoshop:City="Berlin"/>');
  fs.writeFileSync(file,Buffer.concat([jpeg.subarray(0,2),Buffer.from([255,225,0,xmp.length+2]),xmp,jpeg.subarray(2)]));
  await run('sync2',async p=>{
    await p.click('#sideCamera');
    await p.waitForSelector('#cameraSync');
    assert.match(await p.innerText('#cameraSync'),/1 Foto kopieren/);
    await p.click('#cameraSync');
    await p.waitForFunction(()=>!busy&&project.photos[0].name==='DSCF0004.JPG');
    await p.click('#grid .tile');
    await p.waitForSelector('#picture:visible');
    await p.waitForFunction(()=>$('#shotPlace').textContent.includes('Berlin'));
    assert.match(await p.innerText('#shotSize'),/\d+ × \d+ px/);
    await p.keyboard.press('a');
    assert.equal(await p.getAttribute('[data-act=shotPick]','aria-pressed'),'true');
    await p.click('[data-act=shotReject]');
    assert.equal(await p.getAttribute('[data-act=shotReject]','aria-pressed'),'true');
    await p.keyboard.press('x');
    assert.equal(await p.getAttribute('[data-act=shotReject]','aria-pressed'),'false');
    await shots(p,'Bildinfo');
    await p.click('#shotInfo');
    assert.match(await p.innerText('#fly dl'),/Berlin/);
    await p.click('#fly [data-act=dismiss]');
    await p.setViewportSize({width:960,height:630});
    assert(await p.evaluate(()=>$('#shot').getBoundingClientRect().right<$('#film [data-act=prev]').getBoundingClientRect().left));
    await shots(p,'Bildinfo-Klein');
    await p.keyboard.press('Delete');
    await p.click('#confirmTrash');
    await p.waitForFunction(()=>!busy&&session.projects.length===1&&project.photos.length===1);
    assert(fs.existsSync(path.join(files,'Bin','DSCF0004.JPG')));
    assert.equal(fs.readdirSync(dcim).length,5);
  },files);
});

async function testPlacement(p){
  const area=()=>p.locator('#layerBox').boundingBox();
  const values=()=>p.evaluate(()=>[p.e.overlay_scale,p.e.overlay_x,p.e.overlay_y,historyOf(p).past.length]);
  const settle=()=>p.waitForFunction(()=>!painting&&!drag&&fullPreview?.key===JSON.stringify(p.e));
  await p.waitForSelector('#layerBox:visible');
  await settle();
  const before=await values(),r=await area();
  const stage=await p.locator('#stage').boundingBox();
  assert(r.width>100&&r.height>100&&r.x>=stage.x&&r.y>=stage.y);
  const midX=r.x+r.width/2,midY=r.y+r.height/2;
  await p.mouse.move(midX,midY);
  await p.mouse.down();
  await p.mouse.move(midX+35,midY-29,{steps:8});
  await p.mouse.up();
  await settle();
  const moved=await values();
  assert(moved[1]>before[1]&&moved[2]<before[2]);
  assert.equal(moved[0],before[0]);
  assert.equal(moved[3],before[3]+1);
  await p.keyboard.press('Control+z');
  assert.deepEqual(await values(),before);
  await p.keyboard.press('Control+y');
  assert.deepEqual(await values(),moved);
  await p.keyboard.press('Control+z');
  await settle();
  const handle=await p.locator('[data-corner=se]').boundingBox();
  const x=handle.x+handle.width/2,y=handle.y+handle.height/2;
  await p.mouse.move(x,y);await p.mouse.down();
  await p.mouse.move(x-r.width*.54,y-r.height*.54,{steps:12});
  await p.mouse.up();await settle();
  const resized=await values();
  console.log('Direct placement',before,moved,resized);
  assert(Math.abs(resized[0]-46)<.6);
  assert.equal(resized[3],before[3]+1);
  const small=await area();
  assert(small.width<r.width||small.height<r.height);
  // The frame shows only the intersection. Drag from the centre of the
  // actual layer, including the part cropped at the photo boundary.
  const layerCentre=()=>p.evaluate(()=>{
    const r=layerRect(textures.find(t=>t.id===p.e.overlay),p.e);
    const pic=$('#picture').getBoundingClientRect();
    return [pic.left+(r.x+r.width/2)*pic.width,pic.top+(r.y+r.height/2)*pic.height];
  });
  await p.mouse.move(...await layerCentre());
  await p.mouse.down();
  await p.mouse.move(midX,midY,{steps:5});
  await p.mouse.up();await settle();
  const centered=await values();
  const a=await area();
  assert(Math.abs(a.x+a.width/2-midX)<2&&Math.abs(a.y+a.height/2-midY)<2);
  // The ring outside the grip rotates, the inner square remains a resize handle.
  const hx=a.x+a.width+12,hy=a.y+a.height;
  assert.equal(await p.evaluate(([x,y])=>document.elementFromPoint(x,y).dataset.spin,[hx,hy]),'se');
  await p.mouse.move(hx,hy);await p.keyboard.down('Shift');await p.mouse.down();
  const t=26*Math.PI/180;
  await p.mouse.move(midX+(hx-midX)*Math.cos(t)-(hy-midY)*Math.sin(t),midY+(hx-midX)*Math.sin(t)+(hy-midY)*Math.cos(t),{steps:8});
  assert.equal(await p.innerText('#spinValue'),'30°');
  await p.mouse.up();await p.keyboard.up('Shift');await settle();
  assert.equal(await p.evaluate(()=>p.e.overlay_angle),30);
  assert.deepEqual((await values()).slice(0,3),centered.slice(0,3));
  await shots(p,'Overlay-Drehen');
  await p.keyboard.press('Control+z');await settle();
  assert.equal(await p.evaluate(()=>p.e.overlay_angle),0);
  await p.mouse.move(368,120);
  await shots(p,'Overlay-Platzieren');
  await p.mouse.move(midX,midY);await p.mouse.down();
  await p.mouse.move(midX+70,midY+32);
  await p.keyboard.press('Escape');
  await p.mouse.up();await settle();
  assert.deepEqual(await values(),centered);
  await p.mouse.move(midX,midY);
  await p.keyboard.down('Control');await p.mouse.wheel(0,-95);await p.keyboard.up('Control');
  await p.waitForFunction(()=>magnify>1.1);
  const z=await area();
  const [zx,zy]=await layerCentre();
  await p.mouse.move(z.x+z.width/2,z.y+z.height/2);await p.mouse.down();
  await p.mouse.move(z.x+z.width/2+17,z.y+z.height/2+14,{steps:4});
  await p.mouse.up();await settle();
  const [sx,sy]=await layerCentre();
  assert(Math.abs(sx-zx-17)<1.5&&Math.abs(sy-zy-14)<1.5);
  const shifted=await area();
  assert(Math.abs(shifted.y-z.y-14)<1.5);
  await p.click('[data-act=fit]');
  await p.click('#placement summary');
  const current=await values();
  assert(Math.abs(+await p.inputValue('#control-overlay_x')-current[1])<.06);
  await p.click('#placement summary');
  return current.slice(0,3);
}

async function closeNotice(p){
  await p.click('[data-act=closeDelivery]');
  await p.waitForSelector('#deliveryToast',{state:'detached'});
}
async function assertCorner(p,frame,button){
  await p.hover(button);await delay(220);
  const a=await p.locator(frame).boundingBox(),b=await p.locator(button).boundingBox();
  assert(Math.abs(a.x+a.width-b.x-b.width)<=1.01&&Math.abs(a.y-b.y)<=1.01);
  assert.equal(await p.locator(button).evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(232, 17, 35)');
}
async function assertDrawerClose(p){
  const [box,close,title]=await p.locator('dialog:has(.preferences)').evaluate(async drawer=>{
    await Promise.allSettled(drawer.getAnimations().map(anim=>anim.finished));
    return [drawer,drawer.querySelector('.dialogtitle [data-act=close]'),drawer.querySelector('#modalTitle')]
      .map(el=>el.getBoundingClientRect().toJSON());
  });
  assert(Math.abs(close.y+close.height/2-title.y-title.height/2)<1);
  assert(Math.abs(box.right-close.right-19)<1,JSON.stringify({box,close}));
  assert(close.y>box.y&&close.width===32&&close.height===32);
}
async function mockImmich(root){
  const seen=[],sentTags=[];
  const api=createServer(async (req,res)=>{
    const data=[];for await(const chunk of req)data.push(chunk);
    const body=Buffer.concat(data);
    const url=req.url;
    const tags=url==='/api/tags'?JSON.parse(body).tags:[];
    sentTags.push(...tags);
    seen.push([req.method,url,req.headers['x-api-key']==='fixture-pico',body.length]);
    const responses={
      '/api/server/version':{major:3,minor:0,patch:0},
      '/api/api-keys/me':{id:'pico-qa-'+path.basename(root),permissions:['asset.upload','tag.create','tag.asset']},
      '/api/assets':{id:'photo-'+seen.length,status:'created'},
      '/api/tags':tags.map((tag,i)=>({id:'tag'+i,name:tag})),
      '/api/tags/assets':{count:1}
    };
    if(!responses[url])res.statusCode=404;
    res.setHeader('content-type','application/json');res.end(JSON.stringify(responses[url]));
  });
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  return {api,seen,sentTags};
}
async function testImmich(p){
  const {api,seen,sentTags}=await mockImmich(files);
  try{
    await p.click('[data-act=settings]');
    await p.fill('#address','http://127.0.0.1:'+api.address().port);
    await p.fill('#secret','fixture-pico');await p.check('#http');
    await p.click('#credentials .primary');await p.waitForSelector('dialog',{state:'hidden'});
    await p.click('header [data-act=settings]');
    const saved=await p.inputValue('#address');
    assert(await p.isChecked('#http'));
    assert.equal(await p.inputValue('#secret'),'');
    await shots(p,'Immich-Gespeichert');
    for(const url of [saved+'/other',saved.replace('127.0.0.1','localhost'),saved.replace(/:\d+\//,':1/')]){
      await p.fill('#address',url);
      assert(!(await p.isChecked('#http')));
      assert(await p.locator('#secret').evaluate(el=>el.required));
      const error=await p.evaluate(address=>invoke('connect',{address,key:'',acceptHttp:true}).catch(String),url);
      assert.match(error,/API-Schlüssel für diese Adresse/);
    }
    await p.fill('#address',saved.replace('http:','https:'));
    assert(await p.isHidden('#warn'));
    await p.fill('#address',saved);
    assert(await p.isChecked('#http'));
    assert.equal(await p.innerText('#credentials .primary'),'Verbindung prüfen');
    await p.click('#credentials .primary');await p.waitForSelector('dialog',{state:'hidden'});
    for(let i=0;i<2;i++){
      await p.click('#share');await p.click('[data-act=import]');
      if(i){
        await p.waitForSelector('#immKnown');
        assert(!await p.isChecked('#immKnown'));
        assert.equal(await p.innerText('#fly .deliver'),'Schließen');
        await p.check('#immKnown');
      }
      await p.click('[data-act=transfer]');
      await p.waitForSelector('#deliveryToast.success');
      await p.mouse.move(330,310);
      assert.equal(await p.innerText('.deliveryHeadline'),i?'2 Fotos bereits in Immich':'2 Fotos an Immich übertragen');
      if(!i){
        assert.match(await p.innerText('#deliveryToast summary'),/Tags ergänzt/);
        await shots(p,'Immich-Toast');
      }
      await p.click('#deliveryToast summary');
      await p.waitForSelector('.results');
      await p.mouse.move(330,310);
      assert.match(await p.innerText('.results'),i?/schon übertragen/:/übertragen · Tags ergänzt/);
      assert.equal(await p.locator('#deliveryToast').evaluate(el=>getComputedStyle(el,'::after').animationPlayState),'paused');
      await p.keyboard.press('Escape');
      await p.waitForSelector('#deliveryToast',{state:'detached'});
      assert(await p.isVisible('#picture'));
    }
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.evaluate(()=>showDeliveryToast(false,'Testserver',[
      {f:{name:'Beispiel mit einem sehr langen Dateinamen <3>.jpg'},result:'Testfehler',failed:true}
    ],2));
    assert.match(await p.innerText('#deliveryToast.attention'),/1 Fehler · 2 offen/);
    assert.equal(await p.locator('#deliveryToast').evaluate(el=>el.getAnimations({subtree:true}).length),0);
    await p.click('#deliveryToast summary');
    assert.match(await p.innerText('.results'),/<3>.jpg/);
    await closeNotice(p);
    await p.emulateMedia({reducedMotion:'no-preference'});
    assert.deepEqual(seen.map(x=>x[1]),['/api/server/version','/api/api-keys/me','/api/server/version','/api/api-keys/me','/api/assets','/api/tags','/api/tags/assets','/api/assets']);
    assert(seen.every(x=>x[2]));
    assert.deepEqual(sentTags.sort(),['Küste','Sommer']);
    assert(seen.filter(x=>x[1]==='/api/assets').every(x=>x[3]>50000));
  }finally{api.close();api.closeAllConnections()}
}


async function testPreferences(p){
  await p.click('header [data-act=settings]');
  await p.click('[data-page=background]');
  await p.click('[data-accent="#72d9c1"]');
  assert.equal(await p.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),'#72d9c1');
  await p.click('[data-page=updates]');
  assert(!(await p.isChecked('#autoUpdate')));
  await shots(p,'Updates');
  await p.check('#autoUpdate');
  await p.click('#updateCheck');
  await p.waitForSelector('#updateInstall:visible');
  assert.match(await p.innerText('#updateState'),/1\.2\.3/);
  await p.click('#updateInstall');
  await p.waitForFunction(()=>document.querySelector('#updateState').textContent==='Testinstallation gestoppt');
  assert(await p.isEnabled('#updateCheck'));
  assert(await p.isChecked('#autoUpdate'));
  await p.click('[data-page=openai]');
  await p.waitForSelector('#openAISecret');
  assert.equal(await p.getAttribute('#openAISecret','type'),'password');
  await p.fill('#openAISecret','fixture-dummy');
  await p.click('#credentials .primary');
  await p.waitForSelector('#clearAI:visible');
  assert.equal(await p.inputValue('#openAISecret'),'');
  assert(!(await p.evaluate(()=>JSON.stringify(session))).includes('fixture-dummy'));
  await p.click('#clearAI');await p.waitForSelector('#clearAI',{state:'hidden'});
  await p.selectOption('#defaultVision','gpt-6.3-astra');
  await p.click('[data-page=export]');
  assert.equal(await p.inputValue('#jpegQuality'),'96');
  await p.fill('#jpegQuality','80');await p.click('#defaultQuality');
  assert.equal(await p.inputValue('#jpegQuality'),'96');
  await p.fill('#jpegQuality','88');
  await p.uncheck('#defaultTags');
  await p.click('[data-page=names]');
  await p.selectOption('#dateStyle','compact');await p.selectOption('#nameSeparator','-');
  assert.equal(await p.innerText('#dateExample'),'20260714-001-Sommer.jpg');
  await p.click('[data-page=openai]');
  assert.equal(await p.inputValue('#defaultVision'),'gpt-6.3-astra');
  await p.selectOption('#defaultVision','gpt-6.2-sol');
  await p.click('[data-page=export]');
  assert.equal(await p.inputValue('#jpegQuality'),'88');
  assert(!(await p.isChecked('#defaultTags')));
  await p.check('#defaultTags');await p.mouse.move(50,350);await shots(p,'Einstellungen');
  await assertDrawerClose(p);
  await p.keyboard.press('Escape');
}
async function testRename(p){
  const source=path.join(photos,'3.jpg'),bytes=fs.readFileSync(source);
  const other=path.join(photos,'4.jpg'),before=fs.readFileSync(other);
  await p.hover('#nameButton');
  await p.waitForFunction(()=>getComputedStyle(document.querySelector('.pen')).opacity==='1');
  await p.click('#nameButton');
  assert.equal(await p.inputValue('#newName'),'3');
  await p.fill('#newName','4');await p.press('#newName','Enter');
  await p.waitForSelector('#authError:not(:empty)');
  assert.deepEqual(fs.readFileSync(other),before);
  await p.fill('#newName','Abend am Meer');await p.click('#tidyName');
  await p.click('[data-prefix=date]');
  const next=await p.innerText('#fullName');
  assert.match(next,/^\d{8}-Abend-am-Meer\.jpg$/);
  await p.click('[data-prefix=number]');await p.click('[data-prefix=time]');
  assert.match(await p.innerText('#fullName'),/^\d{8}-\d{2}-\d{2}-004-Abend-am-Meer\.jpg$/);
  await p.click('[data-prefix=number]');await p.click('[data-prefix=time]');
  assert.equal(await p.innerText('#fullName'),next);
  await p.mouse.move(25,210);await shots(p,'Umbenennen');
  await p.click('#renameSubmit');await p.waitForSelector('dialog',{state:'hidden'});
  assert.equal(await p.innerText('#name'),next);
  assert(!fs.existsSync(source));assert.deepEqual(fs.readFileSync(path.join(photos,next)),bytes);
  await p.click('#nameButton');await p.click('#previousName');await p.press('#newName','Enter');
  await p.waitForSelector('dialog',{state:'hidden'});assert.deepEqual(fs.readFileSync(source),bytes);
  await p.click('#nameButton');await p.fill('#newName','Abbrechen');await p.mouse.click(15,370);
  await p.waitForSelector('dialog',{state:'hidden'});assert.equal(await p.innerText('#name'),'3.jpg');
}


async function testExportHover(p){
  await p.emulateMedia({reducedMotion:'no-preference'});
  const background=()=>p.locator('#share').evaluate(el=>getComputedStyle(el).backgroundImage);
  const orange=await background();
  assert.match(orange,/linear-gradient/);
  await p.hover('#share');
  const arrow=await p.locator('#share').evaluate(el=>{
    const motion=el.getAnimations({subtree:true}).find(a=>a.animationName==='exportBounce');
    if(!motion)return null;
    motion.pause();
    const [base,tray,arrow]=el.querySelectorAll('path');
    const top=path=>path.getBoundingClientRect().top;
    const observe=time=>{motion.currentTime=time;return [top(base),top(tray),top(arrow)]};
    return [observe(0),observe(154),observe(480)];
  });
  assert(arrow,'Export arrow animation missing');
  assert.deepEqual(arrow[0],arrow[2]);
  assert.deepEqual(arrow[0].slice(0,2),arrow[1].slice(0,2));
  assert(arrow[0][2]-arrow[1][2]>3);
  assert.equal(await background(),orange);
  await p.mouse.move(350,150);
  await p.emulateMedia({reducedMotion:'reduce'});await p.hover('#share');
  assert.equal(await p.locator('#share').evaluate(el=>el.getAnimations({subtree:true}).filter(a=>a.animationName==='exportBounce').length),0);
  assert.equal(await background(),orange);
  await p.mouse.move(350,150);await p.emulateMedia({reducedMotion:null});
}
async function testSliderCursor(p){
  const input=p.locator('#control-contrast'),cursor=p.locator('#sliderCursor');
  await input.evaluate(el=>Promise.all(el.closest('.controls').getAnimations().map(a=>a.finished)).then(()=>{}));
  const rect=await input.boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  const state=()=>cursor.getAttribute('data-state');
  assert.equal(await input.inputValue(),'0');
  await p.mouse.move(x-60,y);
  assert(await cursor.isVisible());
  assert.equal(await state(),'track');
  await p.mouse.move(x,y);
  assert.equal(await state(),'grip');
  assert.equal(await input.inputValue(),'0');
  await p.mouse.down();
  await p.mouse.move(x+55,y+25,{steps:5});
  assert.equal(await state(),'drag');
  const box=await cursor.boundingBox();
  assert(Math.abs(box.x+box.width/2-x-55)<2);
  assert(Math.abs(box.y+box.height/2-y)<2);
  await p.mouse.up();
  assert(await cursor.isHidden());
  assert(Number(await input.inputValue())>0);
  await p.keyboard.press('Control+z');
  assert.equal(await input.inputValue(),'0');
  await p.mouse.click(x-60,y);
  const jumped=Number(await input.inputValue());
  assert(jumped<0);
  await p.keyboard.press('ArrowRight');
  assert(await cursor.isHidden());
  assert.equal(Number(await input.inputValue()),jumped+1);
  await p.mouse.dblclick(x-60,y);
  assert.equal(await input.inputValue(),'0');
  await p.mouse.move(rect.x-25,y);
  assert(await cursor.isHidden());
}
async function testToolPreview(p){
  const done=async()=>{
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
    await p.waitForFunction(()=>!painting&&!pending&&!document.querySelector('#stage').classList.contains('unavailable')&&
      (mutedTool||fullPreview?.key===JSON.stringify(p.e)),null,{polling:50});
  };
  const fingerprint=async()=>{
    await done();
    return p.evaluate(()=>{
      const photo=document.querySelector('#photo'),ctx=surface(60,40).getContext('2d');
      ctx.drawImage(photo,0,0,60,40);
      return ctx.canvas.toDataURL();
    });
  };
  const state=()=>p.evaluate(()=>JSON.stringify([p.e,historyOf(p),revision]));
  const eye='[data-preview=mixer]';
  const original=await fingerprint();
  await p.click('[data-tab=basic]');
  await p.click('[data-group=curve]');
  await delay(350);
  const graph=p.locator('#curveGraph'),box=await graph.boundingBox();
  const at=(x,y)=>[box.x+(x+10)*box.width/275,box.y+(209-y*199/255)*box.height/219];
  await p.mouse.click(...at(63,45));
  await p.mouse.move(...at(195,180));await p.mouse.down();
  await p.mouse.move(...at(192,216),{steps:7});await p.mouse.up();
  assert.equal(await p.evaluate(()=>p.e.curve[0].length),4);
  assert.notEqual(await fingerprint(),original);
  assert(await p.evaluate(()=>{
    const table=curveTable(p.e.curve);
    return table.every(([r,g,b],i)=>r===g&&g===b&&(!i||r>=table[i-1][0]));
  }));
  await shots(p,'Gradationskurve');
  await p.keyboard.press('Control+z');
  assert.equal(await p.evaluate(()=>p.e.curve[0].length),3);
  await p.keyboard.press('Control+y');
  await p.click('[data-curve-channel="1"]');
  await p.mouse.click(...at(130,166));
  assert(await p.evaluate(()=>curveTable(p.e.curve)[128][0]>curveTable(p.e.curve)[128][1]));
  await p.keyboard.press('Delete');
  assert.equal(await p.evaluate(()=>p.e.curve[1]),null);
  await p.click('[data-reset-group=curve]');
  assert.equal(await fingerprint(),original);
  await p.click('[data-tab=basic]');
  assert(!await p.isVisible('[data-preview=light]'));
  await p.locator('[data-k=ev]').fill('32');
  const light=await fingerprint();
  assert(light!==original);
  await p.click('[data-tab=tones]');await p.click('[data-band="5"]');
  await p.locator('[data-k=s5]').fill('-90');
  await p.click('[data-band="2"]');
  const resetBand=p.locator('[data-act=bandreset]');
  assert.equal(await resetBand.getAttribute('aria-label'),'Gelb zurücksetzen');
  assert.equal(await resetBand.innerText(),'');
  assert(await resetBand.locator('svg').isVisible());
  assert(await resetBand.isDisabled());
  await p.locator('[data-k=h2]').fill('10');
  await resetBand.click();
  assert.deepEqual(await p.evaluate(()=>[p.e.h2,p.e.s5]),[0,-90]);
  await p.locator('[data-k=h2]').fill('28');
  await p.locator('[data-k=s2]').fill('74');
  await p.locator('[data-k=l2]').fill('-47');
  const mixed=await fingerprint(),saved=await state();
  assert(mixed!==light);
  await p.mouse.move(350,150);await shots(p,'Werkzeug-Auge');
  await p.click(eye);
  assert.equal(await p.getAttribute(eye,'aria-pressed'),'true');
  assert((await fingerprint())===light,'Preview must omit every mixer band and keep exposure');
  assert.equal(await p.innerText('#before'),'Ohne Farbmischer');
  assert.equal(await state(),saved);
  await p.mouse.move(350,150);await shots(p,'Ohne-Farbmischer');
  await p.click(eye);assert((await fingerprint())===mixed);
  await p.hover(eye);await p.mouse.down();await delay(320);
  assert((await fingerprint())===light);
  await p.mouse.move(350,150);await p.mouse.up();
  assert((await fingerprint())===mixed);
  await p.focus(eye);await p.keyboard.press('Space');assert((await fingerprint())===light);
  await p.keyboard.press('Escape');
  assert((await fingerprint())===mixed);
  assert.equal(await state(),saved);
  await p.click(eye);await p.click('#share');
  assert.equal(await p.evaluate(()=>mutedTool),'');
  assert((await fingerprint())===mixed);
  await p.keyboard.press('Escape');
  await p.click('[data-reset-group=mixer]');assert(!await p.isVisible(eye));
  assert((await fingerprint())===light);
  await p.click('[data-tab=basic]');await p.click('[data-reset-group=light]');
  assert((await fingerprint())===original);
  console.log('Isolated group preview, pointer, keyboard, history and reset OK');
}

async function testCreative(p){
  const click=s=>p.click(s);
  const settle=async()=>{
    await delay(120);
    await p.waitForFunction(()=>!painting&&!pending&&!$('#stage').classList.contains('unavailable'));
    await p.mouse.move(350,150);
  };
  await click('[data-tab=creative]');
  assert.equal(await p.locator('#right section').count(),6);
  assert(!await p.evaluate(()=>changed(p.e)));
  await p.selectOption('#ageStyle','7');
  assert.deepEqual(await p.evaluate(()=>[p.e.aging,p.e.age_style]),[85,7]);
  await settle();await shots(p,'Bildalterung');
  await click('[data-pattern]');
  assert.equal(await p.evaluate(()=>p.e.age_seed),138);
  await p.keyboard.press('Control+z');
  assert.equal(await p.evaluate(()=>p.e.age_seed),137);
  await click('[data-reset-group=aging]');
  await click('[data-group=aura]');
  await click('[data-aura="1"]');
  await settle();await shots(p,'Aura');
  assert.equal(await p.evaluate(()=>p.e.aura),85);
  await click('[data-reset-group=aura]');
  await click('[data-group=skylight]');
  await p.locator('[data-k=skylight_correction]').fill('-80');
  await settle();
  assert.deepEqual(await p.evaluate(()=>[p.e.skylight,p.e.skylight_correction]),[35,-80]);
  await click('[data-reset-group=skylight]');
  await click('[data-group=bleach]');
  await p.locator('[data-k=bleach_local]').fill('60');
  await p.locator('[data-k=bleach_sat]').fill('-12');
  await settle();await shots(p,'Bleach');
  assert.deepEqual(await p.evaluate(()=>[p.e.bleach,p.e.bleach_local,p.e.bleach_sat]),[35,60,-12]);
  await click('[data-reset-group=bleach]');
  assert(!await p.evaluate(()=>changed(p.e)));
  await click('[data-group=gradient]');
  await click('[data-direction="0"]');
  await p.locator('[data-k=gradient]').fill('90');
  await settle();await shots(p,'Verlauf');
  assert(await p.evaluate(()=>{
    const c=$('#photo'),ctx=c.getContext('2d'),old=surface(c.width,c.height),oc=old.getContext('2d');
    oc.drawImage(currentImage,0,0);
    const sum=(c,y)=>c.getImageData(0,y,old.width,1).data.reduce((s,n,i)=>s+(i%4===3?0:n),0);
    return sum(ctx,0)<sum(oc,0)*.16 && Math.abs(sum(ctx,c.height-2)/sum(oc,c.height-2)-1)<.06;
  }));
  await click('[data-direction="270"]');
  await click('[data-ink="#ff995e"]');
  assert.deepEqual(await p.evaluate(()=>[p.e.grad_angle,gradHex(p.e)]),[270,'#ff995e']);
  await p.locator('#gradColor').evaluate(el=>{
    el.value='#b84512';for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
  });
  assert.equal(await p.evaluate(()=>gradHex(p.e)),'#b84512');
  assert(await p.locator('.gradientColors label').evaluate(label=>{
    const a=label.getBoundingClientRect(),b=label.querySelector('svg').getBoundingClientRect();
    return Math.abs(a.left+a.right-b.left-b.right)<.1&&Math.abs(a.top+a.bottom-b.top-b.bottom)<.1;
  }));
  await p.keyboard.press('Control+z');
  assert.equal(await p.evaluate(()=>gradHex(p.e)),'#ff995e');
  await click('[data-tab=basic]');
  assert(await p.locator('[data-tab=creative].hasChanges').isVisible());
  await click('[data-tab=creative]');await click('[data-group=gradient]');
  await click('[data-reset-group=gradient]');
  assert(await p.evaluate(()=>!changed(p.e)));
  await click('#grade');await click('[data-idea="4"]');await click('#analyzeLook');
  await p.waitForSelector('#applyGrade:enabled');
  assert.equal(await p.locator('[data-apply-key]').count(),3);
  await p.locator('#gradeMix').fill('50');
  await p.waitForSelector('#applyGrade:enabled');
  assert.deepEqual(await p.evaluate(()=>[gradeJob.patch.aging,gradeJob.patch.age_style,gradeJob.patch.grad_angle,gradeJob.patch.grad_b]),[40,3,180,72]);
  await click('[data-split="50"]');await shots(p,'Kreativ-KI');
  await p.uncheck('[data-apply-key=aura]');await p.waitForSelector('#applyGrade:enabled');
  await click('#applyGrade');
  assert.deepEqual(await p.evaluate(()=>[activeTab(),group,p.e.aging,p.e.age_style,p.e.aura,p.e.gradient,p.e.grad_b]),['creative','aging',40,3,0,30,72]);
  await p.keyboard.press('Control+z');
  assert(await p.evaluate(()=>!changed(p.e)));
  await click('[data-tab=basic]');
  console.log('Creative controls and AI OK');
}

async function testSurround(p){
  const before=await p.evaluate(()=>document.querySelector('#photo').toDataURL());
  assert.equal(await p.getAttribute('#surround','data-mode-bg'),'solid');
  assert.equal(await p.locator('#surround').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(32, 32, 35)');
  assert.equal(await p.locator('#rail .hasTags').evaluate(el=>getComputedStyle(el).color),'rgb(255, 178, 203)');
  assert(await p.evaluate(()=>{
    const rail=document.querySelector('#rail'),grade=rail.lastElementChild;
    const r=rail.getBoundingClientRect(),g=grade.getBoundingClientRect();
    const radius=el=>parseFloat(getComputedStyle(el).borderBottomLeftRadius);
    return Math.abs((r.bottom-g.bottom)-(g.left-r.left))<.1&&Math.abs(radius(rail)-radius(grade)-(g.left-r.left))<.1;
  }));
  for(const id of ['picture','photo','guides','mask']){
    assert.equal(await p.locator('#'+id).evaluate(el=>getComputedStyle(el).borderRadius),'0px');
  }
  await p.click('#rail [data-act=more]');await p.click('#fly [data-act=background]');
  await p.click('#fly [data-tone=slate]');
  assert.equal(await p.locator('#surround').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(50, 50, 54)');
  await shots(p,'Hintergrund');
  await p.click('#fly [data-background=checker]');
  assert(await p.locator('#surround').evaluate(el=>getComputedStyle(el,'::after').backgroundImage.includes('conic-gradient')));
  await p.click('#fly [data-background=blur]');
  assert(await p.locator('#ambience').evaluate(el=>el.width===160&&getComputedStyle(el).filter.includes('blur(')&&getComputedStyle(el).objectFit==='cover'));
  assert(!(await p.locator('#surround').evaluate(el=>getComputedStyle(el,'::after').backgroundImage.includes('conic-gradient'))));
  await p.keyboard.press('Escape');
  await p.click('header [data-act=settings]');await p.click('[data-page=background]');
  assert.equal(await p.getAttribute('#prefPanel [data-background=blur]','aria-pressed'),'true');
  await p.click('#prefPanel [data-background=solid]');
  assert.equal(await p.getAttribute('#prefPanel [data-tone=slate]','aria-pressed'),'true');
  await shots(p,'Hintergrund-Einstellungen');
  await p.click('#prefPanel [data-background=blur]');await p.keyboard.press('Escape');
  assert(await p.evaluate(before=>before===document.querySelector('#photo').toDataURL()&&!changed(p.e),before));
}

test('Face points / insert, pull, cancel, remove, undo and reopen',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/face-points-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  const dest=path.join(root,'Export');fs.mkdirSync(dest);
  fs.copyFileSync('tests/astronaut.png',path.join(root,'Fotos','astronaut.png'));
  let saved;
  const shape=p=>p.evaluate(()=>engineEdit(p,p.e).face_contours[0]);
  await run(1,async p=>{
    await p.click('#welcome [data-act=open]');await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');await p.click('[data-tab=basic]');
    await p.click('[data-group=faces]');await p.click('#detectFaces');
    await p.waitForSelector('[data-face="0"]');
    const box=await p.locator('#picture').boundingBox();
    const screen=([x,y])=>[box.x+x*box.width,box.y+y*box.height];
    const original=await shape(p);
    const [x,y]=screen(original[0].map((v,i)=>(v+original.at(-1)[i])/2));
    await p.mouse.dblclick(x,y);
    await p.waitForSelector('#faceHint .facePin:visible');
    const inserted=await shape(p);
    assert.equal(inserted.length,37);
    const same=(a,b)=>a.length===b.length&&a.every((point,i)=>point.every((v,j)=>Math.abs(v-b[i][j])<1e-8));
    assert(same(inserted.slice(0,36),original));
    await p.mouse.down();await p.mouse.move(x,y-23,{steps:6});await p.mouse.up();
    const pulled=await shape(p);
    assert(Math.abs(screen(pulled[36])[1]-y+23)<2);
    assert(pulled[0][1]<original[0][1]);
    assert.deepEqual(pulled[18],original[18]);
    await p.mouse.down();await p.mouse.move(x+8,y-7,{steps:3});
    await p.keyboard.press('Escape');await p.mouse.up();
    assert.deepEqual(await shape(p),pulled);
    await p.keyboard.press('Control+z');assert.deepEqual(await shape(p),inserted);
    await p.keyboard.press('Control+y');assert.deepEqual(await shape(p),pulled);
    await p.mouse.dblclick(...screen(pulled[36]));
    assert(same(await shape(p),original));
    await p.keyboard.press('Control+z');
    const [a,b]=screen(pulled[8]);
    await p.mouse.click(a,b);await p.mouse.down();await p.mouse.move(a+12,b,{steps:5});await p.mouse.up();
    saved=await shape(p);
    assert.equal(saved.length,38);
    assert.deepEqual(saved.at(-1),pulled.at(-1));
    await p.waitForFunction(()=>!painting&&fullPreview?.key===JSON.stringify(p.e));
    await p.hover('[data-face="0"]');
    assert.equal(await p.locator('#faceHint .facePin:visible').count(),2);
    await shots(p,'Gesichtspunkte');
    await p.mouse.dblclick(...screen(saved.at(-1)));
    assert.equal((await shape(p)).length,37);
    await p.keyboard.press('Control+z');
    assert.deepEqual(await shape(p),saved);
    const [cx,cy]=screen(await p.evaluate(()=>engineEdit(p,p.e).face_regions[0]));
    await p.mouse.move(cx,cy);await p.mouse.down();await p.mouse.move(cx+12,cy-5,{steps:4});await p.mouse.up();
    const shifted=await shape(p);
    assert(shifted.every((v,i)=>Math.abs((v[0]-saved[i][0])*box.width-12)<1));
    await p.keyboard.press('Control+z');
    const [bx,by]=screen(saved[19]);
    await p.mouse.move(bx,by);await p.mouse.down();await p.mouse.move(bx,by+12,{steps:4});await p.mouse.up();
    assert(screen((await shape(p)).at(-1))[1]<screen(saved.at(-1))[1]-2);
    await p.keyboard.press('Control+z');
    assert.deepEqual(await shape(p),saved);
    await p.click('#picture',{button:'right'});
    await p.click('#fly [data-act=export]');await p.click('#fly [data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');
    assert.equal(fs.readdirSync(dest).length,1);
  },root);
  await run(2,async p=>{
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await shape(p),saved);
    assert.equal(await p.evaluate(()=>p.e.faces[0].pins.length),2);
    await p.click('[data-tab=basic]');await p.click('[data-group=faces]');
    await p.click('[data-reset-group=faces]');await p.click('#manualFace');
    const box=await p.locator('#picture').boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await p.mouse.click(x,y);
    await p.mouse.dblclick(x+Math.min(box.width,box.height)*.1,y);
    assert.equal((await shape(p)).length,37);
    await p.mouse.dblclick(x+Math.min(box.width,box.height)*.1,y);
    assert.equal((await shape(p)).length,0);
  },root);
});

test('KI-Fokus / stable brush panel, soft portrait and 1:1 comparison',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/brush-')),dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  await run('brush',async page=>{
    const data=await page.evaluate(async src=>{
      const photo=new Image();photo.src=src;await photo.decode();
      const c=surface(2520,2328),ctx=c.getContext('2d');
      ctx.filter='blur(4px)';ctx.drawImage(photo,123,31,210,194,0,0,c.width,c.height);
      return c.toDataURL('image/jpeg',.98).split(',')[1];
    },'data:image/png;base64,'+fs.readFileSync('tests/astronaut.png').toString('base64'));
    fs.writeFileSync(path.join(dir,'Portrait.jpg'),Buffer.from(data,'base64'));
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');await page.click('[data-tab=mask]');
    await page.locator('#brush').fill('40');
    const stroke=async(x,y)=>{
      const rect=await page.locator('#picture').boundingBox();
      await page.mouse.move(rect.x+x*rect.width,rect.y+y*rect.height);
      await page.mouse.down();await page.mouse.move(rect.x+(x+.03)*rect.width,rect.y+y*rect.height,{steps:4});
      await page.mouse.up();
    };
    await stroke(.44,.35);
    await page.waitForSelector('#maskLayers');
    await page.setViewportSize({width:980,height:620});
    await page.locator('[data-tool=erase]').scrollIntoViewIfNeeded();
    const panel=await page.evaluateHandle(()=>({
      controls:$('#right .controls'),brush:$('#brush'),tile:$('#maskLayers canvas'),scroll:$('#right').scrollTop,
      mask:$('#maskLayers canvas').toDataURL()
    }));
    await page.click('[data-tool=erase]');await stroke(.4,.35);
    assert(await page.evaluate(old=>old.mask!==old.tile.toDataURL()&&p.e.mask[1].erase,panel));
    await page.click('[data-tool=add]');await stroke(.44,.35);
    await page.keyboard.press('Control+z');await page.keyboard.press('Control+y');
    await page.click('[data-act=overlay]');await page.click('[data-act=overlay]');
    assert(await page.evaluate(old=>old.brush===$('#brush')&&old.controls===$('#right .controls')&&
      old.tile===$('#maskLayers canvas')&&old.scroll===$('#right').scrollTop&&p.e.mask.length===3&&
      !p.e.mask[2].erase&&!$('#mask').hidden,panel));
    await page.setViewportSize({width:1340,height:820});
    await page.click('[data-restore-focus=defocus]');
    await page.locator('#control-local_strength').fill('100');
    const settled=()=>page.waitForFunction(()=>!painting&&!pending&&frame?.edit&&fullPreview?.key===JSON.stringify(p.e));
    await settled();
    const sample=()=>page.evaluate(()=>{
      const ctx=surface(630,582).getContext('2d');
      ctx.imageSmoothingQuality='high';ctx.drawImage($('#photo'),0,0,630,582);
      return Array.from(ctx.getImageData(215,160,140,80).data);
    });
    const fine=await sample();
    await page.click('[data-act=wideFocus]');await settled();
    assert.equal(await page.getAttribute('[data-act=wideFocus]','aria-pressed'),'true');
    const wide=await sample();
    const difference=wide.reduce((acc,v,i)=>acc+Math.abs(v-fine[i]),0)/wide.length;
    console.log('Quarter-size mean channel difference',difference);
    assert(difference>.3);
    assert(await page.evaluate(()=>$('#right').scrollHeight<=$('#right').clientHeight+1));
    await shots(page,'Fokus-Breit');
    await page.click('[data-act=focusZoom]');
    await page.waitForFunction(()=>$('#detailPhoto')?.naturalWidth===2520);
    assert.equal(await page.innerText('#zoomText'),'100 %');
    const after=await page.locator('#detailPhoto').elementHandle();
    await page.click('[data-preview=kiFocus]');
    await page.waitForFunction(()=>mutedTool==='kiFocus'&&$('#detailPhoto')?.naturalWidth===2520);
    assert(await page.evaluate(after=>after!==$('#detailPhoto'),after));
    await page.keyboard.press('Escape');
    await page.waitForFunction(after=>after===$('#detailPhoto'),after);
    await page.click('[data-act=focusZoom]');
    assert(await page.evaluate(()=>magnify===1&&!$('#detailPhoto')&&p.e.local_wide));
  },root);
});

test('KI-Fokus / person, comparison, strength, independent layers and restore',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/focus-'));
  const dest=path.join(root,'Export'),photos=path.join(root,'Fotos');
  fs.mkdirSync(dest);fs.mkdirSync(photos);
  fs.copyFileSync('tests/astronaut.png',path.join(photos,'Test.png'));
  const wait=page=>page.waitForFunction(()=>!painting&&!pending&&frame?.edit&&fullPreview?.key===JSON.stringify(p.e));
  const version=page=>page.evaluate(()=>document.querySelector('#photo').toDataURL());
  await run('focus',async page=>{
    await page.evaluate(()=>setPref('hardware','npu'));
    await page.click('#welcome [data-act=open]');await page.click('#grid [data-go="0"]');
    await page.waitForSelector('#picture:visible');
    await page.click('[data-tab=mask]');
    await page.click('[data-act=suggest]');
    await page.click('[data-use=defocus]');
    await wait(page);
    assert.equal(await page.evaluate(()=>engineEdit(p,p.e).focus_device),'npu');
    assert.equal(await page.inputValue('#control-local_strength'),'55');
    assert(await page.isHidden('#mask'));
    const restored=await version(page);
    await shots(page,'KI-Fokus');
    await page.click('[data-preview=kiFocus]');
    await page.waitForFunction(()=>!painting&&mutedTool==='kiFocus'&&frame?.edit?.local_strength===0);
    const before=await version(page);
    assert(before!==restored);
    await page.keyboard.press('Escape');
    await wait(page);
    assert((await version(page))===restored);
    await page.locator('#control-local_strength').fill('0');await wait(page);
    assert((await version(page))===before);
    assert.equal(await page.evaluate(()=>changed(p.e)),false);
    await page.locator('#control-local_strength').fill('72');
    await page.click('[data-restore-focus=motion]');await wait(page);
    assert.equal(await page.inputValue('#control-local_strength'),'72');
    assert((await version(page))!==restored);
    await page.click('[data-act=wideFocus]');
    await page.click('[data-act=blur]');
    assert.equal(await page.locator('#control-local_strength').count(),0);
    await page.keyboard.press('Control+z');
    await page.click('[data-mask-layer=bg_local]');
    await page.click('[data-restore-focus=defocus]');
    await page.locator('#control-bg_local_strength').fill('30');
    await page.click('[data-mask-eye=bg_local]');
    await wait(page);
    assert.deepEqual(await page.evaluate(()=>engineEdit(p,p.e).mask_layers),
      [{ev:0,contrast:0,sat:0,detail:0,focus:'motion',strength:72,wide:true},{}]);
    await page.setViewportSize({width:948,height:620});
    assert(await page.evaluate(()=>$$('#right, .focusTools, .focusTitle').every(el=>el.scrollWidth<=el.clientWidth+1)));
  },root);
  await run('focusRestore',async page=>{
    await page.waitForSelector('#picture:visible');
    assert(await page.evaluate(()=>p.e.local_wide&&!p.e.bg_local_wide));
    assert.deepEqual(await page.evaluate(()=>[p.e.local_focus,p.e.local_strength,p.e.bg_local_focus,p.e.bg_local_strength,p.e.bg_local_off]),['motion',72,'defocus',30,true]);
    await page.click('#picture',{button:'right'});
    await page.click('#fly [data-act=export]');await page.check('#exportTiff');
    await page.click('#fly [data-act=transfer]');
    await page.waitForSelector('#deliveryToast.success');
    assert(fs.statSync(path.join(dest,'Test-PicO.tif')).size>=512*512*3);
    assert.deepEqual(fs.readFileSync(path.join(photos,'Test.png')),fs.readFileSync('tests/astronaut.png'));
  },root);
});

test('Local person mask / real model, brush, crop and persistence',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/portrait-'));
  fs.mkdirSync(path.join(root,'Fotos'));
  const dest=path.join(root,'Export');
  fs.mkdirSync(dest);
  fs.copyFileSync('tests/astronaut.png',path.join(root,'Fotos','astronaut.png'));
  await run(1,async p=>{
    await p.click('#welcome [data-act=open]');
    await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await p.click('[data-tab=basic]');
    await p.click('[data-group=faces]');
    await p.click('#detectFaces');
    await p.waitForSelector('[data-face="0"]');
    assert.equal(await p.locator('[data-face]').count(),1);
    const [x,y,d]=await p.evaluate(()=>engineEdit(p,p.e).face_regions[0]);
    assert(Math.abs(x-.44)<.05&&Math.abs(y-.22)<.05&&d>.13&&d<.27);
    const contour=()=>p.evaluate(()=>engineEdit(p,p.e).face_contours[0]);
    const shape=await contour();
    assert.equal(shape.length,36);
    await p.hover('[data-face="0"]');
    await p.waitForSelector('#faceHint.traced polygon:visible');
    await shots(p,'Gesichtskontur');
    const box=await p.locator('#picture').boundingBox();
    const px=box.x+x*box.width,py=box.y+y*box.height;
    await p.mouse.move(px,py);await p.mouse.down();
    await p.mouse.move(px+20,py+5,{steps:5});await p.mouse.up();
    const moved=await contour();
    assert.equal(moved.length,36);
    assert(Math.abs((moved[8][0]-shape[8][0])*box.width-20)<1);
    await p.locator('#control-face_size').fill('119');
    assert.deepEqual(await contour(),moved);
    assert(await p.evaluate(()=>engineEdit(p,p.e).face_feathers[0]<.18));
    // Older saved contours must still render as originally edited.
    const legacy=await p.evaluate(()=>engineEdit(p,{...p.e,faces:p.e.faces.map(({fitted,...old})=>old)}).face_contours[0]);
    assert(Math.abs((legacy[8][0]-legacy[28][0])/(shape[8][0]-shape[28][0])-1.19)<.01);
    await p.locator('#control-face_size').fill('80');
    const smaller=await contour();
    assert(Math.abs((smaller[8][0]-smaller[28][0])/(shape[8][0]-shape[28][0])-.8)<.01);
    await p.click('[data-reset-group=faces]');
    await p.click('[data-tab=mask]');
    await p.click('[data-act=suggest]');
    await p.waitForSelector('.aiPreview');await shots(p,'Personenmaske');
    assert.equal(await p.evaluate(()=>p.e.mask.length),0);
    await p.click('[data-use=background]');
    assert.deepEqual(await p.evaluate(()=>[p.e.mask[0].matte.length,p.e.invert,p.e.local,p.e.bg_local]),[49152,false,0,-45]);
    assert(await p.isVisible('[data-mask-layer=bg_local][aria-pressed=true]'));
    await p.waitForFunction(()=>{
      const m=document.querySelector('#mask');
      const alpha=(x,y)=>m.getContext('2d').getImageData(m.width*x,m.height*y,1,1).data[3];
      return !m.hidden&&alpha(.44,.25)<20&&alpha(.85,.08)>230;
    });
    await p.click('#picture');
    assert.equal(await p.evaluate(()=>p.e.mask.length),2);
    assert.equal(await p.evaluate(()=>p.e.mask[1].erase),true);
    await p.locator('[data-k=bg_local_ev]').fill('-80');
    await p.click('[data-mask-layer=local]');
    await p.locator('[data-k=local_ev]').fill('12');
    await p.locator('[data-k=local_sat]').fill('20');
    await p.click('[data-act=focus]');
    await shots(p,'Maskenebenen');
    const viewport=p.viewportSize()||await p.evaluate(()=>({width:innerWidth,height:innerHeight}));
    await p.setViewportSize({width:948,height:620});
    assert(await p.evaluate(()=>$$('#maskLayers, .maskRow, [data-mask-layer], #right').every(el=>el.scrollWidth<=el.clientWidth+1)));
    await p.setViewportSize(viewport);
    await p.click('[data-mask-eye=bg_local]');
    assert.deepEqual(await p.evaluate(()=>engineEdit(p,p.e).mask_layers),[
      {ev:12,detail:45,contrast:0,sat:20},{}
    ]);
    await p.keyboard.press('Control+z');
    assert.equal(await p.evaluate(()=>p.e.bg_local_off),false);
    await p.click('[data-tab=crop]');await p.click('[data-ratio="2"]');
    await p.locator('[data-k=angle]').fill('32');
  },root);
  await run(2,async p=>{
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await p.evaluate(()=>[p.e.mask.length,p.e.mask[0].matte.length,p.e.angle]),[2,49152,32]);
    assert.deepEqual(await p.evaluate(()=>[p.e.local_ev,p.e.bg_local_ev,p.e.local,p.e.bg_local]),[12,-80,45,-45]);
    await p.click('[data-tab=mask]');
    await p.click('[data-act=suggest]');await p.waitForSelector('.aiPreview');
    await p.click('dialog [data-act=close]');
    assert.equal(await p.evaluate(()=>p.e.mask.length),2);
    await p.click('[data-act=clearMask]');
    assert.deepEqual(await p.evaluate(()=>[p.e.mask.length,p.e.local_ev,p.e.bg_local_ev,p.e.bg_local]),[0,0,0,0]);
    await p.click('[data-act=suggest]');await p.click('[data-use=layers]');
    assert.deepEqual(await p.evaluate(()=>[p.e.mask.length,p.e.local,p.e.bg_local]),[1,0,0]);
    const samples=jpeg=>p.evaluate(async jpeg=>{
      const img=jpeg?new Image():await getImage(p,1800,p.e);
      if(jpeg){img.src='data:image/jpeg;base64,'+jpeg;await img.decode()}
      const c=surface(img.width,img.height),g=c.getContext('2d');
      g.drawImage(img,0,0);
      return [[.44,.25],[.85,.08]].map(([x,y])=>g.getImageData(c.width*x,c.height*y,1,1).data[1]);
    },jpeg);
    const before=await samples();
    await p.locator('[data-k=local_ev]').fill('70');
    await p.click('[data-mask-layer=bg_local]');
    await p.locator('[data-k=bg_local_ev]').fill('-100');
    const after=await samples();
    assert(after[0]>before[0]&&after[1]<before[1],JSON.stringify({before,after}));
    await p.click('#picture',{button:'right'});
    await p.click('#fly [data-act=export]');await p.click('#fly [data-act=transfer]');
    await p.waitForSelector('#deliveryToast.success');
    const [file]=fs.readdirSync(dest);
    const output=await samples(fs.readFileSync(path.join(dest,file),'base64'));
    assert(output[0]>before[0]&&output[1]<before[1],JSON.stringify({before,output}));
    assert.deepEqual(await p.evaluate(()=>{
      const old=restoreEdit({mask:p.e.mask,invert:true,local:-40});
      return [old.local,old.bg_local,old.invert,changed(old),changed(restoreEdit({mask:[],local:-45}))];
    }),[0,-40,false,true,false]);
  },root);
});

async function testFineAnimation(p){
  await p.waitForSelector('#looks img');
  const stats=await p.evaluate(async()=>{
    const gallery=$('#looks'),controls=$('#fineControls'),btn=$('[data-act=fine]');
    const job=lookJob,thumbnail=gallery.querySelector('img');
    gallery.scrollTop=42;
    const offset=gallery.scrollTop;
    const run=async()=>{
      btn.click();
      const animation=controls.getAnimations().find(a=>a.id==='fineToggle');
      const heights=[];
      if(animation){
        animation.pause();
        for(const t of [0,90,240]){
          animation.currentTime=t;
          heights.push(controls.getBoundingClientRect().height);
        }
        animation.finish();
      }
      await Promise.all(gallery.getAnimations().map(anim=>anim.finished));
      return heights;
    };
    const opened=await run(),closed=await run();
    btn.click();btn.click();btn.click();
    await Promise.all(controls.getAnimations().map(a=>a.finished));
    return {opened,closed,same:gallery===$('#looks')&&thumbnail===gallery.querySelector('img')&&lookJob===job,
      position:gallery.scrollTop===offset,expanded:btn.ariaExpanded==='true'&&!controls.inert};
  });
  const [a,b,c]=stats.opened,[d,e,f]=stats.closed;
  assert(a===0&&b>a&&b<c&&d>e&&e>f&&f===0);
  assert(stats.same&&stats.position&&stats.expanded);
  await p.emulateMedia({reducedMotion:'reduce'});
  await p.click('[data-act=fine]');
  assert(await p.evaluate(()=>$('#fineControls').inert&&!$('#fineControls').clientHeight&&!$('#fineControls').getAnimations().length));
  await p.click('[data-act=fine]');
  await p.emulateMedia({reducedMotion:'no-preference'});
}

async function testWindowButtons(p){
  const viewport=p.viewportSize()||await p.evaluate(()=>({width:innerWidth,height:innerHeight}));
  for(const [width,height] of [[1920,920],[948,620]]){
    await p.setViewportSize({width,height});
    await p.mouse.move(width-1,0);
    await delay(240);
    const sizes=await p.evaluate(()=>[...document.querySelectorAll('#windowBar button')].map(button=>{
      const shape=getComputedStyle(button,'::before');
      return {width:parseFloat(shape.width),height:parseFloat(shape.height),opacity:shape.opacity,
        bg:getComputedStyle(button).backgroundColor,fill:shape.backgroundColor,radius:shape.borderRadius,
        hitWidth:button.offsetWidth,hitHeight:button.offsetHeight};
    }));
    const bar=await p.locator('#windowBar').boundingBox();
    assert.equal(bar.y,0);assert(bar.height<=36);assert.equal(bar.x+bar.width,width);
    assert(await p.evaluate(()=>document.elementFromPoint(innerWidth-1,0)?.closest('button')?.dataset.window==='close'));
    assert.equal(sizes.length,3);
    for(const size of sizes.slice(0,2)){
      assert.equal(size.bg,'rgba(0, 0, 0, 0)');
      assert(size.width===size.height&&size.width>=28&&size.width<=32);
    }
    const close=sizes[2];
    assert.equal(close.width,close.hitWidth);
    assert.equal(close.height,close.hitHeight);
    assert.equal(close.radius,'0px');
    assert.equal(close.fill,'rgb(232, 17, 35)');
    assert.equal(sizes[2].opacity,'1');
    assert.equal(sizes[1].opacity,'0');
    await p.screenshot({path:'output/Fenster-'+width+'.png',clip:{x:width-320,y:0,width:320,height:90}});
  }
  await p.setViewportSize(viewport);
  await p.mouse.move(300,100);
}

test('Single photo export, Immich history and tags without changing the selection',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/single-'));
  const dir=path.join(root,'Fotos'),dest=path.join(root,'Export');
  fs.cpSync('entwurf/fotos',dir,{recursive:true});
  fs.mkdirSync(dest);
  const {api,seen,sentTags}=await mockImmich(root);
  const uploads=()=>seen.filter(([,url])=>url==='/api/assets').length;
  const sharePath=()=>fs.readFileSync(path.join(root,'Share.txt'),'utf8');
  try{
    await run('single',async p=>{
      const right=selector=>p.click(selector,{button:'right'});
      const flags=()=>p.evaluate(()=>selected().map(f=>f.name));
      const confirm=async()=>{
        await p.click('#fly [data-act=transfer]');
        await p.waitForSelector('#deliveryToast.success');
        await closeNotice(p);
      };
      await p.click('#welcome [data-act=open]');
      await right('#grid [data-go="1"] img');
      await p.click('#fly [data-act=export]');
      await confirm();
      assert.deepEqual(fs.readdirSync(dest),['1.jpg']);
      assert.deepEqual(await flags(),[]);
      await p.click('#grid [data-flag="1"][data-idx="0"]');
      await p.click('#grid [data-flag="1"][data-idx="1"]');
      await p.click('#grid [data-go="2"]');
      await p.waitForSelector('#picture:visible');
      const tile='#strip [data-go="3"]';
      const badge=tile+' .immichBadge';
      assert.equal(await p.locator('#strip .immichBadge').count(),0);
      await right(tile);
      await shots(p,'Einzelexport');
      assert.equal(await p.innerText('#fly .flyTitle strong'),'3.jpg');
      const menu=await p.locator('#fly').boundingBox();
      assert(menu.width<=230&&menu.height<270);
      assert.equal(await p.locator('#fly .menuRow').count(),7);
      assert.equal(await p.locator('#fly .menuRow').last().getAttribute('data-act'),'trashPhoto');
      await p.click('#fly [data-act=copyPath]');
      await p.waitForFunction(()=>!busy);
      assert.equal(fs.readFileSync(path.join(root,'Clipboard.txt'),'utf8'),path.join(dir,'3.jpg'));
      await right(tile);
      await p.click('#fly [data-act=shareImage]');
      await p.waitForFunction(()=>!busy);
      const original=sharePath();
      assert.equal(path.basename(original),'3.jpg');
      assert.notEqual(original,path.join(dir,'3.jpg'));
      assert.deepEqual(fs.readFileSync(original),fs.readFileSync(path.join(dir,'3.jpg')));
      await right(tile);
      await p.click('#fly [data-act=import]');
      assert.equal(await p.innerText('#fly .deliver'),'Immich einrichten');
      await p.click('#fly [data-act=destinations]');
      await p.click('#fly [data-act=export]');
      assert.deepEqual(await p.locator('#fly .previews img').evaluateAll(imgs=>imgs.map(im=>im.title)),['3.jpg']);
      await confirm();
      assert.deepEqual(fs.readdirSync(dest),['1.jpg','3.jpg']);
      assert.equal(await p.evaluate(()=>p.name),'2.jpg');
      assert.deepEqual(await flags(),['0.jpg','1.jpg']);
      await p.click('#share');
      await p.click('#fly [data-act=export]');
      assert.equal(await p.locator('#fly .previews img').count(),2);
      await p.keyboard.press('Escape');
      await p.click('header [data-act=settings]');
      await p.fill('#address','http://127.0.0.1:'+api.address().port);
      await p.fill('#secret','fixture-pico');await p.check('#http');
      await p.click('#credentials .primary');await p.waitForSelector('dialog',{state:'hidden'});
      await right(tile);
      await p.click('#fly [data-act=import]');
      await p.waitForSelector('#fly .deliver:enabled');
      assert.equal(uploads(),0);
      await confirm();
      assert.equal(uploads(),1);
      assert(await p.isVisible(badge));
      assert.equal(await p.locator('#strip .immichBadge').count(),1);
      await p.click(tile);
      assert(await p.isVisible(badge));
      await right('#photo');
      await p.click('#fly [data-act=import]');
      await p.waitForSelector('.alreadySent');
      assert.equal(await p.locator('#fly [data-act=transfer]').count(),0);
      await shots(p,'Immich-Bereits-uebertragen');
      await p.keyboard.press('Escape');
      await p.keyboard.press('t');
      await p.fill('#tag','Meer');await p.press('#tag','Enter');
      await p.keyboard.press('Escape');
      await right('#photo');
      await p.click('#fly [data-act=import]');
      await p.waitForSelector('.alreadySent');
      assert.equal(await p.innerText('#fly .deliver'),'Nur Tags ergänzen');
      await confirm();
      assert.deepEqual(sentTags,['Meer']);
      assert.equal(uploads(),1);
      await p.evaluate(()=>adjust({ev:45}));
      assert(!await p.isVisible(badge));
      await right('#photo');
      await p.click('#fly [data-act=import]');
      await p.waitForSelector('#immRevision');
      assert(await p.isDisabled('#fly .deliver'));
      assert.equal(await p.locator('#fly .previews img.revised').count(),1);
      assert.match(await p.innerText('.revisionNames'),/3\.jpg/);
      await p.selectOption('#immRevision','copy');
      await p.waitForSelector('#fly .deliver:enabled');
      assert.equal(await p.innerText('#fly .deliver'),'Jetzt importieren');
      await confirm();
      assert.equal(uploads(),2);
      assert(await p.isVisible(badge));
      assert(await p.locator(tile).evaluate(el=>{
        const icon=el.querySelector('.immichBadge').getBoundingClientRect();
        return icon.right<el.querySelector('.modified').getBoundingClientRect().left&&icon.left<el.getBoundingClientRect().left+6;
      }));
      await shots(p,'Immich-Filmstreifen');
      await right(tile);
      await p.click('#fly [data-act=import]');
      await p.waitForSelector('.alreadySent');
      assert.equal(uploads(),2);
      assert.deepEqual(await flags(),['0.jpg','1.jpg']);
      await p.keyboard.press('Escape');
      await p.evaluate(()=>adjust({turn:1}));
      await p.click('#strip [data-go="2"]');
      await right(tile);
      await p.click('#fly [data-act=copyImage]');
      await p.waitForFunction(()=>!busy);
      const png=fs.readFileSync(path.join(root,'Clipboard.png'));
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],await p.evaluate(()=>[project.photos[3].h,project.photos[3].w]));
      await right(tile);
      await p.click('#fly [data-act=shareImage]');
      await p.waitForFunction(()=>!busy);
      assert.equal(path.basename(sharePath()),'3-PicO.jpg');
      await right(tile);
      await p.click('#fly [data-act=export]');
      await confirm();
      assert.deepEqual(fs.readFileSync(sharePath()),fs.readFileSync(path.join(dest,'3-PicO.jpg')));
      assert.deepEqual(fs.readFileSync(original),fs.readFileSync(path.join(dir,'3.jpg')));
      assert.equal(await p.evaluate(()=>p.name),'2.jpg');
      assert.deepEqual(await flags(),['0.jpg','1.jpg']);
      await p.click(tile);
      await p.keyboard.press('Control+z');
      assert.equal(await p.evaluate(()=>p.e.turn),0);
    },root);
    assert(!fs.existsSync(sharePath()));
    await run('single-reopen',async p=>{
      await p.waitForSelector('#strip .active .immichBadge');
      assert.equal(uploads(),2);
      await p.evaluate(()=>setPref('quality',72));
      assert(!await p.isVisible('#strip .active .immichBadge'));
      await p.evaluate(()=>setPref('quality',96));
      await p.waitForSelector('#strip .active .immichBadge');
      await p.click('#photo',{button:'right'});
      await p.click('#fly [data-act=import]');
      await p.waitForSelector('.alreadySent');
      assert.equal(await p.locator('#fly [data-act=transfer]').count(),0);
      assert.equal(uploads(),2);
      await p.keyboard.press('Escape');
      await p.click('header [data-act=settings]');
      await p.click('[data-act=disconnect]');
      await p.waitForSelector('[data-act=disconnect]',{state:'detached'});
      assert.equal(await p.locator('#strip .immichBadge').count(),0);
    },root);
  }finally{api.close();api.closeAllConnections()}
});

test('Compact tiles keep aspect ratios, tool access and crop guides in sync',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/compact-'));
  fs.cpSync('entwurf/fotos',path.join(root,'Fotos'),{recursive:true});
  await run('compact',async page=>{
    await page.setViewportSize({width:640,height:800});
    await page.click('#welcome [data-act=open]');
    await page.click('#grid [data-go="1"]');
    await page.waitForSelector('#picture:visible');
    await page.click('[data-tab=crop]');
    await page.waitForSelector('#guides:visible');
    // Even the grain fast path and pending renders must hide the grid immediately.
    await page.evaluate(()=>{painting=true;changeTab('tones')});
    assert(await page.isHidden('#guides'));
    await page.evaluate(()=>{painting=false;return paint()});
    await page.click('[data-tab=crop]');
    await page.click('[data-mode=looks]');
    assert(await page.isHidden('#guides'));
    for(const [width,height] of [[540,620],[640,820],[760,980],[820,1000],[935,790]]){
      await page.setViewportSize({width,height});
      await page.waitForFunction(()=>$('#picture').clientWidth<=$('#stage').clientWidth&&$('#picture').clientHeight<=$('#stage').clientHeight);
      const state=await page.evaluate(()=>{
        const box=q=>$(q).getBoundingClientRect(),dock=box('#right'),image=box('#picture');
        return [document.body.scrollWidth<=innerWidth,box('#stage').right<=dock.left,
          dock.bottom<=box('#film').top+1,box('#strip').width>=300,
          box('nav').right<=box('#editActions').left,box('#share').right<=box('#windowBar').left||box('#share').top>=box('#windowBar').bottom,
          Math.abs(image.width-image.height*frame.width/frame.height)<2,box('#shot').top>=box('#strip .active').bottom];
      });
      assert(state.every(Boolean),JSON.stringify({width,state}));
      if(width===820)await shots(page,'Kachel');
    }
    await page.click('#toggleDock');
    assert(await page.isHidden('#right'));
    await page.waitForFunction(()=>$('#stage').clientWidth>800);
    await page.click('#libraryButton');
    assert(await page.isVisible('#left'));
    await page.click('[data-mode=edit]');
    assert(await page.isVisible('#right'));
    await page.setViewportSize({width:1280,height:850});
    assert(await page.isHidden('#toggleDock'));
  },root);
});

test('Immich revisions / only the three changed versions out of twenty selected photos',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/repeat-'));
  const dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  for(let i=0;i<20;i++){
    const bytes=fs.readFileSync('entwurf/fotos/'+i%8+'.jpg');
    fs.writeFileSync(path.join(dir,i+'.jpg'),Buffer.concat([bytes,Buffer.from([i])]));
  }
  const {api,seen}=await mockImmich(root);
  const uploads=()=>seen.filter(([,url])=>url==='/api/assets').length;
  try{
    await run('repeat',async page=>{
      await page.click('#welcome [data-act=open]');
      await page.click('header [data-act=settings]');
      await page.fill('#address','http://127.0.0.1:'+api.address().port);
      await page.fill('#secret','fixture-pico');await page.check('#http');
      await page.click('#credentials .primary');await page.waitForSelector('dialog',{state:'hidden'});
      const open=async()=>{await page.click('#share');await page.click('#fly [data-act=import]')};
      const send=async()=>{
        await page.click('#fly [data-act=transfer]');
        await page.waitForSelector('#deliveryToast.success',{timeout:20000});
        await closeNotice(page);
      };
      await page.click('#grid [data-go="0"]');
      await page.evaluate(()=>{for(const f of project.photos)f.flag=1;adjust({ev:10})});
      await open();await send();assert.equal(uploads(),20);
      await page.evaluate(()=>adjust({ev:30}));
      for(const ev of [40,50]){
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(()=>!!currentImage);
        await page.evaluate(value=>adjust({ev:value}),ev);
      }
      await open();await page.waitForSelector('#immKnown');
      assert(!await page.isChecked('#immKnown'));
      assert.equal(await page.inputValue('#immRevision'),'copy');
      assert.equal(await page.locator('.previews img:visible').count(),3);
      assert.equal(await page.locator('.previews img.revised').count(),3);
      assert.match(await page.innerText('.revisionCheck'),/17 Fotos/);
      assert.equal(await page.innerText('#exportCount'),'3 von 20 Fotos zum Upload');
      assert.equal(await page.innerText('#fly .deliver'),'3 Fotos importieren');
      await shots(page,'Immich-Drei-von-zwanzig');
      await send();assert.equal(uploads(),23);
      await open();await page.waitForSelector('#immKnown');
      assert.equal(await page.innerText('#fly .deliver'),'Schließen');
      assert.equal(await page.locator('.previews img:visible').count(),0);
      await page.click('#fly .deliver');
      assert.equal(await page.evaluate(()=>selected().length),20);
      assert.equal(uploads(),23);
    },root);
  }finally{api.close();api.closeAllConnections()}
});

test('Immich revisions / earlier export, external original, mixed selection and stack retry',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/versions-'));
  const dir=path.join(root,'Fotos');
  fs.mkdirSync(dir);
  const sum=i=>createHash('sha1').update(fs.readFileSync(path.join(dir,i+'.jpg'))).digest('base64');
  for(let i=0;i<3;i++)fs.copyFileSync('entwurf/fotos/'+i+'.jpg',path.join(dir,i+'.jpg'));
  const stacks=[],checks=[],uploads=[];
  let fail=true;
  const api=createServer(async(req,res)=>{
    const data=[];for await(const chunk of req)data.push(chunk);
    const bytes=Buffer.concat(data);
    const json=o=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(o))};
    switch(req.url){
      case '/api/server/version':return json({major:3});
      case '/api/api-keys/me':return json({id:'revisions-'+path.basename(root),permissions:['asset.upload','asset.read','stack.create']});
      case '/api/assets':uploads.push(bytes.length);return json({id:'sent'+uploads.length,status:'created'});
      case '/api/assets/sent1':return json({id:'sent1',checksum:sum(0)});
      case '/api/assets/other':return json({id:'other',checksum:sum(1)});
      case '/api/assets/sent3':return json({id:'sent3',stack:null});
      case '/api/assets/bulk-upload-check':{
        const {assets}=JSON.parse(bytes);checks.push(assets);
        return json({results:assets.map(a=>a.checksum===sum(1)?
          {id:a.id,action:'reject',reason:'duplicate',assetId:'other',isTrashed:false}:{id:a.id,action:'accept'})});
      }
      case '/api/stacks':{
        const {assetIds}=JSON.parse(bytes);stacks.push(assetIds);
        if(fail){fail=false;res.statusCode=500;return json({message:'retry'})}
        return json({primaryAssetId:assetIds[0]});
      }
      default:res.statusCode=404;return json({});
    }
  });
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  try{
    await run('revisions',async page=>{
      await page.click('#welcome [data-act=open]');
      await page.click('header [data-act=settings]');
      await page.fill('#address','http://127.0.0.1:'+api.address().port);
      await page.fill('#secret','fixture-pico');await page.check('#http');
      await page.click('#credentials .primary');await page.waitForSelector('dialog',{state:'hidden'});
      const open=async()=>{await page.click('#share');await page.click('#fly [data-act=import]')};
      const transfer=async(failed=false)=>{
        await page.click('#fly [data-act=transfer]');
        await page.waitForSelector(failed?'#deliveryToast.attention':'#deliveryToast.success');
        await closeNotice(page);
      };
      await page.click('#grid [data-go="0"]');await page.keyboard.press('a');
      await open();await transfer();
      await page.evaluate(()=>adjust({ev:25}));
      await page.keyboard.press('ArrowRight');await page.keyboard.press('a');
      await page.evaluate(()=>adjust({ev:35}));
      await page.keyboard.press('ArrowRight');await page.keyboard.press('a');
      await open();
      await page.waitForSelector('#immRevision');
      assert.equal(checks.length,0);
      assert.equal(await page.innerText('.revisionNames'),'0.jpg');
      await page.click('#fly .deliveryInfo .outline');
      await page.waitForSelector('.previews img.revised:nth-child(2)');
      assert.deepEqual(checks,[[{id:'0',checksum:sum(1)},{id:'1',checksum:sum(2)}]]);
      assert.equal(await page.locator('.previews img.revised').count(),2);
      assert.equal(await page.inputValue('#immRevision'),'version');
      await page.uncheck('#immNew');
      assert.equal(await page.locator('.previews img:visible').count(),2);
      await page.check('#immNew');
      await page.selectOption('#immRevision','skip');
      await transfer();assert.equal(uploads.length,2);assert.equal(stacks.length,0);
      await open();await page.selectOption('#immRevision','version');
      await shots(page,'Immich-Versionen');
      await transfer(true);
      assert.deepEqual(stacks,[['sent3','sent1'],['sent4','other']]);
      await open();await page.waitForSelector('#immRevision');
      assert.equal(await page.innerText('.revisionNames'),'0.jpg');
      await page.selectOption('#immRevision','version');await transfer();
      assert.deepEqual(stacks[2],['sent3','sent1']);
      assert.equal(uploads.length,4);
    },root);
  }finally{api.close();api.closeAllConnections()}
});

test('Photo menu targets the clicked file and the rail removes only rejected photos',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/photo-trash-'));
  const dir=path.join(root,'Fotos'),bin=path.join(root,'Bin');
  fs.mkdirSync(dir);
  for(let i=0;i<5;i++)fs.copyFileSync('entwurf/fotos/'+i+'.jpg',path.join(dir,i+'.jpg'));
  await run('trash',async p=>{
    const remove=async selector=>{
      await p.click(selector,{button:'right'});
      await p.click('#fly [data-act=trashPhoto]');
      assert.match(await p.innerText('#fly'),/Originaldatei/);
    };
    await p.click('#welcome [data-act=open]');
    await remove('#grid [data-go="1"]');
    assert.match(await p.getAttribute('#confirmTrash','aria-label'),/1\.jpg/);
    await p.keyboard.press('Escape');
    assert(!fs.existsSync(bin));
    await p.click('#grid [data-go="2"]');
    await p.waitForSelector('#picture:visible');
    await remove('#picture');
    assert.match(await p.getAttribute('#confirmTrash','aria-label'),/2\.jpg/);
    await p.click('#fly .actions [data-act=dismiss]');
    await remove('#strip [data-go="0"]');
    assert.match(await p.getAttribute('#confirmTrash','aria-label'),/0\.jpg/);
    await p.click('#confirmTrash');
    await p.waitForFunction(()=>!busy&&project.photos.length===4);
    assert.deepEqual(fs.readdirSync(bin),['0.jpg']);
    assert.equal(await p.evaluate(()=>p.name),'2.jpg');
    await p.keyboard.press('x');
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('x');
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('a');
    await p.click('#rail [data-act=more]');
    assert.match(await p.innerText('#fly [data-act=trashBatch]'),/\(2\)/);
    await p.click('#fly [data-act=trashBatch]');
    assert.match(await p.innerText('#fly'),/2 Originaldateien/);
    await p.click('#confirmTrash');
    await p.waitForFunction(()=>!busy&&project.photos.length===2);
    assert.deepEqual(fs.readdirSync(bin).sort(),['0.jpg','2.jpg','3.jpg']);
    assert.equal(await p.evaluate(()=>selected()[0].name),'4.jpg');
    await p.click('#rail [data-act=more]');
    assert.equal(await p.locator('#fly [data-act=trashBatch]').count(),0);
  },root);
});

test('Filmstrip dragging and confirmed trash in a local folder',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/strip-'));
  const dir=path.join(root,'Fotos'),bin=path.join(root,'Bin');
  fs.mkdirSync(dir);
  for(let i=0;i<15;i++)fs.copyFileSync('entwurf/fotos/'+i%8+'.jpg',path.join(dir,String(i).padStart(2,'0')+'.jpg'));
  await run('film',async p=>{
    await p.click('#welcome [data-act=open]');
    await p.click('#grid [data-go="0"]');
    await p.waitForSelector('#picture:visible');
    await testWindowButtons(p);
    const slide=async (from,to)=>{
      const start=await p.locator('#strip [data-go="'+from+'"]').boundingBox();
      const end=await p.locator('#strip [data-go="'+to+'"]').boundingBox();
      const y=start.y+start.height/2;
      await p.mouse.move(start.x+start.width/2,y);
      await p.mouse.down();
      await p.mouse.move(end.x+end.width/2,y,{steps:10});
      await p.mouse.up();
    };
    await slide(5,2);
    assert(await p.locator('#strip').evaluate(el=>el.scrollLeft>100));
    assert.equal(await p.evaluate(()=>p.name),'00.jpg');
    await p.click('#strip [data-go="6"]');
    assert.equal(await p.evaluate(()=>p.name),'06.jpg');
    await p.mouse.move(10,10);
    const waitForCount=value=>p.waitForFunction(value=>getComputedStyle($('#count')).opacity===value,value);
    await waitForCount('1');
    assert.equal(await p.innerText('#count'),'07 / 15');
    await waitForCount('0');
    await p.hover('#strip .active');
    await waitForCount('1');
    await p.mouse.move(10,10);
    await waitForCount('0');
    await p.keyboard.press('ArrowRight');
    assert.equal(await p.evaluate(()=>p.name),'07.jpg');
    await waitForCount('1');
    assert.equal(await p.innerText('#count'),'08 / 15');
    await p.click('#rail [data-act=pick]');
    await p.mouse.move(10,10);await delay(240);
    const style=el=>[getComputedStyle(el).color,getComputedStyle(el).backgroundColor];
    const picked=await p.locator('#rail [data-act=pick]').evaluate(style);
    await p.keyboard.press('ArrowRight');
    await p.click('#rail [data-act=reject]');
    await p.mouse.move(10,10);await delay(240);
    assert.deepEqual(await p.locator('#rail [data-act=reject]').evaluate(style),picked);
    await p.keyboard.press('ArrowRight');await p.keyboard.press('x');
    await p.click('#libraryButton');
    await p.hover('#discardRow');
    await shots(p,'Aussortiert');
    await p.click('#trashBatch');
    assert.match(await p.innerText('#fly'),/2 Originaldateien/);
    await shots(p,'Ordner-Papierkorb');
    await p.click('#fly .actions [data-act=dismiss]');
    assert.equal(fs.readdirSync(dir).length,15);
    await p.click('#filters [data-filter="2"]');
    await p.waitForSelector('#picture:visible');
    await slide(9,8);
    assert.equal(await p.evaluate(()=>p.name),'08.jpg');
    await p.mouse.move(10,10);
    await waitForCount('1');
    assert.equal(await p.innerText('#count'),'01 / 02');
    await p.click('[data-mode=grid]');
    await p.click('#filters [data-filter="0"]');
    await p.fill('#search','07.jpg');
    await p.hover('#discardRow');await p.click('#trashBatch');
    await p.click('#confirmTrash');
    await p.waitForFunction(()=>!busy&&project.photos.length===13);
    assert.deepEqual(fs.readdirSync(bin).sort(),['08.jpg','09.jpg']);
    assert(fs.existsSync(path.join(dir,'07.jpg')));
    assert.equal(await p.locator('#trashBatch').count(),0);
    assert.equal(await p.evaluate(()=>selected().length),1);
  },root);
  await run('film2',async p=>{
    assert.equal(await p.locator('#grid .tile').count(),13);
    assert.equal(await p.evaluate(()=>selected()[0].name),'07.jpg');
  },root);
});


test('Immich browser / opt-in day, tag, lazy originals, stacking and cache',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/immich-browser-'));
  const day=new Date().toLocaleDateString('sv-SE').slice(0,7)+'-12';
  const base={name:'Test',type:'IMAGE',visibility:'timeline',fileCreatedAt:day+'T05:30:00.000Z',localDateTime:day+'T07:30:00.000Z',width:1600,height:1067,exifInfo:{model:'X-M5'},tags:[{value:'Reise'}]};
  const photos=Array.from({length:8},(_,i)=>({...base,id:'a'+i,checksum:'hash'+i,originalFileName:'DSCF00'+(20+i)+'.jpg'}));
  const history=[],searches=[],stacks=[],copies=[],receivedTags=[];
  let uploads=0,originals=0,dayStats=true;
  const api=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const bytes=Buffer.concat(chunks),url=new URL(req.url,'http://127.0.0.1'),route=url.pathname;
    history.push([req.method,route]);
    function json(data){res.setHeader('content-type','application/json');res.end(JSON.stringify(data))}
    if(req.headers['x-api-key']!=='fixture-browser'){res.statusCode=401;return json({})}
    if(route==='/api/server/version')return json({major:4,minor:0});
    if(route==='/api/api-keys/me')return json({id:path.basename(root),permissions:['all']});
    if(route==='/api/users/me/calendar-heatmap'){
      if(!dayStats){res.statusCode=403;return json({})}
      return json({series:[{date:day,count:8},{date:day.slice(0,8)+'05',count:24},{date:day.slice(0,8)+'19',count:16}]});
    }
    if(route==='/api/tags'&&req.method==='PUT')return json(JSON.parse(bytes).tags.map(value=>({value,id:'tag-a'})));
    if(route==='/api/tags/assets'){receivedTags.push(JSON.parse(bytes));return json({count:1})}
    if(route==='/api/tags')return json([{id:'tag-a',value:'Reise'},{id:'tag-b',value:'Porträts'}]);
    if(route==='/api/albums')return json([{id:'album-a',albumName:'Sommer',assetCount:3}]);
    if(route==='/api/people')return json({people:[{id:'p-a',name:'Max'}]});
    if(route==='/api/search/metadata'){
      const q=JSON.parse(bytes);searches.push(q);
      const older={...photos[0],id:'older',localDateTime:day.slice(0,8)+'11T23:30:00Z'};
      if(q.filter.takenAt&&!q.cursor)return json({assets:{items:[older],nextCursor:'page2'}});
      return json({assets:{items:q.filter.tagIds?[photos[0]]:photos,nextCursor:null}});
    }
    if(route==='/api/assets/a0')return json({...photos[0],stack:stacks.length?{id:'stack1',primaryAssetId:'edit1'}:null});
    if(route.endsWith('/thumbnail')||route.endsWith('/original')){
      if(route.endsWith('/original'))originals++;
      const i=Number(route.split('/')[3].slice(1))%5;
      res.setHeader('content-type','image/jpeg');return res.end(fs.readFileSync('entwurf/fotos/'+i+'.jpg'));
    }
    if(route==='/api/assets'){uploads++;return json({id:'edit1',status:'created'})}
    if(route==='/api/stacks'){stacks.push(JSON.parse(bytes));return json({id:'stack1',primaryAssetId:'edit1'})}
    if(route==='/api/assets/copy'){copies.push(JSON.parse(bytes));res.statusCode=204;return res.end()}
    res.statusCode=404;json({});
  });
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  try{
    await run('immich-browser',async page=>{
      await page.click('#startImmich');
      await page.fill('#address','http://127.0.0.1:'+api.address().port);
      await page.fill('#secret','fixture-browser');await page.check('#http');
      await page.click('#credentials .primary');await page.waitForSelector('dialog',{state:'hidden'});
      await page.click('#startImmich');
      const dayButton='[data-imm-day="'+day+'"]';
      await page.waitForSelector(dayButton+'.hasMedia');
      assert.equal(searches.length,0);
      assert.equal(originals,0);
      await shots(page,'Immich-Kalender');
      await page.click(dayButton);
      await page.waitForSelector('#immGrid img[src]');
      assert.equal(await page.locator('#immGrid button').count(),8);
      assert(searches[0].filter.takenAt.gte);assert.equal(searches[1].cursor,'page2');
      assert.equal(originals,0);
      await page.click('[data-asset=a0]');
      await page.click('[data-asset=a2]');
      await shots(page,'Immich-Tag');
      await page.click('#immOpen');
      await page.waitForSelector('#grid img[src]');
      assert.equal(await page.locator('#grid .tile').count(),2);
      assert.equal(originals,0);
      await page.click('#grid [data-go="0"]');
      await page.waitForSelector('#picture:visible',{timeout:15000});
      await page.evaluate(()=>adjust({ev:35}));
      await page.waitForFunction(()=>!painting&&!pending&&frame?.edit?.ev===35);
      assert.equal(originals,1);
      await page.click('#picture',{button:'right'});
      assert.equal(await page.locator('#fly [data-act=trashPhoto]').count(),0);
      await page.click('#fly [data-act=import]');
      assert.equal(await page.inputValue('#immSaveMode'),'version');
      await page.check('#immAlbums');
      await page.check('#immSourceTags');
      await page.uncheck('#sendTags');
      assert.equal(uploads,0);
      await shots(page,'Immich-Speichern');
      await page.click('#fly .deliver');
      await page.waitForSelector('#deliveryToast.success');
      assert.equal(uploads,1);assert.deepEqual(stacks,[{assetIds:['edit1','a0']}]);
      assert.deepEqual(receivedTags,[{assetIds:['edit1'],tagIds:['tag-a']}]);
      assert.deepEqual(copies,[{sourceId:'a0',targetId:'edit1',albums:true,favorite:false,stack:false,sharedLinks:false,sidecar:false}]);
      await closeNotice(page);
      await page.click('#share');await page.click('#fly [data-act=import]');
      await page.click('#fly .deliver');
      await page.waitForSelector('#deliveryToast.success');
      assert.equal(uploads,1);assert.equal(stacks.length,1);assert.equal(receivedTags.length,1);
      await closeNotice(page);
      await page.click('[data-mode=grid]');await page.click('#sideImmich');
      await page.click('[data-imm-tab=tags]');await page.click('#immList button:has-text("Reise")');
      await page.waitForSelector('#immGrid img[src]');
      assert.deepEqual(searches.at(-1).filter.tagIds,{any:['tag-a']});
      assert.equal(await page.locator('#immGrid button').count(),1);
      await page.fill('#immDate',day);
      await page.waitForSelector('#immGrid img[src]');
      assert.deepEqual(searches.at(-1).filter.tagIds,{any:['tag-a']});
      assert(searches.at(-1).filter.takenAt);
      for(const [tab,field] of [['albums','albumIds'],['people','personIds'],['favorite','isFavorite'],['recent','createdAt']]){
        await page.click('[data-imm-tab='+tab+']');
        if(tab==='albums'||tab==='people')await page.click('#immList button');
        await page.waitForSelector('#immGrid img[src]');
        assert(searches.at(-1).filter[field]);
      }
      dayStats=false;
      await page.click('[data-imm-tab=day]');
      await page.waitForSelector('#immStatus:has-text("user.read")');
      await page.click(dayButton);
      await page.waitForSelector('#immGrid img[src]');
      await page.keyboard.press('Escape');
      assert.equal(originals,1);
    },root);
    await run('immich-reload',async page=>{
      await page.click('#grid [data-go="0"]');
      await page.waitForSelector('#picture:visible');
      assert.equal(await page.evaluate(()=>p.e.ev),35);
      assert.equal(originals,1);
      await page.click('header [data-act=settings]');
      await page.selectOption('#immCache select','256');
      await page.click('#immCache button');
      await page.waitForSelector('#immCache small:has-text("0 MB belegt")');
      await page.click('[data-act=disconnect]');
      await page.waitForSelector('#credentials .primary:has-text("Prüfen und speichern")');
      assert(!history.some(([method])=>method==='DELETE'));
      assert(await page.evaluate(()=>!project&&!p));
    },root);
  }finally{api.close()}
});


test('Workspace removal / compact popover, red action, cancel and confirm',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/remove-workspace-'));
  const dir=path.join(root,'Fotos');
  fs.cpSync('entwurf/fotos',dir,{recursive:true});
  const original=fs.readFileSync(path.join(dir,'1.jpg'));
  await run('workspace-remove',async page=>{
    await page.click('#welcome [data-act=open]');
    await page.waitForSelector('#grid img[src]');
    await page.evaluate(()=>{
      session.prefs={...prefs(),accent:'#82baff'};applyAccent();
      project.name='25. Dezember 2026';
      show();
    });
    const button='#folderList [data-remove="0"]',popup='#fly[data-menu=removeWorkspace]';
    const open=async()=>{
      await page.click(button);await page.waitForSelector(popup+':visible');
      assert(!await page.isVisible('dialog'));
      assert.equal(await page.getAttribute(button,'aria-expanded'),'true');
      assert(await page.evaluate(()=>document.activeElement.dataset.act==='dismiss'));
    };
    await open();
    await page.mouse.move(600,680);await shots(page,'Arbeitstisch-entfernen');
    const anchor=await page.locator(button).boundingBox(),box=await page.locator(popup).boundingBox();
    assert(Math.abs(box.x-anchor.x-anchor.width-8)<=1&&Math.abs(box.y-anchor.y+5)<=1);
    assert(box.width<=280&&box.height<140);
    assert.equal(await page.locator('#fly [data-confirm]').evaluate(b=>getComputedStyle(b).backgroundColor),'rgb(200, 50, 66)');
    await page.keyboard.press('Escape');
    assert(await page.isHidden(popup));assert(await page.evaluate(()=>document.activeElement.matches('[data-remove="0"]')));
    await open();await page.click('#fly [data-act=dismiss]');
    assert(await page.isHidden(popup));
    await open();await page.click('#overview h1');
    assert(await page.isHidden(popup));
    await open();await page.click(button);assert(await page.isHidden(popup));
    await page.evaluate(()=>{
      for(let i=1;i<=9;i++)session.projects.push({...project,id:'test-'+i,name:'Ein langer Name für einen weiteren Arbeitstisch '+i,photos:[]});
      drawFolders();
    });
    await open();await page.evaluate(()=>$('#folderList').scrollTop=9999);
    await page.waitForSelector('#fly',{state:'hidden'});
    assert.equal(await page.locator('#folderList .folderRow').count(),10);
    await page.click('[data-remove="9"]');
    assert(await page.evaluate(()=>$('#removeTitle').scrollWidth<=$('#removeTitle').clientWidth));
    await page.click('#fly [data-confirm]');
    assert.equal(await page.locator('#folderList .folderRow').count(),9);
    assert.equal(await page.evaluate(()=>project.name),'25. Dezember 2026');
    await page.evaluate(()=>{session.projects=[project];drawFolders()});
    await page.click('#grid [data-go="0"]');await page.waitForSelector('#picture:visible');
    await page.click('#libraryButton');await open();
    await page.waitForTimeout(250);
    assert(await page.evaluate(()=>{
      const a=$('[data-remove]').getBoundingClientRect(),box=$('#fly').getBoundingClientRect();
      return box.left>a.right&&box.right<=innerWidth-12&&box.top>=12&&box.bottom<=innerHeight-12;
    }));
    await page.click('#fly [data-confirm]');await page.waitForSelector('#welcome:visible');
    assert(await page.isHidden(popup));
    assert.deepEqual(fs.readFileSync(path.join(dir,'1.jpg')),original);
  },root);
});


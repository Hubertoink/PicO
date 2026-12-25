// Drives only the isolated WebView2 instance of the fixture build.
import {chromium} from 'playwright-core';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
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
    await page.waitForFunction(()=>typeof ready==='boolean'&&ready,null,{polling:100});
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
    await p.selectOption('#gradeCollection',{label:'Lightframes · CC0 (8)'});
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
    await p.selectOption('#packs',{label:'Lightframes · CC0 (8)'});
    await p.hover('[data-look="1000000"]');await click('[data-favorite="1000000"]');
    assert.equal(await p.evaluate(()=>p.e.look),0);
    await click('#favoriteLooks');
    assert.equal(await p.locator('#looks [data-look]').count(),1);
    assert.deepEqual(await p.evaluate(()=>gradeCollections().find(set=>set.label.includes('Favoriten')).filters),[1000000]);
    await click('[data-look="1000000"]');await click('#favoriteLooks');
    await testFineAnimation(p);
    const viewport=await p.evaluate(()=>({width:innerWidth,height:innerHeight}));
    await p.setViewportSize({width:948,height:620});
    const fixed=()=>p.evaluate(()=>['#right','#packs','#looks','#control-amount','[data-act=fine]','[data-act=batch]'].map(q=>{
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
    await p.setInputFiles('#cube','src-tauri/lightframes-cc0.zip');
    await p.waitForFunction(()=>document.querySelector('#toast').textContent.includes('8 bereits vorhanden'),null,{polling:100});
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
    await p.selectOption('#packs',{label:'PicO (8)'});
    await click('[data-look="3"]');
    await click('[data-act=remember]');await p.fill('#presetName','Mein Look');await p.press('#presetName','Enter');
    assert.equal(await p.innerText('#presetCount'),'Eigene Looks (1)');
    await click('#personal [data-act=presets]');
    assert(!(await p.locator('dialog').isVisible()));
    await shots(p,'Eigene-Looks');
    await click('[data-drop="0"]');await click('#fly [data-act=presets]');
    await p.keyboard.press('Escape');
    const cube='TITLE "Swap"\nLUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1';
    await p.setInputFiles('#cube',{name:'Test.cube',mimeType:'text/plain',buffer:Buffer.from(cube)});
    await p.waitForSelector('[data-look="8"]');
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
    assert.deepEqual(await p.evaluate(()=>prefs()),{accent:'#72d9c1',autoUpdate:true,quality:88,suffix:true,tags:true,date:'compact',sep:'-',background:'blur',tone:'slate'});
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
    await p.click('[data-mode=looks]');await p.click('[data-act=batch]');await p.click('[data-act=apply]');
    assert.equal(await p.evaluate(()=>project.photos[4].e.look),8);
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
    await p.setInputFiles('#cube',[
      {name:'Test.xmp',mimeType:'application/xml',buffer:Buffer.from('<rdf:Description crs:PresetType="Normal" crs:Saturation="20"/>')},
      {name:'Texture.jpg',mimeType:'image/jpeg',buffer:fs.readFileSync(path.join(photos,'2.jpg'))}
    ]);
    await p.waitForSelector('dialog [data-act=toOverlays]');
    assert(await p.evaluate(()=>!changed(p.e)));
    await assertCorner(p,'dialog','.dialogtitle [data-act=close]');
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
    assert.equal(await p.innerText('#presetCount'),'Eigene Looks (2)');await p.click('[data-act=presets]');await p.click('[data-preset="1"]');
    assert.deepEqual(await p.evaluate(()=>[p.e.glow,p.e.ev,p.e.s5,p.e.mask.length,p.e.look]),[40,14,-15,0,0]);
    await p.click('#personal [data-act=presets]');await p.click('[data-drop="0"]');await p.click('[data-drop-confirm="0"]');
    assert.equal(await p.innerText('#presetCount'),'Eigene Looks (1)');
    await p.keyboard.press('Escape');
    await p.click('#libraryButton');await p.click('#folderList [data-remove="0"]');
    await p.click('dialog .actions [data-act=close]');await p.click('#libraryButton');await p.click('[data-remove="0"]');await p.click('[data-confirm="0"]');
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

test('Camera sync / only new photos, batch trash, restart and individual trash',async()=>{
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
  });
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
  });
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
async function testImmich(p){
  const seen=[],sentTags=[];
  const api=createServer(async (req,res)=>{
    const data=[];for await(const chunk of req)data.push(chunk);
    const body=Buffer.concat(data);
    const url=req.url;
    if(url==='/api/tags')sentTags.push(...JSON.parse(body).tags);
    seen.push([req.method,url,req.headers['x-api-key']==='fixture-pico',body.length]);
    const responses={
      '/api/server/version':{major:3,minor:0,patch:0},
      '/api/api-keys/me':{id:'pico-qa-'+path.basename(files),permissions:['asset.upload','tag.create','tag.asset']},
      '/api/assets':{id:'photo-'+seen.length,status:'created'},
      '/api/tags':sentTags.map((tag,i)=>({id:'tag'+i,name:tag})),
      '/api/tags/assets':{count:1}
    };
    if(!responses[url])res.statusCode=404;
    res.setHeader('content-type','application/json');res.end(JSON.stringify(responses[url]));
  });
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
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
      await p.click('#share');await p.click('[data-act=import]');await p.click('[data-act=transfer]');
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
  const box=await p.locator('dialog').boundingBox();
  const close=await p.locator('.dialogtitle [data-act=close]').boundingBox();
  assert.equal(close.y,0);assert.equal(close.x+close.width,box.x+box.width);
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

test('Local person mask / real model, brush, crop and persistence',async()=>{
  const root=fs.mkdtempSync(path.resolve('output/portrait-'));
  fs.mkdirSync(path.join(root,'Fotos'));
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
    await p.locator('#control-face_size').fill('120');
    const wider=await contour();
    assert(Math.abs((wider[8][0]-wider[28][0])/(shape[8][0]-shape[28][0])-1.2)<.01);
    await p.click('[data-reset-group=faces]');
    await p.click('[data-tab=mask]');
    await p.click('[data-act=suggest]');
    await p.waitForSelector('.aiPreview');await shots(p,'Personenmaske');
    assert.equal(await p.evaluate(()=>p.e.mask.length),0);
    await p.click('[data-use=background]');
    assert.deepEqual(await p.evaluate(()=>[p.e.mask[0].matte.length,p.e.invert,p.e.local]),[49152,true,-45]);
    await p.waitForFunction(()=>{
      const m=document.querySelector('#mask');
      const alpha=(x,y)=>m.getContext('2d').getImageData(m.width*x,m.height*y,1,1).data[3];
      return !m.hidden&&alpha(.44,.25)<20&&alpha(.85,.08)>230;
    });
    await p.click('#picture');
    assert.equal(await p.evaluate(()=>p.e.mask.length),2);
    await p.click('[data-tab=crop]');await p.click('[data-ratio="2"]');
    await p.locator('[data-k=angle]').fill('32');
  },root);
  await run(2,async p=>{
    await p.waitForSelector('#picture:visible');
    assert.deepEqual(await p.evaluate(()=>[p.e.mask.length,p.e.mask[0].matte.length,p.e.angle]),[2,49152,32]);
    await p.click('[data-tab=mask]');
    await p.click('[data-act=suggest]');await p.waitForSelector('.aiPreview');
    await p.click('dialog [data-act=close]');
    assert.equal(await p.evaluate(()=>p.e.mask.length),2);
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
    await p.keyboard.press('ArrowRight');
    assert.equal(await p.evaluate(()=>p.name),'07.jpg');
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


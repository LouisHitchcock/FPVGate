// Gate LED controllers: Connections list + Find devices, LEDs page event chips and Light.
// Run: node tests/browser/gate-leds-ui.cjs (needs playwright and Edge, like the other browser checks)
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');const fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(process.env.FPVGATE_UI_DATA||path.join(__dirname,'../../data')),out=path.resolve(process.env.FPVGATE_UI_EVIDENCE||path.join(__dirname,'../../.dev/gate-leds-evidence'));fs.mkdirSync(out,{recursive:true});
const config={freq:5658,bandIndex:4,channelIndex:0,minLap:100,maxLaps:5,receiverRadio:2,raceSyncMode:3,eventMode:0,anType:2,anRate:10,name:'Test pilot',pilotColor:33023,theme:'oceanic',selectedVoice:'default',lapFormat:'timeonly',ssid:'Test network',pwd:'',ledBrightness:80,ledPreset:2,ledSpeed:5,tracksEnabled:0,c5Pilots:[]};
const hooks={enabled:true,devices:[
  {ip:'192.168.4.12',name:'Start gate',events:15,state:'ok',okAgoMs:4000},
  {ip:'192.168.4.13',name:'',events:5,state:'backoff',failAgoMs:2000,lastCode:-1}],
  network:{hotspot:true,hotspotSsid:'FPVGate_1234',hotspotIp:'192.168.4.1',hotspotClients:2,wifi:false,ethernet:false,ready:true}};
let scans=0;
(async()=>{const browser=await chromium.launch({executablePath:process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});try{
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.dismiss());
  await page.addInitScript(()=>{window.EventSource=class{addEventListener(){}close(){}};});
  await page.route('**/*',async route=>{const req=route.request(),u=new URL(req.url());if(u.hostname!=='fpvgate.test')return route.abort();
    if(req.method()==='POST'){const body=req.postData()||'';writes.push({path:u.pathname,body});
      if(u.pathname==='/webhooks/update'){const p=new URLSearchParams(body),d=hooks.devices.find(x=>x.ip===p.get('ip'));if(p.has('events'))d.events=+p.get('events');if(p.has('name'))d.name=p.get('name');}
      if(u.pathname==='/webhooks/add'){const p=new URLSearchParams(body);hooks.devices.push({ip:p.get('ip'),name:p.get('name')||'',events:15,state:'unknown'});}
      if(u.pathname==='/webhooks/enable')hooks.enabled=new URLSearchParams(body).get('enabled')==='1';
      if(u.pathname==='/api/network/devices/scan')scans++;
      if(u.pathname==='/webhooks/send')return route.fulfill({status:202,json:{status:'OK',queued:2}});
      return route.fulfill({json:{status:'OK',queued:1}});}
    if(u.pathname==='/config')return route.fulfill({json:config});
    if(u.pathname==='/webhooks')return route.fulfill({json:{...hooks,webhooks:hooks.devices.map(d=>d.ip)}});
    if(u.pathname==='/api/network/devices')return route.fulfill({json:{state:'done',ageMs:10,devices:[
      {ip:'192.168.4.20',mac:'aa:bb:cc:dd:ee:ff',name:'wled-finish',service:'WLED',hotspot:true,mdns:true,web:true,added:false},
      {ip:'192.168.4.12',mac:'',name:'Start gate',service:'',hotspot:true,mdns:false,web:true,added:true}]}});
    if(u.pathname==='/races')return route.fulfill({json:{races:[]}});
    if(u.pathname==='/api/event')return route.fulfill({json:{version:3,name:'Test',nextId:1,pilots:[],groups:[],formats:[],schedule:{blocks:[],pos:0},active:{},races:[],gateRevision:0}});
    if(u.pathname==='/api/c5/race')return route.fulfill({json:{gateManaged:true,running:false,busy:false,timestamp:0,savedTimestamp:0,pilots:[]}});
    let file=path.join(root,u.pathname==='/'?'index.html':u.pathname);if(fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
    return route.fulfill({json:{status:'OK',running:false,enabled:false,checks:[]}});});
  await page.goto('http://fpvgate.test/',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof configLoaded!=='undefined'&&configLoaded&&document.querySelector('#settingsModal[data-redesigned]'),null,{timeout:15000}).catch(e=>{console.log(errors);throw e;});
  await page.click('#nav-link-config');

  // Connections > LED controllers
  await page.evaluate(()=>switchSettingsSection(null,'wifi'));
  await page.waitForSelector('#ledControllersMount .gl-ctl');
  assert.equal(await page.locator('#ledControllersMount .gl-ctl').count(),2);
  assert.match(await page.locator('#ledControllersMount .gl-status').innerText(),/FPVGate_1234/);
  await page.locator('#ledControllersMount .gl-ctl').nth(1).scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(out,'connections.png')});
  await page.click('#ledControllersMount [data-act="find"]');
  await page.waitForSelector('#glFinder .gl-found li');
  assert.equal(await page.locator('#glFinder [data-act="add-found"]').count(),1,'already-added device has no Add button');
  await page.locator('#glFinder').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(out,'find-devices.png')});
  await page.click('#glFinder [data-act="add-found"]');
  await page.waitForFunction(()=>document.querySelectorAll('#ledControllersMount .gl-ctl').length===3);
  // Rename
  await page.locator('#ledControllersMount [data-act="rename"]').nth(1).click();
  await page.fill('#ledControllersMount .gl-rename','Finish gate long name');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>[...document.querySelectorAll('#ledControllersMount .gl-name b')].some(b=>b.textContent==='Finish gate'));
  assert(writes.some(w=>w.path==='/webhooks/update'&&/name=Finish\+gate(&|$)/.test(w.body)),'name clipped to 11 chars');

  // LEDs > Gate LED controllers
  await page.evaluate(()=>switchSettingsSection(null,'led'));
  await page.waitForSelector('#gateLedBehaviourMount .gl-dev');
  assert.equal(await page.locator('#gateLedBehaviourMount .gl-dev').count(),3);
  const lap=page.locator('#gateLedBehaviourMount .gl-dev').nth(1).locator('input[data-bit="4"]');
  assert.equal(await lap.isChecked(),true);
  await lap.locator('xpath=..').click();
  await page.waitForTimeout(250);
  assert(writes.some(w=>w.path==='/webhooks/update'&&w.body.includes('events=1')),'lap bit cleared -> events=1');
  await page.locator('#gateLedBehaviourMount [data-act="light"]').first().click();
  await page.waitForSelector('#gateLedBehaviourMount .gl-light');
  await page.click('#gateLedBehaviourMount .gl-light [data-act="apply"]');
  await page.waitForTimeout(250);
  assert(writes.some(w=>w.path==='/webhooks/send'&&JSON.parse(w.body).ip==='192.168.4.12'));
  await page.locator('#gateLedBehaviourMount').scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(out,'leds.png'),fullPage:false});
  await page.locator('#glMaster').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(out,'leds-top.png')});await page.click('#glMaster');
  await page.waitForTimeout(200);
  assert(writes.some(w=>w.path==='/webhooks/enable'&&w.body==='enabled=0'));
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(150);
  await page.screenshot({path:path.join(out,'leds-mobile.png')});
  assert.deepEqual(errors,[]);
  console.log('Gate LED UI passed;',writes.length,'writes;',scans,'scan; screenshots in',out);
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});

import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {test,before,after} from 'node:test';
import {chromium,expect,type Browser,type Page} from '@playwright/test';
import {createApplication} from '../apps/server/src/application.ts';
import {readConfig} from '../apps/server/src/config.ts';
import {advanceOrders} from '../apps/server/src/commerce/simulator.ts';
import {editCart} from '../apps/server/src/commerce/cart.ts';
import {resourceRoot} from '../scripts/resources.ts';
import {testDatabase} from './database.ts';
import {complete,offline} from './phase7-fixture.ts';
const config=readConfig(process.env);
const fixture=testDatabase(config.DATABASE_URL);
const {db}=fixture;
const server=createServer();
const live=process.argv.includes('--live');
let browser:Browser, url:string;
let subscriptions=0, peak=0;
before(async()=>{
  await fixture.prepare();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();
  assert(address&&typeof address!=='string');
  url='http://127.0.0.1:'+address.port;
  server.on('request',(req,res)=>{
    if(req.url?.startsWith('/api/groups/')&&req.url.endsWith('/stream')){
      peak=Math.max(peak,++subscriptions);
      res.once('close',()=>subscriptions--);
    }
  });
  server.on('request',createApplication(db,{...config,NODE_ENV:'test',PORT:address.port,BETTER_AUTH_URL:url,
    WEATHER_ENABLED:live?'true':'false',ORDER_STEP_MS:60000},resolve('apps/web/dist'),live?undefined:offline));
  browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chromium'});
});
after(async()=>{
  await browser?.close();server.close();server.closeAllConnections();await fixture.dispose();
  console.log('Peak group streams',peak,'remaining',subscriptions);
  assert.equal(subscriptions,0);
});

const sizes=[[1920,1080],[1440,900],[1366,768],[1024,768],[768,1024],[430,932],[390,844],[375,812],[360,800]] as const;
const button=(p:Page,name:string)=>p.getByRole('button',{name,exact:true});
const ready=(p:Page)=>expect(button(p,'New chat')).toBeEnabled({timeout:45000});
const msg=(p:Page)=>p.getByLabel('Message Genie');
const ask=async(p:Page,text:string)=>{
  await msg(p).fill(text);
  await button(p,'Send message').click();
  await ready(p);
};
async function shot(p:Page,name:string,all=false,scroll=''){
  const size=p.viewportSize()!;
  for(const [width,height] of all?sizes:[[size.width,size.height] as const]){
    await p.setViewportSize({width,height});
    await p.evaluate(async scroll=>{
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      const log=document.querySelector('.chat-log');
      if(log)log.scrollTop=log.scrollHeight;
      if(scroll)document.querySelectorAll(scroll).item(document.querySelectorAll(scroll).length-1)?.scrollIntoView({block:'start'});
      else window.scrollTo(0,0);
    },scroll);
    await p.waitForTimeout(85);
    const bad=await p.evaluate(()=>Array.from(document.querySelectorAll('html,.groups,.group-card,.group-line,.chat-pane,.chat-log,.chat-foot,.composer,.voice-row,.context-strip,.bill-row,.review-card'))
      .filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).map(e=>e.className||e.nodeName));
    assert.deepEqual(bad,[],name+' '+width+' overflow '+bad.join(','));
    if(await msg(p).count())await expect(msg(p)).toBeInViewport({ratio:1});
    assert.equal(await p.locator('[aria-label="Invitation link"]').count(),0);
    if(process.env.CAPTURE_PHASE8==='1'){
      const folder=live?'live':width>1024?'desktop':width>500?'tablet':'mobile';
      await p.screenshot({path:resolve(resourceRoot,'Screenshots/Phase8',folder,width+'-'+name+'.png'),animations:'disabled'});
    }
  }
  await p.setViewportSize(size);
}
async function person(name:string,size=1,support=true){
  const [width,height]=sizes[size]!;
  const p=await browser.newPage({viewport:{width,height}});
  p.setDefaultTimeout(9000);
  if(live)p.on('response',async response=>{
    if(response.request().method()!=='POST')return;
    if(response.url().endsWith('/suggest'))console.log('Meter',JSON.stringify((await response.json()).metrics));
    if(response.url().includes('/api/genie/')){
      const rows=(await response.text()).trim().split('\n').map(s=>JSON.parse(s));
      const metrics=rows.at(-1)?.thread?.turns.at(-1)?.metrics;
      if(metrics)console.log('Meter',JSON.stringify(metrics));
    }
  });
  await p.addInitScript(enabled=>{
    const w=window as any;
    w.audio=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:(s:string)=>{w.shared=s;}}});
    w.SpeechRecognition=w.webkitSpeechRecognition=enabled?class{
      start(){w.rec=this;w.rec.onstart();}
      stop(){w.rec.onend();}
      abort(){w.aborted=true;}
    }:undefined;
    Object.defineProperty(window,'speechSynthesis',{value:enabled?{
      getVoices:()=>[],speak:(u:SpeechSynthesisUtterance)=>{w.audio.push({text:u.text,lang:u.lang});},
      cancel:()=>w.stopped=true}:undefined});
  },support);
  const data={name,email:randomUUID()+'@example.test',password:randomUUID()};
  assert((await p.request.post(url+'/api/auth/sign-up/email',{data})).ok());
  assert((await p.request.put(url+'/api/profile',{data:{city:'Bengaluru',diet:'veg',allergens:['peanut']}})).ok());
  const id:string=(await (await p.request.get(url+'/api/me')).json()).id;
  return {p,id};
}
async function mic(p:Page,hi=false){
  await button(p,'Voice input').click();
  if(hi)await p.getByLabel('Speech language').selectOption('hi-IN');
  await button(p,'Start listening').click();
  await expect(button(p,'Stop listening')).toBeEnabled();
}
async function dictate(p:Page,value:string,final=true){
  await p.evaluate(({value,final})=>(window as any).rec.onresult({results:[{isFinal:final,0:{transcript:value}}]}),{value,final});
  if(final)await button(p,'Stop listening').click();
}
async function speak(p:Page,text:string){
  await mic(p,true);await dictate(p,text);
  await expect(msg(p)).toHaveValue(text);
  await button(p,'Send message').click();await ready(p);
}
const orders=async(p:Page)=>(await (await p.request.get(url+'/api/orders')).json()).orders.length;

test('speech simulations · error recovery, interim, stop, discard, cancel, replay and cleanup',{skip:live},async t=>{
  const {p}=await person('Anika',8);t.after(()=>p.close());
  await p.goto(url+'/#genie');await ready(p);
  await shot(p,'welcome',true);
  for(const [error,note] of [['not-allowed','permission denied'],['audio-capture','No microphone'],['network','service unavailable']] as const){
    await mic(p);
    await p.evaluate(error=>(window as any).rec.onerror({error}),error);
    await expect(p.locator('.voice-box')).toContainText(note);
    await shot(p,error);
  }
  await mic(p);await button(p,'Stop listening').click();
  await expect(p.locator('.voice-box')).toContainText('No speech');
  await msg(p).fill('keep this');
  await mic(p);await dictate(p,'Do plate',false);
  await shot(p,'listening');
  const cdp=await p.context().newCDPSession(p);
  const heap=async()=>{await cdp.send('HeapProfiler.collectGarbage');return Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize/1024);};
  const before=await heap();
  for(let i=0;i<8;i++){await button(p,'Cancel').click();await mic(p);}
  console.log('After 8 mic cycles, JS heap KiB',before,'to',await heap());
  await cdp.detach();
  await button(p,'Cancel').click();
  await expect(msg(p)).toHaveValue('keep this');
  await mic(p);await dictate(p,'Do plate');
  await button(p,'Discard').click();
  await expect(msg(p)).toHaveValue('keep this');
  await mic(p);await dictate(p,'Bhai prawn curry order kar do');
  await expect(p.locator('.exchange')).toHaveCount(0);
  await button(p,'Send message').click();await ready(p);
  await expect(p.locator('.reply')).toContainText('compatible');
  await shot(p,'conflict',false,'.exchange');
  await button(p,'Read response aloud').click();
  await button(p,'Stop speaking').click();
  await button(p,'Read response aloud').click();
  assert.equal(await p.evaluate(()=>(window as any).audio.length),2);
  await mic(p);
  assert(await p.evaluate(()=>(window as any).stopped));
  await p.evaluate(()=>{(window as any).aborted=false;location.hash='groups';});
  await expect(button(p,'Create group')).toBeVisible();
  assert(await p.evaluate(()=>(window as any).aborted));
  const unsupported=await person('Kabir',4,false);
  t.after(()=>unsupported.p.close());
  await unsupported.p.goto(url+'/#genie');
  await ready(unsupported.p);
  await button(unsupported.p,'Voice input').click();
  await expect(unsupported.p.locator('.voice-box')).toContainText('unsupported');
  await shot(unsupported.p,'unsupported');
  await button(unsupported.p,'Automatic spoken replies').click();
  await expect(unsupported.p.getByText(/playback unavailable/)).toBeVisible();
});
test('voice drafts and replies with language switching, confirmation and delivery',async t=>{
  const {p}=await person('Mira');t.after(()=>p.close());
  await p.goto(url+'/#genie');await ready(p);
  await button(p,'Automatic spoken replies').click();
  await mic(p);
  await dictate(p,'Suggest vegetarian brake fast');
  await shot(p,'transcript');
  await msg(p).fill('Suggest vegetarian breakfast');
  await shot(p,'corrected');
  await button(p,'Send message').click();await ready(p);
  await expect(p.locator('.dish-card').first()).toBeVisible();
  await shot(p,'breakfast',false,'.exchange');
  await expect(button(p,'Stop audio')).toBeVisible();
  await button(p,'Stop audio').click();
  await speak(p,'Bhai spicy veg dikhao, bina moongfali');
  await shot(p,'hinglish',true,'.exchange');
  await speak(p,'मुझे शाकाहारी खाना दिखाओ।');
  await shot(p,'hindi',false,'.exchange');
  await speak(p,'पहला वाला ऑर्डर कर दो');
  await speak(p,'हाँ, लेकिन दो प्लेट कर दो');
  await expect(p.locator('.review-card')).toContainText('2 ×');
  await shot(p,'hindi-change',true);
  assert.equal(await orders(p),0);
  await speak(p,'नहीं');
  assert.equal(await orders(p),0);
  await speak(p,'इसे दो कर दो');
  await speak(p,'हाँ, ऑर्डर कर दो');
  await expect(p.locator('.receipt')).toHaveAttribute('data-status','PLACED');
  assert.equal(await orders(p),1);
  assert.equal(await p.evaluate(()=>(window as any).audio.at(-1).lang),'hi-IN');
  await advanceOrders(db,new Date(Date.now()+300000));
  await expect(p.locator('.receipt')).toHaveAttribute('data-status','DELIVERED');
  await shot(p,'switch-tracking');
  await p.reload();await ready(p);
  await expect(button(p,'Automatic spoken replies')).toHaveAttribute('aria-pressed','true');
});
test('time, personal history and weather cards',async t=>{
  const {p,id}=await person('Tara',3);t.after(()=>p.close());
  for(let i=0;i<4;i++)await complete(db,id,{D0001:1});
  await p.goto(url+'/#genie');await ready(p);
  for(const [text,name] of [['Suggest something for lunch','lunch'],['Shaam ko kya khaun?','evening'],['Raat ke liye kuch halka dikhao','dinner'],
    ['What should I eat right now based on my usual food and weather?',live?'weather':'fallback']] as const){
    await ask(p,text);
    const exchange=p.locator('.exchange').last();
    await expect(exchange.locator('.dish-card').first()).toBeVisible();
    await expect(exchange.locator('.context-strip')).toContainText(live?'Open-Meteo':'Time & preferences only');
    await shot(p,name,name==='weather','.exchange');
  }
  await expect(p.locator('.exchange').last()).toContainText('Ordered before');
  await shot(p,'personalized',false,'.context-strip');
});
test('independent high-value spoken approvals',{skip:live},async t=>{
  const {p,id}=await person('Aarav',6);t.after(()=>p.close());
  await editCart(db,id,{action:'add',dish_id:'D0001',quantity:6});
  await p.goto(url+'/#genie');await ready(p);
  await speak(p,'Order kar do');
  await speak(p,'Haan');
  await expect(p.locator('.review-card.second')).toBeVisible();
  assert.equal(await orders(p),0);
  await shot(p,'spoken-second');
  await speak(p,'हाँ');
  assert.equal(await orders(p),1);
});

async function invite(p:Page){
  await button(p,'Copy invitation link').click();
  await expect(p.getByText('Invitation copied')).toBeVisible();
  const value=await p.evaluate(()=>(window as any).shared);
  assert(value?.startsWith(url+'/#join='));
  return value as string;
}
async function create(p:Page,name:string){
  await p.goto(url+'/#groups');
  await p.getByLabel('Group name').fill(name);
  await shot(p,'create');
  await button(p,'Create group').click();
  await expect(button(p,'Copy invitation link')).toBeVisible();
  return invite(p);
}
async function join(p:Page,link:string){
  await p.goto(link);
  await expect(button(p,'Join group')).toBeVisible();
  assert(!p.url().includes('join='));
  await shot(p,'join');
  await button(p,'Join group').click();
  await expect(p.locator('.live')).toContainText('Live');
}
const total=(p:Page)=>p.locator('#shared h2').last();
const add=(p:Page,i=0)=>p.locator('.food-pick button').nth(i).click();
test('J/L/M · three independent contexts, concurrent updates, reconnect, group voice picks, checkout, tracking and isolation',async t=>{
  const [{p:a},{p:b},{p:c}]=await Promise.all([person('Mira'),person('Ravi',4),person('Ananya',8)]);
  t.after(async()=>{for(const p of [a,b,c])await p.close();});
  const link=await create(a,'Friday dinner');
  const path='/api/groups/'+a.url().split('/').at(-1);
  const other=await c.request.post(url+'/api/groups',{data:{name:'Separate',nickname:'Other'}});
  assert.equal((await a.request.get(url+'/api/groups/'+(await other.json()).id)).status(),404);
  assert.equal((await b.request.get(url+path)).status(),404);
  await shot(a,'invite');
  await join(b,link);await join(c,link);
  await expect(a.locator('.contribution')).toHaveCount(3);
  await expect(button(c,'Close contributions')).toHaveCount(0);
  await button(a,'Automatic spoken replies').click();
  await mic(a,true);
  await dictate(a,'Mausam ke hisaab se veg batao, bina peanut');
  await button(a,'Ask').click();
  await expect(button(a,'All dishes')).toBeVisible({timeout:45000});
  if(live)await expect(a.locator('.groups')).toContainText('Open-Meteo');
  await shot(a,'group-picks');
  const start=performance.now();
  await Promise.all([add(a),add(b,1),add(c,2)]);
  for(const p of [a,b,c])await expect(p.locator('#shared')).not.toContainText('Still choosing');
  console.log('Three independent browsers synchronized in',Math.round(performance.now()-start),'ms');
  const sum=await total(a).textContent();
  for(const p of [b,c])await expect(total(p)).toHaveText(sum!);
  await shot(a,'contributions',true,'#shared');
  await b.context().setOffline(true);
  await c.locator('.group-step button').last().click();
  await expect(total(a)).not.toHaveText(sum!);
  await b.context().setOffline(false);
  await expect(total(b)).toHaveText((await total(a).textContent())!,{timeout:16000});
  await b.reload();
  await expect(b.locator('.contribution')).toHaveCount(3);
  await shot(b,'reconnected',false,'#shared');
  await button(a,'Close contributions').click();
  await expect(b.getByText('Contributions closed')).toBeVisible();
  await shot(c,'closed');
  await button(a,'Review group order').click();
  await expect(button(a,'Place group order')).toBeVisible();
  await shot(a,'combined',true,'.group-layout');
  await button(a,'Place group order').click();
  if(await button(a,'Confirm group again').isVisible())await button(a,'Confirm group again').click();
  await expect(a.locator('.group-card h2').first()).toHaveText('Order placed');
  assert.equal(await orders(a),1);
  assert(await a.evaluate(()=>(window as any).audio.at(-1).text.includes('placed')));
  await shot(a,'placed');
  for(const [i,stage] of ['Restaurant accepted','Preparing your food','Out for delivery','Order delivered'].entries()){
    await advanceOrders(db,new Date(Date.now()+60000*(i+1)));
    for(const p of [a,b,c])await expect(p.locator('.group-card h2').first()).toHaveText(stage);
    if(i===2){await c.locator('summary').last().click();await shot(c,'group-live',true,'.group-layout');}
  }
  await shot(b,'delivered');
});
test('K · high-value group review, second approval and live cancellation',{skip:live},async t=>{
  const {p:a}=await person('Rohan'),{p:b}=await person('Nisha',6);
  t.after(async()=>{await a.close();await b.close();});
  const link=await create(a,'The weekend table');
  await join(b,link);
  const path=url+'/api/groups/'+a.url().split('/').at(-1);
  for(const [p,id,quantity] of [[a,'D0001',5],[b,'D0004',1]] as const){
    const g=await (await p.request.get(path)).json();
    const version=g.members.find((m:{mine:boolean})=>m.mine).version;
    assert((await p.request.post(path,{data:{action:'set',dish_id:id,quantity,version}})).ok());
  }
  await expect(total(a)).toHaveText('₹2,001');
  await button(a,'Close contributions').click();
  await button(a,'Review group order').click();
  await button(a,'Place group order').click();
  await expect(button(a,'Confirm group again')).toBeVisible();
  assert.equal(await orders(a),0);
  await shot(a,'group-second',false,'.group-layout');
  await button(a,'Confirm group again').click();
  await expect(b.locator('.group-card h2').first()).toHaveText('Order placed');
  assert.equal(await orders(a),1);
  await button(a,'Cancel order').click();
  await expect(b.locator('.group-card h2').first()).toHaveText('Order cancelled');
  await shot(b,'cancelled');
});

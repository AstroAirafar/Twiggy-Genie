import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { test, before, after } from 'node:test';
import { chromium, expect, type Browser, type Page } from '@playwright/test';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import { advanceOrders } from '../apps/server/src/commerce/simulator.ts';
import { editCart } from '../apps/server/src/commerce/cart.ts';
import { resourceRoot } from '../scripts/resources.ts';
import { testDatabase } from './database.ts';
import { complete, offline, lifecycle } from './phase7-fixture.ts';

const live = process.argv.includes('--live');
const capture = process.env.CAPTURE_PHASE7 === '1';
const config = readConfig(process.env);
const fixture = testDatabase(config.DATABASE_URL);
const { db } = fixture;
const server = createServer();
let browser:Browser;
let url:string;
let resume: (() => void) | undefined;
let connections = 0;
before(async () => {
  await fixture.prepare();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  url = 'http://127.0.0.1:' + addr.port;
  server.on('request',(req,res) => {
    if (req.url !== '/api/orders/stream') return;
    connections++;
    res.on('close',() => connections--);
  });
  server.on('request',createApplication(db,{...config,PORT:addr.port,NODE_ENV:'test',BETTER_AUTH_URL:url,ORDER_STEP_MS:60000},
    resolve('apps/web/dist'),live ? undefined : {
      model:offline.model,
      start(ctx) {
        if (ctx.message === 'Chat during delivery') return async () => {
          ctx.write('I’m checking');
          await new Promise<void>(done => { resume = done; });
          ctx.write(' your preferences.');
          return [];
        };
        return offline.start(ctx);
      },
    }));
  browser = await chromium.launch({channel:process.platform === 'win32' ? 'msedge' : 'chromium'});
});
after(async () => {
  resume?.();
  await browser?.close();
  server.close();
  server.closeAllConnections();
  await fixture.dispose();
});
const sizes = [[1920,1080],[1440,900],[1366,768],[1024,768],[768,1024],[430,932],[390,844],[375,812],[360,800]] as const;
const input = { city:'Bengaluru',diet:'veg',allergens:[] };
const button = (p:Page,name:string) => p.getByRole('button',{name,exact:true});
const ready = (p:Page) => expect(button(p,'New chat')).toBeEnabled({timeout:45000});
async function account(p:Page) {
  const credentials = {name:'Mira', email:randomUUID()+'@example.test', password:randomBytes(16).toString('hex')};
  const api = p.request;
  assert((await api.post(url+'/api/auth/sign-up/email',{data:credentials})).ok());
  assert((await api.put(url+'/api/profile',{data:input})).ok());
  const id:string = (await (await api.get(url+'/api/me')).json()).id;
  return {id,credentials};
}
async function shot(p:Page,name:string,all=false) {
  const size = p.viewportSize()!;
  for (const [width,height] of all ? sizes : [[size.width,size.height] as const]) {
    await p.setViewportSize({width,height});
    await p.evaluate(async name => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      const log = document.querySelector('.chat-log');
      if (log && name !== 'new-customer') log.scrollTop = log.scrollHeight;
      if (name === 'delivered') document.querySelector('.receipt')?.scrollIntoView({block:'center'});
    },name);
    const bad = await p.evaluate(() => {
      const all = document.querySelectorAll('html,.chat-pane,.chat-toolbar,.cart-pane,.cart-pane fieldset,.chat-log,.chat-foot,.bill-row,.review-card,.remember,.composer,.stage,.line-tools');
      return Array.from(all).filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.className || el.nodeName);
    });
    assert.deepEqual(bad,[],name+' '+width+' overflow in '+bad.join(','));
    await expect(p.getByLabel('Message Genie')).toBeInViewport({ratio:1});
    if (capture) {
      const group = live ? 'live' : width>1024 ? 'desktop' : width>500 ? 'tablet' : 'mobile';
      await p.screenshot({path:resolve(resourceRoot,'Screenshots/Phase7',group,width+'-'+name+'.png'),animations:'disabled'});
    }
  }
  await p.setViewportSize(size);
}
async function say(p:Page,text:string) {
  await p.getByLabel('Message Genie').fill(text);
  await p.getByLabel('Message Genie').press('Enter');
  await ready(p);
}
async function click(p:Page,name:string) {
  await button(p,name).click();
  await ready(p);
}
const stage = (p:Page,status:string) => expect(p.locator('.receipt').last()).toHaveAttribute('data-status',status);
const navigate = async (p:Page) => { await p.goto(url+'/#genie'); await ready(p); };
const stepTo = (placed:string,i:number) => advanceOrders(db,new Date(Date.parse(placed)+60000*i));

test('F · reconnect from preparation after two committed stages and a separate cart edit',async t => {
  const ctx = await browser.newContext({viewport:{width:390,height:844}});
  t.after(()=>ctx.close());
  const p = await ctx.newPage();
  const {id} = await account(p);
  await complete(db,id,{D0001:1});
  await navigate(p);
  await say(p,'Order my usual but make it two.');
  await expect(button(p,'Yes, place order')).toBeInViewport({ratio:1});
  await shot(p,'quantity-preview');
  await click(p,'Yes, place order');
  const {placed_at} = (await (await p.request.get(url+'/api/orders')).json()).orders[0];
  await stepTo(placed_at,2);
  await stage(p,'PREPARING');
  await p.reload();
  await ready(p);
  await stage(p,'PREPARING');
  const turns = await p.locator('.exchange').count();
  await ctx.setOffline(true);
  await expect(p.locator('.syncing')).toBeVisible();
  await shot(p,'offline');
  await stepTo(placed_at,4);
  await editCart(db,id,{action:'add',dish_id:'D0009',quantity:1});
  await stage(p,'PREPARING');
  const start = performance.now();
  await ctx.setOffline(false);
  await stage(p,'DELIVERED');
  await expect(p.locator('.mobile-cart')).toContainText('228');
  console.log('Browser recovery ms',performance.now()-start);
  await p.getByText('Order timeline').click();
  await expect(p.locator('.stage')).toHaveCount(5);
  await expect(p.locator('.exchange')).toHaveCount(turns);
  await shot(p,'reconnected');
  await p.reload();
  await ready(p);
  await stage(p,'DELIVERED');
  await expect.poll(()=>connections).toBe(1);
  const rows = (await db.pool.query('SELECT metrics FROM genie_turns WHERE owner_id=$1 ORDER BY revision',[id])).rows;
  assert.equal(rows.length,2);
  if (live) {
    assert.equal(rows[0]!.metrics.meteredCalls,1);
    assert.equal(rows[1]!.metrics.modelCalls,0);
    for (const row of rows) console.log('BrowserTurn',JSON.stringify(row.metrics));
  }
});

if (!live) test('responsive memory, lifecycle, history, independent receipts, cross-tab cancel and logout',async t => {
  const ctx = await browser.newContext({viewport:{width:1440,height:900}});
  t.after(()=>ctx.close());
  const p = await ctx.newPage();
  const errors:string[] = [];
  p.on('pageerror',e=>errors.push(e.message));
  const {id,credentials} = await account(p);
  await navigate(p);
  await shot(p,'welcome',true);
  await click(p,'Your usual');
  await expect(p.locator('.reply').last()).toContainText('don’t have any delivered');
  await p.locator('.activity summary').last().click();
  await expect(p.locator('.activity b').first()).toBeVisible();
  await p.locator('.activity summary').last().click();
  await p.locator('.chat-log').evaluate(log => {log.scrollTop=0;});
  await shot(p,'new-customer');
  await complete(db,id,{D0001:1});
  await complete(db,id,{D0001:1});
  await click(p,'New chat');
  await click(p,'Your usual');
  await expect(p.locator('.remember')).toContainText('Ordered 2 times');
  await shot(p,'usual',true);
  await click(p,'Order again');
  await expect(p.locator('.g-total')).toContainText('343');
  await click(p,'Increase Mysore Masala Dosa');
  await expect(p.locator('.g-total')).toContainText('686');
  await shot(p,'quantity-preview',true);
  await p.setViewportSize({width:375,height:812});
  await p.locator('.mobile-cart').click();
  await expect(p.locator('.cart-pane')).toBeVisible();
  await shot(p,'cart');
  await p.keyboard.press('Escape');
  await expect(p.locator('.cart-pane')).toBeHidden();
  await p.setViewportSize({width:1440,height:900});
  await click(p,'Yes, place order');
  await stage(p,'PLACED');
  await shot(p,'placed');
  const orders = async () => (await (await p.request.get(url+'/api/orders')).json()).orders;
  const first = (await orders())[0];
  const tab = await ctx.newPage();
  await tab.setViewportSize({width:360,height:800});
  await navigate(tab);
  await expect.poll(()=>connections).toBe(2);
  await tab.bringToFront();
  await p.getByLabel('Message Genie').fill('Chat during delivery');
  await button(p,'Send message').click();
  await expect(p.locator('.thinking')).toBeVisible();
  await expect.poll(()=>!!resume).toBe(true);
  try {
    await stepTo(first.placed_at,1);
    for (const page of [p,tab]) await stage(page,'ACCEPTED');
    await expect(p.locator('.thinking')).toBeVisible();
    await shot(tab,'accepted');
  } finally { resume?.(); }
  await ready(p);
  await expect(p.locator('.reply').last()).toHaveText('I’m checking your preferences.');
  await p.bringToFront();
  await click(p,'New chat');
  await click(p,'Last delivery');
  await shot(p,'previous');
  await click(p,'Order again');
  await expect(button(p,'Yes, place order')).toBeVisible();
  await stepTo(first.placed_at,2);
  await stage(tab,'PREPARING');
  await shot(tab,'preparing');
  await expect(button(p,'Yes, place order')).toBeEnabled();
  await click(p,'Yes, place order');
  const second = (await orders())[0];
  await expect(p.locator('.live-orders button')).toHaveCount(2);
  await shot(p,'multiple-active');
  const other = await browser.newContext();
  t.after(()=>other.close());
  assert((await other.request.post(url+'/api/auth/sign-in/email',{data:{email:credentials.email,password:credentials.password}})).ok());
  assert((await other.request.post(url+'/api/orders/'+second.order_id+'/cancel',{data:{}})).ok());
  await stage(p,'CANCELLED');
  await shot(p,'cancelled');
  await click(p,'History');
  await p.locator('.past').filter({hasText:'What do I usually eat?'}).first().click();
  await ready(p);
  await stage(p,'PREPARING');
  await p.getByRole('link',{name:'Order food'}).click();
  await button(p,'Orders').click();
  await expect(p.getByText(/PREPARING ·/)).toBeVisible();
  await stepTo(first.placed_at,3);
  await expect(p.getByText(/OUT FOR DELIVERY ·/)).toBeVisible();
  await stage(tab,'OUT_FOR_DELIVERY');
  await shot(tab,'out-for-delivery');
  await p.getByRole('link',{name:'Ask Genie'}).click();
  await ready(p);
  await click(p,'History');
  await p.locator('.past').filter({hasText:'What do I usually eat?'}).first().click();
  await ready(p);
  await stepTo(first.placed_at,4);
  await stage(p,'DELIVERED');
  await stage(tab,'DELIVERED');
  await tab.getByText('Order timeline').click();
  await expect(tab.locator('.stage')).toHaveCount(lifecycle.length);
  await shot(tab,'delivered',true);
  await tab.close();
  await expect.poll(()=>connections).toBe(1);
  await complete(db,id,{D0001:5,D0004:1});
  await click(p,'New chat');
  await say(p,'Repeat my last order.');
  await shot(p,'large-preview');
  await click(p,'Yes, place order');
  await expect(button(p,'Confirm again')).toBeEnabled();
  await shot(p,'reconfirm',true);
  await click(p,'Confirm again');
  await stage(p,'PLACED');
  await stepTo((await orders())[0].placed_at,4);
  await stage(p,'DELIVERED');
  await p.getByText('Order timeline').click();
  await shot(p,'complete');
  assert((await p.request.put(url+'/api/profile',{data:{...input,allergens:['gluten']}})).ok());
  await p.reload();
  await ready(p);
  await say(p,'Repeat my last order.');
  await expect(p.locator('.remember .warn').last()).toContainText('allergen');
  await p.locator('.remember').last().scrollIntoViewIfNeeded();
  if (capture) await p.screenshot({path:resolve(resourceRoot,'Screenshots/Phase7/desktop/1440-incompatible.png')});
  await button(p,'Log out').click();
  await expect(p.getByRole('link',{name:'Log in'})).toBeVisible();
  await expect.poll(()=>connections).toBe(0);
  const fresh = await account(p);
  assert.notEqual(id,fresh.id);
  await p.reload();
  await navigate(p);
  await expect(p.locator('.receipt,.live-orders,.exchange')).toHaveCount(0);
  await click(p,'Your usual');
  await expect(p.locator('.reply')).toContainText('don’t have any delivered');
  await p.close();
  await expect.poll(()=>connections).toBe(0);
  assert.deepEqual(errors,[]);
});

if (!live) test('long conversation, large totals, keyboard and multi-item cart at narrow width',async t => {
  const ctx = await browser.newContext({viewport:{width:360,height:800}});
  t.after(()=>ctx.close());
  const p = await ctx.newPage();
  const {id} = await account(p);
  await complete(db,id,{D2425:9,D1218:3,D1215:1});
  const thread = (await (await p.request.post(url+'/api/genie',{data:{}})).json()).id;
  const path = url+'/api/genie/'+thread;
  for (let revision=0;revision<50;revision++) {
    const response = await p.request.post(path,{data:{request_id:randomUUID(),revision,action:{kind:'refresh'}}});
    assert(response.ok());
    await response.dispose();
  }
  await navigate(p);
  await expect(p.locator('.exchange')).toHaveCount(50);
  await say(p,'Repeat my last order.');
  await expect(p.locator('.exchange')).toHaveCount(50);
  await expect(button(p,'Yes, place order')).toBeInViewport({ratio:1});
  await shot(p,'long-preview');
  await p.locator('.mobile-cart').click();
  await expect(p.locator('.g-lines article')).toHaveCount(3);
  await expect(button(p,'Review order')).toBeInViewport({ratio:1});
  await shot(p,'long-cart');
  await p.keyboard.press('Escape');
  await say(p,'What did I order last time?');
  await expect(p.locator('.remember')).toContainText('Paneer Butter Masala (Regular)');
  await shot(p,'long-meal');
});

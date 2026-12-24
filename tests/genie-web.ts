import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, before, after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect, type Browser } from '@playwright/test';
import { createApplication } from '../apps/server/src/application.ts';
import { readConfig } from '../apps/server/src/config.ts';
import type { Provider } from '../apps/server/src/genie/model.ts';
import { resourceRoot } from '../scripts/resources.ts';
import { testDatabase } from './database.ts';

const live = process.env.GENIE_WEB_LIVE === '1';
const fixture: Provider = {
  model: 'browser-fixture',
  start: ({ message, write }) => async feedback => {
    if (!feedback.length) {
      if (message.includes('nice')) { write('What kind of food are you in the mood for?'); return []; }
      if (message.includes('chicken')) return [{ name:'add_to_cart',args:{dish_id:'D0002'} }];
      if (message.includes('peanut')) return [{ name:'add_to_cart',args:{dish_id:'D0010'} }];
      if (message.includes('total')) return [{ name:'view_cart',args:{} }];
      if (message.includes('unavailable')) throw new Error('Fixture outage');
      return [{name:'search_restaurants',args:{ restaurant_name:'Chaat Hub 1' }}];
    }
    if (feedback[0]!.result.error) { write(String(feedback[0]!.result.error)); return []; }
    if (feedback[0]!.call.name === 'view_cart') { write('Your total is ₹' + feedback[0]!.result.total + '.'); return []; }
    write('Here are a few options');
    await delay(850);
    write(' from Chaat Hub 1. Which would you like?');
    return [];
  },
};
const db = testDatabase(readConfig(process.env).DATABASE_URL);
const server = createServer();
const phase6 = process.env.CAPTURE_PHASE6 === '1';
const dir = resolve(resourceRoot,phase6 ? 'Screenshots/Phase6' : 'Screenshots/Phase5',live ? 'live-browser' : 'browser');
let url: string;
let browser: Browser;
before(async () => {
  await db.prepare();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  url = 'http://127.0.0.1:' + addr.port;
  server.on('request',createApplication(db.db,{ ...readConfig(process.env), PORT:addr.port, NODE_ENV:'test',
    BETTER_AUTH_URL:url, ORDER_STEP_MS:60000 },resolve('apps/web/dist'),live ? undefined : fixture));
  browser = await chromium.launch({ channel:process.platform === 'win32' ? 'msedge' : 'chromium' });
  if (phase6 || process.env.CAPTURE_PHASE5 === '1') mkdirSync(dir,{recursive:true});
});
after(async () => {
  await browser?.close();
  server.close();
  server.closeAllConnections();
  await db.dispose();
});

for (const [device,width,height] of [['desktop',1440,960],['tablet',820,1080],['mobile',375,812]] as const) {
  if (live && device !== 'desktop') continue;
  test('Genie in ' + device + (live ? ' with Vertex' : ' with fixture'), async t => {
    const context = await browser.newContext({ viewport:{ width,height } });
    t.after(async () => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(live ? 50000 : 8000);
    const errors: string[] = [];
    page.on('pageerror',e => errors.push(e.message));
    const button = (name:string) => page.getByRole('button',{name,exact:true});
    const click = async (name:string) => button(name).click();
    const text = (s:string) => page.getByText(s,{exact:true}).last();
    const ready = () => expect(button('New chat')).toBeEnabled({ timeout:live ? 50000 : 8000 });
    const shot = async (name:string) => {
      await page.waitForTimeout(120);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        Array.from(document.querySelectorAll('.chat-log,.cart-pane,.review-card,.chat-pane,.chat-toolbar,.chat-foot'))
          .every(el=>!el.clientWidth || el.scrollWidth <= el.clientWidth + 1)), name + ' horizontal overflow');
      if (phase6 || process.env.CAPTURE_PHASE5 === '1') await page.screenshot({path:resolve(dir,device+'-'+name+'.png'),animations:'disabled'});
    };
    async function say(message:string,partial = false) {
      await page.getByLabel('Message Genie').fill(message);
      await click('Send message');
      if (!partial) await ready();
    }
    const email = randomUUID()+'@example.test';
    const password = randomBytes(16).toString('hex');
    await page.goto(url);
    await expect(page.getByRole('link',{ name:'Sign up' })).toBeVisible();
    await shot('home');
    await page.getByRole('link',{ name:'Sign up' }).click();
    await page.getByLabel('Name',{exact:true}).fill('Mira');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await click('Create account');
    await page.getByLabel('Delivery address').fill('12 Garden Road');
    await page.getByLabel('Vegetarian',{ exact:true }).check();
    await page.getByLabel('Peanut').check();
    await page.getByLabel('Default budget').fill('3000');
    await click('Save profile');
    await page.getByRole('link',{name:/Chat with Genie/}).click();
    await ready();
    await shot('empty');
    if (live) {
      await page.evaluate(() => {
        const log = document.querySelector('.chat-log')!;
        const observed = new Set<string>();
        new MutationObserver(() => {
          const partial = log.querySelector('.reply:has(.thinking)');
          if (partial) observed.add((partial.firstChild?.textContent ?? '').trim());
          log.setAttribute('data-updates',String(observed.size));
        }).observe(log,{subtree:true,childList:true,characterData:true});
      });
      await say('Order a spicy vegetarian dish without peanuts under ₹300 within 30 minutes.',true);
      await expect(page.locator('.thinking')).toBeVisible();
      await shot('waiting');
      await ready();
      await expect(button('Yes, place order')).toBeVisible();
      const updates = Number(await page.locator('.chat-log').getAttribute('data-updates'));
      console.log('Live browser usage · distinct partial renders', updates);
      assert(updates >= 2);
      await shot('preview');
      await click('Yes, place order');
      await ready();
      await expect(button('Track order')).toBeVisible();
      await shot('receipt');
      const turns = (await db.db.pool.query('SELECT metrics FROM genie_turns ORDER BY revision')).rows;
      console.log('Live browser usage', JSON.stringify(turns));
      assert(turns[0].metrics.meteredCalls > 0);
      assert.equal((await db.db.pool.query('SELECT id FROM orders')).rowCount,1);
      return;
    }
    await say('Something nice.');
    await expect(text('What kind of food are you in the mood for?')).toBeVisible();
    await shot('clarify');
    await say('Find Chaat Hub 1',true);
    await expect(text('Here are a few options')).toBeVisible();
    await shot('streaming');
    await ready();
    await expect(page.locator('.dish-card').first()).toBeVisible();
    await shot('recommendations');
    await page.locator('.activity summary').last().click();
    await expect(text('search_restaurants')).toBeVisible();
    await shot('trace');
    await page.locator('.venue').first().click();
    await ready();
    await shot('menu');
    await button('Add').last().scrollIntoViewIfNeeded();
    await page.locator('.exchange').last().locator('.dish-card').first().getByRole('button',{name:'Add',exact:true}).click();
    await ready();
    const mobile = width <= 940;
    const show = async () => {
      if (mobile && !await page.locator('.cart-pane').isVisible()) await page.locator('.mobile-cart').click();
    };
    await show();
    await expect(page.locator('.g-total')).toContainText('₹343');
    await shot('cart');
    await click('Increase Mysore Masala Dosa');
    await ready();
    await show();
    await expect(page.locator('.g-total')).toContainText('686');
    await shot('quantity');
    if (mobile) await click('Close cart');
    await page.reload();
    await ready();
    await show();
    await expect(page.locator('.g-total')).toContainText('686');
    await click('Review order');
    await ready();
    await expect(button('Yes, place order')).toBeInViewport({ratio:1});
    await shot('preview');
    await click('No, thanks');
    await ready();
    await say('Add chicken D0002');
    await shot('diet');
    await say('Add peanut dish D0010');
    await shot('allergen');
    await show();
    for (let i=0;i<4;i++) {
      await click('Increase Mysore Masala Dosa');
      await ready();
      await show();
    }
    await click('Review order');
    await ready();
    await click('Yes, place order');
    await ready();
    await expect(button('Confirm again')).toBeVisible();
    await expect(button('Confirm again')).toBeInViewport({ratio:1});
    await shot('second');
    await click('Confirm again');
    await ready();
    await expect(button('Track order')).toBeVisible();
    await shot('placed');
    await click('Track order');
    await ready();
    await page.locator('.receipt').last().getByText('Order timeline').click();
    await shot('track');
    await click('Cancel order');
    await ready();
    await expect(page.locator('.receipt h3').last()).toContainText('cancelled');
    await shot('cancelled');
    await click('New chat');
    await ready();
    await click('History');
    await shot('history');
    await page.locator('.past').last().click();
    await ready();
    await expect(page.locator('.receipt h3').last()).toContainText('cancelled');
    await say('Model unavailable');
    await expect(page.getByRole('alert')).toContainText('Order food');
    await shot('error');
    await click('Log out');
    await expect(page.getByRole('link',{name:'Log in'})).toBeVisible();
    await page.getByRole('link',{name:'Log in'}).click();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await click('Log in');
    await page.getByRole('link',{name:/Chat with Genie/}).click();
    await ready();
    await expect(page.locator('.receipt h3').last()).toContainText('cancelled');
    assert.deepEqual(errors,[]);
  });
}

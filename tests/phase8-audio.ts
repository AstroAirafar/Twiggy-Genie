// Opt-in: use a synthetic English WAV, a disposable database and live Vertex.
import {chromium,expect} from '@playwright/test';
import {test} from 'node:test';
import {statSync} from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {readConfig} from '../apps/server/src/config.ts';
import {createApplication} from '../apps/server/src/application.ts';
import {advanceOrders} from '../apps/server/src/commerce/simulator.ts';
import {resourceRoot} from '../scripts/resources.ts';
import {testDatabase} from './database.ts';

test('A · real browser recognition attempt, explicit correction, live recommendations, approval and tracking',async t=>{
  const wav=process.env.SPEECH_FIXTURE;
  assert(wav&&statSync(wav).size>1024,'Set SPEECH_FIXTURE to a synthetic WAV');
  const config=readConfig(process.env);
  const fixture=testDatabase(config.DATABASE_URL);
  await fixture.prepare();
  t.after(()=>fixture.dispose());
  const server=createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr=server.address();
  assert(addr&&typeof addr!=='string');
  const url='http://127.0.0.1:'+addr.port;
  server.on('request',createApplication(fixture.db,{...config,NODE_ENV:'test',PORT:addr.port,
    BETTER_AUTH_URL:url,ORDER_STEP_MS:60000,WEATHER_ENABLED:'true'},resolve('apps/web/dist')));
  const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chromium',
    args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+resolve(wav)]});
  try{
    const p=await browser.newPage({viewport:{width:1366,height:768}});
    const button=(name:string)=>p.getByRole('button',{name,exact:true});
    const ready=()=>expect(button('New chat')).toBeEnabled({timeout:45000});
    const field=p.getByLabel('Message Genie');
    const capture=async(name:string)=>{
      if(process.env.CAPTURE_PHASE8==='1')await p.screenshot({path:resolve(resourceRoot,'Screenshots/Phase8/audio/1366-'+name+'.png')});
    };
    p.on('response',async response=>{
      if(response.request().method()==='POST'&&response.url().includes('/api/genie/')){
        const event=JSON.parse((await response.text()).trim().split('\n').at(-1)!);
        if(event.thread)console.log('Meter',JSON.stringify(event.thread.turns.at(-1).metrics));
      }
    });
    const data={name:'Tara',email:randomUUID()+'@example.test',password:randomUUID()};
    assert((await p.request.post(url+'/api/auth/sign-up/email',{data})).ok());
    assert((await p.request.put(url+'/api/profile',{data:{city:'Bengaluru',diet:'veg',allergens:['peanut']}})).ok());
    await p.goto(url+'/#genie');
    await ready();
    await button('Automatic spoken replies').click();
    await button('Voice input').click();
    await capture('notice');
    if(!await button('Start listening').isVisible()){t.skip('No browser recognition engine');return;}
    // Prime only the explicitly configured virtual microphone.
    await p.evaluate(async()=>{
      const source=await navigator.mediaDevices.getUserMedia({audio:true});
      await new Promise(done=>setTimeout(done,1100));
      source.getTracks().forEach(track=>track.stop());
    });
    const start=performance.now();
    await button('Start listening').click();
    await p.waitForFunction(()=>!document.querySelector('textarea')?.readOnly,null,{timeout:50000});
    const raw=await field.inputValue();
    console.log('Synthetic recognition',JSON.stringify({ms:Math.round(performance.now()-start),characters:raw.length,
      food:/vegetarian|dosa|breakfast|food/i.test(raw),money:/rupee|hundred|300|500/i.test(raw)}));
    await expect(p.locator('.exchange')).toHaveCount(0);
    await capture('recognized');
    console.log(raw?'Reviewed transcript before correcting':'No transcript. Continuing through explicit typing fallback.');
    await field.fill('Show me vegetarian breakfast under one thousand rupees');
    await capture(raw?'edited':'typed-fallback');
    await button('Send message').click();await ready();
    await expect(p.locator('.dish-card').first()).toBeVisible();
    await capture('recommendations');
    await p.locator('.dish-card').first().getByRole('button',{name:'Add'}).click();
    await ready();
    await button('Review order').click();await ready();
    await field.fill('Make it two.');await button('Send message').click();await ready();
    await expect(p.locator('.review-card')).toContainText('2 ×');
    await capture('review');
    await button('Yes, place order').click();await ready();
    await expect(p.locator('.receipt')).toHaveAttribute('data-status','PLACED');
    await expect(p.getByText(/Could not play audio|playback is unavailable/)).toHaveCount(0);
    await advanceOrders(fixture.db,new Date(Date.now()+300000));
    await expect(p.locator('.receipt')).toHaveAttribute('data-status','DELIVERED');
    await capture('delivered');
  }finally{
    await browser.close();server.close();server.closeAllConnections();
  }
});

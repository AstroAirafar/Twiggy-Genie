import {test} from 'node:test';
import assert from 'node:assert/strict';
import {locations,weatherService} from '../apps/server/src/genie/weather.ts';
let now=1800000000000;
const reading=(temperature=26,code=1,rain=0,age=0)=>({
  current_units:{time:'unixtime',temperature_2m:'°C',apparent_temperature:'°C',precipitation:'mm',weather_code:'wmo code'},
  current:{time:Math.floor((now-age)/1000),temperature_2m:temperature,apparent_temperature:null,precipitation:rain,weather_code:code}});
test('bounded single-flight cache, city coordinates only, timeout and expiry',async()=>{
  let calls=0;
  const forecast=weatherService(async(url,options)=>{
    calls++;
    assert(options?.signal);
    const parsed=new URL(String(url));
    assert.equal(parsed.origin,'https://api.open-meteo.com');
    assert.deepEqual([...parsed.searchParams.keys()],['latitude','longitude','current','timeformat']);
    return Response.json(reading());
  },()=>now);
  const values=await Promise.all(Array.from({length:30},()=>forecast('Delhi')));
  assert(values.every(v=>v?.temperature===26));
  assert.equal(calls,1);
  for(const city of Object.keys(locations) as (keyof typeof locations)[])await forecast(city);
  assert.equal(calls,6);
  now+=600001;await forecast('Delhi');assert.equal(calls,7);
});
test('temperature, precipitation and WMO code, rain takes priority',async()=>{
  for(const [temp,code,rain,condition] of [[35,1,0,'hot'],[18,1,0,'cold'],[30,61,0,'rainy'],[19,0,1,'rainy'],[23,3,0,'mild']] as const){
    const f=weatherService(async()=>Response.json(reading(temp,code,rain)),()=>now);
    assert.equal((await f('Pune'))?.condition,condition);
  }
});
test('H · provider, rate limit, malformed, stale, future and unit failures back off then recover',async()=>{
  for(const failure of [()=>{throw new Error('timeout');},()=>new Response('',{status:429}),()=>Response.json({}),
    ()=>Response.json(reading(26,1,0,3601000)),()=>Response.json(reading(26,1,0,-120000)),
    ()=>Response.json({...reading(),current_units:{temperature_2m:'°F'}})]){
    let attempt=0;
    const forecast=weatherService(async()=>++attempt===1?failure():Response.json(reading()),()=>now);
    assert.equal(await forecast('Mumbai'),undefined);
    assert.equal(await forecast('Mumbai'),undefined);
    assert.equal(attempt,1);now+=61000;
    assert.equal((await forecast('Mumbai'))?.temperature,26);
  }
});

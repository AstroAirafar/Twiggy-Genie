import {z} from 'zod';
import type {Profile} from '@twiggy/contracts';
import type {Weather} from '@twiggy/contracts/genie';

type City=Profile['city'];
// Rounded city means from the supplied restaurant records. No customer coordinates.
export const locations:Record<City,[number,number]>={
  Bengaluru:[12.97,77.59], Mumbai:[19.06,72.88], Delhi:[28.62,77.21],
  Hyderabad:[17.39,78.48], Chennai:[13.07,80.27], Pune:[18.51,73.87],
};
const observation=z.object({
  current_units:z.object({time:z.literal('unixtime'),temperature_2m:z.literal('°C'),apparent_temperature:z.literal('°C'),
    precipitation:z.literal('mm'),weather_code:z.literal('wmo code')}),
  current:z.object({time:z.int(),temperature_2m:z.number(),apparent_temperature:z.number().nullable(),
    precipitation:z.number().nonnegative(),weather_code:z.int().min(0).max(99)}),
});
export function weatherService(request:typeof fetch=fetch,now=Date.now) {
  const cache=new Map<City,{until:number;value:Promise<Weather|undefined>}>();
  async function load(city:City):Promise<Weather|undefined> {
    const [latitude,longitude]=locations[city];
    const url=new URL('https://api.open-meteo.com/v1/forecast');
    url.search=new URLSearchParams({latitude:String(latitude),longitude:String(longitude),
      current:'temperature_2m,apparent_temperature,precipitation,weather_code',timeformat:'unixtime'}).toString();
    const r=await request(url,{signal:AbortSignal.timeout(4000),redirect:'error'});
    if(!r.ok)throw Error('Weather unavailable');
    const {current:o}=observation.parse(await r.json());
    const at=o.time*1000;
    if(at>now()+60000||now()-at>3600000)throw Error('Stale observation');
    const code=o.weather_code,feels=o.apparent_temperature??o.temperature_2m;
    const wet=o.precipitation>0 || (code>=51&&code<=67) || [80,81,82,95,96,99].includes(code);
    return {at,feels,rain:o.precipitation,temperature:o.temperature_2m,code,
      condition:wet?'rainy':feels>=30?'hot':feels<=18?'cold':'mild'};
  }
  return (city:City)=>{
    const previous=cache.get(city);
    if(previous && previous.until>now())return previous.value;
    const entry={until:now()+600000,value:load(city).then(w=>{
      if(w)entry.until=Math.min(entry.until,w.at+3600000);
      return w;
    }).catch(()=>{entry.until=now()+60000;return undefined;})};
    cache.set(city,entry);
    return entry.value;
  };
}
export type Forecast=ReturnType<typeof weatherService>;
export const currentWeather=weatherService();

import type {Choice, ContextInfo, Language, Weather} from '@twiggy/contracts/genie';
import type {Meal} from '../commerce/preferences.ts';
import {rank} from '../commerce/preferences.ts';

const periods=['early morning','breakfast','late morning','lunch','afternoon','evening snacks','dinner','late night'] as const;
type Period=typeof periods[number];
export function periodAt(date:Date):Period {
  const hour=Number(new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',hourCycle:'h23'}).format(date));
  return periods[hour<5?7:hour<7?0:hour<10?1:hour<12?2:hour<15?3:hour<17?4:hour<19?5:hour<22?6:7]!;
}
const light=/sprouts|salad|idli|upma|khichdi|quinoa|bowl/i;
const warm=/khichdi|dosa|vada|pav bhaji|paratha|curry|dal makhani|manchurian|noodles|biryani/i;
const byPeriod:Record<Period,RegExp>={
  'early morning':/idli|upma|sprouts/i,breakfast:/dosa|idli|upma|medu vada|paratha/i,
  'late morning':/chaat|salad|idli|paratha|dosa/i,lunch:/thali|rice|bowl|biryani|khichdi|chole/i,
  afternoon:/fruit|chaat|bhel|salad|rasmalai/i,'evening snacks':/vada|pav|puri|dabeli|roll|chaat/i,
  dinner:/curry|biryani|thali|masala|dal |khichdi|noodles|bowl/i,'late night':/roll|khichdi|dosa|idli|rice/i,
};
export const contextual=(s:string)=>/\b(?:weather|heat|rain(?:ing|y)?|sardi|cold outside|hot outside|right now|breakfast|lunch|dinner|evening snacks|late night|for (?:lunch|dinner)|light dinner|today['’]?s picks|what should i eat)\b/i.test(s);
export function recommendation(text:string,city:string,history:Meal[],weather?:Weather,date=new Date(),lang:Language='en') {
  const period=periods.find(p=>text.toLowerCase().includes(p))??periodAt(date);
  const reported=/\b(?:rain(?:ing|y)?|baarish)\b/i.test(text)?'rainy':/\bheat\b|hot outside|garmi/i.test(text)?'hot':/cold outside|sardi/i.test(text)?'cold':undefined;
  const condition=reported??weather?.condition;
  const hot=condition==='hot',cold=condition==='cold'||condition==='rainy';
  const memory=new Map(rank(history,'dish').map((m,i)=>[m.key,{count:m.count,i}]));
  const context:ContextInfo={period,city,weather,reported,reasons:{}};
  const values=new Map<string,number>();
  function score({dish:d,restaurant:r}:Choice){
    const prior=values.get(d.id);
    if(prior!==undefined)return prior;
    const past=memory.get(d.id);
    const suitable=byPeriod[period].test(d.name);
    const warming=warm.test(d.name),fresh=light.test(d.name)||/fruit custard|rasmalai|bhel/i.test(d.name);
    const climate=hot&&fresh||cold&&warming;
    const personal=past?Math.min(5,past.count*1.5)+1/(past.i+1):0;
    const value=personal+Number(suitable)*4+Number(climate)*4+
      Number(/light|refresh/i.test(text)&&fresh||/warm/i.test(text)&&warming)*7+
      (d.rating+r.rating)/2-d.price/600-d.eta_minutes/90-(hot?d.spice_level/5:0);
    const reasons:string[]=[];
    if(past)reasons.push(lang==='hi'?'पहले मंगाया':lang==='mix'?'Pehle mangaya':'Ordered before');
    if(suitable)reasons.push(period);
    if(climate)reasons.push(hot?'lighter pick':'warm pick');
    if(!reasons.length)reasons.push('★ '+d.rating);
    context.reasons[d.id]=reasons.join(' · ');
    values.set(d.id,value);
    return value;
  }
  return {context,score,compare:(a:Choice,b:Choice)=>score(b)-score(a)||a.dish.id.localeCompare(b.dish.id)};
}

import type {Language,Metrics,Choice,Turn} from '@twiggy/contracts/genie';
import type {Profile} from '@twiggy/contracts';
import type {Cart,Filters} from '@twiggy/contracts/commerce';
import type {Meal} from '../commerce/preferences.ts';
import {contextual,recommendation} from './context.ts';
import {interpret,searchFilters} from './intent.ts';
import {local,parseWords,searchUnderstanding} from './language.ts';
import type {Provider} from './model.ts';
import type {Forecast} from './weather.ts';
import type {Operations} from './operations.ts';
import type {State} from './session.ts';

export async function discover(message:string,language:Language,profile:Profile,provider:Provider,metrics:Metrics,
  history:()=>Promise<Meal[]>,forecast:Forecast|undefined,previous:Filters={},cart?:Cart,choices:Choice[]=[]){
  const words=parseWords(message);
  const intent=interpret(words.canonical,cart??{items:[]} as unknown as Cart,choices);
  const weather=contextual(words.text)?forecast?.(profile.city):undefined;
  const [learned,meals,conditions]=await Promise.all([searchUnderstanding(provider,metrics,message),history(),weather]);
  const personal=words.f;
  const f=searchFilters({...learned,...personal},previous,intent,choices);
  if(personal.dish_name)f.dish_name=personal.dish_name;
  if(words.f.max_spice!=null){delete f.min_spice;delete f.spice_level;}
  if(f.cuisine && !/south indian|north indian|chinese|street food|healthy|desserts?|seafood|biryani/i.test(words.text))delete f.cuisine;
  f.exclude_allergens=[...new Set([...(previous.exclude_allergens??[]),...(learned.exclude_allergens??[]),...(personal.exclude_allergens??[])])];
  if(!f.exclude_allergens.length)delete f.exclude_allergens;
  if(f.diet==='jain')f.jain_friendly=true;
  const limit=words.cap??intent.limit??cart?.limit;
  const quantity=words.quantity??1;
  const available=Math.min(profile.budget??Infinity,limit?.amount??Infinity)-(cart?.total??0);
  if(Number.isFinite(available))f.max_price=Math.max(0,Math.min(f.max_price??Infinity,available/quantity));
  if(limit&&!limit.inclusive)f.under_price=Math.max(0,(limit.amount-(cart?.total??0))/quantity);
  const ranking=recommendation(words.text,profile.city,meals,conditions,new Date(),language);
  return {...ranking,filters:f,quantity,limit,words};
}

export async function suggest(message:string,state:State,turn:Turn,profile:Profile,provider:Provider,
  op:Operations,history:()=>Promise<Meal[]>,forecast:Forecast|undefined,disconnected:()=>boolean){
  const l=turn.language??'en';
  const reply=(a:string,b:string,c:string)=>local(l,a,b,c);
  const w=parseWords(message);
  const cart=state.cart!;
  const intent=interpret(w.canonical,cart,state.choices??[]);
  const line=intent.target;
  const pending=!!state.preview;
  const ask=reply('Which dish do you mean?','Kaunsi dish ki baat kar rahe hain?','आप किस डिश की बात कर रहे हैं?');
  const summary=()=>reply('Cart total ₹'+state.cart!.total+'.','Cart ka total ₹'+state.cart!.total+' hai.','कार्ट का कुल ₹'+state.cart!.total+' है।');
  const review=()=>reply('Check the preview. Place the order?','Preview dekh lijiye. Order kar doon?','विवरण देख लें। ऑर्डर कर दूँ?');
  const after=async()=>{
    if(state.cart!.items.length&&(pending||w.order||w.set||w.extra||w.text.includes('double')))await op.preview();
    return summary()+(state.preview?' '+review():'');
  };
  if(w.cancel || /\b(?:kahan|pahuncha|status|track)\b/.test(w.text)){
    if(!state.current)return reply('Which order should I check?','Kaunsa order dekhna hai?','कौन सा ऑर्डर देखना है?');
    if(w.cancel && !/^(?:nahi )?(?:mera |ye )?(?:order )?cancel (?:kar do|karo)$/.test(w.text))
      return reply('Please use the receipt to cancel.','Cancel karne ke liye receipt dekhein.','रद्द करने के लिए रसीद देखें।');
    const result=await op.order(w.cancel,state.current.order_id);
    return statusText(result.status,l);
  }
  if(/(?:bill|total|kitna)/.test(w.text)&&!w.remove){await op.cart();return summary();}
  if(/^(?:do|wahi wala|wo wala)$/.test(w.text))return ask;
  if(/\bdry fruits?\b/.test(w.text))return reply('Should I exclude tree nuts, peanuts or both?','Tree nuts, peanuts ya dono hataun?','मेवे, मूँगफली या दोनों हटा दूँ?');
  if(/\baadha+a?\b/.test(w.text))return reply('Which listed portion would you like?','Menu mein kaunsa portion chahiye?','मेन्यू में कौन सा हिस्सा चाहिए?');
  if(w.negative&&!w.remove&&(w.set||w.extra||/\bdouble\b/.test(w.text)))return ask;
  if(w.remove||w.set||w.extra||/\bdouble\b/.test(w.text)){
    if(!line)return ask;
    const quantity=w.set??(w.extra?line.quantity+w.extra:line.quantity*2);
    await op.edit(w.remove?{action:'remove',line_id:line.line_id}:{action:'set',line_id:line.line_id,quantity});
    return after();
  }
  const ordinal=/\b(?:pehla|pehle|first|dusra|second|teesra|third|ye wala|isko|wahi)\b/.exec(w.text)?.[0];
  if(ordinal&&w.order&&!w.negative){
    const row=state.choices?.[/dusra|second/.test(ordinal)?1:/teesra|third/.test(ordinal)?2:0];
    if(!row)return ask;
    await op.edit({action:'add',dish_id:row.dish.id,quantity:w.quantity??1,limit:state.limit});
    return after();
  }
  if(w.order&&cart.items.length&&/^(?:ab |mera )?order (?:kar do|karo)$/.test(w.text)){
    await op.preview();return review();
  }
  if(cart.items.length&&intent.minutes&&/jayega|aayega|pahunche/.test(w.text)){
    const eta=cart.eta_minutes;
    return reply('Estimated delivery in '+eta+' minutes.', 'Delivery ka estimate '+eta+' minute hai.', 'अनुमानित डिलीवरी '+eta+' मिनट में है।');
  }
  // A new search or changed constraint must not approve a previous proposal.
  delete state.preview; delete state.second; delete state.overrun;
  const swap=/jagah|badal|change|replace|swap/.test(w.text);
  if(swap&&!line)return ask;
  const previous=state.filters;
  const result=await discover(message,l,profile,provider,turn.metrics,history,forecast,previous,swap&&line?{...cart,total:cart.total-line.line_total}:cart,state.choices);
  const {filters:f,limit,quantity,context,score,compare}=result;
  if(swap && f.dish_name && line!.dish_name.toLowerCase().includes(f.dish_name))delete f.dish_name;
  if(/aur dikha|kam spicy/.test(w.text)&&previous) {
    f.dish_name??=previous.dish_name; f.diet??=previous.diet; f.cuisine??=previous.cuisine;
    f.max_eta_minutes??=previous.max_eta_minutes;
  }
  const skip=new Set(/aur dikha/.test(w.text)?state.choices?.map(c=>c.dish.id):[]);
  state.filters=f;
  if(limit)state.limit=limit;
  if(disconnected())throw Error('Disconnected');
  await op.search(f,row=>row.restaurant.city===profile.city&&row.dish.eligible&&!skip.has(row.dish.id)
    &&(!swap||row.dish.id!==line!.dish_id),undefined,compare);
  const rows=turn.choices??[];
  for(const row of rows)score(row);
  context.reasons=Object.fromEntries(rows.map(row=>[row.dish.id,context.reasons[row.dish.id]!]));
  turn.context=context;
  const first=rows[0];
  if(!first&&(f.dish_name||f.veg_type)){
    const {dish_name,veg_type,cuisine,restaurant_name,...safe}=f;
    await op.search(safe,r=>r.restaurant.city===profile.city&&r.dish.eligible,undefined,compare);
    for(const row of turn.choices??[])score(row);
    if(turn.choices?.length)return reply('No compatible match for that request. Here are alternatives for your profile.',
      'Is request ka compatible match nahi mila. Ye doosre options dekhiye.','इस अनुरोध का सही मेल नहीं मिला। ये दूसरे विकल्प देखें।');
  }
  if(!first)return reply('No eligible matches here. Would you like to change the search?',
    'In preferences ke saath kuch nahi mila. Search badlein?','इन शर्तों पर कोई विकल्प नहीं मिला। खोज बदलें?');
  if(!w.negative&&!w.show&& !contextual(w.text) && (swap||w.order&&!!f.dish_name)){
    if(disconnected())throw Error('Disconnected');
    await op.edit({action:swap?'replace':'add',...(swap?{line_id:line!.line_id}:{}),dish_id:first.dish.id,
      quantity:swap?line!.quantity:quantity,limit});
    return first.dish.name+' · '+await after();
  }
  const condition=context.reported??context.weather?.condition;
  const reason=context.reasons[first.dish.id]??'';
  const hint=condition==='hot'&&reason.includes('lighter pick')?
    reply('A lighter pick for the heat. ','Garmi ke liye halka option. ','गर्मी के लिए हल्का विकल्प। '):
    reason.includes('warm pick')?reply('A warm option for this weather. ','Is mausam mein garam option. ','इस मौसम के लिए गरम विकल्प। '):'';
  const label=hint+first.dish.name+' · ₹'+first.dish.price+' · '+first.dish.eta_minutes+' min. ';
  return label+reply('Which option would you like?','Kaunsa option chahiye?','कौन सा विकल्प चाहिए?');
}

export function statusText(status:string,lang:Language){
  const labels:Record<string,[string,string]>={
    PLACED:['Order ho gaya','ऑर्डर हो गया'],ACCEPTED:['Restaurant ne order le liya','रेस्तराँ ने ऑर्डर स्वीकार किया'],
    PREPARING:['Khana ban raha hai','खाना बन रहा है'],OUT_FOR_DELIVERY:['Order raste mein hai','ऑर्डर रास्ते में है'],
    CANCELLED:['Order cancel ho gaya','ऑर्डर रद्द हो गया'],DELIVERED:['Order mil gaya','ऑर्डर पहुँच गया'],
  };
  const pair=labels[status];
  return pair?local(lang,status.replaceAll('_',' ').toLowerCase(),...pair):status;
}

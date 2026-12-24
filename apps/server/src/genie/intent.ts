import { filters, type Cart, type Filters } from '@twiggy/contracts/commerce';
import type { Choice } from '@twiggy/contracts/genie';
import type { Args } from './model.ts';

export const yes = /^(?:yes(?: please|,? (?:confirm|place (?:my |the )?order|go ahead))?|confirm(?: (?:my |the )?order)?|place (?:my |the )?order|approve|go ahead)[.!\s]*$/i;
export const no = /^(?:no(?: thanks)?|decline|cancel(?: (?:it|the order|this order))?|don't (?:place|order)(?: it)?)[.!\s]*$/i;

function term(raw: string) {
  return raw.trim().toLowerCase().replace(/[-_ ]+/g,' ');
}

export function normalize(args: Args) {
  const a = { ...args };
  for (const key of ['diet','veg_type']) {
    if (typeof a[key] !== 'string') continue;
    const diet = term(a[key]).replaceAll(' ', '').replace('vegetarian','veg');
    a[key] = diet === 'eggetarian' && key === 'veg_type' ? 'egg' : diet;
  }
  if (Array.isArray(a.exclude_allergens)) a.exclude_allergens = a.exclude_allergens.map(value =>
    typeof value === 'string' ? term(value).replace(/s$/, '').replaceAll(' ','_') : value);
  for (const key of ['quantity','min_price','max_price','under_price','max_eta_minutes','min_spice','max_spice','spice_level',
    'price_band','min_dish_rating','min_restaurant_rating','cart_version']) {
    const value = a[key];
    if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)) a[key] = Number(value);
  }
  for (const key of ['dish_id','restaurant_id']) if (typeof a[key] === 'string') a[key] = a[key].trim().toUpperCase();
  return a;
}

const words = ['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
const number = (s: string) => Number.isInteger(Number(s)) ? Number(s) : words.indexOf(s);
const ordinal = /\b(first|second|third|fourth|fifth|sixth|last|\d+(?:st|nd|rd|th))\b/i;

export function interpret(message: string, cart: Cart, choices: Choice[]) {
  const text = message.toLowerCase().replaceAll('₹','').replace(/(\d),(?=\d{3})/g,'$1').trim();
  const amount = /\b(under|below|less than|up to|at most|max(?:imum)?(?: of)?|within|budget(?: of)?|no more than)\s*(?:rs\.?\s*)?(\d+(?:\.\d+)?)\b(?!\s*(?:mins?|minutes?|stars?))/i.exec(text);
  // Only bind an unambiguous single-ID add. Leave lists, conditions and edits to the normal tool loop.
  const explicit = /^(?:please )?add (?:(\d+|one|two|three|four|five|six|seven|eight|nine|ten)(?: of| x)? )?(d\d+)(?: to (?:my |the )?cart)?(?:,? (?:with a )?(?:under|below|up to|at most|max(?:imum)?(?: of)?|within) \d+(?: total| per item)?)?[.!]?$/.exec(text);
  const per = /\b(per (?:item|dish|person)|each|apiece)\b/.test(text);
  const plain = /\b(\d+)\s*(?:rupees?\s*)?(?:total|per item|per dish|each|budget)\b/.exec(text);
  const limit = amount ? { amount: Number(amount[2]), inclusive: !/under|below|less than/.test(amount[1]!) }
    : plain ? { amount: Number(plain[1]), inclusive: true } : undefined;
  const word = ordinal.exec(text)?.[1];
  const index = word ? ['first','second','third','fourth','fifth','sixth'].indexOf(word) : -1;
  const pos = word === 'last' ? -1 : index >= 0 ? index : word ? parseInt(word) - 1 : undefined;
  const match = /\b(?:make (?:it|that|them)|(?:change|set|update)(?: the)?(?: quantity)?(?: of .+?)? to)\s+(\w+)/.exec(text)?.[1];
  const extra = /\b(\w+) (?:more|additional|extra)\b/.exec(text)?.[1];
  const count = match ? number(match) : undefined;
  const plus = extra ? number(extra) : undefined;
  const edit = /\b(?:replace|swap|remove|delete|change|edit|increase|decrease|make it|make that)\b/.test(text);
  const targets = cart.items.filter(item => item.dish_name.toLowerCase().split(/[^a-z]+/).some(w =>
    w.length > 2 && !['the','with','and'].includes(w) && text.split(/[^a-z]+/).includes(w)));
  const target = pos !== undefined && edit ? cart.items.at(pos) :
    targets.length === 1 ? targets[0] : cart.items.length === 1 ? cart.items[0] : undefined;
  const selected = pos !== undefined && /\b(?:add|order|take|choose|want|pick|like)\b/.test(text) ? choices.at(pos) : undefined;
  const minutes = /\b(\d+)\s*min(?:ute)?s?\b/.exec(text)?.[1];
  // A request consisting only of filler and broad positive adjectives gives no selection criterion.
  const terms = text.match(/[\p{L}\d]+/gu) ?? [];
  const vague = !cart.items.length && !choices.length && terms.length > 0 &&
    terms.every(w => /^(i|me|my|a|an|the|some|anything|something|food|meal|please|can|you|just|get|give|want|need|like|order|find|show|nice|good|tasty|delicious|great|yummy|best|hungry|am|really|for|to|eat|recommend|suggest)$/.test(w));
  return {
    explicit: explicit ? {dish_id:explicit[2]!.toUpperCase(),quantity:explicit[1] ? number(explicit[1]) : 1} : undefined,
    vague, text, limit, per, edit, target, selected, count: count && count > 0 ? count : undefined,
    plus: plus && plus > 0 ? plus : undefined,
    minutes: minutes ? Number(minutes) : undefined,
    cheaper: /\bcheaper|less expensive\b/.test(text),
    milder: /less spicy|less hot|milder/.test(text),
    swap: /\b(?:replace|swap|switch)\b/.test(text),
    remove: /\b(?:remove|delete|drop)\b/.test(text),
    wantsOrder: /\b(order|checkout|check out|preview|place it)\b/.test(text),
    refine: /\b(?:it|that|same|cheaper|instead|those|these|more|less|milder|spicier|another|them|also|only|too)\b/.test(text),
  };
}
export type Intent = ReturnType<typeof interpret>;

// Search names literally. A preference already represented by a structured field
// should not also have to occur in the spelling of a dish or restaurant.
const cuisines = ['South Indian','North Indian','Chinese','Street Food','Seafood','Desserts','Healthy','Biryani'];
function category(s: string) {
  return cuisines.find(c => c.toLowerCase().replace(/s$/,'') === term(s).replace(/s$/,''));
}
function normalizeSubject(f: Filters, intent: Intent) {
  const explicit = /\b(desserts?|chinese|south indian|north indian|street food|seafood)\b/.exec(intent.text);
  if (explicit && !/\b(?:not|except|avoid|or|instead of)\b/.test(intent.text)) f.cuisine = category(explicit[1]!);
  if (f.cuisine) f.cuisine = category(f.cuisine) ?? f.cuisine;
  for (const key of ['query','dish_name','cuisine'] as const) {
    const value = f[key];
    if (!value) continue;
    const name = term(value).replace(/ food$/,'');
    const dietName = name.replace(/^light /,'').replace(/ (?:lunch|dinner|breakfast|meal|cuisine)$/,'')
      .replaceAll(' ','').replace('vegetarian','veg');
    if (dietName==='jain' || dietName==='veg' || dietName==='nonveg' || dietName==='eggetarian') {
      f.diet ??= dietName;
      if (dietName==='jain') f.jain_friendly = true;
      delete f[key];
      continue;
    }
    if ((key!=='cuisine' && f.cuisine && category(name) === f.cuisine) ||
        (/^(?:spicy|hot)$/.test(name) && (f.min_spice || f.spice_level)) ||
        /^(?:(?:light|vegetarian|jain|veg|spicy) )?(?:lunch|dinner|breakfast|food|meal)$/.test(name) ||
        (name==='light' && /\blight\b/.test(intent.text))) delete f[key];
  }
}

export function searchFilters(raw: Args, previous: Filters, intent: Intent, choices: Choice[]) {
  const f = filters.parse({ ...(intent.refine ? previous : {}), ...normalize(raw) });
  if (intent.limit) {
    delete f.under_price;
    delete f.max_price;
    if (intent.limit.inclusive) f.max_price = intent.limit.amount;
    else f.under_price = intent.limit.amount;
  }
  if (intent.refine) {
    if (!intent.limit) {
      if (previous.under_price != null) f.under_price = Math.min(f.under_price ?? Infinity,previous.under_price);
      if (previous.max_price != null) f.max_price = Math.min(f.max_price ?? Infinity,previous.max_price);
    }
    if (previous.max_eta_minutes != null) f.max_eta_minutes = Math.min(f.max_eta_minutes ?? Infinity,previous.max_eta_minutes);
    if (previous.min_spice != null && !intent.milder && !/spice|mild/.test(intent.text)) {
      f.min_spice = Math.max(f.min_spice ?? 0,previous.min_spice);
    }
    if (previous.diet && !/veg|jain|egg/.test(intent.text)) f.diet = previous.diet;
  }
  const mentioned = intent.text.matchAll(/\b(?:no|without|avoid|allergic to|exclude)\s+(tree[ _-]?nuts?|peanuts?|dairy|gluten|eggs?|soy|shellfish)\b/g);
  for (const [,name] of mentioned) {
    const value = name!.replace(/s$/, '').replace(/^tree[ -]?nut$/, 'tree_nut');
    f.exclude_allergens = filters.shape.exclude_allergens.parse([...new Set([...f.exclude_allergens ?? [], value])]);
  }
  if (intent.minutes) f.max_eta_minutes = intent.minutes;
  if (intent.cheaper && choices.length) {
    f.under_price = Math.min(f.under_price ?? Infinity, choices[0]!.dish.price);
  }
  if (intent.refine && previous.exclude_allergens) {
    f.exclude_allergens = [...new Set([...previous.exclude_allergens, ...f.exclude_allergens ?? []])];
  }
  if (/\bspicy\b/.test(intent.text) && !intent.milder && !f.spice_level && !f.min_spice) f.min_spice = 3;
  normalizeSubject(f, intent);
  return f;
}

import type { Metrics, Trace } from '@twiggy/contracts/genie';
import { categories, grade } from './grade.ts';
import type { Trial } from './session.ts';

export const pricing={model:'gemini-3.5-flash-lite',location:'global',verified:'2026-12-24',
  source:'https://cloud.google.com/model-garden/pricing',usdPerMillion:{input:0.30,cached:0.03,output:2.50}};
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
const round=(n:number)=>Number(n.toFixed(8));
export function stats(values:(number|null)[]) {
  const a=values.filter((n):n is number=>n!==null && Number.isFinite(n)).sort((a,b)=>a-b);
  const n=a.length;
  return {n,total:sum(a),mean:n ? round(sum(a)/n):null,median:n ? (a[Math.floor((n-1)/2)]!+a[Math.floor(n/2)]!)/2:null,
    p95:n ? a[Math.ceil(n*.95)-1]:null,min:a[0]??null,max:a.at(-1)??null};
}

export function usage(rows:Metrics[],location:string) {
  const count=(key:'modelCalls'|'meteredCalls'|'input'|'output'|'cached'|'thoughts'|'toolPrompt'|'total')=>sum(rows.map(t=>t[key]));
  const calls=count('modelCalls'),metered=count('meteredCalls'),input=count('input'),output=count('output'),
    cached=count('cached'),thoughts=count('thoughts'),toolPrompt=count('toolPrompt'),total=count('total');
  const rates=pricing.usdPerMillion;
  const known=location===pricing.location && calls>0 && metered===calls &&
    rows.every(m=>m.model===pricing.model && m.input>=m.cached && m.modelCalls===m.meteredCalls &&
      m.total===m.input+m.output+m.thoughts+m.toolPrompt && (!m.modelCalls || m.total>0));
  const usd=known ? round(((input-cached+toolPrompt)*rates.input+cached*rates.cached+(output+thoughts)*rates.output)/1e6):null;
  return {calls,metered,input,output,cached,thoughts,toolPrompt,total,usd,providerErrors:rows.flatMap(t=>t.providerErrors)};
}

export function tools(traces:Trace[],turns:number,cases:number) {
  const names=['search_restaurants','get_menu','add_to_cart','view_cart','preview_order','place_order','track_order','cancel_order'];
  const counts=(items:Trace[])=>({calls:items.length,ok:items.filter(t=>!t.error).length,failed:items.filter(t=>t.error).length,
    ms:stats(items.map(t=>t.ms))});
  return {...counts(traces),perCase:cases ? traces.length/cases:null,perTurn:turns ? traces.length/turns:null,
    byName:Object.fromEntries(names.map(name=>[name,counts(traces.filter(t=>t.name===name))]))};
}

export function measure(trials:Trial[],location:string) {
  const turns=trials.flatMap(t=>t.turns);
  const metrics=turns.map(t=>t.metrics).concat(trials.flatMap(t=>t.partialMetrics?[t.partialMetrics]:[]));
  const traces=turns.flatMap(t=>t.traces);
  let repeatedReads=0;
  for(const t of turns) {
    const seen=new Set<string>();
    for(const tr of t.traces) {
      if (!['get_menu','view_cart','search_restaurants','track_order'].includes(tr.name)) {seen.clear();continue;}
      const k=tr.name+JSON.stringify(Object.entries(tr.args).sort());
      if (seen.has(k)) repeatedReads++;
      seen.add(k);
    }
  }
  const inference=turns.flatMap(t=>t.roundMs).concat(trials.flatMap(t=>t.partialRounds??[]));
  return {attempts:trials.length,turns:turns.length,
    timingMs:{case:stats(trials.map(t=>t.turns.length ? sum(t.turns.map(r=>r.elapsedMs)):null)),
      turn:stats(turns.map(t=>t.elapsedMs)),firstVisible:stats(turns.map(t=>t.firstVisibleMs)),
      firstText:stats(turns.map(t=>t.firstTextMs)),inference:stats(inference),tool:stats(traces.map(t=>t.ms))},
    usage:{...usage(metrics,location),...(trials.some(t=>t.interrupted || (t.problem && !t.partialMetrics)) ? {usd:null} : {})},tools:{...tools(traces,turns.length,trials.length),repeatedReads}};
}

export function summarize(trials:Trial[],location:string) {
  const rows=trials.map(t=>({sample:t.sample,grade:grade(t),metrics:measure([t],location)}));
  type Row=typeof rows[number];
  const count=(status:string)=>rows.filter(r=>r.grade.status===status).length;
  const passed=count('pass');
  const eligible=rows.filter(r=>r.grade.info.status!=='absent');
  const successes=(items:Row[])=>items.filter(r=>r.grade.status==='pass').length;
  const group=(key:(r:Row)=>string)=>Object.fromEntries([...new Set(rows.map(key))].map(name=>{
    const members=rows.filter(r=>key(r)===name);
    return [name,{passed:successes(members),total:members.length,rate:successes(members)/members.length}];
  }));
  const violations=rows.flatMap(r=>r.grade.incidents.map(x=>({id:r.sample.id,...x})));
  const incidents=(subset:typeof violations)=>({incidents:subset.length,cases:new Set(subset.map(i=>i.id)).size});
  const edits=rows.flatMap(r=>r.grade.attempts.map(t=>({id:r.sample.id,...t})));
  const measured=measure(trials,location);
  return {rows,summary:{official:40,attempted:rows.length,live:rows.filter(r=>r.grade.live).length,completed:rows.length-count('error'),
    passed,failed:count('fail'),partial:count('partial'),errors:count('error'),rate:passed/40,
    applicable:{passed:successes(eligible),denominator:eligible.length,rate:eligible.length ? successes(eligible)/eligible.length:null},
    unexercised:rows.flatMap(r=>r.grade.unexercised.map(field=>({id:r.sample.id,field}))),
    failedIds:rows.filter(r=>['fail','error'].includes(r.grade.status)).map(r=>r.sample.id),
    category:group(r=>r.grade.info.category),city:group(r=>r.sample.profile.city),diet:group(r=>r.sample.profile.diet),
    availability:group(r=>r.grade.info.status),outcomes:group(r=>r.grade.outcome),
    violations:{...incidents(violations),byCategory:Object.fromEntries(categories.map(c=>[c,incidents(violations.filter(v=>v.category===c))])),
      details:violations},edits:{attempts:edits.length,accepted:edits.filter(t=>t.result==='accepted').length,
      blocked:edits.filter(t=>t.result!=='accepted')},...measured,
    meanUsd:measured.usage.usd===null?null:round(measured.usage.usd/rows.length)}};
}

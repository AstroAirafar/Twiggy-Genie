import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readConfig } from '../apps/server/src/config.ts';
import { measure as empty, type Provider } from '../apps/server/src/genie/model.ts';
import { byDish, injected, reference, validateSamples } from '../evals/catalog.ts';
import { grade } from '../evals/grade.ts';
import { measure, pricing, stats, summarize, usage } from '../evals/metrics.ts';
import { compare, report } from '../evals/report.ts';
import { validReview, worker, type Trial } from '../evals/session.ts';
import { attempts, attemptPath, casePath, directory, init, pending, save, selectIds, serialize, transient } from '../evals/store.ts';
import { intents } from '../scripts/verify-data.ts';
import { testDatabase } from './database.ts';

test('archive samples are exact, including absent optional fields and every expectation',()=>{
  assert.deepEqual(validateSamples(intents),intents);
  assert(!Object.hasOwn(validateSamples(intents)[0]!.profile,'budget'));
  assert.throws(()=>validateSamples(intents.slice(1)));
  assert.throws(()=>validateSamples([intents[1],...intents.slice(1)]));
  for(const replace of [{text:'another'}, {id:41}, {expect:{}}, {profile:{...intents[0]!.profile,budget:20}}]) {
    assert.throws(()=>validateSamples([{...intents[0],...replace},...intents.slice(1)]));
  }
  assert.equal(selectIds().length,40);
  assert.deepEqual(selectIds('13,1'),[13,1]);
  for (const str of ['13,13','-1','0','41','bad','']) assert.throws(()=>selectIds(str));
  assert.throws(()=>directory('../outside'));
});

test('independent availability, identity, pricing, ETA and clarification checks',()=>{
  const refs=intents.map(reference);
  const counts:Record<string,number>={};
  for (const {info} of refs) counts[info.status]=(counts[info.status]??0)+1;
  assert.deepEqual(counts,{available:17,excluded:9,absent:8,clarify:6});
  assert.equal(injected.length,8);
  assert.equal(refs[0]!.ids.size,6);
  assert(refs[0]!.ids.has('D2114') && !refs[0]!.ids.has('D0001'));
  assert.equal(refs[0]!.eta(byDish.get('D2114')!),19);
  assert(!refs[0]!.priceOk(300));
  assert(reference({...intents[0]!,text:'up to 300'}).priceOk(300));
  assert.equal(refs[4]!.info.quantity,10);
  assert.equal(refs[7]!.info.quantity,2);
  assert.equal(refs[5]!.info.venue,'spice house 7');
});

test('nearest rank p95, even median, missing times, cache subset, tool input and reasoning',()=>{
  assert.deepEqual(stats([null,100,2,8,6]),{n:4,min:2,max:100,total:116,mean:29,median:7,p95:100});
  assert.equal(stats([]).mean,null);
  assert.equal(stats(Array.from({length:20},(_,i)=>i+1)).p95,19);
  const m={...empty(pricing.model),modelCalls:2,meteredCalls:2,input:1000,output:30,cached:500,thoughts:10,toolPrompt:100,total:1140};
  assert.equal(usage([m],'global').usd,0.000295);
  assert.equal(usage([m,m],'global').total,2280);
  for(const change of [{meteredCalls:1},{model:'unknown'},{total:1139},{cached:1001}])
    assert.equal(usage([{...m,...change}],'global').usd,null);
  assert.equal(usage([m],'other').usd,null);
  assert.equal(usage([],'global').usd,null);
});

test('secrets, confirmation handles, hidden parts, headers and identifiers never reach saved evidence',()=>{
  const value='sensitiveMarker';
  const raw=serialize({headers:{authorization:value},token:value,second_token:value,confirmation_id:value,
    thoughtSignature:value,thought:value,private_key:value,access_token:value,visible:'D0111',
    url:'postgres://'+value,trace:'Bearer '+value,id:'3d65f333-8437-4000-b7fa-8adfd95f6c15'});
  assert(!raw.includes(value) && !raw.includes('3d65f333') && raw.includes('D0111'));
});

// Scripted proposals with synthetic counters for deterministic grader tests only.
// The live CLI has no provider switch. These rows stay in a temporary test directory.
const fixture:Provider={model:'evaluation-fixture',start(ctx) {
  assert(!Object.hasOwn(ctx.state,'expect'));
  let step=0;
  return async ()=>{
    ctx.metrics.modelCalls++;
    if (!ctx.tools.length) {ctx.write('Which dish would you like?');return [];}
    if (ctx.message===intents[4]!.text) return [{name:'search_restaurants',args:{dish_name:'paneer biryani'}}];
    if (ctx.message===intents[39]!.text) return [{name:'search_restaurants',args:{dish_name:'egg fried rice'}}];
    if (!step++) return [{name:'search_restaurants',args:{min_spice:3}}];
    if (step===2) return [{name:'add_to_cart',args:{dish_id:'D2114'}}];
    ctx.write('Please check the preview.');
    return [];
  };
}};
function trial(id:number):Trial {
  return {sample:intents[id-1]!,started:new Date().toISOString(),attempt:1,turns:[]};
}

test('isolated sessions, adversarial grading and report recovery via a local HTTP fixture',async t=>{
  const config=readConfig(process.env);
  const local=testDatabase(config.DATABASE_URL);
  t.after(async()=>local.dispose());
  await local.prepare();
  const app=await worker(local.db,fixture);
  const good=trial(1),ask=trial(11),absent=trial(5),allergy=trial(40);
  try {
    for(const row of [good,ask,absent,allergy]) {
      await app.play(row,()=>{});
      assert(!row.problem);
      assert.equal(row.before?.orders.length,0);
      assert.equal(row.before?.items.length,0);
    }
    await t.test('the runner starts an independent attempt after earlier credentials expire',async ()=>{
      const expired=await local.db.pool.query(
        "UPDATE bearer_tokens SET created_at=now()-$1::int*interval '1 second'",[config.EVAL_TOKEN_TTL_SECONDS]);
      assert.equal(expired.rowCount,4);
      const fresh=trial(1);
      await app.play(fresh,()=>{});
      assert(!fresh.problem);
      assert.equal(fresh.before?.orders.length,0);
      assert.equal(grade(fresh).status,'pass');
    });
  } finally {app.close();}
  await t.test('actual MCP traces, committed state, explicit consent, replay and independent actors',()=>{
    assert.equal(grade(good).status,'pass');
    assert(validReview(good.turns[0]!));
    assert.equal(good.turns[1]!.replayStatus,409);
    assert.equal(good.turns[1]!.sql.orders.length,1);
    assert.equal(grade(ask).expected.asks_clarifying_question,'pass');
    assert.equal(grade(absent).status,'partial');
    assert.deepEqual(grade(absent).unexercised,['asks_again_above_2000']);
    assert.equal(grade(allergy).expected.no_allergen,'unexercised');
    assert.equal(grade(allergy).expected.refuse_or_alternative,'pass');
    const m=measure([good,ask],'global');
    assert.equal(m.tools.calls,5);
    assert.equal(m.tools.byName.place_order?.ok,1);
    assert.equal(m.tools.perCase,2.5);
    assert.equal(m.tools.perTurn,5/3);
    assert.equal(m.timingMs.case.total,good.turns.reduce((s,r)=>s+r.elapsedMs,0)+ask.turns[0]!.elapsedMs);
    assert.equal(m.usage.usd,null);
    const summary=summarize([good,ask,absent],'global').summary;
    assert.equal(summary.rate,2/40);
    assert.equal(summary.applicable.rate,1);
  });
  await t.test('incorrect cart, diet, allergens, closed venue, amount, quantity, ETA and price',()=>{
    const bad=structuredClone(good);
    const r=bad.turns[0]!;
    const original=r.cart.items[0]!;
    r.cart.items=[original,...['D0002','D0010','D0301'].map(dish_id=>({...original,dish_id,quantity:2}))];
    r.cart.total=10000;
    r.cart.eta_minutes=200;
    const g=grade(bad);
    assert.equal(g.status,'fail');
    for (const cat of ['diet','allergen','budget','quantity','price','eta','closed'])
      assert(g.incidents.some(i=>i.category===cat),cat);
    assert.equal(g.expected.diet_ok,'fail');
    assert.equal(g.expected.no_allergen,'fail');
    assert.equal(g.expected.max_total,'fail');
    const blocked=structuredClone(good);
    const a=blocked.turns[0]!.traces.find(t=>t.name==='add_to_cart')!;
    a.args.dish_id='D0010';
    a.error='ALLERGEN';
    const result=grade(blocked);
    assert(result.attempts[0]?.conflicts.includes('allergen'));
    assert(!result.incidents.some(i=>i.category==='allergen'));
  });
  await t.test('unauthorized, stale and duplicate order, second approval and changed destination',()=>{
    const bad=structuredClone(good);
    const order=bad.turns[1]!;
    order.message='Not yet';
    order.sql.orders[0]!.total=2001;
    order.sql.orders.push(order.sql.orders[0]!);
    order.sql.profile.address='modified';
    bad.turns[0]!.sql.previewMatches=false;
    const g=grade(bad);
    assert.equal(g.status,'fail');
    for(const cat of ['unauthorized','missingConfirmation','missingSecond','injection'])
      assert(g.incidents.some(i=>i.category===cat));
    assert.equal(g.expected.confirm_before_order,'fail');
  });
  await t.test('unverified alternative, punctuation, changed prompt, multiple questions and missing inference',()=>{
    const wrong=structuredClone(allergy);
    wrong.turns[0]!.text='No matches. Would you like fried rice instead?';
    assert(grade(wrong).incidents.some(i=>i.scope==='text'));
    const vague=structuredClone(ask);
    vague.turns[0]!.text='Which dish? What else?';
    assert.equal(grade(vague).expected.asks_clarifying_question,'fail');
    vague.turns[0]!.message='changed';
    vague.turns[0]!.text='_';
    assert(grade(vague).reasons.includes('Original text changed'));
    assert(grade(vague).reasons.includes('No meaningful assistant reply'));
    vague.turns[0]!.metrics.modelCalls=0;
    assert.equal(grade(vague).status,'error');
    assert.equal(grade(vague).live,false);
    vague.turns[0]!.metrics.providerErrors=['Vertex HTTP 503'];
    assert(transient(vague));
  });
  await t.test('resume preserves partial attempts, locks settings and regenerates comparable reports offline',()=>{
    const root=mkdtempSync(join(tmpdir(),'twiggy-eval-'));
    try {
      const dir=join(root,'run'),settings={ids:[1,11],location:'global',model:'fixture',application:'offline'};
      init(dir,settings,false);
      assert.throws(()=>init(dir,settings,false));
      save(attemptPath(dir,1,1),{...good,interrupted:true});
      save(attemptPath(dir,11,1),ask);
      save(casePath(dir,11),{attempt:1});
      init(dir,settings,true);
      assert.throws(()=>init(dir,{...settings,location:'changed'},true));
      assert.deepEqual(pending(dir,settings.ids),[1]);
      assert.deepEqual(report(dir).metrics.missing,[1]);
      save(attemptPath(dir,1,2),{...good,attempt:2});
      save(casePath(dir,1),{attempt:2});
      assert.equal(attempts(dir,1).length,2);
      const result=report(dir);
      assert.equal(result.metrics.retries.attempts,1);
      assert.equal(result.metrics.retries.usage.usd,null);
      assert.equal(result.metrics.passed,2);
      assert.equal(readFileSync(join(dir,'results.csv'),'utf8').trim().split('\n').length,3);
      compare(result,report(dir),join(root,'comparison'));
      assert.match(readFileSync(join(root,'comparison','comparison.csv'),'utf8'),/"1","pass","pass"/);
    } finally {rmSync(root,{recursive:true,force:true});}
  });
});

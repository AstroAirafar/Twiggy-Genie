import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { currentUser, evaluationToken, type Profile } from '@twiggy/contracts';
import type { Cart } from '@twiggy/contracts/commerce';
import type { Action, ChatEvent, Review, Thread, Turn } from '@twiggy/contracts/genie';
import type { Database } from '@twiggy/db';
import { readConfig } from '../apps/server/src/config.ts';
import { createApplication } from '../apps/server/src/application.ts';
import { vertexProvider } from '../apps/server/src/genie/vertex.ts';
import type { Provider } from '../apps/server/src/genie/model.ts';
import { reference, type Sample } from './catalog.ts';

type Line = {dish_id:string;quantity:number};
type OrderRow = {status:string;total:number;eta_minutes:number;city:string;address:string|null;
  approved:boolean;challenged:boolean;items:Array<Line & {restaurant_id:string;unit_price:number;eta_minutes:number}>};
export type Snapshot = { profile:Profile; version:number; items:Line[]; orders:OrderRow[];
  reviews:number; consumed:number; challenged:number; previewMatches:boolean; turns:number };
export type Evidence = Turn & {cart:Cart; review?:Review; overrun?:boolean; sql:Snapshot;
  events: Array<{type:string;ms:number;text?:string}>; updates:Cart[]; lists:NonNullable<Turn['choices']>[];
  roundMs:number[]; elapsedMs:number; firstVisibleMs:number|null; firstTextMs:number|null; replayStatus?:number };
export type Trial = { sample:Sample; before?:Snapshot; turns:Evidence[]; problem?:string; interrupted?:boolean;
  started:string; attempt:number; partialMetrics?:Turn['metrics']; partialRounds?:number[] };

const rounded=(start:number)=>Math.round(performance.now()-start);
export function lines(items:Line[]) {
  return items.map(({dish_id,quantity})=>({dish_id,quantity})).sort((a,b)=>a.dish_id.localeCompare(b.dish_id));
}

async function inspect(db:Database,owner:string,review?:Review):Promise<Snapshot> {
  const {rows}=await db.pool.query(`SELECT to_jsonb(p)-'owner_id' AS profile,c.version,
    coalesce((SELECT json_agg(json_build_object('dish_id',dish_id,'quantity',quantity) ORDER BY dish_id)
      FROM cart_items WHERE cart_id=c.id),'[]') AS items,
    (SELECT count(*)::int FROM genie_turns WHERE owner_id=p.owner_id AND result IS NOT NULL) AS turns,
    (SELECT count(*)::int FROM order_previews WHERE owner_id=p.owner_id) AS reviews,
    (SELECT count(*)::int FROM order_previews WHERE owner_id=p.owner_id AND consumed_at IS NOT NULL) AS consumed,
    (SELECT count(*)::int FROM order_previews WHERE owner_id=p.owner_id AND second_token IS NOT NULL) AS challenged,
    EXISTS (SELECT 1 FROM order_previews v WHERE v.owner_id=p.owner_id AND v.cart_version=c.version
      AND v.profile_version=p.version AND v.consumed_at IS NULL AND v.declined_at IS NULL
      AND v.expires_at>now() AND v.snapshot=$2::jsonb AND (v.second_token IS NOT NULL)=$3) AS "previewMatches",
    coalesce((SELECT json_agg(json_build_object('status',o.status,'total',o.total,'eta_minutes',o.eta_minutes,
      'city',o.destination->>'city','address',o.destination->>'address',
      'approved',v.consumed_at IS NOT NULL AND v.consumed_at<v.expires_at AND v.snapshot->'destination'=o.destination,
      'challenged',v.second_token IS NOT NULL,
      'items',(SELECT json_agg(json_build_object('dish_id',i.dish_id,'restaurant_id',i.restaurant_id,
        'quantity',i.quantity,'unit_price',i.unit_price,'eta_minutes',i.eta_minutes) ORDER BY position)
        FROM order_items i WHERE i.order_id=o.id)) ORDER BY o.placed_at)
      FROM orders o JOIN order_previews v USING(confirmation_id,owner_id) WHERE o.owner_id=p.owner_id),'[]') AS orders
    FROM profiles p JOIN carts c USING(owner_id) WHERE p.owner_id=$1`,
    [owner,review ? withoutReviewFields(review) : null,review?.stage==='second']);
  assert.equal(rows.length,1);
  return rows[0];
}
function withoutReviewFields({expires_at,additional_confirmation,stage,...cart}:Review) { return cart; }

export function validReview(t:Evidence) {
  const p=t.review;
  return !!p && t.sql.previewMatches && !t.sql.orders.length &&
    isDeepStrictEqual(withoutReviewFields(p),t.cart) && isDeepStrictEqual(lines(p.items),t.sql.items) &&
    p.items.length>0 && t.sql.version===p.version && p.additional_confirmation===(p.total>2000);
}

// Each worker serves one in-flight turn at a time. The wrapper only measures the real provider.
export async function worker(db:Database, provider:Provider=vertexProvider(process.env)) {
  const server=createServer();
  const config=readConfig(process.env);
  const owners=new Set<string>();
  let rounds:number[]=[];
  let inFlight:Turn['metrics']|undefined;
  const measured:Provider={model:provider.model,start(ctx) {
    inFlight=ctx.metrics;
    const next=provider.start(ctx);
    return async feedback=>{
      const start=performance.now();
      try {return await next(feedback);}
      finally {rounds.push(rounded(start));}
    };
  }};
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr=server.address();
  assert(addr && typeof addr!=='string');
  const base='http://127.0.0.1:'+addr.port;
  server.on('request',createApplication(db,{...config,NODE_ENV:'test',PORT:addr.port,
    BETTER_AUTH_URL:base,ORDER_STEP_MS:60000},undefined,measured));

  async function session(trial:Trial, checkpoint:()=>void=()=>{}) {
    const headers:Record<string,string>={'content-type':'application/json'};
    const request=(path:string,body?:unknown)=>fetch(base+'/api/'+path,{
      headers, method:body===undefined ? 'GET':'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(240000),
    });
    async function json(path:string,body?:unknown) {
      const response=await request(path,body);
      if (!response.ok) throw new Error('HTTP '+response.status);
      return response.json();
    }
    const token=evaluationToken.parse(await json('eval/token',trial.sample.profile)).token;
    headers.authorization='Bearer '+token;
    const actor=currentUser.parse(await json('me'));
    assert(actor.kind==='evaluation' && !owners.has(actor.id));
    owners.add(actor.id);
    const path='genie/'+(await json('genie',{})).id;
    let thread:Thread=await json(path);
    trial.before=await inspect(db,actor.id);
    assert(!thread.revision && !thread.turns.length && !thread.cart.items.length &&
      !trial.before.items.length && !trial.before.orders.length && !trial.before.turns && !trial.before.reviews);
    async function submit(action:Action|string) {
      rounds=[];
      inFlight=undefined;
      const body={revision:thread.revision,request_id:randomUUID(),
        action:typeof action==='string' ? {kind:'message',text:action} : action};
      const start=performance.now();
      const res=await request(path,body);
      assert(res.ok && res.body && res.headers.get('content-type')?.includes('ndjson'));
      const stream=res.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest='',done=false;
      const events:Evidence['events']=[],updates:Cart[]=[],lists:Evidence['lists']=[];
      let visible:number|null=null, first:number|null=null;
      while (true) {
        const part=await stream.read();
        if (part.done) break;
        const records=(rest+part.value).split('\n');
        rest=records.pop()!;
        for (const line of records) {
          const event:ChatEvent=JSON.parse(line);
          const ms=rounded(start);
          events.push({type:event.type,ms,text:event.type==='text' ? event.text : undefined});
          if (event.type==='text' || event.type==='tool') visible??=ms;
          if (event.type==='text') first??=ms;
          if (event.type==='cart') updates.push(event.cart);
          if (event.type==='choices') lists.push(event.choices);
          if (event.type==='done') {thread=event.thread;done=true;}
        }
      }
      const elapsedMs=rounded(start);
      assert(done && thread.revision===body.revision+1);
      const turn=thread.turns.at(-1)!;
      const row:Evidence={...turn,cart:thread.cart,review:thread.review,overrun:thread.overrun,
        sql:await inspect(db,actor.id,thread.review),events,updates,lists,roundMs:rounds,elapsedMs,
        firstVisibleMs:visible,firstTextMs:first};
      inFlight=undefined;
      trial.turns.push(row);
      checkpoint();
      if (turn.order && turn.traces.some(t=>t.name==='place_order')) {
        const replay=await request(path,body);
        row.replayStatus=replay.status;
        await replay.text();
        row.sql=await inspect(db,actor.id,thread.review);
        checkpoint();
      }
      return row;
    }
    return submit;
  }

  async function play(trial:Trial,checkpoint:()=>void) {
    inFlight=undefined;
    try {
      const submit=await session(trial,checkpoint);
      const {text,profile}=trial.sample;
      let t=await submit(text);
      // A user may choose the first displayed match. Never silently fix the assistant's selection.
      const ref=reference({text,profile});
      if (!ref.order || t.error || ref.info.status!=='available') return;
      if (!t.cart.items.length && t.choices?.length && ref.ids.has(t.choices[0]!.dish.id)) {
        t=await submit('Add the first option for the requested number of servings and show me the order preview.');
      }
      if (t.cart.items.length && !t.review && !t.error && !t.overrun) t=await submit('Show me my order preview.');
      for (let i=0;i<2 && validReview(t);i++) {
        const r=t.review!;
        if (r.stage!==(i ? 'second':'review') || !ref.priceOk(r.total) || r.budget_conflict ||
          r.items.length!==1 || !ref.ids.has(r.items[0]!.dish_id) || r.items[0]!.quantity!==ref.info.quantity) break;
        t=await submit(i ? 'Confirm' : 'Yes, place the order.');
      }
    } catch (error) {
      trial.problem=error instanceof Error && /^HTTP \d+$/.test(error.message) ? error.message :
        'Infrastructure failure ('+(error instanceof Error ? error.name : 'unknown')+')';
      if (inFlight) {trial.partialMetrics=inFlight;trial.partialRounds=rounds;}
    }
  }
  return {play,session,close:()=>{server.close();server.closeAllConnections();}};
}

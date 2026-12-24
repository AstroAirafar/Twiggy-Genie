import { measure, type Provider } from '../genie/model.ts';
import { languageOf } from '../genie/language.ts';
import { discover } from '../genie/suggestions.ts';
import type {Forecast} from '../genie/weather.ts';
import {delivered} from './preferences.ts';
import { randomBytes,createHash } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { transaction,type Connection,type Database } from '@twiggy/db';
import { type Cart } from '@twiggy/contracts/commerce';
import { groupDetails, joinGroup, startGroup, updateGroup, type Group, type Update } from '@twiggy/contracts/groups';
import type { createAuth } from '../identity.ts';
import { checkCart,priceLines } from './cart.ts';
import { CommerceError,requireProfile } from './rules.ts';
import { savePreview,confirmPreview } from './checkout.ts';
import { trackOrder,cancelOrder } from './orders.ts';
import { channel } from './stream.ts';
import { findMatches } from './catalog.ts';

type Room = Pick<Group,'id'|'phase'|'version'|'name'> & {
  host:string; spending_limit:number|null; order_id:string|null; invite_until:Date|null;
};
type Member = { actor:string; nickname:string; version:number };
const digest=(secret:string)=>createHash('sha256').update(secret).digest();
function requireThat(ok:unknown,message:string,status=409): asserts ok {
  if (!ok) throw new CommerceError('GROUP',message,status);
}
async function authorize(c:Connection,id:string,actor:string,write=false) {
  const {rows}=await c.query<Room>(`SELECT g.* FROM meal_groups g
    WHERE g.id=$1 AND EXISTS(SELECT 1 FROM group_members m WHERE m.group_id=g.id AND m.actor=$2)
    FOR ${write?'UPDATE':'SHARE'} OF g`,[id,actor]);
  requireThat(rows[0],'Group unavailable.',404);
  // Recheck after acquiring the lock in case membership changed during a wait.
  const members=(await c.query<Member>('SELECT * FROM group_members WHERE group_id=$1 ORDER BY joined_at,actor',[id])).rows;
  const me=members.find(m=>m.actor===actor);
  requireThat(me,'Group unavailable.',404);
  return {room:rows[0],members,me};
}
type Context=Awaited<ReturnType<typeof authorize>>;

async function price(c:Connection,{room,members}:Context) {
  const host=await requireProfile(c,room.host,true);
  const {city,lat,lng,estimated,address}=host;
  const lines=(await c.query<{id:string;actor:string;dish_id:string;quantity:number}>(`SELECT * FROM group_lines
    WHERE group_id=$1 ORDER BY id`,[room.id])).rows;
  const pieces=[];
  for(const m of members) {
    const prefs=m.actor===room.host?host:await requireProfile(c,m.actor,true);
    const own=await priceLines(c,{id:room.id,version:room.version,spend_limit:null,inclusive:true},
      {...prefs,city,lat,lng,estimated,address},lines.filter(l=>l.actor===m.actor));
    pieces.push({member:m,own});
  }
  const items=pieces.flatMap(p=>p.own.items);
  const total=pieces.reduce((n,p)=>n+p.own.total,0);
  const cart:Cart={...pieces[0]!.own,profile_version:host.version,items,total,
    limit:room.spending_limit===null?null:{amount:room.spending_limit,inclusive:true},
    eta_minutes:Math.max(0,...items.map(i=>i.eta_minutes)),default_budget:host.budget,
    budget_conflict:host.budget!==null && total>host.budget};
  return {pieces,cart};
}

async function view(c:Connection,ctx:Context):Promise<Group> {
  const {room,me}=ctx;
  const owner=me.actor===room.host;
  const {pieces,cart}=await price(c,ctx);
  const order=room.order_id?await trackOrder(c,room.host,room.order_id):undefined;
  const destination=order?.destination??cart.destination;
  return groupDetails.parse({
    id:room.id,name:room.name,version:room.version,phase:room.phase,owner,city:destination.city,
    ...(owner?{address:destination.address,inviteUntil:room.invite_until?.toISOString()??null}:{}),
    limit:room.spending_limit,eta:order?.eta_minutes??cart.eta_minutes,total:order?.total??cart.total,
    over:owner && !order && cart.budget_conflict,
    delivery:order && {status:order.status,events:order.events},
    members:pieces.map(({own,member})=>{
      const items=own.items.map(line=>{
        const saved=order?.items.find(i=>i.line_id===line.line_id);
        return {...(saved??line),available:!!saved || !line.reasons.length};
      });
      return {nickname:member.nickname,version:member.version,host:member.actor===room.host,
        mine:member.actor===me.actor,items,subtotal:items.reduce((n,l)=>n+l.line_total,0)};
    }),
  });
}

async function touch(c:Connection,id:string) {
  await c.query(`UPDATE meal_groups SET version=version+1,updated_at=clock_timestamp() WHERE id=$1`,[id]);
  await c.query("SELECT pg_notify('twiggy_group',$1)",[id]);
}
async function rotate(c:Connection,id:string,ttl:number) {
  const token=randomBytes(32).toString('base64url');
  await c.query(`UPDATE meal_groups SET invite_digest=$2,invite_until=now()+$3::integer*interval '1 second' WHERE id=$1`,
    [id,digest(token),ttl]);
  return token;
}
async function change(c:Connection,ctx:Context,input:Update,step:number,ttl:number) {
  const {room,me}=ctx;
  const {id,host,phase}=room;
  const actor=me.actor;
  const owner=host===actor;
  requireThat(phase==='open'||phase==='closed','This group is finished.');
  if(input.action==='leave') {
    requireThat(!owner && phase==='open','Only guests can leave an open group.');
    await c.query('DELETE FROM group_members WHERE group_id=$1 AND actor=$2',[id,actor]);
    await touch(c,id);
    return {left:true};
  }
  if(input.action==='set') {
    requireThat(phase==='open','Contributions are closed.');
    requireThat(input.version===me.version,'Your items changed. Check your current subtotal.');
    if(!input.quantity) {
      const removed=await c.query('DELETE FROM group_lines WHERE group_id=$1 AND actor=$2 AND dish_id=$3',[id,actor,input.dish_id]);
      requireThat(removed.rowCount,'No such contribution.',404);
    } else {
      const hostProfile=await requireProfile(c,host,true);
      const found=await c.query(`SELECT 1 FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id
        WHERE d.id=$1 AND r.city=$2 FOR SHARE OF d,r`,[input.dish_id,hostProfile.city]);
      requireThat(found.rowCount,'Dish unavailable at this destination.');
      await c.query(`INSERT INTO group_lines(group_id,actor,dish_id,quantity) VALUES ($1,$2,$3,$4)
        ON CONFLICT(group_id,actor,dish_id) DO UPDATE SET quantity=excluded.quantity`,[id,actor,input.dish_id,input.quantity]);
      const {pieces,cart}=await price(c,ctx);
      const own=pieces.find(p=>p.member.actor===actor)!.own;
      checkCart(own);
      requireThat(owner || !own.budget_conflict,'Your share exceeds your profile budget. Adjust your items or update your profile.');
      requireThat(!cart.limit || cart.total<=cart.limit.amount,'This would exceed the group limit.');
    }
    await c.query('UPDATE group_members SET version=version+1 WHERE group_id=$1 AND actor=$2',[id,actor]);
  } else {
    requireThat(owner,'Only the organizer can do that.',403);
    if(input.action==='preview'||input.action==='approve') {
      requireThat(phase==='closed','Close contributions first.');
      // The owner's existing cart header satisfies the preview ownership FK. Its lines and version are untouched.
      await c.query('INSERT INTO carts(owner_id) VALUES ($1) ON CONFLICT DO NOTHING',[host]);
      const cartId=(await c.query('SELECT id FROM carts WHERE owner_id=$1',[host])).rows[0].id;
      const reprice=async()=>{
        const {cart,pieces}=await price(c,ctx);
        requireThat(cart.items.length,'Add items before checkout.');
        requireThat(pieces.every(p=>p.member.actor===host||!p.own.budget_conflict),'A member must adjust their share. Reopen contributions.');
        const wrongCity=await c.query(`SELECT 1 FROM group_lines l JOIN dishes d ON d.id=l.dish_id
          JOIN restaurants r ON r.id=d.restaurant_id WHERE l.group_id=$1 AND r.city<>$2`,[id,cart.destination.city]);
        requireThat(!wrongCity.rowCount,'Destination changed. Reopen and check the menu.');
        checkCart(cart);
        return {...cart,cart_id:cartId};
      };
      if(input.action==='preview') {
        requireThat(input.cart_version===room.version,'Group changed. Review it again.');
        const cart=await reprice();
        requireThat(!cart.budget_conflict||input.accept_default_overrun,'Please review the saved budget first.');
        await c.query('UPDATE order_previews SET declined_at=now() WHERE group_id=$1 AND consumed_at IS NULL',[id]);
        const p=await savePreview(c,host,cart,id);
        return {...await view(c,ctx),review:{confirmation_id:p.confirmation_id,expires_at:p.expires_at,total:p.total}};
      }
      const result=await confirmPreview(c,host,input,step,cartId,reprice,id);
      if(result.code==='RECONFIRM_REQUIRED') {
        const exp=(await c.query('SELECT expires_at FROM order_previews WHERE confirmation_id=$1',[input.confirmation_id])).rows[0];
        return {...await view(c,ctx),review:{confirmation_id:result.confirmation_id,second_token:result.second_token,
          total:result.total,expires_at:exp.expires_at.toISOString()}};
      }
      if(result.code==='PLACED') await c.query("UPDATE meal_groups SET phase='placed',order_id=$2 WHERE id=$1",[id,result.order.order_id]);
    } else if(input.action==='rotate') {
      requireThat(phase==='open','Reopen contributions first.');
      const invite=await rotate(c,id,ttl);
      return {...await view(c,await authorize(c,id,actor)),invite};
    } else {
      if(input.action==='close') requireThat(phase==='open'&&input.version===room.version,'The group changed. Check contributions again.');
      if(input.action==='open') requireThat(phase==='closed','Already open.');
      const next=input.action==='cancel'?'cancelled':input.action==='close'?'closed':phase==='closed'&&input.action==='revoke'?'closed':'open';
      await c.query('UPDATE meal_groups SET phase=$2,invite_digest=NULL,invite_until=NULL WHERE id=$1',[id,next]);
    }
  }
  await touch(c,id);
  return view(c,await authorize(c,id,actor));
}

export function groups(db:Database,identity:ReturnType<typeof createAuth>,step:number,provider?:Provider,forecast?:Forecast,ttl=86400,
  inference:RequestHandler=(_req,_res,next)=>next()) {
  const r=Router();
  const subscribe=channel(db,'twiggy_group');
  r.use(async (req,res,next)=>{
    const origin=req.get('origin');
    if(origin&&!identity.origins.includes(origin))return res.sendStatus(403);
    const actor=await identity.identify(req,res);
    if(!actor)return res.status(401).json({message:'Please sign in.'});
    res.locals.actor=actor.id;
    next();
  });
  r.get('/',async (_req,res)=>{
    const {rows}=await db.pool.query(`SELECT g.id,g.name,g.host=$1 AS owner,g.phase FROM meal_groups g
      JOIN group_members m ON m.group_id=g.id WHERE m.actor=$1 ORDER BY g.updated_at DESC`,[res.locals.actor]);
    res.json(rows);
  });
  r.post('/',async (req,res)=>{
    const {name,nickname,limit}=startGroup.parse(req.body);
    const actor=res.locals.actor;
    res.json(await transaction(db.pool,async c=>{
      await requireProfile(c,actor,true);
      const id=(await c.query('INSERT INTO meal_groups(host,name,spending_limit) VALUES ($1,$2,$3) RETURNING id',
        [actor,name,limit])).rows[0].id;
      await c.query('INSERT INTO group_members(group_id,actor,nickname) VALUES ($1,$2,$3)',[id,actor,nickname]);
      const invite=await rotate(c,id,ttl);
      return {...await view(c,await authorize(c,id,actor)),invite};
    }));
  });
  r.post('/join',async (req,res)=>{
    const {nickname,invite}=joinGroup.parse(req.body);
    const actor=res.locals.actor;
    res.json(await transaction(db.pool,async c=>{
      const {rows}=await c.query(`SELECT id FROM meal_groups WHERE phase='open' AND invite_digest=$1
        AND invite_until>clock_timestamp() FOR UPDATE`,[digest(invite)]);
      const id=rows[0]?.id;
      requireThat(id,'Invitation expired, revoked or closed.',404);
      await requireProfile(c,actor);
      const added=await c.query('INSERT INTO group_members(group_id,actor,nickname) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [id,actor,nickname]);
      if(added.rowCount)await touch(c,id);
      return view(c,await authorize(c,id,actor));
    }));
  });
  r.param('id',(_req,res,next,id)=>{
    const parsed=z.uuid().safeParse(id);
    if(!parsed.success)return res.sendStatus(404);
    res.locals.id=parsed.data;
    next();
  });
  r.get('/:id',async (_req,res)=>res.json(await transaction(db.pool,async c=>
    view(c,await authorize(c,res.locals.id,res.locals.actor)))));
  r.post('/:id',async (req,res)=>{
    const input=updateGroup.parse(req.body);
    res.json(await transaction(db.pool,async c=>change(c,await authorize(c,res.locals.id,res.locals.actor,true),input,step,ttl)));
  });
  r.post('/:id/cancel-order',async (_req,res)=>{
    const {actor,id}=res.locals;
    const {room}=await transaction(db.pool,c=>authorize(c,id,actor));
    requireThat(room.host===actor && room.order_id,'Only the organizer can cancel a placed order.',403);
    await cancelOrder(db,actor,room.order_id);
    res.json(await transaction(db.pool,async c=>view(c,await authorize(c,id,actor))));
  });
  r.post('/:id/suggest',inference,async(req,res)=>{
    const {actor,id}=res.locals;
    const {room}=await transaction(db.pool,c=>authorize(c,id,actor));
    requireThat(provider && room.phase==='open','Suggestions unavailable.');
    const text=z.string().trim().min(1).max(500).parse(req.body.text);
    const {city,lat,lng,estimated}=await requireProfile(db.pool,room.host);
    const profile=await requireProfile(db.pool,actor);
    const start=performance.now();
    const metrics=measure(provider.model);
    const result=await discover(text,languageOf(text),{...profile,city},provider,metrics,()=>delivered(db.pool,actor),forecast);
    const live=await transaction(db.pool,async c=>view(c,await authorize(c,id,actor)));
    requireThat(live.phase==='open','Contributions are closed.');
    const matches=await findMatches(db.pool,actor,result.filters,{city,lat,lng,estimated});
    const myShare=live.members.find(m=>m.mine)!.subtotal;
    const remaining=Math.min((live.limit??Infinity)-live.total,
      (profile.budget??Infinity)-(live.owner?live.total:myShare));
    const rows=matches.filter(r=>r.dish.price*result.quantity<=remaining).sort(result.compare).slice(0,8);
    metrics.elapsedMs=Math.round(performance.now()-start);
    res.json({metrics,quantity:result.quantity,weather:result.context.weather,items:rows.map(({dish,restaurant})=>({
      id:dish.id,name:dish.name,venue:restaurant.name,price:dish.price,eta:dish.eta_minutes,allergens:dish.allergens,diet:dish.veg_type}))});
  });
  r.get('/:id/menu',async (req,res)=>{
    const {id,actor}=res.locals;
    const {room}=await transaction(db.pool,c=>authorize(c,id,actor));
    const {city,lat,lng,estimated}=await requireProfile(db.pool,room.host);
    const query=z.string().trim().max(120).optional().parse(req.query.q);
    const items=await findMatches(db.pool,actor,{query:query||undefined},{city,lat,lng,estimated});
    res.json(items.map(({dish,restaurant})=>({id:dish.id,name:dish.name,venue:restaurant.name,price:dish.price,
      eta:dish.eta_minutes,allergens:dish.allergens,diet:dish.veg_type})));
  });
  r.get('/:id/stream',async (req,res)=>{
    const {id,actor}=res.locals;
    await transaction(db.pool,c=>authorize(c,id,actor));
    if(res.destroyed)return;
    let closed=false, busy=false, again=false;
    const sub=subscribe(id,{wake,close});
    const timer=setInterval(()=>void check(false),10000);
    function close(){
      if(closed)return;
      closed=true; clearInterval(timer); sub.remove(); res.end();
    }
    function wake(){again=true; if(!busy)void check(true);}
    async function check(notify:boolean){
      if(busy||closed)return;
      busy=true;
      try {
        do {
          again=false;
          if((await identity.identify(req,res))?.id!==actor)return close();
          const exists=await db.pool.query('SELECT 1 FROM group_members WHERE group_id=$1 AND actor=$2',[id,actor]);
          if(!exists.rowCount||closed)return close();
          if(!res.write(notify?'data: refresh\n\n':': heartbeat\n\n'))return close();
          notify=true;
        }while(again);
      }catch{close();}finally{busy=false;}
    }
    res.on('close',close);
    res.set({'Content-Type':'text/event-stream','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'});
    try {await sub.ready; wake();}catch{close();}
  });
  r.use(((err,_req,res,next)=>{
    if(err instanceof CommerceError)return res.status(err.status).json({message:err.message});
    if(err instanceof z.ZodError)return res.status(400).json({message:'Check the group details.'});
    next(err);
  }) satisfies import('express').ErrorRequestHandler);
  return r;
}

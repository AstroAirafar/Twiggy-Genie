import { useEffect, useState } from 'react';
import type { Action, Choice, Order, Suggestion, Review, Thread, Trace } from '@twiggy/contracts/genie';
import { Icon, BagArt } from './Icons.tsx';

export type Act = (action: Action) => void;
export const money = (n: number) => '₹' + n.toLocaleString('en-IN');
const readable = (value: string) => value.replaceAll('_',' ');
function Diet({ item }: { item: { veg_type: string; jain_friendly: boolean } }) {
  return <span className={'diet-mark ' + item.veg_type}>{item.jain_friendly ? 'Jain' :
    item.veg_type === 'veg' ? 'Veg' : item.veg_type === 'egg' ? 'Egg' : 'Non-veg'}</span>;
}

export function Dishes({ rows, act, swap, reasons }: { reasons?:Record<string,string>; rows: Choice[]; act: Act; swap?: string }) {
  const [all, show] = useState(false);
  if (!rows.length) return <p className="no-matches">No matching dishes for these filters.</p>;
  return <>
    <div className="finds">
      {rows.slice(0,all ? rows.length : 4).map(({ restaurant: r, dish: d }, i) =>
        <article className="dish-card" key={d.id}>
          <button className="venue" onClick={() => act({ kind:'menu',restaurant_id:r.id })}>
            <span>{r.name} ↗</span><span>★ {r.rating}</span>
          </button>
          <div className="g-meta">{r.cuisine} · {r.is_open ? 'Open' : 'Closed'} · {d.eta_minutes} min</div>
          <h3><span>{i+1}.</span> {d.name}</h3>
          {reasons?.[d.id]&&<small className="reason">{reasons[d.id]}</small>}
          <div className="g-spec"><Diet item={d} /> <span>★ {d.rating}</span>
            <span><Icon name="spice" /> {d.spice_level}/5</span><span>{d.prep_minutes} min prep</span></div>
          <div className="g-meta">{d.allergens.length ? 'Contains ' + readable(d.allergens.join(', ')) : 'No listed allergens'}</div>
          <div className="dish-foot"><strong>{money(d.price)}</strong>
            {d.eligible ? <button className="g-add" onClick={() => act(swap
              ? { kind:'replace', line_id:swap, dish_id:d.id } : { kind:'add', dish_id:d.id })}>
              {swap ? 'Swap in' : 'Add'} <Icon name={swap ? 'swap' : 'plus'} /></button> :
              <small>{d.reasons.map(reason => ({ CLOSED:'Closed', DIET:'Diet conflict', ALLERGEN:'Allergen' })[reason]).join(' · ')}</small>}
          </div>
        </article>)}
    </div>
    {rows.length > 4 && <button className="more" onClick={() => show(!all)}>{all ? 'Show fewer' : 'Show all ' + rows.length + ' dishes'}</button>}
  </>;
}

export function Activity({ traces }: { traces: Trace[] }) {
  return traces.length ? <details className="activity">
    <summary>{traces.length} {traces.length === 1 ? 'step' : 'steps'} · {traces.at(-1)!.summary}</summary>
    {traces.map((t,i) => <div key={i}>
      <b>{t.name}</b> · {t.error ? 'Failed' : 'Done'} · {t.ms} ms
      <p>{t.summary}</p>
      {Object.keys(t.args).length > 0 && <code>{JSON.stringify(t.args)}</code>}
    </div>)}
  </details> : null;
}

export function Confirmation({ review, act,language }: { review: Review; act: Act; language?:string }) {
  const tr=(en:string,mix:string,hi:string)=>language==='hi'?hi:language==='mix'?mix:en;
  const second = review.stage === 'second';
  const until = Date.parse(review.expires_at);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setTimeout(() => tick(Date.now()), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);
  const expired = until <= now;
  return <section className={'review-card' + (second ? ' second' : '')} aria-label="Checkout">
    <h3>{expired ? 'Preview expired' : second ? 'Confirm ' + money(review.total) + ' again?' : tr('Review your order','Order check karein','ऑर्डर की समीक्षा करें')}</h3>
    {second && <p>{tr('Orders over ₹2,000 need a second approval. No order has been placed yet.','₹2,000 se zyada hai. Ek aur haan zaroori hai.','₹2,000 से अधिक है। दोबारा पुष्टि ज़रूरी है।')}</p>}
    {review.items.map(line => <div className="bill-row" key={line.line_id}>
      <div>{line.dish_name} · {line.quantity} × {money(line.unit_price)}<small>{line.restaurant_name}</small></div>
      <b>{money(line.line_total)}</b>
    </div>)}
    <div className="bill-row"><strong>Total · {review.eta_minutes} min</strong><b>{money(review.total)}</b></div>
    <p>{[review.destination.address,review.destination.city].filter(Boolean).join(', ')}
      {review.destination.estimated && ' · City estimate'}</p>
    <small>Valid until {new Date(review.expires_at).toLocaleTimeString('en-IN')}</small>
    <div className="g-buttons">
      <button className="g-action" onClick={() => act({kind:expired ? 'preview' : 'approve'})}>
        {expired ? 'Refresh preview' : second ? tr('Confirm again','Dobara confirm karein','फिर पुष्टि करें') : tr('Yes, place order','Haan, order kar do','हाँ, ऑर्डर कर दो')}</button>
      <button onClick={() => act({ kind:'decline' })}>{tr('No, thanks','Nahi','नहीं')}</button>
      <button onClick={() => act({ kind:'edit' })}>{tr('Edit cart','Cart badlein','कार्ट बदलें')}</button>
    </div>
  </section>;
}

export const stages = ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'] as const;
export const statusTitle = {
  PLACED:'Order placed', ACCEPTED:'Restaurant accepted', PREPARING:'Preparing your food',
  OUT_FOR_DELIVERY:'Out for delivery', DELIVERED:'Order delivered', CANCELLED:'Order cancelled',
};
export function Timeline({ order, summary = 'Order timeline' }: { order:Pick<Order,'status'|'events'>; summary?:string }) {
  const cancelled = order.status === 'CANCELLED';
  return <div className="progress">
    <div className={'segments'+(cancelled ? ' stopped' : '')} aria-hidden="true">
      {stages.map(stage => <span key={stage} className={order.events.some(e => e.status === stage) ? 'reached' : ''} />)}
    </div>
    <details><summary>{summary}</summary>
      {order.events.map(e => <div className="stage" key={e.id}>
        <span>{statusTitle[e.status]}</span>
        <time dateTime={e.occurred_at}>{new Date(e.occurred_at).toLocaleTimeString('en-IN')}</time>
      </div>)}
    </details>
  </div>;
}

export function Suggestions({ cards,act,active }: { cards:Suggestion[]; act:Act; active:boolean }) {
  return <div className="remember">{cards.map((card,index) => {
    const total = card.items.reduce((n,item) => n+(item.price ?? 0)*item.quantity,0);
    return <article key={index}>
      <small>Delivered {new Date(card.delivered).toLocaleDateString('en-IN',{day:'numeric',month:'short'})}
        {' · '}{card.count === 1 ? 'Ordered once' : 'Ordered '+card.count+' times'}</small>
      {card.items.map(item => <div className="bill-row" key={item.dish_id}>
        <div><b>{item.quantity} × {item.name}</b><small>{item.venue} · {item.dish_id}</small></div>
        {item.price && <strong>{money(item.price*item.quantity)}</strong>}
      </div>)}
      {card.reason ? <p className="warn">{card.reason}</p> : <div className="dish-foot">
        <small>{active ? 'Now' : 'At review'} · {money(total)} · {Math.max(...card.items.map(i => i.eta ?? 0))} min</small>
        {active && <button className="g-action" onClick={() => act({kind:'recall',index})}>
          {card.merge ? 'Add to cart' : 'Order again'}</button>}
      </div>}
    </article>;
  })}</div>;
}

export function Receipt({ order, act, active }: { order: Order; act: Act; active: boolean }) {
  const final = ['CANCELLED','DELIVERED'].includes(order.status);
  return <section className={'review-card receipt'+(order.status === 'CANCELLED' ? ' cancelled' : '')}
    data-status={order.status}>
    <small>Receipt #{order.order_id.slice(0,8)} · {new Date(order.placed_at).toLocaleString('en-IN')}</small>
    <h3 aria-live="polite">{statusTitle[order.status]} · {money(order.total)}</h3>
    {order.items.map(i => <p key={i.line_id}>{i.quantity} × {i.dish_name} · {i.restaurant_name}</p>)}
    <small>{order.destination.city} · {order.eta_minutes} min estimated at checkout</small>
    <Timeline order={order} />
    {active && !final && <div className="g-buttons">
      <button className="g-action" onClick={() => act({kind:'track',order_id:order.order_id})}>Track order</button>
      <button onClick={() => act({kind:'cancel',order_id:order.order_id})}>Cancel order</button></div>}
  </section>;
}

export function CartPanel({ cart,act,close,swap,refresh }: {
  cart: Thread['cart']; act: Act; close: () => void; swap: (id:string) => void; refresh: () => void;
}) {
  return <>
    <div className="cart-title"><h2><Icon name="bag" /> Your cart</h2>
      <button aria-label="Refresh cart" onClick={refresh}><Icon name="refresh" /></button>
      <button className="small-only" aria-label="Close cart" onClick={close}><Icon name="close" /></button>
    </div>
    {!cart.items.length ? <div className="empty-bag"><BagArt /><h3>Ready when you are</h3>
      <p>Pick a dish in the chat and it’ll show up here.</p></div> :
      <div className="g-lines">{cart.items.map(line => <article key={line.line_id}>
        <small>{line.restaurant_name}</small>
        <div className="cart-name"><b>{line.dish_name}</b><strong>{money(line.line_total)}</strong></div>
        <div className="g-spec"><Diet item={line} />{money(line.unit_price)} each</div>
        {!!line.reasons.length && <small className="warn">{line.reasons.join(' · ')}</small>}
        <div className="line-tools">
          <div className="stepper"><button aria-label={'Decrease ' + line.dish_name} onClick={() => act(line.quantity === 1
            ? {kind:'remove',line_id:line.line_id} : {kind:'set',line_id:line.line_id,quantity:line.quantity-1})}>−</button>
            <b>{line.quantity}</b><button aria-label={'Increase ' + line.dish_name}
              onClick={() => act({kind:'set',line_id:line.line_id,quantity:line.quantity+1})}>+</button></div>
          <button onClick={() => swap(line.line_id)}><Icon name="swap" /> Swap</button>
          <button aria-label={'Remove ' + line.dish_name} onClick={() => act({kind:'remove',line_id:line.line_id})}><Icon name="trash" /></button>
        </div>
      </article>)}</div>}
    <div className="cart-bottom">
      {cart.limit && <p>Order limit · {cart.limit.inclusive ? 'up to' : 'under'} {money(cart.limit.amount)}</p>}
      {cart.default_budget !== null && <p className={cart.budget_conflict ? 'warn' : ''}>Saved budget · {money(cart.default_budget)}</p>}
      {cart.items.length > 0 && <>
        <p><Icon name="clock" /> Estimated delivery · {cart.eta_minutes} min</p>
        <div className="g-total"><span>Total</span><strong>{money(cart.total)}</strong></div>
        <button className="g-action" onClick={() => act({kind:'preview'})}>Review order <Icon name="arrow" /></button>
      </>}
    </div>
  </>;
}

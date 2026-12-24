import { Timeline } from './genie/Cards.tsx';
import { Tracking, currentOrder } from './tracking.ts';
import { useContext, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { Profile } from '@twiggy/contracts';
import {
  cartResult, historyResult, menuResult, placementResult, previewResult, restaurantResults, type Preview,
} from '@twiggy/contracts/commerce';

async function request(path: string, method = 'GET', body?: unknown) {
  const response = await fetch('/api/' + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || 'Please try again.');
  return data;
}

const rupees = (amount: number) => '₹' + amount.toLocaleString('en-IN');

export function Food({ owner, profile }: { owner: string; profile: Profile }) {
  const live = useContext(Tracking);
  const [tab, setTab] = useState('Browse');
  const [query, setQuery] = useState('');
  const [venue, setVenue] = useState('');
  const [replacement, replace] = useState('');
  const [preview, show] = useState<Preview>();
  const [second, challenge] = useState('');
  const key = ['commerce', owner, profile.version];
  const cart = useQuery({
    queryKey: [...key, 'cart'], gcTime: 0, queryFn: async () => cartResult.parse(await request('cart')),
  });
  const history = useQuery({
    queryKey: [...key, 'history'], gcTime: 0, enabled: tab === 'Orders',
    queryFn: async () => historyResult.parse(await request('orders')),
  });
  const results = useQuery({
    queryKey: [...key, 'menu', query, venue], gcTime: 0, enabled: tab === 'Browse',
    queryFn: async () => venue
      ? [menuResult.parse(await request('restaurants/' + venue + '/menu'))]
      : restaurantResults.parse(await request('restaurants/search', 'POST', query ? { query } : {})).restaurants,
  });
  const action = useMutation({ mutationFn: (run: () => Promise<void>) => run(), retry: false });
  const busy = action.isPending;
  const basket = preview ?? cart.data;
  function navigate(next: string) {
    action.reset();
    challenge('');
    show(undefined);
    replace('');
    setTab(next);
    window.scrollTo(0, 0);
  }
  function change(path: string, method: string, body?: unknown) {
    action.mutate(async () => {
      await request('cart/' + path, method, body);
      await cart.refetch();
      navigate('Cart');
    });
  }
  function confirm(decline: boolean) {
    action.mutate(async () => {
      const result = placementResult.parse(await request('orders/place', 'POST', {
        confirmation_id: preview?.confirmation_id, second_token: second || undefined, decline,
      }));
      if (result.code === 'RECONFIRM_REQUIRED') return challenge(result.second_token);
      await cart.refetch();
      navigate(result.code === 'PLACED' ? 'Orders' : 'Cart');
    });
  }
  const error = action.error || cart.error || (tab === 'Browse' ? results.error : tab === 'Orders' ? history.error : null);
  return (
    <section className="food">
      <div className="food-heading">
        <div><div className="label"><span aria-hidden="true">✦</span> {profile.city}</div>
          <h1>{preview ? 'Review order' : tab === 'Browse' ? 'Find your next meal' : 'My ' + tab.toLowerCase()}</h1>
        </div>
        <div className="tabs">
          {['Browse', 'Cart', 'Orders'].map(t => <button key={t} disabled={busy}
            aria-pressed={tab === t} onClick={() => navigate(t)}>
            {t}{t === 'Cart' && cart.data?.items.length ? ' · ' + rupees(cart.data.total) : ''}
          </button>)}
        </div>
      </div>
      {error && <p role="alert">{error.message}</p>}
      {tab === 'Browse' && <>
        <form className="search" onSubmit={e => {
          e.preventDefault();
          setVenue('');
          setQuery(String(new FormData(e.currentTarget).get('search')).trim());
        }}>
          <input type="search" aria-label="Find food" name="search" placeholder="Dish, restaurant or cuisine" />
          <button className="primary">Search</button>
        </form>
        <div className="food-row">
          <p>{replacement ? 'Choose a replacement. Your quantity stays the same.' : venue
            ? 'Full menu · Items that conflict with your profile are marked.'
            : 'Open restaurants · Matches your diet and allergen preferences'}</p>
          {venue && <button className="text" onClick={() => setVenue('')}>Back to results</button>}
        </div>
        {results.isPending && <p role="status">Finding dishes…</p>}
        {results.data?.length === 0 && <p>No matching dishes in {profile.city}.</p>}
        {results.data?.map(({ restaurant, dishes, estimated }) => (
          <article className="surface" key={restaurant.id}>
            <div className="food-row">
              <div><h2>{restaurant.name}</h2>
                <p>{restaurant.cuisine} · ★ {restaurant.rating} · {restaurant.open_hours} {estimated && '· City estimate'}</p>
              </div>
              {!venue && <button className="text" onClick={() => { setVenue(restaurant.id); window.scrollTo(0, 0); }}>Full menu</button>}
            </div>
            {(venue || query ? dishes : dishes.slice(0, 3)).map(dish => <div key={dish.id} className="food-row">
              <div><strong>{dish.name} · {rupees(dish.price)}</strong>
                <p>{dish.veg_type} {dish.jain_friendly && '· Jain friendly'} · Spice {dish.spice_level}/5 · {dish.eta_minutes} min</p>
                {dish.allergens.length > 0 && <p>Contains {dish.allergens.join(', ').replaceAll('_', ' ')}</p>}
              </div>
              {dish.eligible ? <button className="add" disabled={busy} onClick={() => change(
                replacement ? 'items/' + replacement : 'items', replacement ? 'PUT' : 'POST',
                { dish_id: dish.id, cart_version: cart.data?.version },
              )}>{replacement ? 'Swap' : '+ Add'}</button> : <small>{dish.reasons.join(', ')}</small>}
            </div>)}
          </article>
        ))}
      </>}
      {tab === 'Cart' && basket && <article className="surface">
        {!basket.items.length ? <p>Your cart is empty. Choose a dish from Browse.</p> : <>
          <h2>{basket.destination.address && basket.destination.address + ', '}{basket.destination.city}</h2>
          <p>Latest arrival in {basket.eta_minutes} min {basket.destination.estimated && '· Estimated from city average'}</p>
          {basket.items.map(item => {
            const path = 'items/' + item.line_id;
            const set = (quantity: number) => change(path, 'PATCH', { quantity, cart_version: basket.version });
            return <div key={item.line_id} className="food-row">
              <div><strong>{item.dish_name} · {rupees(item.line_total)}</strong>
                <p>{item.restaurant_name} · {item.quantity} × {rupees(item.unit_price)}</p>
                {item.reasons.length > 0 && <small>{item.reasons.join(', ')}</small>}
              </div>
              {!preview && <div className="line-actions">
                <button disabled={busy || item.quantity === 1} aria-label="Decrease" onClick={() => set(item.quantity - 1)}>−</button>
                {item.quantity}
                <button disabled={busy} aria-label="Increase" onClick={() => set(item.quantity + 1)}>+</button>
                <button disabled={busy} onClick={() => { navigate('Browse'); replace(item.line_id); setVenue(''); setQuery(''); }}>Swap</button>
                <button disabled={busy} onClick={() => change(path, 'DELETE')}>Remove</button>
              </div>}
            </div>;
          })}
          <div className="food-row"><h2>Total</h2><h2>{rupees(basket.total)}</h2></div>
          {basket.limit && <p>Order limit {basket.limit.inclusive ? 'up to' : 'under'} {rupees(basket.limit.amount)}</p>}
          {basket.budget_conflict && <p role="alert">This exceeds your saved budget of {rupees(basket.default_budget!)}.</p>}
          {preview ? <>
            <p>Confirm by {new Date(preview.expires_at).toLocaleTimeString()}.</p>
            {second && <p role="alert">This order exceeds ₹2,000. Confirm {rupees(preview.total)} again to place it.</p>}
            <div className="line-actions">
              <button className="primary" disabled={busy} onClick={() => confirm(false)}>
                {second ? 'Confirm again' : 'Confirm order'}
              </button>
              <button disabled={busy} onClick={() => confirm(true)}>Decline</button>
            </div>
          </> : <button className="primary" disabled={busy} onClick={() => action.mutate(async () => {
            show(previewResult.parse(await request('orders/preview', 'POST', {
              cart_version: basket.version, accept_default_overrun: basket.budget_conflict,
            })));
          })}>{basket.budget_conflict ? 'Preview above saved budget' : 'Preview order'}</button>}
        </>}
      </article>}
      {tab === 'Orders' && <>
        <button className="text" onClick={() => void history.refetch()}>Refresh orders</button>
        {history.data?.orders.length === 0 && <p>No orders yet.</p>}
        {history.data?.orders.map(o => currentOrder(o,live.orders)).map(order => <article key={order.order_id} className="surface">
          <div className="food-row">
            <div><h2>{order.status.replaceAll('_', ' ')} · {rupees(order.total)}</h2>
              <p>{new Date(order.placed_at).toLocaleString()} · {order.destination.city} · ETA at checkout {order.eta_minutes} min</p>
            </div>
            {!['DELIVERED', 'CANCELLED'].includes(order.status) && <button disabled={busy} className="text"
              onClick={() => action.mutate(async () => {
                await request('orders/' + order.order_id + '/cancel', 'POST', {});
                await history.refetch();
              })}>Cancel order</button>}
          </div>
          {order.items.map(item => <div className="food-row" key={item.line_id}>
            <span>{item.quantity} × {item.dish_name} · {item.restaurant_name}</span><strong>{rupees(item.line_total)}</strong>
          </div>)}
          <Timeline order={order} summary={order.events.map(e=>e.status.replaceAll('_',' ')).join(' → ')} />
          <small>#{order.order_id.slice(0,8)} · {live.connection === 'live' ? 'Synced' : 'Reconnecting…'}</small>
        </article>)}
      </>}
    </section>
  );
}

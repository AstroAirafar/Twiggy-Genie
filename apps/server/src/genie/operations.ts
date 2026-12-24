import { z } from 'zod';
import {
  cartResult, menuResult, orderResult, placementResult, previewResult, restaurantResults,
} from '@twiggy/contracts/commerce';
import { cartAction, cartInput, menuInput, orderInput, placeInput, previewInput, searchInput } from '@twiggy/contracts/mcp';
import type { ChatEvent, Choice, Trace, Turn } from '@twiggy/contracts/genie';
import type { ToolClient } from '../mcp/local.ts';
import { compact, compactCart, review, updateCart, type State } from './session.ts';
import type { Args } from './model.ts';

export class Rejection extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

const inputs = {
  search_restaurants: searchInput, get_menu: menuInput, add_to_cart: cartInput, view_cart: z.strictObject({}),
  preview_order: previewInput, place_order: placeInput, track_order: orderInput, cancel_order: orderInput,
};
type Tool = keyof typeof inputs;
export type Send = (event: ChatEvent) => void;

export function operations(client: ToolClient, state: State, turn: Turn, send: Send) {
  async function execute<T>(name: Tool, args: Args, parse: (data: Args) => T, summarize: (result: T) => string) {
    const checked = inputs[name].parse(args);
    if (name === 'add_to_cart') cartAction.parse({ action: 'add', ...checked });
    const safe = Object.fromEntries(Object.entries(checked).filter(([k]) =>
      !['confirmation_id','second_token','order_id','line_id'].includes(k)));
    const trace: Trace = { name, args: safe, summary: '', ms: 0 };
    send({ type: 'tool', name, args: safe });
    const start = performance.now();
    try {
      const response = await client.call(name, checked);
      if (response.error) throw new Rejection(response.error.code, response.error.message);
      const result = parse(response.data);
      trace.summary = summarize(result);
      return result;
    } catch (error) {
      trace.error = error instanceof Rejection ? error.code : 'CONNECTION';
      trace.summary = error instanceof Rejection ? error.message : 'Could not verify the result. Refresh to check.';
      throw error;
    } finally {
      trace.ms = Math.round(performance.now() - start);
      turn.traces.push(trace);
      turn.metrics.mcpCalls++;
      turn.metrics.toolMs += trace.ms;
      send({ type: 'result', trace });
    }
  }

  function show(choices: Choice[]) {
    state.choices = turn.choices = choices;
    send({ type: 'choices', choices });
    return { options: compact(choices), count: choices.length };
  }
  function sync(cart: ReturnType<typeof cartResult.parse>) {
    updateCart(state, cart);
    send({ type: 'cart', cart });
    return compactCart(cart);
  }
  function publish() {
    send({ type: 'review', review: review(state), overrun: state.overrun });
  }
  function receipt(order: ReturnType<typeof orderResult.parse>) {
    state.current = turn.order = order;
    send({ type: 'order', order });
    return { order_id: order.order_id, status: order.status, total: order.total, eta: order.eta_minutes };
  }
  return {
    async search(args: Args, include?: (row: Choice) => boolean, cuisine?: string, compare?: (a:Choice,b:Choice)=>number) {
      const rows = await execute('search_restaurants', args, data => restaurantResults.parse(data)
        .restaurants.flatMap(({ restaurant, dishes }) => dishes.map(dish => ({ restaurant, dish }))),
      rows => rows.length + ' matching dishes');
      const sorted = (include ? rows.filter(include) : rows).sort(compare ?? ((a,b) =>
        Number(b.restaurant.cuisine === cuisine) - Number(a.restaurant.cuisine === cuisine) || b.dish.rating - a.dish.rating || a.dish.price - b.dish.price));
      return show(sorted.slice(0,8));
    },
    async menu(args: Args, display = true) {
      const menu = await execute('get_menu', args, data => menuResult.parse(data),
        m => m.dishes.length + ' dishes at ' + m.restaurant.name);
      const rows = menu.dishes.map(dish => ({ restaurant: menu.restaurant, dish }));
      if (display) show(rows);
      return rows;
    },
    async cart() {
      return sync(await execute('view_cart', {}, data => cartResult.parse(data),
        c => c.items.length ? 'Cart total ₹' + c.total : 'Your cart is empty'));
    },
    async edit(args: Args) {
      const cart = await execute('add_to_cart', { ...args, cart_version: state.cart?.version },
        data => cartResult.parse(data), c => 'Cart updated · ₹' + c.total);
      sync(cart);
      publish();
      return compactCart(cart);
    },
    async preview(override = false) {
      try {
        const p = await execute('preview_order', { cart_version: state.cart?.version, accept_default_overrun: override },
          data => previewResult.parse(data), p => 'Review ₹' + p.total + ' · ' + p.eta_minutes + ' min');
        const { confirmation_id, expires_at, additional_confirmation, ...cart } = p;
        sync(cart);
        state.preview = p;
        delete state.second;
        delete state.overrun;
        publish();
        return { ...compactCart(cart), waiting_for_user: true, additional_confirmation };
      } catch (error) {
        if (error instanceof Rejection && error.code === 'DEFAULT_BUDGET_CONFLICT') {
          state.overrun = true;
          publish();
        }
        throw error;
      }
    },
    async approve(decline: boolean) {
      const p = state.preview!;
      const outcome = await execute('place_order', {
        confirmation_id: p.confirmation_id, second_token: state.second, decline,
      }, data => placementResult.parse(data), r => r.code === 'PLACED' ? 'Order placed · ₹' + r.order.total :
        r.code === 'DECLINED' ? 'Preview declined' : 'Second approval needed · ₹' + r.total);
      if (outcome.code === 'RECONFIRM_REQUIRED') {
        state.second = outcome.second_token;
        publish();
        return 'The total is ₹' + outcome.total + ', above ₹2,000. Confirm again to place this order?';
      }
      delete state.preview;
      delete state.second;
      publish();
      if (outcome.code === 'DECLINED') return 'I’ve stopped checkout. Your items are still in the cart.';
      receipt(outcome.order);
      delete state.filters;
      delete state.limit;
      delete state.choices;
      return 'Order placed for ₹' + outcome.order.total + '. Your estimated delivery time is ' + outcome.order.eta_minutes + ' minutes.';
    },
    async order(cancel: boolean, id: string) {
      const order = await execute(cancel ? 'cancel_order' : 'track_order', { order_id: id },
        data => orderResult.parse(data), order => order.status.replaceAll('_',' ').toLowerCase() + ' · ₹' + order.total);
      return receipt(order);
    },
  };
}
export type Operations = ReturnType<typeof operations>;

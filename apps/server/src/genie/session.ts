import type { Cart, Filters, Preview } from '@twiggy/contracts/commerce';
import type { Choice, Order, Review, Thread, ThreadInfo, Turn } from '@twiggy/contracts/genie';

export type State = {
  language?: import('@twiggy/contracts/genie').Language;
  recall?: import('./memory.ts').Recall;
  choices?: Choice[];
  filters?: Filters;
  limit?: Cart['limit'];
  cart?: Cart;
  preview?: Preview;
  second?: string;
  overrun?: boolean;
  current?: Order;
  question?: string;
};

export function review(state: State): Review | undefined {
  if (!state.preview) return;
  const { confirmation_id, ...visible } = state.preview;
  return { ...visible, stage: state.second ? 'second' : 'review' };
}

export function updateCart(state: State, cart: Cart) {
  if (state.cart?.version !== cart.version || state.cart.profile_version !== cart.profile_version) {
    delete state.recall;
    delete state.preview;
    delete state.second;
    delete state.overrun;
  }
  if (state.cart && state.cart.profile_version !== cart.profile_version) {
    delete state.choices;
    delete state.filters;
    delete state.limit;
  }
  state.cart = cart;
}

export function visible(info: ThreadInfo, state: State, turns: Turn[]): Thread {
  return {
    id: info.id, title: info.title, revision: info.revision, turns, cart: state.cart!,
    review: review(state), overrun: state.overrun, current: state.current, constraints: state.filters,
  };
}

export function compact(choices: Choice[]) {
  return choices.slice(0, 8).map(({ restaurant: r, dish: d }) => ({
    restaurant: r.name, restaurant_id: r.id, dish_id: d.id, name: d.name, price: d.price,
    diet: d.veg_type, jain: d.jain_friendly, spice: d.spice_level, allergens: d.allergens,
    rating: d.rating, minutes: d.eta_minutes, eligible: d.eligible, reasons: d.reasons,
  }));
}

export function compactCart(cart: Cart) {
  return { items: cart.items.map(({ dish_id, dish_name, quantity, unit_price, line_id, reasons }) =>
    ({ dish_id, dish_name, quantity, unit_price, line_id, reasons })),
    total: cart.total, eta: cart.eta_minutes, limit: cart.limit, budget_conflict: cart.budget_conflict, version: cart.version };
}

import { ZodError } from 'zod';
import type { Profile } from '@twiggy/contracts';
import type { Action, Turn } from '@twiggy/contracts/genie';
import type { ToolClient } from '../mcp/local.ts';
import { interpret, no, normalize, searchFilters, yes, type Intent } from './intent.ts';
import { measure, type Args, type Feedback, type Proposal, type Provider } from './model.ts';
import { operations, Rejection, type Operations, type Send } from './operations.ts';
import { compact, compactCart, type State } from './session.ts';

export function label(action: Action) {
  switch (action.kind) {
    case 'message': return action.text;
    case 'add': return 'Add ' + (action.quantity ?? 1) + ' × ' + action.dish_id;
    case 'set': return 'Set quantity to ' + action.quantity;
    case 'replace': return 'Swap for ' + action.dish_id;
    case 'remove': return 'Remove item';
    case 'menu': return 'View menu ' + action.restaurant_id;
    case 'approve': return 'Yes, confirm';
    case 'decline': return 'No, thanks';
    case 'preview': return 'Review my order';
    case 'edit': return 'Edit my cart';
    case 'refresh': return 'Refresh cart';
    case 'track': return 'Track my order';
    case 'cancel': return 'Cancel my order';
  }
}

async function milder(intent: Intent, op: Operations, state: State) {
  const line = intent.target!;
  const menu = await op.menu({ restaurant_id: line.restaurant_id }, false);
  const original = menu.find(row => row.dish.id === line.dish_id);
  if (!original || !original.dish.spice_level) return;
  const { dish_name, query, spice_level, min_spice, ...rest } = state.filters ?? {};
  const filter = { ...rest, max_spice: Math.min(rest.max_spice ?? 5, original.dish.spice_level - 1) };
  const named = line.dish_name.split(/[^a-z]+/i).find(w => w.length > 2 && intent.text.includes(w.toLowerCase()));
  const f = { ...filter, dish_name: named };
  await op.search(f);
  state.filters = f;
  return { line, original: original.dish, options: state.choices?.filter(c =>
    c.dish.eligible && c.dish.spice_level < original.dish.spice_level) ?? [] };
}

type Params = {
  state: State; profile: Profile; action: Action; history: Turn[]; client: ToolClient;
  provider: Provider; emit: Send; disconnected: () => boolean;
};

export async function runTurn({ state, action, history, client, profile, provider, emit, disconnected }: Params) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const metrics = measure(provider.model);
  const message = label(action);
  const turn: Turn = { message, text: '', traces: [], metrics };
  const send: Send = event => {
    if (event.type === 'tool' || event.type === 'text') metrics.firstVisibleMs ??= elapsed();
    emit(event);
  };
  function say(text: string) {
    if (!text) return;
    metrics.firstTextMs ??= elapsed();
    turn.text += text;
    send({ type: 'text', text });
  }
  const op = operations(client, state, turn, send);
  const pending = !!state.preview;
  const spoken = action.kind === 'message';
  const approved = action.kind === 'approve' || (spoken && yes.test(message));
  const declined = action.kind === 'decline' || (spoken && no.test(message));
  const wrote = new Set<string>();
  let edited = false;

  async function change(args: Args) {
    const edit = { ...args };
    if (state.limit && !['remove','clear'].includes(String(args.action))) edit.limit = state.limit;
    const result = await op.edit(edit);
    edited = true;
    return result;
  }

  async function direct() {
    const editing = action.kind === 'edit' || (spoken && /^(?:edit|change) (?:my |the )?(?:cart|order)[.!]?$/i.test(message));
    if (declined || editing) {
      if (state.preview) return op.approve(true);
      if (state.overrun) {
        delete state.overrun;
        return 'I’ll keep your cart as it is. You can adjust the quantities.';
      }
      if (editing) return 'What would you like to change?';
      if (!state.current || !/cancel/i.test(message)) return 'Nothing has been placed.';
    }
    if (approved) {
      if (state.preview) {
        const answer = await op.approve(false);
        if (turn.order) await op.cart();
        return answer;
      }
      if (state.overrun) {
        await op.preview(true);
        return 'Please review this total and destination before confirming.';
      }
      if (state.cart?.items.length && /place|confirm|order/i.test(message)) {
        await op.preview();
        return 'Please check this preview. Should I place the order?';
      }
      return 'There’s no pending order to approve. What would you like to order?';
    }
    switch (action.kind) {
      case 'message': return;
      case 'refresh': await op.cart(); return 'Your cart is up to date.';
      case 'menu':
        await op.menu({ restaurant_id: action.restaurant_id });
        return 'Here’s the full menu, with availability for your profile.';
      case 'preview':
        await op.preview();
        return 'Check the items and destination. Should I place this order?';
      case 'track': case 'cancel': {
        if (!state.current) return 'Which order would you like to check?';
        const result = await op.order(action.kind === 'cancel',state.current.order_id);
        return 'Your order is ' + result.status.replaceAll('_',' ').toLowerCase() + '.';
      }
      case 'add': case 'replace': case 'set': case 'remove': {
        const { kind, ...args } = action;
        await change({ ...args, action: kind });
        if (pending && state.cart!.items.length) await op.preview();
        return 'Cart updated. Your total is ₹' + state.cart!.total + '.';
      }
    }
  }

  async function converse() {
    const cart = state.cart!;
    const choices = state.choices ?? [];
    const intent = interpret(message, cart, choices);
    if (intent.limit) state.limit = intent.per ? undefined : intent.limit;
    const ambiguous = (intent.count || intent.plus || intent.swap || intent.remove) && !intent.target;
    const clarify = !!ambiguous || intent.vague;
    const intendedEdit = intent.target && (intent.count || intent.plus || intent.remove || intent.swap);
    const swap = intent.milder && intent.swap && intent.target ? await milder(intent,op,state) : undefined;
    if (intent.milder && intent.swap && intent.target && !swap?.options.length) {
      return 'I couldn’t find a milder match with those preferences. Which preference could change?';
    }
    let question = '';
    let attemptedPlacement = false;
    const next = provider.start({
      message, history: history.slice(-5).map(({ message, text }) => ({ message, text: text.slice(0,500) })),
      state: {
        city: profile.city, diet: profile.diet, allergens: profile.allergens, default_budget: profile.budget,
        active_filters: state.filters, cart: compactCart(cart), options: compact(swap?.options ?? choices),
        decision: clarify ? (intent.vague ? 'Ask one short question about preferred cuisine or taste. Do not suggest dishes.' :
          'Ask one short question to identify the item. Do not select a dish.') :
          swap ? 'Milder options already checked. Replace the targeted line with a listed milder option, keeping its quantity.' : undefined,
        order: state.current && { order_id: state.current.order_id, status: state.current.status },
        review_pending: pending, question: state.question,
      },
      tools: clarify ? [] : client.tools, metrics, write: chunk => {
        if (clarify) question += chunk;
        else if (!attemptedPlacement) say(chunk);
      },
    });
    let feedback: Feedback[] = [];
    let failedEdit = false;
    let previewed = false;
    const searches = new Set<string>();
    async function invoke({ name, args: raw }: Proposal): Promise<Args> {
      if (disconnected()) throw new Error('Disconnected');
      const args = normalize(raw);
      switch (name) {
        case 'search_restaurants': {
          if (swap) return { options: compact(swap.options) };
          const f = searchFilters(args, state.filters ?? {}, intent, choices);
          const key = JSON.stringify(f);
          if (searches.has(key)) return { error: 'Already searched with those filters. Use the earlier results.' };
          searches.add(key);
          state.filters = f;
          return op.search(f);
        }
        case 'get_menu': {
          const rows = await op.menu(args);
          return { options: compact(rows), count: rows.length };
        }
        case 'view_cart': return op.cart();
        case 'preview_order':
          if (intendedEdit && !edited) return { error: 'Apply the requested change before previewing.' };
          if (failedEdit) return { error: 'Resolve the failed cart change first.' };
          if (previewed) return { waiting_for_user: true };
          previewed = true;
          return op.preview();
        case 'place_order':
          attemptedPlacement = true;
          return { error: 'Approval must come from a separate human response. Ask for a preview.' };
        case 'cancel_order': case 'track_order': {
          if (name === 'cancel_order' && (!/\b(cancel|stop|call off)\b/i.test(message) ||
            /\b(don['’]t|do not|never|can i|how|if|can we)\b/i.test(message))) {
            return { error: 'No cancellation requested.' };
          }
          const id = args.order_id ?? state.current?.order_id;
          if (typeof id !== 'string') return { error: 'Ask which order to use.' };
          return op.order(name === 'cancel_order',id);
        }
        case 'add_to_cart': {
          if (previewed) return { error: 'Wait for the user to review the cart.' };
          let edit = args;
          if (swap) {
            const selected = swap.options.find(c => c.dish.id === args.dish_id) ?? swap.options[0]!;
            edit = { action:'replace', dish_id:selected.dish.id, line_id:swap.line.line_id, quantity:swap.line.quantity };
          } else if (intent.target && intent.count) edit = { action: 'set', line_id: intent.target.line_id, quantity: intent.count };
          else if (intent.target && intent.plus) edit = { dish_id: intent.target.dish_id, quantity: intent.plus };
          else if (intent.target && intent.remove) edit = { action: 'remove', line_id: intent.target.line_id };
          else if (intent.selected) edit = { dish_id: intent.selected.dish.id, quantity: args.quantity ?? 1 };
          if (edit.action === 'budget' || 'limit' in edit) {
            if (!intent.limit) delete edit.limit;
            else edit.limit = intent.limit;
          }
          const id = edit.dish_id;
          if (!swap && typeof id === 'string' && !(turn.choices ?? choices).some(c => c.dish.id === id)
              && !cart.items.some(i => i.dish_id === id) && !message.toUpperCase().includes(id)) {
            return { error: 'Select a real dish ID from search or menu results first.' };
          }
          const key = String(edit.line_id ?? id ?? edit.action);
          if (wrote.has(key)) return { error: 'Change already attempted. Check the cart before retrying.' };
          wrote.add(key);
          const result = await change(edit);
          failedEdit = false;
          return result;
        }
        default: return { error: 'Unknown tool.' };
      }
    }

    for (let i = 0; i < 6; i++) {
      if (disconnected()) break;
      let calls: Proposal[];
      try { calls = await next(feedback); }
      catch (error) {
        if (!metrics.providerErrors.length) metrics.providerErrors.push('Provider unavailable');
        throw error;
      }
      if (clarify) {
        const first = question.trim().split('?');
        if ((intent.vague || /\b(dish|item|quantity|which one)\b/i.test(question)) &&
          !calls.length && first.length === 2 && !first[1]!.trim() && !/added|placed|updated|removed/i.test(question)) {
          return question.trim();
        }
        return intent.vague ? 'What kind of food are you in the mood for?' : 'Which dish do you mean?';
      }
      if (!calls.length) break;
      feedback = [];
      for (const call of calls) {
        try {
          feedback.push({ call, result: await invoke(call) });
        } catch (err) {
          if (call.name === 'add_to_cart') failedEdit = true;
          if (err instanceof Rejection && ['DEFAULT_BUDGET_CONFLICT','STALE_CART'].includes(err.code)) throw err;
          if (!(err instanceof Rejection || err instanceof ZodError)) throw err;
          feedback.push({ call, result: err instanceof Rejection ? { error: err.message, code: err.code }
            : { error: 'Invalid fields. Check the tool schema.' } });
        }
      }
    }
    if (!failedEdit && !edited && !previewed && !disconnected()) {
      if (swap) await change({ action:'replace', line_id:swap.line.line_id, dish_id:swap.options[0]!.dish.id, quantity:swap.line.quantity });
      else if (intent.count && intent.target) await change({ action: 'set', line_id: intent.target.line_id, quantity: intent.count });
      else if (intent.plus && intent.target) await change({ dish_id: intent.target.dish_id, quantity: intent.plus });
      else if (intent.remove && intent.target) await change({ action: 'remove', line_id: intent.target.line_id });
      else if (intent.selected && /\badd\b/.test(intent.text)) await change({ dish_id: intent.selected.dish.id });
    }
    if (edited && (pending || intent.wantsOrder) && !state.preview && state.cart!.items.length && !disconnected()) {
      await op.preview();
    }
    if (attemptedPlacement) return state.preview ? 'Please check the preview. Should I place the order?' :
      'No order was placed. Please review your cart before confirming.';
    if (!turn.text) return state.preview ? 'Please check the preview. Should I place the order?' : 'What would you like to do next?';
  }

  send({ type: 'started' });
  try {
    if (!state.cart || state.cart.profile_version !== profile.version) await op.cart();
    const response = await direct();
    if (response) say(response);
    else if (spoken) say(await converse() ?? '');
    state.question = turn.text.trim().endsWith('?') ? turn.text : undefined;
  } catch (err) {
    const code = err instanceof Rejection ? err.code : metrics.providerErrors.length ? 'PROVIDER' : 'INTERRUPTED';
    if (code === 'DEFAULT_BUDGET_CONFLICT') {
      say('Your cart total of ₹' + state.cart!.total + ' exceeds the saved budget of ₹' +
        state.cart!.default_budget + '. Would you like to review this order anyway?');
      return turn;
    }
    turn.error = code;
    if (state.preview || state.overrun) {
      delete state.preview;
      delete state.second;
      delete state.overrun;
    }
    if (['STALE_CART','STALE_PREVIEW','USED_CONFIRMATION','INTERRUPTED'].includes(code)) {
      try { await op.cart(); } catch { /* The next refresh will reconcile with MCP. */ }
    }
    const reason = err instanceof Rejection ? err.message : code === 'PROVIDER'
      ? 'Genie couldn’t reach the model. Try again or use Order food to browse manually.'
      : 'I couldn’t verify the last step. Refresh your cart and check Orders before retrying.';
    send({ type: 'error', text: reason });
    say((turn.text ? '\n' : '') + reason);
  } finally {
    metrics.elapsedMs = elapsed();
  }
  return turn;
}

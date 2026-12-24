import { languageOf, local, parseWords } from './language.ts';
import { contextual } from './context.ts';
import { suggest, statusText } from './suggestions.ts';
import type { Forecast } from './weather.ts';
import { aboutMeals, remember } from './memory.ts';
import type { Meal } from '../commerce/preferences.ts';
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
    case 'recall': return 'Order again · option ' + (action.index+1);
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
  forecast?: Forecast;
  meals?: () => Promise<Meal[]>;
  state: State; profile: Profile; action: Action; history: Turn[]; client: ToolClient;
  provider: Provider; emit: Send; disconnected: () => boolean;
};

export async function runTurn({ forecast, meals, state, action, history, client, profile, provider, emit, disconnected }: Params) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const metrics = measure(provider.model);
  const original=label(action);
  const language=state.language=action.kind==='message'?languageOf(original,state.language):state.language??'en';
  const words=parseWords(original);
  const native=language!=='en';
  const message=!native && /\b(?:hundred|thousand)\b/i.test(original)?words.text:original;
  const turn: Turn = { message:original,language,text: '', traces: [], metrics };
  const localized=(en:string,mix:string,hi:string)=>local(language,en,mix,hi);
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
  const approved = action.kind === 'approve' || (spoken && (yes.test(message) || native && words.approve));
  const declined = action.kind === 'decline' || (spoken && (no.test(message) || native && words.decline && (!words.cancel || pending)));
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
        const orderId = action.order_id ?? state.current?.order_id;
        if (!orderId) return 'Which order would you like to check?';
        const result = await op.order(action.kind === 'cancel',orderId);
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
    // Refresh a read-only cart question before inference. Another tab can edit
    // the cart between turns, and a model can answer from the supplied snapshot.
    const cartQuestion = /\b(?:cart|total)\b/i.test(message) &&
      /^(?:please )?(?:what|how much|show|check|view|review my cart|tell me)\b/i.test(message) &&
      !/\b(?:add|edit|remove|change|swap|order|preview|checkout)\b/i.test(message);
    if (cartQuestion) await op.cart();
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
    let prefix = '';
    let attemptedPlacement = false;
    const next = provider.start({
      message, history: history.slice(-5).map(({ message, text }) => ({ message, text: text.slice(0,500) })),
      state: {
        city: profile.city, diet: profile.diet, allergens: profile.allergens, default_budget: profile.budget,
        requested_add: intent.explicit,
        active_filters: state.filters, cart: compactCart(cart), options: compact(swap?.options ?? choices),
        decision: clarify ? (intent.vague ? 'Ask one short question about preferred cuisine or taste. Do not suggest dishes.' :
          'Ask one short question to identify the item. Do not select a dish.') :
          intent.explicit ? 'Use add_to_cart with requested_add directly. This is a user-selected ID, not a name. Do not set a separate budget.' :
          swap ? 'Milder options already checked. Replace the targeted line with a listed milder option, keeping its quantity.' : undefined,
        order: state.current && { order_id: state.current.order_id, status: state.current.status },
        review_pending: pending, question: state.question,
      },
      tools: clarify ? [] : client.tools, metrics, write: chunk => {
        if (clarify) question += chunk;
        else if (!attemptedPlacement) {
          prefix += chunk;
          if (turn.text || /\p{L}|\p{N}/u.test(prefix)) {
            say(prefix);
            prefix = '';
          }
        }
      },
    });
    let feedback: Feedback[] = [];
    let failedEdit = false;
    let previewed = false;
    let noMatch = '';
    const searches = new Set<string>();
    async function invoke({ name, args: raw }: Proposal): Promise<Args> {
      if (disconnected()) throw new Error('Disconnected');
      const args = normalize(raw);
      switch (name) {
        case 'search_restaurants': {
          if (swap) return { options: compact(swap.options) };
          if (intent.explicit && [args.dish_name,args.query].some(v=>String(v).toUpperCase()===intent.explicit!.dish_id))
            return { error: 'Dish ID supplied by the user. Use add_to_cart directly.', requested_add:intent.explicit };
          const f = searchFilters(args, state.filters ?? {}, intent, choices);
          const key = JSON.stringify(f);
          if (searches.has(key)) return { error: 'Already searched with those filters. Use the earlier results.' };
          searches.add(key);
          state.filters = f;
          const result = await op.search(f);
          // Do not broaden an explicit, unsuccessful request behind the user's back.
          const exact = [f.restaurant_name,f.dish_name,f.query,f.cuisine].some(s =>
            s && intent.text.includes(s.toLowerCase().replace(/s$/,'')));
          if (!result.count && exact && !edited && !intendedEdit && !turn.text) {
            const avoid = [...new Set([...profile.allergens,...f.exclude_allergens ?? []])];
            const exclusions = avoid.length ? ' excluding ' + avoid.map(a => a.replace('_',' ')).join(', ') : '';
            noMatch = 'No matches found in ' + (f.city ?? profile.city) + ' with these filters' + exclusions +
              '. Would you like to try a different search?';
          }
          return result;
        }
        case 'get_menu': {
          const rows = await op.menu(args);
          return { options: compact(rows), count: rows.length };
        }
        case 'view_cart': return cartQuestion && !edited ? compactCart(cart) : op.cart();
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
          if (args.action === 'meal' || args.items) return { error: 'Use a single selected dish.' };
          if (previewed) return { error: 'Wait for the user to review the cart.' };
          let edit = args;
          if (swap) {
            const selected = swap.options.find(c => c.dish.id === args.dish_id) ?? swap.options[0]!;
            edit = { action:'replace', dish_id:selected.dish.id, line_id:swap.line.line_id, quantity:swap.line.quantity };
          } else if (intent.target && intent.count) edit = { action: 'set', line_id: intent.target.line_id, quantity: intent.count };
          else if (intent.target && intent.plus) edit = { dish_id: intent.target.dish_id, quantity: intent.plus };
          else if (intent.target && intent.remove) edit = { action: 'remove', line_id: intent.target.line_id };
          else if (intent.selected) edit = { dish_id: intent.selected.dish.id, quantity: args.quantity ?? 1 };
          if (intent.explicit) {
            if (edit.action === 'budget') edit = intent.explicit;
            else if ((edit.action ?? 'add') !== 'add' || edit.dish_id !== intent.explicit.dish_id)
              return { error: 'Only add the selected item.', requested_add:intent.explicit };
            else if (edit.quantity === undefined || Number(edit.quantity) > 0) edit.quantity = intent.explicit.quantity;
          }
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
          if (noMatch) return noMatch;
        } catch (err) {
          if (call.name === 'add_to_cart') failedEdit = true;
          if (err instanceof Rejection && intent.explicit && err.code==='LIMIT_EXCEEDED') {
            return err.message + ' Would you like to change the quantity or choose another dish?';
          }
          if (err instanceof Rejection && ['DEFAULT_BUDGET_CONFLICT','STALE_CART'].includes(err.code)) throw err;
          if (!(err instanceof Rejection || err instanceof ZodError)) throw err;
          feedback.push({ call, result: err instanceof Rejection ? { error: err.message, code: err.code }
            : { error: 'Invalid fields. Check the tool schema.' } });
        }
      }
      // A status lookup is authoritative. Avoid a second inference that can
      // describe an order as in transit while its only event is PLACED.
      if (turn.order && calls.length === 1 && calls[0]?.name === 'track_order') {
        const status = turn.order.status.replaceAll('_',' ').toLowerCase();
        return 'Your current order status is ' + status + '.';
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
    if (!turn.text && !state.preview && !edited && turn.choices?.some(c => c.dish.eligible)) {
      return 'I found options that match your preferences. Which would you like?';
    }
    if (!turn.text && turn.choices?.length === 0) return 'No matches found. Would you like to change the search?';
    if (!turn.text) return state.preview ? 'Please check the preview. Should I place the order?' : 'What would you like to do next?';
  }

  send({ type: 'started' });
  try {
    if (!state.cart || state.cart.profile_version !== profile.version) await op.cart();
    const reply=(text:string)=>{
      if(!native)return text;
      const total=state.cart?.total??0;
      if(turn.order)return statusText(turn.order.status,language)+' · ₹'+turn.order.total+' · '+turn.order.eta_minutes+' min.';
      if(declined)return localized(text,'Checkout rok diya.','चेकआउट रोक दिया।');
      if(state.second)return localized(text,'₹'+total+' ke liye dobara confirm karein?','₹'+total+' के लिए फिर से पुष्टि करें?');
      if(state.preview)return localized(text,'Total ₹'+total+'. Order kar doon?','कुल ₹'+total+'। ऑर्डर कर दूँ?');
      if(approved)return localized(text,'Abhi koi preview nahi hai. Kya mangwana hai?','अभी कोई ऑर्डर तैयार नहीं है। क्या मँगवाना है?');
      if(turn.suggestions?.length)return localized(text,'Pichle order ke options dekhiye.','पिछले ऑर्डर के विकल्प देखें।');
      if(turn.choices?.length)return localized(text,'Ye options dekhiye.','ये विकल्प देखें।');
      return localized(text,'Cart ka total ₹'+total+' hai.','कार्ट का कुल ₹'+total+' है।');
    };
    const recall=native && (words.last||words.usual);
    if(spoken && native && words.hold && !declined) {
      delete state.preview; delete state.second; delete state.overrun; delete state.recall;
      say(localized('No changes made.','Theek hai, koi badlav nahi kiya.','ठीक है, कोई बदलाव नहीं किया।'));
    } else if (action.kind === 'recall' || (spoken && !declined && !contextual(words.text) &&
        (recall || aboutMeals(message,pending || state.overrun ? undefined : state.recall)))) {
      const text=recall?(words.show?'show my ':'repeat my ')+(words.last?'last order ':'usual ')+words.canonical:message;
      const answer=await remember({ action,state,turn,op,provider,history:await meals?.() ?? [],disconnected,message:text });
      say(native && !turn.suggestions?.length && !turn.choices?.length && !state.preview?
        localized(answer,'Abhi koi matching delivery nahi mili.','अभी कोई सही पिछली डिलीवरी नहीं मिली।'):reply(answer));
    } else {
      delete state.recall;
      const response = await direct();
      if (response) say(reply(response));
      else if (spoken && (native||contextual(message))) {
        say(await suggest(message,state,turn,profile,provider,op,meals??(async()=>[]),forecast,disconnected));
      } else if (spoken) say(await converse() ?? '');
    }
    state.question = turn.text.trim().endsWith('?') ? turn.text : undefined;
  } catch (err) {
    const code = err instanceof Rejection ? err.code : metrics.providerErrors.length ? 'PROVIDER' : 'INTERRUPTED';
    if (code === 'DEFAULT_BUDGET_CONFLICT') {
      say(localized('Your cart total of ₹' + state.cart!.total + ' exceeds the saved budget of ₹' +
        state.cart!.default_budget + '. Would you like to review this order anyway?',
        'Saved budget se zyada hai. Phir bhi review karein?','बजट से अधिक है। फिर भी समीक्षा करें?'));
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
    const warning=localized(reason,'Yeh step poora nahi hua. Cart aur preferences check karein.','यह चरण पूरा नहीं हुआ। कार्ट और प्राथमिकताएँ जाँचें।');
    send({ type: 'error', text: warning });
    say((turn.text ? '\n' : '') + warning);
  } finally {
    metrics.elapsedMs = elapsed();
  }
  return turn;
}

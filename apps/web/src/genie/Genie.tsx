import {useVoice} from './Voice.tsx';
import {readReply} from './speech.ts';
import {ContextStrip, Picks} from './Picks.tsx';
import type {Turn} from '@twiggy/contracts/genie';
import { Tracking, currentOrder } from '../tracking.ts';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { CurrentUser } from '@twiggy/contracts';
import type { Action, Choice, Order, Suggestion, Thread, ThreadInfo, Trace } from '@twiggy/contracts/genie';
import { Activity, CartPanel, Confirmation, Dishes, Receipt, Suggestions, statusTitle, money } from './Cards.tsx';
import { Icon } from './Icons.tsx';
import * as chat from './client.ts';
import './genie.css';

type Draft = Pick<Turn,"context"|"language"> & { message: string; text: string; traces: Trace[]; choices?: Choice[]; order?: Order; suggestions?: Suggestion[]; working?: string };
const prompts = [
  ['spice','Something spicy','Find me something spicy under ₹300.'],
  ['clock','Ready in 30 min','What can arrive in 30 minutes?'],
  ['leaf','Light & vegetarian','Show me a light vegetarian lunch.'],
  ['ice','A sweet treat','Show me desserts under ₹150.'],
] as const;

export function Genie({ account }: { account: CurrentUser }) {
  const profile = account.profile!;
  const live = useContext(Tracking);
  const synced = useRef(0);
  const [thread, set] = useState<Thread>();
  const [draft, write] = useState<Draft>();
  const [input, type] = useState('');
  const voice=useVoice(account.id,input,type);
  const [error, warn] = useState('');
  const [swap, replace] = useState<string>();
  const [show, cartOpen] = useState(false);
  const [busy, wait] = useState(false);
  const [past, list] = useState<ThreadInfo[]>([]);
  const history = useRef<HTMLDialogElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const initial = useRef<Promise<Thread> | null>(null);
  const scroll = () => requestAnimationFrame(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  });

  async function open(id?: string) {
    if (lock.current) return;
    voice.reset();
    wait(true);
    warn('');
    history.current?.close();
    replace(undefined);
    cartOpen(false);
    try {
      const next = await chat.load(id ?? (await chat.create()).id);
      set(next);
      type('');
      scroll();
    } catch { warn('Could not load this chat. Please refresh.'); }
    finally { wait(false); }
  }

  useEffect(() => {
    initial.current ??= chat.threads().then(async rows => chat.load((rows[0] ?? await chat.create()).id));
    initial.current.then(next => { set(next); scroll(); }).catch(() => warn('Could not load Genie. Refresh or try Order food.'));
    return () => abort.current?.abort();
  }, []);

  async function act(action: Action) {
    if (!thread || lock.current || busy || voice.active) return;
    voice.reset();
    lock.current = true;
    const controller = new AbortController();
    abort.current = controller;
    warn('');
    if (action.kind !== 'menu') replace(undefined);
    if (thread.review || !['remove','set'].includes(action.kind)) cartOpen(false);
    type('');
    const here = { ...thread };
    const pending: Draft = { message: action.kind === 'message' ? action.text : 'Updating…', text: '', traces: [] };
    write(pending);
    scroll();
    let firstChoices = false;
    try {
      await chat.send(here,action,controller.signal,event => {
        switch (event.type) {
          case 'tool': pending.working = event.name.replaceAll('_',' '); break;
          case 'result': pending.traces = [...pending.traces,event.trace]; delete pending.working; break;
          case 'choices': pending.choices = event.choices; break;
          case 'order': pending.order = event.order; break;
          case 'review': here.review = event.review; here.overrun = event.overrun; break;
          case 'cart': here.cart = event.cart; break;
          case 'text': pending.text += event.text; break;
          case 'error': cartOpen(false); warn(event.text); break;
          case 'done':
            set(event.thread);
            if(voice.auto && !controller.signal.aborted) {
              const last=event.thread.turns.at(-1)!;
              voice.speak(event.thread.turns.length-1,readReply(last),last.language);
            }
            if (event.thread.review || pending.order || !pending.choices?.length) scroll();
            return;
        }
        set({ ...here });
        write({ ...pending });
        if (event.type === 'choices' && !firstChoices) {
          firstChoices = true;
          requestAnimationFrame(() => log.current?.querySelector('.exchange:last-child')?.scrollIntoView({ block:'start' }));
        } else if (!firstChoices) scroll();
      });
    } catch (err) {
      if (!controller.signal.aborted) warn(err instanceof Error ? err.message : 'Connection lost. Refresh to check your cart.');
      try { set(await chat.load(thread.id)); } catch { /* Keep the last confirmed state visible. */ }
    } finally {
      lock.current = false;
      write(undefined);
      abort.current = null;
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (input.trim()) void act({kind:'message',text:input.trim()});
  }
  async function browse() {
    try { list(await chat.threads()); history.current?.showModal(); }
    catch { warn('Could not load conversation history.'); }
  }
  const cart = thread?.cart;
  const count = cart?.items.reduce((sum,line) => sum + line.quantity,0);
  const ready = !draft && !busy && !!thread && !voice.active;
  // A reconnect can coincide with a streaming turn. Defer reads until idle,
  // and discard stale responses if the customer has moved on.
  useEffect(() => {
    if (!ready || !thread || synced.current >= live.refresh) return;
    if (!synced.current && live.refresh === 1) { synced.current = 1; return; }
    let cancelled = false;
    const refresh = () => chat.load(thread.id).then(fresh => {
      if (!cancelled && !lock.current && fresh.revision >= thread.revision) {
        synced.current = live.refresh;
        if (fresh.cart.version !== thread.cart.version || fresh.revision !== thread.revision ||
            fresh.cart.profile_version !== thread.cart.profile_version) set(fresh);
      }
    }).catch(() => { if (!cancelled) warn('Could not sync the cart. Please refresh.'); });
    void refresh();
    return () => { cancelled = true; };
  }, [ready,thread,live.refresh]);
  useEffect(() => {
    if (!show) return;
    const close = (event:KeyboardEvent) => { if (event.key === 'Escape') cartOpen(false); };
    window.addEventListener('keydown',close);
    return () => window.removeEventListener('keydown',close);
  }, [show]);
  // The preview is mounted only after the streamed draft is cleared.
  useLayoutEffect(() => {
    const el = log.current;
    if (ready && el && (thread?.review || thread?.overrun || !thread?.turns.at(-1)?.choices?.length)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [ready, thread]);
  const turns: Draft[] = [...thread?.turns ?? [], ...draft ? [draft] : []];
  const lastReceipt = new Map<string,number>();
  turns.forEach((t,i) => { if (t.order) lastReceipt.set(t.order.order_id,i); });
  const ongoing = Object.entries(live.orders).filter(([,events]) =>
    !['DELIVERED','CANCELLED'].includes(events.at(-1)!.status));
  const swapping = cart?.items.find(i=>i.line_id === swap);
  return <section className="genie">
    <div className="chat-pane">
      <div className="chat-toolbar">
        <a href="#edit" aria-label="Delivery location"><Icon name="pin" />{profile.city}</a>
        <button disabled={!ready} onClick={browse}><Icon name="history" /> History</button>
        <button disabled={!ready} onClick={() => open()}><Icon name="plus" /> New chat</button>
      </div>
      {live.connection === 'retrying' && <div role="status" className="syncing">Reconnecting to order updates…</div>}
      {ongoing.length > 0 && <div className="live-orders" aria-label="Active deliveries" aria-live="polite">
        {ongoing.map(([id,events]) => <button key={id} disabled={!ready} onClick={() => {
          const receipt = document.getElementById('receipt-'+id);
          if (receipt) receipt.scrollIntoView({block:'center'});
          else void act({kind:'track',order_id:id});
        }}>#{id.slice(0,6)} · {statusTitle[events.at(-1)!.status]} <Icon name="arrow" /></button>)}
      </div>}
      <div className="chat-log" ref={log} aria-label="Conversation">
        {!thread ? <p className="g-loading">{error || 'Getting your cart…'}</p> :
          !turns.length && <div className="welcome">
            <div className="chat-banner">
              <div className="label"><Icon name="spark" /> Hey, {account.user?.name.split(' ')[0] || 'there'}</div>
              <h1>What are you<br/><em>craving?</em></h1>
              <img src="/thali.svg" alt="" />
            </div>
            <p>Tell me what sounds good. I’ll check your preferences, budget and delivery time.</p>
            <Picks ready={ready} act={act}/>
            <div className="starters">{prompts.map(([icon,title,text]) =>
              <button key={title} disabled={!ready} onClick={() => act({kind:'message',text})}>
                <Icon name={icon} /><span>{title}</span><Icon name="arrow" /></button>)}</div>
            <div className="recall-links">
              <button disabled={!ready} onClick={() => act({kind:'message',text:'What do I usually eat?'})}>
                <Icon name="history" /> Your usual</button>
              <button disabled={!ready} onClick={() => act({kind:'message',text:'What did I order last time?'})}>Last delivery</button>
            </div>
          </div>}
        {turns.map((t,i) => <div className="exchange" key={i}>
          <div className="sent">{t.message}</div>
          <div className="from"><img src="/genie.svg" alt=""/> Genie
            {t!==draft&&voice.replay(i,readReply(t as Turn),t.language)}</div>
          <Activity traces={t.traces} />
          <div className="reply" aria-live={t === draft ? 'polite' : 'off'}>{i === turns.length - 1 && t.text === error ? '' : t.text}
            {t === draft && <span className="thinking">{t.working ? ' ' + t.working : !t.text ? ' Thinking' : ''}<i /></span>}
          </div>
          {t.suggestions && <fieldset disabled={!ready}><Suggestions cards={t.suggestions} act={act}
            active={i === turns.length-1} /></fieldset>}
          {t.context && <ContextStrip info={t.context}/>}
          {t.choices && <fieldset disabled={!ready}><Dishes rows={t.choices} reasons={t.context?.reasons} act={act} swap={swap} /></fieldset>}
          {t.order && lastReceipt.get(t.order.order_id) === i &&
            <fieldset id={'receipt-'+t.order.order_id} disabled={!ready}>
              <Receipt order={currentOrder(t.order,live.orders)} active act={act} /></fieldset>}
        </div>)}
        {ready && thread?.review && <Confirmation review={thread.review} language={thread.turns.at(-1)?.language} act={act} />}
        {ready && thread?.overrun && <div className="g-buttons"><button className="g-action"
          onClick={() => act({kind:'approve'})}>Review anyway</button>
          <button onClick={() => act({kind:'decline'})}>Stay within budget</button></div>}
      </div>
      <div className="chat-foot">
        {error && <div className="chat-error" role="alert">{error} <button onClick={() => thread ? open(thread.id) : location.reload()}>Refresh</button></div>}
        {swapping && <div className="swap-tip">Select a dish to replace {swapping.dish_name}.
          <button aria-label="Stop swapping" onClick={() => replace(undefined)}><Icon name="close" /></button></div>}
        {!!cart && <button className="mobile-cart" onClick={() => cartOpen(true)}>
          <Icon name="bag" /> View cart ({count}) <b>{money(cart.total)}</b></button>}
        {voice.controls}
        <form className="composer" onSubmit={submit}>
          <textarea ref={composer} aria-label="Message Genie" rows={1} maxLength={4000} readOnly={voice.active}
            placeholder="Ask Genie about food…" value={input} onChange={e => type(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault(); if (ready) e.currentTarget.form?.requestSubmit();
            } }} />
          {!draft&&voice.mic}
          {draft ? <button type="button" aria-label="Stop response" onClick={() => abort.current?.abort()}><Icon name="close" /></button> :
            <button type="submit" aria-label="Send message" disabled={!ready || !input.trim()}><Icon name="send" /></button>}
        </form>
        <div className="voice-row">{voice.toggle}<a href="#groups"><Icon name="people"/> Group order</a>
          {voice.playing!==undefined&&<button onClick={voice.silence}>Stop audio</button>}</div>
      </div>
    </div>
    {show && <button className="cart-shade" aria-label="Dismiss cart" onClick={() => cartOpen(false)} />}
    <aside aria-label="Live cart" className={'cart-pane' + (show ? ' open' : '')}>
      {cart && <fieldset disabled={!ready}><CartPanel cart={cart} act={act} close={() => cartOpen(false)}
        swap={id => {
          cartOpen(false); replace(id);
          const line = cart.items.find(i => i.line_id === id)!;
          void act({kind:'menu', restaurant_id:line.restaurant_id});
        }} refresh={() => open(thread!.id)} /></fieldset>}
    </aside>
    <dialog className="chat-history" ref={history}>
      <button className="close" aria-label="Close history" onClick={() => history.current?.close()}>×</button>
      <h2>Conversations</h2>
      {past.map(t => <button key={t.id} className="past" onClick={() => open(t.id)}>
        <span>{t.title}</span><Icon name="arrow" /></button>)}
    </dialog>
  </section>;
}

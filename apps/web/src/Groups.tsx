import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import type {CurrentUser} from '@twiggy/contracts';
import {groupSummary,groupDetails,type Group,type Update} from '@twiggy/contracts/groups';
import {money,Timeline,statusTitle} from './genie/Cards.tsx';
import {useVoice} from './genie/Voice.tsx';
import {Icon} from './genie/Icons.tsx';
import type {Weather} from '@twiggy/contracts/genie';
import './groups.css';

async function api(path:string,body?:unknown){
  const r=await fetch('/api/groups'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(data.message||'Group unavailable. Check your connection or sign in again.');
  return data;
}
const message=(e:unknown)=>e instanceof Error?e.message:'Please try again.';
const groupPath=(id:string)=>'#groups/'+id;
type Props={account:CurrentUser; invitation:string; clear:()=>void; id?:string};
export function Groups({account,invitation,clear,id}:Props){
  const [error,warn]=useState('');
  const [busy,wait]=useState(false);
  const [created,setCreated]=useState<{id:string;url:string}>();
  const [nickname,rename]=useState(account.user?.name.slice(0,48)??'');
  const p=account.profile!;
  const list=useQuery({queryKey:['groups',account.id],enabled:!id,queryFn:async()=>groupSummary.array().parse(await api(''))});
  async function begin(form:FormData){
    if(busy)return;
    wait(true);warn('');
    try{
      const g=groupDetails.parse(invitation?await api('/join',{nickname,invite:invitation}):
        await api('',{nickname,name:form.get('name'),limit:form.get('limit')?Number(form.get('limit')):undefined}));
      setCreated(g.invite?{id:g.id,url:location.origin+'/#join='+g.invite}:undefined);
      clear();location.hash=groupPath(g.id);
    }catch(e){warn(message(e));}finally{wait(false);}
  }
  useEffect(()=>{if(!id)setCreated(undefined);},[id]);
  if(id)return <Room key={id} id={id} account={account} initialLink={created?.id===id?created.url:''}/>;
  return <section className="groups">
    <div className="group-hero"><div><div className="label"><Icon name="people"/> Group orders</div>
      <h1>{invitation?'Join the table':'Better together'}</h1>
      <p>Everyone picks their own food. One organizer reviews and places the order.</p></div>
      <img src="/thali.svg" alt=""/></div>
    <div className="group-layout"><form className="group-card" onSubmit={e=>{e.preventDefault();void begin(new FormData(e.currentTarget));}}>
      <h2>{invitation?'You’ve been invited':'Start a group order'}</h2>
      <label>Your name at the table<input required maxLength={48} value={nickname} onChange={e=>rename(e.target.value)}/></label>
      {!invitation&&<>
        <label>Group name<input required name="name" maxLength={48} defaultValue="Friends & food"/></label>
        <label>Group limit in ₹ · optional<input name="limit" type="number" min="1" max="2147483647" placeholder="No fixed limit"/></label>
        <p>Deliver to <b>{p.address||'City estimate'}, {p.city}</b> · <a href="#edit">Change</a></p>
      </>}
      <small>Members see your nickname, items and subtotal. The organizer’s current profile sets the destination.</small>
      {error&&<p role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{invitation?'Join group':'Create group'}</button>
      {invitation&&<button type="button" onClick={clear}>Dismiss invitation</button>}
    </form>
    <section className="group-card"><h2>Your groups</h2>
      {list.isError?<p role="alert">Unable to load groups.</p>:list.isPending?'Loading…':!list.data.length?<p>No groups yet. Create one, then share a link with friends.</p>:
        list.data.map(g=><a className="group-link" key={g.id} href={groupPath(g.id)}>
          <strong>{g.name}</strong><span>{g.owner?'Organizer':'Member'} · {g.phase} ↗</span></a>)}
    </section></div>
  </section>;
}

type Item={id:string;name:string;venue:string;price:number;eta:number;allergens:string[];diet:string};
function Room({id,account,initialLink}:{id:string;account:CurrentUser;initialLink:string}){
  const cache=useQueryClient();
  const path='/'+id;
  const key=['group',account.id,id];
  const current=useQuery({queryKey:key,queryFn:async()=>groupDetails.parse(await api(path)),retry:1,gcTime:0});
  const g=current.data;
  const [link,share]=useState(initialLink);
  const [copied,copy]=useState('');
  const [review,preview]=useState<Group['review']>();
  const [error,warn]=useState('');
  const [busy,wait]=useState(false);
  const [live,online]=useState(false);
  const [search,change]=useState('');
  const [input,type]=useState('');
  const [suggestions,suggest]=useState<{items:Item[];weather?:Weather;quantity:number}>();
  const voice=useVoice(account.id,input,type);
  const lock=useRef(false);
  const available=g?.phase==='open';
  const mine=g?.members.find(m=>m.mine);
  const menu=useQuery({queryKey:[...key,'menu'],enabled:available,gcTime:0,
    queryFn:async()=>await api(path+'/menu') as Item[]});
  const items=suggestions?.items??menu.data?.filter(i=>(i.name+' '+i.venue).toLowerCase().includes(search.trim().toLowerCase()));
  const [size,more]=useState(8);
  useEffect(()=>{
    const stream=new EventSource('/api/groups/'+id+'/stream');
    stream.onopen=()=>online(true);
    stream.onerror=()=>online(false);
    stream.onmessage=()=>{ void cache.invalidateQueries({queryKey:['group',account.id,id],exact:true}); };
    return ()=>stream.close();
  },[account.id,id,cache]);
  useEffect(()=>{if(g?.phase!=='closed')preview(undefined);},[g?.phase]);
  useEffect(()=>{if(!available)voice.reset();},[available]);
  useEffect(()=>{
    if(g&&!g.inviteUntil){share('');copy('');}
  },[g?.inviteUntil]);
  async function run(body:Update|'cancel-order'){
    if(lock.current)return;
    lock.current=true;wait(true);warn('');copy('');
    try{
      const data=body==='cancel-order'?await api(path+'/cancel-order',{}):await api(path,body);
      if(data.left){location.hash='groups';return;}
      const next=groupDetails.parse(data);
      const {invite,review:proposal,...publicState}=next;
      if(invite)share(location.origin+'/#join='+invite);
      else if(!next.inviteUntil)share('');
      preview(proposal);
      await cache.cancelQueries({queryKey:key,exact:true});
      cache.setQueryData(key,publicState);
      void cache.invalidateQueries({queryKey:key,exact:true});
      if(next.delivery?.status==='PLACED'&&voice.auto)voice.speak(0,'Group order placed for '+money(next.total)+'. Estimated delivery in '+next.eta+' minutes.');
    }catch(e){warn(message(e));preview(undefined);void current.refetch();}
    finally{lock.current=false;wait(false);}
  }
  async function ask(){
    if(!input.trim()||voice.active||busy)return;
    voice.reset();wait(true);warn('');
    try{
      const result=await api(path+'/suggest',{text:input});
      suggest(result);more(8);change('');
      if(voice.auto)voice.speak(0,result.items.length?'Try '+result.items[0].name+' for '+money(result.items[0].price):'No matching dishes.');
    }catch(e){warn(message(e));}finally{wait(false);}
  }
  if(current.isError)return <div className="groups group-card" role="alert">{message(current.error)} <a href="#groups">Your groups</a></div>;
  if(!g||!mine)return <p role="status">Opening the shared cart…</p>;
  const set=(dish_id:string,quantity:number)=>run({action:'set',dish_id,quantity,version:mine.version});
  const total=money(g.total);
  return <section className="groups">
    {g.phase!=='open'&&<div className="voice-row">{voice.toggle}{voice.playing!==undefined&&<button onClick={voice.silence}>Stop audio</button>}</div>}
    <div className="group-line"><a href="#groups">← Your groups</a>
      <small className="live" role="status">{live?'● Live':'Reconnecting…'}</small></div>
    <div className="group-hero"><div>
      <div className="label"><Icon name="people"/> {g.members.length} at the table · {g.phase}</div>
      <h1>{g.name}</h1><p>{g.owner?'You’re organizing':'Hosted by '+g.members.find(m=>m.host)?.nickname} · {g.city} · {total}</p>
    </div><a className="group-jump" href="#shared" onClick={e=>{e.preventDefault();document.getElementById('shared')?.scrollIntoView();}}>Your share · {money(mine.subtotal)} ↓</a></div>
    {g.owner&&available&&<div className="invites">
      {link?<><button className="primary" onClick={async()=>{
        try{await navigator.clipboard.writeText(link);copy('Invitation copied');}catch{copy('manual');}
      }}>Copy invitation link</button>
      </>:null}
      {g.inviteUntil&&<button disabled={busy} onClick={()=>run({action:'revoke'})}>Revoke</button>}
      <button disabled={busy} onClick={()=>run({action:'rotate'})}>{link?'Replace link':'New invitation link'}</button>
      <small role="status">{copied==='manual'?'Select and copy the link':copied||(g.inviteUntil?'Sign in to join · link expires '+new Date(g.inviteUntil).toLocaleString('en-IN'):'No active link. Create one to invite friends.')}</small>
      {copied==='manual'&&<input readOnly aria-label="Invitation link" onFocus={e=>e.target.select()} value={link}/>}
    </div>}
    {error&&<div className="group-error" role="alert">{error} <button onClick={()=>warn('')}>Dismiss</button></div>}
    <div className="group-layout">
      <section className="group-card">
        {available?<>
          <h2>Pick for yourself</h2>
          <p>Using your own diet and allergies. Delivery estimates use the shared destination.</p>
          <form className="ask-group" onSubmit={e=>{e.preventDefault();void ask();}}>
            <label>Ask Genie for group picks</label>
            {voice.controls}
            <div className="group-line"><input aria-label="Ask Genie for group picks" value={input} readOnly={voice.active}
              onChange={e=>type(e.target.value)} maxLength={500} placeholder="Do plate dosa, ya kuch halka…"/>
              {voice.mic}<button disabled={!input.trim()||voice.active||busy} className="primary">Ask</button></div>
            <div className="voice-row">{voice.toggle}{voice.playing!==undefined&&<button type="button" onClick={voice.silence}>Stop audio</button>}</div>
          </form>
          {suggestions?<div className="group-line"><strong>Genie’s picks {suggestions.weather&&<a href="https://open-meteo.com/" rel="noreferrer" target="_blank">{suggestions.weather.temperature}°C · Open-Meteo</a>}</strong>
            <button onClick={()=>{suggest(undefined);type('');}}>All dishes</button></div>:
          <input type="search" aria-label="Search group menu" value={search} placeholder="Find a dish or restaurant"
            onChange={e=>{change(e.target.value);more(8);}}/>}
          {menu.isError?<p>Could not load the menu. <button onClick={()=>menu.refetch()}>Retry</button></p>:
            !items?'Loading…':!items.length?'No compatible dishes found. Try a different search.':
            items.slice(0,size).map(i=><article className="group-line food-pick" key={i.id}>
              <div><small>{i.venue} · {i.eta} min</small><strong>{i.name}</strong>
                <small>{i.diet} · {i.allergens.join(', ')||'No listed allergens'}</small></div>
              <button disabled={busy} onClick={()=>set(i.id,(mine.items.find(l=>l.dish_id===i.id)?.quantity??0)+(suggestions?.quantity??1))}>
                + {suggestions&&suggestions.quantity>1?suggestions.quantity+' × ':''}{money(i.price)}</button>
            </article>)}
          {!!items&&size<items.length&&<button onClick={()=>more(size+8)}>More dishes</button>}
        </>:g.delivery?<div aria-live="polite">
          <h2>{statusTitle[g.delivery.status]}</h2><p>{total} · {g.eta} min at checkout</p>
          <Timeline order={g.delivery}/>
          {voice.replay(0,statusTitle[g.delivery.status]+' · '+total+' · '+g.eta+' min')}
          {g.owner&&!['CANCELLED','DELIVERED'].includes(g.delivery.status)&&
            <button disabled={busy} onClick={()=>run('cancel-order')}>Cancel order</button>}
        </div>:<>
          <h2>{g.phase==='cancelled'?'Group cancelled':'Contributions closed'}</h2>
          {g.phase==='closed'&&(g.owner?<div className="group-check">
            <p>{g.address||'Estimated destination'} · {g.city}</p>
            {g.over&&<p>This exceeds your saved budget. Review the combined amount before continuing.</p>}
            {review?<div className={'review-card'+(review.second_token?' second':'')}>
              <h3>{review.second_token?'Confirm '+total+' again?':'Review group order'}</h3>
              {review.second_token&&<p>Above ₹2,000. Nothing has been placed yet.</p>}
              <p>{total} · {g.eta} min · valid until {new Date(review.expires_at).toLocaleTimeString()}</p>
              <button className="primary" disabled={busy} onClick={()=>run({action:'approve',confirmation_id:review.confirmation_id,second_token:review.second_token})}>
                {review.second_token?'Confirm group again':'Place group order'}</button>
              <button disabled={busy} onClick={()=>run({action:'approve',confirmation_id:review.confirmation_id,decline:true})}>Decline</button>
            </div>:<button className="primary" disabled={busy} onClick={()=>run({action:'preview',cart_version:g.version,accept_default_overrun:g.over})}>
              {g.over?'Review above budget':'Review group order'}</button>}
            <button disabled={busy} onClick={()=>run({action:'open'})}>Reopen contributions</button>
          </div>:<p>Waiting for the organizer to review and confirm.</p>)}
        </>}
      </section>
      <aside className="group-card" id="shared">
        <h2>Shared cart</h2>
        <p>Each person’s selections follow their own profile. This order may include different diets.</p>
        {g.members.map((m,i)=><article key={i} className={'contribution'+(m.mine?' mine':'')}>
          <div className="group-line"><strong>{m.nickname}{m.mine?' · You':''}{m.host?' · Organizer':''}</strong>
            <b>{money(m.subtotal)}</b></div>
          {!m.items.length&&<small>Still choosing</small>}
          {m.items.map(l=><div key={l.dish_id} className="group-line">
            <div>{l.quantity} × {l.dish_name}<small>{l.restaurant_name} · {money(l.line_total)}{!l.available?' · Please remove':''}</small></div>
            {available&&m.mine&&<div className="group-step">
              <button disabled={busy} aria-label={'Decrease '+l.dish_name} onClick={()=>set(l.dish_id,l.quantity-1)}>−</button>
              <button disabled={busy} aria-label={'Increase '+l.dish_name} onClick={()=>set(l.dish_id,l.quantity+1)}>+</button>
            </div>}
          </div>)}
        </article>)}
        <div className="group-line"><strong>Group total</strong><h2>{total}</h2></div>
        <p>{g.eta?g.eta+' min · ':''}Your items · {money(mine.subtotal)}{g.limit?' · Group limit '+money(g.limit):''}</p>
        {available&&(g.owner?<button disabled={busy||!g.total} className="primary" onClick={()=>run({action:'close',version:g.version})}>Close contributions</button>:
          <button disabled={busy} onClick={()=>run({action:'leave'})}>Leave and remove my items</button>)}
        {g.owner&&(available||g.phase==='closed')&&<button disabled={busy} onClick={()=>run({action:'cancel'})}>Cancel group</button>}
      </aside>
    </div>
  </section>;
}

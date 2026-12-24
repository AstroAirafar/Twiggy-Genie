import { useEffect, useRef, useState } from 'react';
import { Tracking, useTracking } from './tracking.ts';
import { Genie } from './genie/Genie.tsx';
import { Groups } from './Groups.tsx';
import { Food } from './Food.tsx';
import { AuthForm } from './AuthForm.tsx';
import { ProfilePage } from './Profile.tsx';
import { useAccount } from './account.ts';
import cities from './cities.json' with { type: 'json' };
import { Landmark } from './Landmark.tsx';
import { Status } from './Status.tsx';

const names = Object.keys(cities) as (keyof typeof cities)[];

export function App() {
  const [index, select] = useState(0);
  const { state, logout, update } = useAccount();
  const account = state.data;
  const live = useTracking(account?.profile && !state.isError ? account.id : undefined);
  const [route, setRoute] = useState(location.hash);
  const [invitation,setInvitation] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const navigate = () => {
      if (location.hash.startsWith('#join=')) {
        setInvitation(location.hash.slice(6, 135) || 'invalid');
        history.replaceState(null, '', location.pathname + location.search + '#groups');
      }
      setRoute(location.hash);
      window.scrollTo(0, 0);
      if (location.hash !== '#profile') setSaved(false);
    };
    navigate();
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  const chatting = route === '#genie' && !!account?.profile && !state.isError;
  const grouping = /^#groups(?:\/[0-9a-f-]{36})?$/.test(route);
  const accountPage = grouping || ['#genie', '#profile', '#edit', '#food', '#login', '#signup'].includes(route);
  useEffect(() => {
    document.title = 'Twiggy Genie · ' + (chatting ? 'Ask Genie' : grouping ? 'Group orders' : route === '#food' ? 'Food' : accountPage ? 'Account' : 'City guide');
    document.querySelector('main')?.focus({ preventScroll: true });
  }, [route, accountPage, chatting]);
  const guide = useRef<HTMLDialogElement>(null);
  const city = names[index]!;
  const cuisines = Object.entries(cities[city]);
  const venues = cuisines.reduce((sum, [, n]) => sum + n, 0);

  return (
    <div className={chatting ? 'page chatting' : 'page'}>
      <header>
        <a className="brand" href="#"><img src="/genie.svg" alt="" />Twiggy Genie</a>
        {!chatting && <Status />}
        <nav aria-label="Account">
          {state.isPending ? <span>Checking session…</span> : state.isError ? (
            <button onClick={() => void state.refetch()}>Retry sign-in check</button>
          ) : account ? (
            <>
              {account.profile && <>
                {!chatting && <a className="genie-link" href="#genie">Ask Genie</a>}
                <a href="#food">Order food</a>
                {!chatting&&<a href="#groups">Groups</a>}
              </>}
              <a href="#profile" className="pill">My profile</a>
              <button disabled={logout.isPending} onClick={() => {setInvitation(""); logout.mutate();}}>
                {logout.isPending ? 'Logging out…' : 'Log out'}
              </button>
            </>
          ) : (
            <><a href="#login">Log in</a><a href="#signup" className="pill">Sign up</a></>
          )}
        </nav>
      </header>
      {logout.error && <p role="alert">{logout.error.message}</p>}
      {state.isError && <p role="alert">Could not load your account. Check the connection and retry.</p>}
      <Tracking.Provider value={live}>
      <main tabIndex={-1}>
        {chatting ? <Genie key={account.id + account.profile!.version} account={account} /> : accountPage ? (
          <>
            <a className="back" href="#">← City guide</a>
            {saved && account && <p role="status" className="success">✓ Profile saved</p>}
            {invitation && !account?.profile && <p role="status">You have a group invitation. Sign in and complete your profile to join.</p>}
            {grouping && account?.profile && !state.isError ? (
              <Groups key={account.id} account={account} invitation={invitation} clear={()=>setInvitation('')} id={route.split('/')[1]}/>
            ) : route === '#food' && account?.profile && !state.isError ? (
              <Food key={account.id + account.profile.version} owner={account.id} profile={account.profile} />
            ) : state.isPending ? <p role="status">Loading account…</p> : state.isError ? null : account ? (
              <ProfilePage key={account.id + route + (account.profile?.version ?? 0)}
                account={account} editing={route === '#edit'} initialCity={city}
                onSave={async profile => {
                  await update({ ...account, profile });
                  select(names.indexOf(profile.city));
                  setSaved(true);
                  location.hash = invitation ? 'groups' : 'profile';
                  window.scrollTo(0, 0);
                }} />
            ) : (
              <AuthForm key={route} register={route === '#signup'} onSuccess={async next => {
                await update(next);
                if (next.profile) select(names.indexOf(next.profile.city));
                location.hash = invitation ? 'groups' : 'profile';
              }} />
            )}
          </>
        ) : (
          <>
            <section className="hero" aria-labelledby="city">
              <div className="copy">
                <div className="label"><span aria-hidden="true">✦</span> City spotlight</div>
                <div aria-live="polite">
                  <h1 id="city">A taste of<br /><em>{city}.</em></h1>
                  <p className="stats">{venues} restaurants <b>·</b> {venues * 25} dishes <b>·</b> {cuisines.length} cuisines</p>
                </div>
                <div className="guide-actions">
                <a href={account?.profile ? '#genie' : account ? '#profile' : '#login'} className="primary">Ask Genie <span>✦</span></a>
                <button className="text" onClick={() => guide.current?.showModal()}>
                  Explore cuisines <span aria-hidden="true">↗</span>
                </button>
                </div>
              </div>
              <img className="art" src="/thali.svg" alt="" />
            </section>
            <section className="picker" aria-labelledby="choose">
              <div className="section-head">
                <h2 id="choose">Choose a city</h2>
                <div className="arrows">
                  <button aria-label="Previous city" onClick={() => select((index + names.length - 1) % names.length)}>←</button>
                  <button aria-label="Next city" onClick={() => select((index + 1) % names.length)}>→</button>
                </div>
              </div>
              <div className="cities">
                {names.map((name, i) => (
                  <button key={name} aria-pressed={i === index} onClick={() => select(i)}>
                    <Landmark city={name} />{name}
                  </button>
                ))}
              </div>
            </section>
          </>
        )}
      </main>
      </Tracking.Provider>
      {!chatting && <footer>Twiggy Genie <span>·</span> Simulated orders and delivery</footer>}
      <dialog ref={guide} aria-labelledby="cuisine-title">
        <button className="close" aria-label="Close" onClick={() => guide.current?.close()}>×</button>
        <div className="label">Cuisine guide</div>
        <h2 id="cuisine-title">{city}</h2>
        <p>Restaurants by cuisine in the sample collection</p>
        {cuisines.map(([name, count]) => (
          <div className="row" key={name}>
            {name}<meter min="0" max={venues} value={count} aria-label={name} />
            <strong>{count}</strong>
          </div>
        ))}
      </dialog>
    </div>
  );
}

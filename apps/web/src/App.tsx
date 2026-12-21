import { useRef, useState } from 'react';
import cities from './cities.json' with { type: 'json' };
import { Landmark } from './Landmark.tsx';
import { Status } from './Status.tsx';

const names = Object.keys(cities) as (keyof typeof cities)[];

export function App() {
  const [index, select] = useState(0);
  const guide = useRef<HTMLDialogElement>(null);
  const city = names[index]!;
  const cuisines = Object.entries(cities[city]);
  const venues = cuisines.reduce((sum, [, n]) => sum + n, 0);

  return (
    <div className="page">
      <header>
        <div className="brand"><img src="/genie.svg" alt="" />Twiggy Genie</div>
        <Status />
      </header>
      <main>
        <section className="hero" aria-labelledby="city">
          <div className="copy">
            <div className="label"><span aria-hidden="true">✦</span> City spotlight</div>
            <div aria-live="polite">
              <h1 id="city">A taste of<br /><em>{city}.</em></h1>
              <p className="stats">{venues} restaurants <b>·</b> {venues * 25} dishes <b>·</b> {cuisines.length} cuisines</p>
            </div>
            <button className="primary" onClick={() => guide.current?.showModal()}>
              Explore cuisines <span aria-hidden="true">↗</span>
            </button>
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
      </main>
      <footer>City guide preview <span>·</span> Ordering is coming soon</footer>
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

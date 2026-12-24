import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { allergen, city, diet, profileInput, type CurrentUser, type Profile } from '@twiggy/contracts';
import { Landmark } from './Landmark.tsx';
import { save } from './account.ts';

const diets = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-veg' };
const allergens = {
  dairy: 'Dairy', gluten: 'Gluten', peanut: 'Peanut', tree_nut: 'Tree nut',
  egg: 'Egg', soy: 'Soy', shellfish: 'Shellfish',
};
type Props = {
  account: CurrentUser;
  editing: boolean;
  initialCity: Profile['city'];
  onSave: (profile: Profile) => Promise<void>;
};

export function ProfilePage({ account, editing, initialCity, onSave }: Props) {
  const { user, profile } = account;
  const [place, setPlace] = useState(profile?.city ?? initialCity);
  const manual = profile && !profile.estimated;
  const [lat, setLat] = useState(manual ? String(profile.lat) : '');
  const [lng, setLng] = useState(manual ? String(profile.lng) : '');
  const [error, setError] = useState('');
  const [locating, setLocating] = useState(false);
  const mutation = useMutation({ mutationFn: save, onSuccess: onSave });
  const showForm = editing || !profile;

  function locate() {
    setError('');
    if (!navigator.geolocation) return setError('Location is unavailable. Enter both coordinates manually.');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setLat(String(coords.latitude));
      setLng(String(coords.longitude));
      setLocating(false);
    }, () => {
      setError('Could not get your location. Enter coordinates or use the city estimate.');
      setLocating(false);
    }, { timeout: 10000 });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const parsed = profileInput.safeParse({
      city: place, address: fields.get('address'), diet: fields.get('diet'),
      lat: lat === '' ? null : Number(lat), lng: lng === '' ? null : Number(lng),
      allergens: fields.getAll('allergens'), budget: fields.get('budget') ? Number(fields.get('budget')) : null,
    });
    if (!parsed.success) return setError(parsed.error.issues[0]!.message);
    setError('');
    mutation.mutate(parsed.data);
  }

  return (
    <section className="profile">
      <aside className="identity">
        <div className="avatar" aria-hidden="true">{user?.name.trim().slice(0, 1).toUpperCase()}</div>
        <h2>{user?.name}</h2>
        <p>{user?.email}</p>
        <div className="skyline">
          <Landmark city={place} />
          <strong>{place}</strong>
        </div>
      </aside>
      <div className="surface details">
        <div className="label"><span aria-hidden="true">✦</span> My account</div>
        <h1>{!profile ? 'Set up your profile' : editing ? 'Edit profile' : 'My profile'}</h1>
        {showForm ? (
          <form onSubmit={submit}>
            <h2>Delivery details</h2>
            <div className="address">
              <label>City
                <select value={place} disabled={locating} onChange={e => {
                  setPlace(city.parse(e.target.value));
                  setLat(''); setLng('');
                }}>
                  {city.options.map(value => <option key={value}>{value}</option>)}
                </select>
              </label>
              <label>Delivery address
                <input name="address" autoComplete="street-address" defaultValue={profile?.address ?? ''}
                  placeholder="Flat, street and neighbourhood" />
              </label>
            </div>
            <div className="coordinates">
              <label>Latitude
                <input type="number" min="-90" max="90" step="any" placeholder="Optional" value={lat}
                  disabled={locating} onChange={e => setLat(e.target.value)} />
              </label>
              <label>Longitude
                <input type="number" min="-180" max="180" step="any" placeholder="Optional" value={lng}
                  disabled={locating} onChange={e => setLng(e.target.value)} />
              </label>
              <button type="button" className="text" disabled={locating} onClick={locate}>
                {locating ? 'Locating…' : 'Use my location'}
              </button>
            </div>
            <p className="hint">Leave both coordinates blank for a city estimate.</p>
            <fieldset>
              <legend>Dietary preference</legend>
              <div className="options">
                {diet.options.map(value => (
                  <label key={value}>
                    <input type="radio" name="diet" value={value} required defaultChecked={profile?.diet === value} />
                    {diets[value]}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Allergens</legend>
              <p className="hint">Select all that apply or leave empty.</p>
              <div className="options">
                {allergen.options.map(value => (
                  <label key={value}>
                    <input type="checkbox" name="allergens" value={value} defaultChecked={profile?.allergens.includes(value)} />
                    {allergens[value]}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="budget">Default budget (₹)
              <input type="number" step="any" min="0" name="budget" defaultValue={profile?.budget ?? ''}
                placeholder="No budget set" />
            </label>
            {(error || mutation.error) && <p role="alert">{error || mutation.error?.message}</p>}
            <div className="actions">
              <button className="primary" disabled={mutation.isPending || locating}>
                {mutation.isPending ? 'Saving…' : 'Save profile'}
              </button>
              <a href={profile ? '#profile' : '#'}>{profile ? 'Cancel' : 'Save later'}</a>
            </div>
          </form>
        ) : (
          <>
            <dl>
              <dt>Delivery address</dt>
              <dd>{profile.address && profile.address + ', '}{profile.city}</dd>
              <dt>{profile.estimated ? 'Estimated location · City average' : 'Delivery coordinates'}</dt>
              <dd>{profile.lat.toFixed(5)}, {profile.lng.toFixed(5)}</dd>
              <dt>Dietary preference</dt>
              <dd>{diets[profile.diet]}</dd>
              <dt>Allergens</dt>
              <dd>{profile.allergens.map(a => allergens[a]).join(', ') || 'None recorded'}</dd>
              <dt>Default budget</dt>
              <dd>{profile.budget == null ? 'No budget set' : '₹' + profile.budget.toLocaleString('en-IN')}</dd>
            </dl>
            <div className="actions">
              <a className="primary" href="#genie">Chat with Genie <span>↗</span></a>
              <a href="#edit">Edit profile</a>
              <a href="#">City guide</a>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

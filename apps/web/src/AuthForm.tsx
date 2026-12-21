import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { CurrentUser } from '@twiggy/contracts';
import { authenticate } from './account.ts';

type Props = {
  register: boolean;
  onSuccess: (account: CurrentUser) => Promise<void>;
};

export function AuthForm({ register, onSuccess }: Props) {
  const [reveal, setReveal] = useState(false);
  const login = useMutation({
    mutationFn: (fields: FormData) => authenticate(fields, register),
    onSuccess,
  });
  return (
    <section className="auth surface">
      <div className="poster">
        <div className="label"><span aria-hidden="true">✦</span> Twiggy Genie</div>
        <p>Six cities.<br /><em>One appetite.</em></p>
        <img src="/thali.svg" alt="" />
      </div>
      <form onSubmit={event => {
        event.preventDefault();
        login.mutate(new FormData(event.currentTarget));
      }}>
        <h1>{register ? 'Create account' : 'Welcome back'}</h1>
        <p>{register ? 'Save your delivery details and food preferences.' : 'Log in to see your saved preferences.'}</p>
        {register && <label>Name<input name="name" autoComplete="name" required placeholder="Your name" /></label>}
        <label>Email<input name="email" type="email" autoComplete="email" required placeholder="you@example.com" /></label>
        <label htmlFor="password">Password</label>
        <div className="password">
          <input id="password" name="password" type={reveal ? 'text' : 'password'} required
            minLength={register ? 8 : undefined} maxLength={128}
            placeholder={register ? 'At least 8 characters' : 'Your password'}
            autoComplete={register ? 'new-password' : 'current-password'} />
          <button type="button" onClick={() => setReveal(!reveal)}>{reveal ? 'Hide' : 'Show'}</button>
        </div>
        {login.error && <p role="alert">{login.error.message}</p>}
        <button className="primary" disabled={login.isPending}>
          {login.isPending ? 'Please wait…' : register ? 'Create account' : 'Log in'}
        </button>
        <p className="alternate">
          {register ? 'Already a member? ' : 'New to Twiggy Genie? '}
          <a href={register ? '#login' : '#signup'}>{register ? 'Log in' : 'Sign up'}</a>
        </p>
      </form>
    </section>
  );
}

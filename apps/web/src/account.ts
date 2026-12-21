import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiError, currentUser, profileResponse, signedIn, type CurrentUser, type ProfileInput } from '@twiggy/contracts';

async function request(path: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : path === 'profile' ? 'PUT' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const data: unknown = await response.json();
  if (!response.ok) {
    const error = apiError.safeParse(data);
    throw new Error(error.data?.message || 'Please try again.');
  }
  return data;
}

const queryKey = ['session'];
async function session(signal?: AbortSignal) {
  return currentUser.nullable().parse(await request('session', undefined, signal));
}

export function useAccount() {
  const client = useQueryClient();
  const state = useQuery({ queryKey, queryFn: ({ signal }) => session(signal), retry: 1 });
  const update = async (account: CurrentUser | null) => {
    await client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, account);
  };
  const logout = useMutation({
    mutationFn: () => request('auth/sign-out', {}),
    onSuccess: async () => {
      await update(null);
      location.hash = '';
    },
  });
  return { state, logout, update };
}

export async function authenticate(form: FormData, register: boolean) {
  const fields = Object.fromEntries(form);
  if (register && !String(fields.name).trim()) throw new Error('Enter your name.');
  const path = register ? 'auth/sign-up/email' : 'auth/sign-in/email';
  signedIn.parse(await request(path, fields));
  const account = await session();
  if (!account) throw new Error('Check that cookies are enabled and log in again.');
  return account;
}

export async function save(input: ProfileInput) {
  const result = profileResponse.parse(await request('profile', input));
  if (!result.profile) throw new Error('Could not save your profile.');
  return result.profile;
}

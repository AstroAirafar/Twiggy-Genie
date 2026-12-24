import type { Action, ChatEvent, Thread, ThreadInfo } from '@twiggy/contracts/genie';

async function request(path: string, body?: object, signal?: AbortSignal) {
  const res = await fetch('/api/genie' + path, {
    method: body ? 'POST' : 'GET', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error((await res.json()).message || 'Please try again.');
  return res;
}

export const threads = async (): Promise<ThreadInfo[]> => (await request('')).json();
export const create = async (): Promise<ThreadInfo> => (await request('', {})).json();
export const load = async (id: string): Promise<Thread> => (await request('/' + id)).json();

export async function send(thread: Thread, action: Action, signal: AbortSignal, receive: (event: ChatEvent) => void) {
  const response = await request('/' + thread.id, { revision: thread.revision, request_id: crypto.randomUUID(), action }, signal);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let done = false;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    const records = (buffer + part.value).split('\n');
    buffer = records.pop()!;
    for (const line of records) {
      const event: ChatEvent = JSON.parse(line);
      if (event.type === 'done') {
        done = true;
        event.thread.turns = [...thread.turns, ...event.thread.turns].slice(-50);
      }
      receive(event);
    }
  }
  if (!done) throw new Error('The connection closed early. Refresh before trying again.');
}

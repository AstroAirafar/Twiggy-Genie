import assert from 'node:assert/strict';
import type { Database } from '@twiggy/db';
import type { ProfileInput } from '@twiggy/contracts';
import type { DeliveryEvent } from '@twiggy/contracts/commerce';
import type { Provider } from '../apps/server/src/genie/model.ts';
import { editCart } from '../apps/server/src/commerce/cart.ts';
import { placeOrder, previewOrder } from '../apps/server/src/commerce/checkout.ts';
import { advanceOrders } from '../apps/server/src/commerce/simulator.ts';
import type { setup } from './genie-fixture.ts';

export type Shopper = Awaited<ReturnType<ReturnType<typeof setup>['shopper']>>;
export const offline: Provider = {
  model:'offline',
  start: ({write,instruction,message}) => async () => {
    if (instruction) write('{}');
    else if (/where|status/i.test(message)) return [{name:'track_order',args:{}}];
    else write('Which dish would you like?');
    return [];
  },
};

export const lifecycle = ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];
export async function update(user:Shopper, changes:Partial<ProfileInput>) {
  const res = await user.request('profile',{city:'Bengaluru',allergens:[],diet:'veg',...changes},'PUT');
  assert.equal(res.status,200);
}

export async function buy(db:Database,owner:string,items:Record<string,number>,step = 60000) {
  for (const [dish_id,quantity] of Object.entries(items)) {
    await editCart(db,owner,{action:'add',dish_id,quantity});
  }
  const {confirmation_id} = await previewOrder(db,owner);
  let placed = await placeOrder(db,owner,{confirmation_id},step);
  if (placed.code === 'RECONFIRM_REQUIRED') {
    placed = await placeOrder(db,owner,{confirmation_id,second_token:placed.second_token},step);
  }
  assert.equal(placed.code,'PLACED');
  return placed.order;
}

export async function complete(db:Database,owner:string,items:Record<string,number>) {
  const order = await buy(db,owner,items);
  await advanceOrders(db,new Date(Date.parse(order.placed_at)+240000));
  return order;
}

export async function observe(response:Response) {
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type')!,/text\/event-stream/);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function next() {
    while (!buffer.includes('\n\n')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('Stream ended');
      buffer += chunk.value;
    }
    const index = buffer.indexOf('\n\n');
    const frame = buffer.slice(0,index);
    buffer = buffer.slice(index+2);
    const data = /^data: (.+)$/m.exec(frame)?.[1];
    if (!data) return nextData();
    const events: DeliveryEvent[] = JSON.parse(data);
    for (const event of events) {
      assert.deepEqual(Object.keys(event).sort(),['id','occurred_at','order_id','status']);
      assert.equal(new Date(event.occurred_at).toISOString(),event.occurred_at);
    }
    assert.equal(/^id: (.+)$/m.exec(frame)?.[1],events.at(-1)?.id);
    return events;
  }
  async function nextData():Promise<DeliveryEvent[]> { return next(); }
  return { next, close:() => reader.cancel() };
}

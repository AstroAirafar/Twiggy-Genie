import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { placementResult, previewResult, type previewRequest, type Placement, type Cart } from '@twiggy/contracts/commerce';
import { transaction, type Connection, type Database } from '@twiggy/db';
import { checkCart, emptyCart, lockCart, priceCart } from './cart.ts';
import { createOrder, trackOrder } from './orders.ts';
import { CommerceError } from './rules.ts';

const threshold = 2000;

export function previewOrder(db: Database, owner: string, input: z.infer<typeof previewRequest> = {}) {
  return transaction(db.pool, async client => {
    const cart = await priceCart(client, await lockCart(client, owner));
    if (input.cart_version !== undefined && input.cart_version !== cart.version) {
      throw new CommerceError('STALE_CART', 'Refresh your cart before previewing.');
    }
    if (!cart.items.length) throw new CommerceError('EMPTY_CART', 'Add an item first.');
    checkCart(cart);
    if (cart.budget_conflict && !input.accept_default_overrun) {
      throw new CommerceError('DEFAULT_BUDGET_CONFLICT', 'This exceeds your saved budget. Continue for this order?');
    }
    return savePreview(client,owner,cart);
  });
}

export async function savePreview(client: Connection, owner: string, cart: Cart, group?:string) {
    const { rows } = await client.query(`
      INSERT INTO order_previews(owner_id,cart_id,cart_version,profile_version,snapshot,confirmation_id,group_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING confirmation_id,expires_at
    `, [owner, cart.cart_id, cart.version, cart.profile_version, cart, randomUUID(),group]);
    return previewResult.parse({
      ...cart, confirmation_id: rows[0].confirmation_id, expires_at: rows[0].expires_at.toISOString(),
      additional_confirmation: cart.total > threshold,
    });
}

export function placeOrder(db: Database, owner: string, input: Placement, stepMs: number) {
  return transaction(db.pool, async client => {
    const locked = await lockCart(client, owner);
    const result = await confirmPreview(client,owner,input,stepMs,locked.cart.id,() => priceCart(client,locked));
    if (result.code === 'PLACED') await emptyCart(client,locked.cart.id);
    return result;
  });
}

export async function confirmPreview(client:Connection,owner:string,input:Placement,stepMs:number,cartId:string,
  reprice:()=>Promise<Cart>,group?:string) {
    const { rows } = await client.query(`
      SELECT *, expires_at <= clock_timestamp() AS expired FROM order_previews
      WHERE confirmation_id=$1 AND owner_id=$2 AND cart_id=$3 AND group_id IS NOT DISTINCT FROM $4::uuid FOR UPDATE
    `, [input.confirmation_id, owner, cartId,group]);
    const preview = rows[0];
    if (!preview) throw new CommerceError('INVALID_CONFIRMATION', 'Confirmation not found.', 404);
    if (preview.consumed_at || preview.declined_at) throw new CommerceError('USED_CONFIRMATION', 'Preview is closed.');
    if (preview.expired) throw new CommerceError('EXPIRED_CONFIRMATION', 'Request a new preview.');
    const cart = await reprice();
    checkCart(cart);
    if (preview.cart_version !== cart.version || preview.profile_version !== cart.profile_version ||
        !isDeepStrictEqual(preview.snapshot, cart)) {
      throw new CommerceError('STALE_PREVIEW', 'Your order details changed. Request a new preview.');
    }
    if (input.decline) {
      await client.query('UPDATE order_previews SET declined_at=clock_timestamp() WHERE confirmation_id=$1',
        [input.confirmation_id]);
      return placementResult.parse({ code: 'DECLINED' });
    }
    if (cart.total > threshold) {
      if (!input.second_token) {
        const challenge = await client.query(`
          UPDATE order_previews SET second_token=COALESCE(second_token,$2)
          WHERE confirmation_id=$1 RETURNING second_token`, [input.confirmation_id, randomUUID()]);
        return placementResult.parse({
          code: 'RECONFIRM_REQUIRED', confirmation_id: input.confirmation_id,
          second_token: challenge.rows[0].second_token, total: cart.total,
        });
      }
      if (preview.second_token !== input.second_token) {
        throw new CommerceError('INVALID_SECOND_TOKEN', 'Confirm this preview again.');
      }
    }
    const consumed = await client.query(`
      UPDATE order_previews SET consumed_at=clock_timestamp()
      WHERE confirmation_id=$1 AND consumed_at IS NULL AND declined_at IS NULL AND expires_at > clock_timestamp()
    `, [input.confirmation_id]);
    if (consumed.rowCount !== 1) throw new CommerceError('EXPIRED_CONFIRMATION', 'Request a new preview.');
    const id = await createOrder(client, owner, input.confirmation_id, cart, stepMs);
    return placementResult.parse({ code: 'PLACED', order: await trackOrder(client, owner, id) });
}

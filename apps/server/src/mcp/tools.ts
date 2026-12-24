import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { cartResult, commerceError, menuResult, orderResult, previewResult, restaurantResults } from '@twiggy/contracts/commerce';
import { cartAction, cartInput, menuInput, orderInput, placeInput, placeOutput, previewInput, searchInput } from '@twiggy/contracts/mcp';
import type { Database } from '@twiggy/db';
import { editCart, viewCart } from '../commerce/cart.ts';
import { getMenu, searchRestaurants } from '../commerce/catalog.ts';
import { placeOrder, previewOrder } from '../commerce/checkout.ts';
import { cancelOrder, trackOrder } from '../commerce/orders.ts';
import { CommerceError } from '../commerce/rules.ts';

function result(data: Record<string, unknown>, isError = false) {
  return {
    // Inspector validates every structuredContent against the success schema, even for errors.
    isError, ...(isError ? {} : { structuredContent: data }),
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  };
}

async function execute(run: () => Promise<Record<string, unknown>>) {
  try {
    return result(await run());
  } catch (error) {
    const { code, message } = error instanceof CommerceError
      ? error : { code: 'INTERNAL_ERROR', message: 'Could not complete this operation.' };
    return result(commerceError.parse({ code, message }), true);
  }
}

export function commerceServer(db: Database, owner: string, stepMs: number) {
  const server = new McpServer({ name: 'twiggy-genie', version: '0.1.0' });
  server.registerTool('search_restaurants', {
    description: 'Find restaurants and matching dishes using your profile and all supplied filters.',
    inputSchema: searchInput, outputSchema: restaurantResults,
  }, filters => execute(() => searchRestaurants(db.pool, owner, filters)));

  server.registerTool('get_menu', {
    description: 'Read a restaurant menu with profile eligibility, reasons and delivery times. Optional filters narrow the menu.',
    inputSchema: menuInput, outputSchema: menuResult,
  }, ({ restaurant_id, ...filters }) => execute(() => getMenu(db.pool, owner, restaurant_id, filters)));

  server.registerTool('add_to_cart', {
    description: 'Add a dish or edit a cart line or spending limit. Returns the complete updated cart.',
    inputSchema: cartInput, outputSchema: cartResult,
  }, input => execute(() => {
    const parsed = cartAction.safeParse({ ...input, action: input.action ?? 'add' });
    if (!parsed.success) {
      throw new CommerceError('INVALID_INPUT', 'Check the fields for this action. ' + parsed.error.issues
        .map(issue => issue.path.join('.') + ' ' + issue.message).join(', '));
    }
    return editCart(db, owner, parsed.data);
  }));

  server.registerTool('view_cart', {
    description: 'Read your current cart, version, INR totals, spending limits and delivery estimate.',
    inputSchema: z.strictObject({}), outputSchema: cartResult,
  }, () => execute(() => viewCart(db, owner)));

  server.registerTool('preview_order', {
    description: 'Review the cart and destination. Returns an expiring confirmation_id without placing an order.',
    inputSchema: previewInput, outputSchema: previewResult,
  }, input => execute(() => previewOrder(db, owner, input)));

  server.registerTool('place_order', {
    description: 'Submit an approved preview or decline it. For RECONFIRM_REQUIRED ask again before sending second_token with the same confirmation_id.',
    inputSchema: placeInput, outputSchema: placeOutput,
  }, input => execute(() => placeOrder(db, owner, input, stepMs)));

  server.registerTool('track_order', {
    description: 'Read your order, current status, event timestamps and delivery estimate.',
    inputSchema: orderInput, outputSchema: orderResult,
  }, ({ order_id }) => execute(() => trackOrder(db.pool, owner, order_id)));

  server.registerTool('cancel_order', {
    description: 'Cancel your active order. Returns the current order even if it was already delivered or cancelled.',
    inputSchema: orderInput, outputSchema: orderResult,
  }, ({ order_id }) => execute(() => cancelOrder(db, owner, order_id)));
  return server;
}

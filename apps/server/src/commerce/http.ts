import { Router, type Request, type RequestHandler, type Response } from 'express';
import { ZodError } from 'zod';
import {
  addItem, changeBudget, commerceError, filters, lineId, orderId, placement, previewRequest, replaceItem, setQuantity,
} from '@twiggy/contracts/commerce';
import type { Database } from '@twiggy/db';
import type { createAuth } from '../identity.ts';
import { streamOrders } from './stream.ts';
import { editCart, viewCart } from './cart.ts';
import { getMenu, searchDishes, searchRestaurants } from './catalog.ts';
import { placeOrder, previewOrder } from './checkout.ts';
import { cancelOrder, orderHistory, trackOrder } from './orders.ts';
import { CommerceError } from './rules.ts';

type Identity = Pick<ReturnType<typeof createAuth>, 'identify' | 'origins'>;

export function commerceRoutes(db: Database, { identify, origins }: Identity, stepMs: number) {
  const router = Router();
  function handle(run: (owner: string, req: Request) => Promise<unknown>): RequestHandler {
    return async (req: Request, res: Response) => {
      const origin = req.get('origin');
      if (req.method !== 'GET' && origin && !origins.includes(origin)) {
        return res.status(403).json({ code: 'ORIGIN', message: 'Untrusted origin.' });
      }
      const actor = await identify(req, res);
      if (!actor) return res.status(401).json({ code: 'UNAUTHORIZED', message: 'Please sign in.' });
      try {
        // Only synchronous request parsing failures are client errors.
        let result: Promise<unknown>;
        try {
          result = run(actor.id, req);
        } catch (error) {
          if (error instanceof ZodError) {
            return res.status(400).json({ code: 'INVALID_INPUT', message: 'Check the request fields and identifiers.' });
          }
          throw error;
        }
        res.json(await result);
      } catch (error) {
        if (error instanceof CommerceError) {
          return res.status(error.status).json(commerceError.parse({ code: error.code, message: error.message }));
        }
        throw error;
      }
    };
  }

  router.post('/restaurants/search', handle((owner, req) =>
    searchRestaurants(db.pool, owner, filters.parse(req.body ?? {}))));
  router.post('/dishes/search', handle((owner, req) =>
    searchDishes(db.pool, owner, filters.parse(req.body ?? {}))));
  router.get('/restaurants/:id/menu', handle((owner, req) => getMenu(db.pool, owner, String(req.params.id))));
  router.get('/cart', handle(owner => viewCart(db, owner)));
  router.post('/cart/items', handle((owner, req) =>
    editCart(db, owner, { action: 'add', ...addItem.parse(req.body) })));
  router.patch('/cart/items/:id', handle((owner, req) =>
    editCart(db, owner, { action: 'set', line_id: lineId.parse(req.params.id), ...setQuantity.parse(req.body) })));
  router.put('/cart/items/:id', handle((owner, req) =>
    editCart(db, owner, { action: 'replace', line_id: lineId.parse(req.params.id), ...replaceItem.parse(req.body) })));
  router.delete('/cart/items/:id', handle((owner, req) =>
    editCart(db, owner, { action: 'remove', line_id: lineId.parse(req.params.id) })));
  router.delete('/cart', handle(owner => editCart(db, owner, { action: 'clear' })));
  router.put('/cart/budget', handle((owner, req) =>
    editCart(db, owner, { action: 'budget', ...changeBudget.parse(req.body) })));
  router.post('/orders/preview', handle((owner, req) => previewOrder(db, owner, previewRequest.parse(req.body ?? {}))));
  router.post('/orders/place', handle((owner, req) => placeOrder(db, owner, placement.parse(req.body), stepMs)));
  router.get('/orders', handle(async owner => ({ orders: await orderHistory(db.pool, owner) })));
  router.get('/orders/stream', streamOrders(db, identify));
  router.get('/orders/:id', handle((owner, req) => trackOrder(db.pool, owner, orderId.parse(req.params.id))));
  router.post('/orders/:id/cancel', handle((owner, req) => cancelOrder(db, owner, orderId.parse(req.params.id))));
  return router;
}

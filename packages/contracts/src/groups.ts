import { z } from 'zod';
import { orderState, placement, previewRequest } from './commerce.ts';

const label = z.string().trim().min(1).max(48);
export const startGroup = z.strictObject({
  name:label, nickname:label, limit:z.int().positive().max(2147483647).optional(),
});
export const joinGroup = z.strictObject({ nickname:label, invite:z.string().regex(/^[\w-]{43}$/) });
export const updateGroup = z.discriminatedUnion('action',[
  z.strictObject({action:z.enum(['rotate','revoke','leave','cancel','open'])}),
  z.strictObject({action:z.literal('close'),version:z.int().positive()}),
  z.strictObject({action:z.literal('set'), dish_id:z.string().regex(/^D\d{4}$/),
    quantity:z.int().min(0).max(999), version:z.int().nonnegative()}),
  previewRequest.extend({action:z.literal('preview'),cart_version:z.int().positive()}),
  placement.extend({action:z.literal('approve')}),
]);
export type Update = z.infer<typeof updateGroup>;
export const groupSummary = z.object({
  id:z.uuid(), name:label, phase:z.enum(['open','closed','placed','cancelled']), owner:z.boolean(),
});
const line=z.object({ dish_id:z.string(),dish_name:z.string(),restaurant_name:z.string(),
  unit_price:z.number(),quantity:z.int(),line_total:z.number(),available:z.boolean() });
export const groupDetails = groupSummary.extend({
  version:z.int(), city:z.string(), address:z.string().nullable().optional(), limit:z.number().nullable(),
  members:z.array(z.object({ nickname:label, mine:z.boolean(), host:z.boolean(), version:z.int(), items:z.array(line),
    subtotal:z.number() })), total:z.number(),eta:z.number(),over:z.boolean(),
  delivery:z.object({ status:orderState, events:z.array(z.object({ id:z.string(),status:orderState,occurred_at:z.string() })) }).optional(),
  invite:z.string().optional(), inviteUntil:z.string().nullable().optional(),
  review:z.object({ confirmation_id:z.uuid(),second_token:z.uuid().optional(),expires_at:z.string(),total:z.number() }).optional(),
});
export type Group = z.infer<typeof groupDetails>;

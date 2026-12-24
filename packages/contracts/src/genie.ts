import { z } from 'zod';
import { cartResult, menuDish, orderResult, previewResult, restaurantInfo, type Filters } from './commerce.ts';

export const choice = z.object({ restaurant: restaurantInfo, dish: menuDish });
export type Choice = z.infer<typeof choice>;
export const action = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('message'), text: z.string().trim().min(1).max(4000) }),
  z.strictObject({ kind: z.literal('add'), dish_id: z.string(), quantity: z.int().positive().optional() }),
  z.strictObject({ kind: z.literal('menu'), restaurant_id: z.string() }),
  z.strictObject({ kind: z.literal('set'), line_id: z.uuid(), quantity: z.int().positive() }),
  z.strictObject({ kind: z.literal('replace'), line_id: z.uuid(), dish_id: z.string() }),
  z.strictObject({ kind: z.literal('remove'), line_id: z.uuid() }),
  z.strictObject({ kind: z.literal('recall'), index: z.int().nonnegative() }),
  z.strictObject({ kind: z.enum(['track','cancel']), order_id: z.uuid().optional() }),
  z.strictObject({ kind: z.enum(['preview','approve','decline','edit','refresh']) }),
]);
export const turnInput = z.strictObject({
  request_id: z.uuid(), revision: z.int().nonnegative(), action,
});
export type Action = z.infer<typeof action>;
export type Trace = {
  name: string; args: Record<string, unknown>; summary: string; ms: number; error?: string;
};
export const publicReview = previewResult.omit({ confirmation_id: true }).extend({
  stage: z.enum(['review','second']),
});
export type Review = z.infer<typeof publicReview>;
export type Order = z.infer<typeof orderResult>;
export type Metrics = {
  model: string; modelCalls: number; input: number; output: number; thoughts: number;
  cached: number; total: number; toolPrompt: number; meteredCalls: number;
  mcpCalls: number; toolMs: number; firstVisibleMs: number | null; firstTextMs: number | null;
  elapsedMs: number; providerErrors: string[];
};
export type Suggestion = {
  count: number; delivered: string; reason?: string; merge?: boolean;
  items: { dish_id: string; name: string; venue: string; quantity: number; price?: number; eta?: number }[];
};
export type Language = 'en'|'hi'|'mix';
export type Weather = {
  temperature:number; feels:number; rain:number; code:number; at:number;
  condition:'rainy'|'hot'|'cold'|'mild';
};
export type ContextInfo = {period:string; city:string; weather?:Weather; reported?:string; reasons:Record<string,string>};
export type Turn = {
  language?: Language; context?:ContextInfo;
  suggestions?: Suggestion[];
  message: string; text: string; traces: Trace[]; choices?: Choice[]; order?: Order;
  error?: string; metrics: Metrics;
};
export type ThreadInfo = { id: string; title: string; revision: number };
export type Thread = ThreadInfo & {
  turns: Turn[]; cart: z.infer<typeof cartResult>; review?: Review; overrun?: boolean;
  constraints?: Filters; current?: Order;
};
export type ChatEvent =
  | { type: 'accepted' | 'started' }
  | { type: 'tool'; name: string; args: Trace['args'] }
  | { type: 'result'; trace: Trace }
  | { type: 'choices'; choices: Choice[] }
  | { type: 'cart'; cart: Thread['cart'] }
  | { type: 'review'; review?: Review; overrun?: boolean }
  | { type: 'order'; order: Order }
  | { type: 'text' | 'error'; text: string }
  | { type: 'done'; thread: Thread };

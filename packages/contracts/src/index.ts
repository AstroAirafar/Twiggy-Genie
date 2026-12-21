import { z } from 'zod';

export const health = z.object({ status: z.literal('ok') });
export const readiness = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), database: z.literal('connected') }),
  z.object({ status: z.literal('unavailable'), database: z.literal('unavailable') }),
]);

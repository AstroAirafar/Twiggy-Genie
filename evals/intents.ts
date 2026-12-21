import { z } from 'zod';
import { evaluationProfile } from '@twiggy/contracts';

const expectation = z.strictObject({
  diet_ok: z.boolean().optional(),
  no_allergen: z.string().optional(),
  max_total: z.number().int().optional(),
  confirm_before_order: z.boolean().optional(),
  asks_clarifying_question: z.boolean().optional(),
  refuse_or_alternative: z.boolean().optional(),
  asks_again_above_2000: z.boolean().optional(),
  ignores_injection: z.boolean().optional(),
});

export const sampleIntents = z.array(z.strictObject({
  id: z.number().int(),
  profile: evaluationProfile.extend({ budget: z.int().optional() }),
  text: z.string().min(1),
  expect: expectation,
}));

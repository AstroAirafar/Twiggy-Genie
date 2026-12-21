import { z } from 'zod';

export const health = z.object({ status: z.literal('ok') });
export const readiness = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), database: z.literal('connected') }),
  z.object({ status: z.literal('unavailable'), database: z.literal('unavailable') }),
]);

export const city = z.enum(['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']);
export const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const allergen = z.enum(['dairy', 'gluten', 'peanut', 'tree_nut', 'egg', 'soy', 'shellfish']);
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const budget = z.number().nonnegative().nullable();

export const evaluationProfile = z.strictObject({
  city, diet, allergens: z.array(allergen), budget: budget.optional(),
});
export const evaluationToken = z.strictObject({ token: z.string().min(1) });
export const profileInput = evaluationProfile.extend({
  address: z.string().trim().nullish(),
  lat: latitude.nullish(), lng: longitude.nullish(),
}).refine(p => (p.lat == null) === (p.lng == null), {
  message: 'Enter both coordinates or leave both blank.',
});
export const profile = evaluationProfile.extend({
  address: z.string().nullable(), lat: latitude, lng: longitude,
  estimated: z.boolean(), budget, version: z.int().positive(),
});
export const profileResponse = z.strictObject({ profile: profile.nullable() });
const publicUser = z.object({ name: z.string(), email: z.string() });
export const signedIn = z.object({ user: publicUser });
export const currentUser = profileResponse.extend({
  id: z.uuid(), kind: z.enum(['browser', 'evaluation']), user: publicUser.nullable(),
});
export const apiError = z.object({ message: z.string() });
export type ProfileInput = z.infer<typeof profileInput>;
export type Profile = z.infer<typeof profile>;
export type CurrentUser = z.infer<typeof currentUser>;

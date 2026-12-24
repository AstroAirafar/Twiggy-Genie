import type { Profile } from '@twiggy/contracts';
import type { Dish, MenuDish, Restaurant } from '@twiggy/contracts/commerce';
import type { Connection } from '@twiggy/db';
import { readProfile } from '../profiles.ts';

export class CommerceError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function requireProfile(db: Connection, owner: string, lock = false) {
  const profile = await readProfile(db, owner, lock);
  if (!profile) throw new CommerceError('PROFILE_REQUIRED', 'Save a delivery profile first.');
  return profile;
}

export function fitsDiet(dish: Dish, diet: Profile['diet']) {
  switch (diet) {
    case 'jain': return dish.veg_type === 'veg' && dish.jain_friendly;
    case 'veg': return dish.veg_type === 'veg';
    case 'eggetarian': return dish.veg_type !== 'nonveg';
    case 'nonveg': return true;
  }
}

type Point = Pick<Profile, 'lat' | 'lng'>;

export function distanceKm(from: Point, to: Point) {
  const rad = Math.PI / 180;
  const a = Math.sin((to.lat - from.lat) * rad / 2) ** 2
    + Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin((to.lng - from.lng) * rad / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function assess(restaurant: Restaurant, dish: Dish, profile: Profile): MenuDish {
  const reasons: MenuDish['reasons'] = [];
  if (!restaurant.is_open) reasons.push('CLOSED');
  if (!fitsDiet(dish, profile.diet)) reasons.push('DIET');
  if (dish.allergens.some(a => profile.allergens.includes(a))) reasons.push('ALLERGEN');
  const distance_km = distanceKm(restaurant, profile);
  const travel_minutes = Math.ceil(distance_km * 60 / 20);
  return {
    ...dish, distance_km, travel_minutes, eta_minutes: dish.prep_minutes + travel_minutes,
    eligible: !reasons.length, reasons,
  };
}

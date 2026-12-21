import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceRoot } from './resources.ts';
import { parse } from 'csv-parse/sync';
import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';
import { sampleIntents } from '../evals/intents.ts';
import cities from '../apps/web/src/cities.json' with { type: 'json' };

const restaurant = z.strictObject({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(),
  description: z.string(), lat: z.number(), lng: z.number(), rating: z.number(),
  open_hours: z.string(), is_open: z.boolean(), price_band: z.int().min(1).max(4),
});
const dish = z.strictObject({
  id: z.string(), restaurant_id: z.string(), name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(),
  spice_level: z.int().min(0).max(5), allergens: z.array(z.string()),
  price: z.int().positive(), prep_minutes: z.int().positive(), rating: z.number(),
});

const path = process.env.DATASET_PATH || join(resourceRoot, 'Dataset', '1797832421911-twiggy_genie_v1.zip');
const archive = readFileSync(path);
assert.equal(createHash('sha256').update(archive).digest('hex'),
  'c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f',
  'Expected the original v1 archive');
const entries = unzipSync(archive);
function read(name: string) {
  const data = entries['twiggy_genie_v1/' + name];
  assert(data, 'Missing ' + name);
  return strFromU8(data);
}

function checkCsv(name: string, rows: Record<string, unknown>[]) {
  const csv: string[][] = parse(read(name + '.csv'));
  assert.deepEqual(csv[0], Object.keys(rows[0]!));
  assert.equal(csv.length, rows.length + 1);
  rows.forEach((row, index) => {
    const fields = Object.entries(row).map(([key, value]) => {
      if (key === 'rating' && typeof value === 'number') return value.toFixed(1);
      if (Array.isArray(value)) return value.join(';');
      if (typeof value === 'boolean') return value ? 'True' : 'False';
      return String(value);
    });
    assert.deepEqual(csv[index + 1], fields, name + ' CSV mismatch at row ' + (index + 1));
  });
}

assert.match(read('README.md'), /Twiggy Genie dataset/);
export const restaurants = z.array(restaurant).length(120).parse(JSON.parse(read('restaurants.json')));
export const dishes = z.array(dish).length(3000).parse(JSON.parse(read('dishes.json')));
export const intents = sampleIntents.length(40).parse(JSON.parse(read('intents.json')));
checkCsv('restaurants', restaurants);
checkCsv('dishes', dishes);

const menus = new Map<string, number>();
const snapshot: Record<string, Record<string, number>> = {};
restaurants.forEach((row, index) => {
  assert.equal(row.id, 'R' + String(index + 1).padStart(3, '0'));
  menus.set(row.id, 0);
  const cuisines = snapshot[row.city] ??= {};
  cuisines[row.cuisine] = (cuisines[row.cuisine] ?? 0) + 1;
});
assert.equal(Object.keys(snapshot).length, 6);
assert.deepEqual(snapshot, cities, 'City preview drifted from the archive');
dishes.forEach((row, index) => {
  assert.equal(row.id, 'D' + String(index + 1).padStart(4, '0'));
  const count = menus.get(row.restaurant_id);
  assert.notEqual(count, undefined, 'Orphan ' + row.id);
  menus.set(row.restaurant_id, count! + 1);
});
for (const [id, count] of menus) assert.equal(count, 25, id);
assert.equal(dishes[0]?.restaurant_id, 'R001');
intents.forEach((row, index) => {
  assert.equal(row.id, index + 1);
  assert(Object.hasOwn(snapshot, row.profile.city));
  assert(Object.keys(row.expect).length > 0);
});

const zeroSpice = dishes.filter(row => row.spice_level === 0).length;
const closed = restaurants.filter(row => !row.is_open).length;
const extraText = restaurants.filter(row =>
  row.description !== row.cuisine + ' favourites in ' + row.city + ', cooked fresh.');
assert.equal(zeroSpice, 430);
assert.equal(closed, 9);
assert.deepEqual(extraText.map(row => row.id), ['R007','R023','R041','R058','R077','R096','R111','R118']);
assert.equal(new Set(restaurants.map(r => r.cuisine)).size, 8);
assert.equal(dishes.filter(d => d.jain_friendly).length, 768);
console.log('Verified v1 IDs and CSV parity: 120 restaurants, 6 cities, 3000 dishes, 25 per menu, 40 intents.');
console.log({ zeroSpice, closed, descriptionsWithExtraText: extraText.map(row => row.id) });

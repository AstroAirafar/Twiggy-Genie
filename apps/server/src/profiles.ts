import { profile, type ProfileInput } from '@twiggy/contracts';
import type { Connection } from '@twiggy/db';

const fields = 'address, city, lat, lng, estimated, diet, allergens, budget, version';

export async function readProfile(db: Connection, owner: string, lock = false) {
  const { rows } = await db.query('SELECT ' + fields + ' FROM profiles WHERE owner_id = $1' + (lock ? ' FOR SHARE' : ''), [owner]);
  return rows.length ? profile.parse(rows[0]) : null;
}

export async function saveProfile(db: Connection, owner: string, input: ProfileInput) {
  const { rows } = await db.query(`
    INSERT INTO profiles (owner_id, address, city, lat, lng, estimated, diet, allergens, budget)
    SELECT $1, $2, $3, COALESCE($4, avg(lat)), COALESCE($5, avg(lng)),
           $4::float8 IS NULL, $6, $7, $8
    FROM restaurants WHERE city = $3
    ON CONFLICT (owner_id) DO UPDATE SET
      address = EXCLUDED.address, city = EXCLUDED.city, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
      estimated = EXCLUDED.estimated, diet = EXCLUDED.diet, allergens = EXCLUDED.allergens,
      budget = EXCLUDED.budget, version = profiles.version + 1
    RETURNING ${fields}
  `, [owner, input.address || null, input.city, input.lat, input.lng, input.diet, input.allergens, input.budget]);
  return profile.parse(rows[0]);
}

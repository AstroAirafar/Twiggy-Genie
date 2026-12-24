import { createHash, randomBytes } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request, Response } from 'express';
import type { Connection, Database } from '@twiggy/db';
import type { readConfig } from './config.ts';

export function createAuth(db: Database, config: ReturnType<typeof readConfig>) {
  const baseURL = config.BETTER_AUTH_URL || 'http://' + config.HOST + ':' + config.PORT;
  const origins = [new URL(baseURL).origin];
  if (!config.BETTER_AUTH_URL) {
    origins.push('http://localhost:' + config.PORT);
    if (config.NODE_ENV !== 'production') origins.push('http://127.0.0.1:5173', 'http://localhost:5173');
  }
  const auth = betterAuth({
    database: db.pool,
    baseURL,
    trustedOrigins: origins,
    secret: config.BETTER_AUTH_SECRET,
    emailAndPassword: { enabled: true },
    advanced: { useSecureCookies: baseURL.startsWith('https:') },
  });

  async function identify(req: Request, res: Response) {
    const header = req.get('authorization');
    if (header !== undefined) {
      const id = await resolveBearer(db.pool, header, config.EVAL_TOKEN_TTL_SECONDS);
      return id ? { id, kind: 'evaluation' as const, user: null } : null;
    }
    const { response: session, headers } = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers), returnHeaders: true,
    });
    if (!res.headersSent) for (const cookie of headers.getSetCookie()) res.append('Set-Cookie', cookie);
    if (!session) return null;
    const { rows } = await db.pool.query<{ id: string }>(
      'SELECT id FROM identities WHERE auth_user_id = $1', [session.user.id],
    );
    if (!rows[0]) return null;
    const { name, email } = session.user;
    return { id: rows[0].id, kind: 'browser' as const, user: { name, email } };
  }

  return { auth, identify, origins };
}

function digest(token: string) {
  return createHash('sha256').update(token).digest();
}

export async function issueBearer(db: Connection, owner: string) {
  const token = randomBytes(32).toString('base64url');
  const result = await db.query(`
    INSERT INTO bearer_tokens (owner_id, digest)
    SELECT id, $2 FROM identities WHERE id = $1 AND kind = 'evaluation'
  `, [owner, digest(token)]);
  if (result.rowCount !== 1) throw new Error('Evaluation identity required');
  return token;
}

export async function resolveBearer(db: Connection, authorization: string | undefined, ttlSeconds: number) {
  const token = /^Bearer +([\w-]{43})$/i.exec(authorization ?? '')?.[1];
  if (!token) return null;
  // Check the original issuance time on every lookup, including open stream revalidation.
  const { rows } = await db.query<{ owner_id: string }>(`
    SELECT b.owner_id FROM bearer_tokens b JOIN identities i ON i.id = b.owner_id
    WHERE b.digest = $1 AND i.kind = 'evaluation'
      AND b.created_at + $2::integer * interval '1 second' > now()
  `, [digest(token), ttlSeconds]);
  return rows[0]?.owner_id ?? null;
}

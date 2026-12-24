import { databaseUrl } from '@twiggy/db';
import { z } from 'zod';

const origin = z.url({protocol:/^https?$/}).refine(s => {
  if (!URL.canParse(s)) return false;
  const url = new URL(s);
  return (s === url.origin || s === url.origin + '/') &&
    (url.protocol === 'https:' || ['localhost','127.0.0.1','[::1]'].includes(url.hostname));
}).transform(s => new URL(s).origin);
const limit = z.coerce.number().int().positive().max(2147483647);
const serverConfig = z.object({
  WEATHER_ENABLED: z.enum(['true','false']).optional(),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: origin.optional(),
  MCP_ALLOWED_ORIGINS: z.string().optional().transform(s => s ? s.split(',').map(v => v.trim()) : [])
    .pipe(z.array(origin)),
  TOKEN_REQUESTS_PER_MINUTE: limit.default(120),
  GENIE_REQUESTS_PER_MINUTE: limit.default(60),
  GROUP_INVITE_TTL_SECONDS: limit.default(86400),
  EVAL_TOKEN_TTL_SECONDS: z.string().regex(/^\d+$/).transform(Number)
    .pipe(z.int().positive().max(2147483647)).default(86400),
  ORDER_STEP_MS: z.coerce.number().int().positive().max(2147483647).default(5000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

export function readConfig(env: NodeJS.ProcessEnv) {
  const parsed = serverConfig.safeParse({ ...env, DATABASE_URL:databaseUrl(env),
    HOST:env.HOST || (env.K_SERVICE ? '0.0.0.0' : undefined) });
  if (!parsed.success) {
    const fields = parsed.error.issues.map(issue => issue.path.join('.'));
    throw new Error('Check configuration in .env or the host environment: ' + fields.join(', '));
  }
  if (env.K_SERVICE) {
    if (parsed.data.HOST !== '0.0.0.0' || !parsed.data.BETTER_AUTH_URL?.startsWith('https://')) {
      throw new Error('Cloud Run needs HOST=0.0.0.0 and an HTTPS BETTER_AUTH_URL');
    }
    if (!env.GOOGLE_CLOUD_PROJECT || !env.GOOGLE_CLOUD_LOCATION) {
      throw new Error('Set GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION');
    }
  }
  return parsed.data;
}

export const modelId = (env: NodeJS.ProcessEnv) =>
  z.string().trim().min(1).default('gemini-3.5-flash-lite').parse(env.MODEL_ID);

import { z } from 'zod';

const serverConfig = z.object({
  WEATHER_ENABLED: z.enum(['true','false']).optional(),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url({ protocol: /^https?$/ }).optional(),
  EVAL_TOKEN_TTL_SECONDS: z.string().regex(/^\d+$/).transform(Number)
    .pipe(z.int().positive().max(2147483647)).default(86400),
  ORDER_STEP_MS: z.coerce.number().int().positive().max(2147483647).default(5000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

export function readConfig(env: NodeJS.ProcessEnv) {
  const parsed = serverConfig.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(issue => issue.path.join('.'));
    throw new Error('Check configuration in .env or the host environment: ' + fields.join(', '));
  }
  return parsed.data;
}

export const modelId = (env: NodeJS.ProcessEnv) =>
  z.string().trim().min(1).default('gemini-3.5-flash-lite').parse(env.MODEL_ID);

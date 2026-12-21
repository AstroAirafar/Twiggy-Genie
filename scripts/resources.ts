import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Resolve relative paths from the repository even when Vite runs in apps/web.
export const resourceRoot = resolve(import.meta.dirname, '..', process.env.TWIGGY_RESOURCES || '../Resources');
const envFile = join(resourceRoot, 'Local', 'environment', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

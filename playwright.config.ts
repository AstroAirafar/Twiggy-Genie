import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resourceRoot } from './scripts/resources.ts';

const dev = process.env.TEST_MODE === 'dev';
const baseURL = 'http://127.0.0.1:' + (dev ? 5173 : 3100);

export default defineConfig({
  testDir: 'tests/browser',
  outputDir: existsSync(resourceRoot) ? join(resourceRoot, 'Reports', 'Playwright') : 'test-results',
  use: {
    baseURL,
    channel: process.platform === 'win32' ? 'msedge' : 'chromium',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 940 } } },
    { name: 'mobile', use: { viewport: { width: 360, height: 800 } } },
  ],
  webServer: {
    command: dev ? 'npm run dev' : 'npm start',
    env: { PORT: '3100' },
    url: baseURL,
    timeout: 45_000,
  },
});

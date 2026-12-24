import { connectMcp } from '../../apps/server/src/mcp/client.ts';
import { expect, test } from '@playwright/test';

test('city guide and live service status work in a clean browser', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Bengaluru/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'System online' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('.art')).toHaveJSProperty('complete', true);
  expect(await page.locator('.art').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Next city' }).click();
  await expect(page.locator('h1')).toContainText('Mumbai');
  await page.getByRole('button', { name: 'Hyderabad' }).click();
  await expect(page.getByText(/4 cuisines/)).toBeVisible();
  await page.getByRole('button', { name: 'Explore cuisines' }).click();
  await expect(page.getByRole('dialog')).toContainText('Biryani');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'System online' }).click();
  await expect(page.getByRole('dialog')).toContainText('Connected');
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  expect(await (await request.get('/healthz')).json()).toEqual({ status: 'ok' });
  expect(await (await request.get('/readyz')).json()).toEqual({ status: 'ready', database: 'connected' });
  const token = await request.post('/api/eval/token', {
    data: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 },
  });
  expect(token.status()).toBe(200);
  const result = await token.json();
  expect(result).toEqual({ token: expect.any(String) });
  const owner = await request.get('/api/me', { headers: { Authorization: 'Bearer ' + result.token } });
  expect((await owner.json()).profile.budget).toBe(500);
  expect((await request.post('/mcp')).status()).toBe(401);
  const client = await connectMcp(new URL('/mcp', page.url()), result.token);
  try {
    expect(client.tools).toHaveLength(8);
    const cart = await client.call('view_cart');
    expect(cart.data).toMatchObject({ total: 0, default_budget: 500 });
  } finally {
    await client.close();
  }
  expect(errors).toEqual([]);
});

test('a readiness failure is visible and can be retried', async ({ page }) => {
  await page.route('**/readyz', route => route.fulfill({ status: 503 }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Check connection' }).click();
  await expect(page.getByRole('dialog')).toContainText('Unavailable');
  await page.unroute('**/readyz');
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByRole('dialog')).toContainText('Connected');
});

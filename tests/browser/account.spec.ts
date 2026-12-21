import { expect, test, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { resourceRoot } from '../../scripts/resources.ts';

const person = (name: string) => ({
  name, email: name.toLowerCase() + '.' + randomUUID().slice(0, 8) + '@example.test',
  password: randomBytes(16).toString('hex'),
});

async function screen(page: Page, step: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (step === 'login' || step === 'signup') {
    const overlap = await page.locator('.poster').evaluate(element => {
      const text = element.querySelector('p')!.getBoundingClientRect();
      const image = element.querySelector('img')!.getBoundingClientRect();
      return text.bottom > image.top + 1 && text.right > image.left + 1;
    });
    expect(overlap).toBe(false);
  }
  if (process.env.CAPTURE_PHASE2 === '1') {
    const path = join(resourceRoot, 'Screenshots', 'Phase2', test.info().project.name + '-' + step + '.png');
    await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  }
}

async function register(page: Page, account: ReturnType<typeof person>, capture = false) {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign up' }).click();
  await expect(page.getByRole('heading', { name: 'Create account' })).toBeVisible();
  if (capture) await screen(page, 'signup');
  await page.getByLabel('Name', { exact: true }).fill(account.name);
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Set up your profile' })).toBeVisible();
}

test('signup, delivery and preferences, edit, reload, logout and login', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const account = person('Asha');
  await register(page, account, true);
  const save = page.getByRole('button', { name: 'Save profile' });
  await page.getByRole('combobox').selectOption('Mumbai');
  await page.getByLabel('Delivery address').fill('12 Garden Road, Bandra');
  await page.getByLabel('Jain').check();
  await page.getByLabel('Peanut').check();
  await page.getByLabel('Tree nut').check();
  await page.getByLabel('Default budget').fill('500');
  await screen(page, 'onboarding');
  await page.getByLabel('Latitude').fill('19');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('both coordinates');
  await page.getByLabel('Latitude').clear();
  await save.click();
  await expect(page.getByRole('status')).toHaveText(/Profile saved/);
  await expect(page.getByText(/Estimated location/)).toBeVisible();
  await expect(page.getByText('Peanut, Tree nut')).toBeVisible();
  await page.reload();
  await expect(page.getByText('₹500')).toBeVisible();
  await page.getByRole('link', { name: 'Edit profile' }).click();
  await expect(page.getByLabel('Latitude')).toHaveValue('');
  await page.getByLabel('Delivery address').fill('8 Sea View Lane, Bandra');
  await page.getByLabel('Eggetarian').check();
  await page.getByLabel('Tree nut').uncheck();
  await page.getByLabel('Default budget').fill('625');
  await context.setGeolocation({ latitude: 19.055, longitude: 72.825 });
  await context.grantPermissions(['geolocation']);
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(page.getByLabel('Latitude')).toHaveValue('19.055');
  await page.getByLabel('Longitude').fill('72.828');
  await screen(page, 'edit');
  await save.click();
  await expect(page.getByText('19.05500, 72.82800')).toBeVisible();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();
  await page.goto('/#profile');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await screen(page, 'login');
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill('wrong-password');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('8 Sea View Lane, Bandra, Mumbai')).toBeVisible();
  await expect(page.getByText('Eggetarian')).toBeVisible();
  await expect(page.getByText('Peanut', { exact: true })).toBeVisible();
  await expect(page.getByText('₹625')).toBeVisible();
  await screen(page, 'profile');
  expect(errors).toEqual([]);
});

test('independent browser contexts retain separate profiles and sessions', async ({ page, browser, baseURL }) => {
  const second = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  try {
    const other = await second.newPage();
    await Promise.all([register(page, person('Dev')), register(other, person('Mira'))]);
    await page.getByRole('combobox').selectOption('Pune');
    await page.getByLabel('Vegetarian').check();
    await other.getByRole('combobox').selectOption('Chennai');
    await other.getByLabel('Non-veg').check();
    await other.getByLabel('Soy').check();
    for (const client of [page, other]) {
      await client.getByRole('button', { name: 'Save profile' }).click();
      await expect(client.getByText('No budget set')).toBeVisible();
    }
    await page.reload();
    await expect(page.getByText('None recorded')).toBeVisible();
    await expect(page.locator('dd').first()).toHaveText('Pune');
    await page.getByRole('button', { name: 'Log out' }).click();
    await other.reload();
    await expect(other.locator('dd').first()).toHaveText('Chennai');
    await expect(other.getByText('Soy')).toBeVisible();
    await expect(other.getByText('Non-veg')).toBeVisible();
  } finally {
    await second.close();
  }
});

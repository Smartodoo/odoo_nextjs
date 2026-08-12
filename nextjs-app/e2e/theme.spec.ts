import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo, callKw, drainRevalidationOutbox,
  getConfigParam, setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

/**
 * The theming loop, end to end (shadcn/tweakcn model): change the primary in
 * the composer, publish, the PUBLIC page's CSS variables change; a draft alone
 * changes nothing. And the dark-mode toggle flips `.dark` on the public page,
 * swapping the palette client-side. Asserts computed CSS variables, never class
 * names on content — the feature is "same markup, different variables".
 */

const ORIGINS_PARAM = 'website_api.allowed_origins';
const SECRET_PARAM = 'website_api.revalidate_secret';
const REVALIDATE_SECRET = process.env.REVALIDATE_SECRET ?? 'dev-secret';
const EDITOR_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const EDITOR_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';
const NEW_PRIMARY = 'oklch(0.55 0.22 20)';

let odoo: APIRequestContext;
let originalOrigins: string | false;
let originalSecret: string | false;

async function signIn(page: Page, login: string, password: string) {
  await page.goto('/login');
  await page.getByTestId('login-input').fill(login);
  await page.getByTestId('password-input').fill(password);
  await page.getByTestId('login-submit').click();
  await expect.poll(() => page.evaluate(async () =>
    Boolean((await (await fetch('/api/v1/me', { cache: 'no-store', credentials: 'same-origin' })).json())?.data?.authenticated),
  ), { timeout: 15_000 }).toBe(true);
}

const cssVar = (page: Page, name: string) =>
  page.evaluate((variable) =>
    getComputedStyle(document.documentElement).getPropertyValue(variable).trim(), name);

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);
  await setConfigParam(odoo, 'website_api.revalidate_url', `${BASE_URL}/api/revalidate`);
  originalSecret = await getConfigParam(odoo, SECRET_PARAM);
  await setConfigParam(odoo, SECRET_PARAM, REVALIDATE_SECRET);
  // Start from NO theme record so the suite measures the default, then purge
  // the tag through the real outbox (the build may have prerendered a
  // developer's tried-on theme).
  const themeIds = await callKw<number[]>(odoo, 'website_api.theme', 'search', [[]]);
  if (themeIds.length) await callKw(odoo, 'website_api.theme', 'unlink', [themeIds]);
  await callKw(odoo, 'website_api.revalidation_outbox', 'enqueue', [['theme']]);
  await drainRevalidationOutbox(odoo);
});

test.afterAll(async () => {
  const ids = await callKw<number[]>(odoo, 'website_api.theme', 'search', [[]]);
  if (ids.length) await callKw(odoo, 'website_api.theme', 'unlink', [ids]);
  await drainRevalidationOutbox(odoo);
  await setConfigParam(odoo, ORIGINS_PARAM, originalOrigins === false ? null : originalOrigins);
  await setConfigParam(odoo, SECRET_PARAM, originalSecret === false ? null : originalSecret);
  await odoo.dispose();
});

test('publishing a new primary restyles the public site; a draft alone does not', async ({ page, browser }) => {
  await signIn(page, EDITOR_LOGIN, EDITOR_PASSWORD);
  await page.goto('/editor/theme');
  await expect(page.getByTestId('theme-panel')).toBeVisible();

  const anonymous = await browser.newContext();
  const publicPage = await anonymous.newPage();
  await publicPage.goto('/');
  const before = await cssVar(publicPage, '--primary');
  expect(before).not.toBe(NEW_PRIMARY);

  await page.getByTestId('color-primary').fill(NEW_PRIMARY);
  await expect(page.getByTestId('theme-status')).toHaveText('Saved', { timeout: 10_000 });

  // Draft saved, NOT published: the public page must be unchanged.
  await publicPage.reload();
  expect(await cssVar(publicPage, '--primary')).toBe(before);

  await page.getByTestId('theme-publish').click();
  await expect(page.getByTestId('theme-status')).toHaveText('Published');
  await drainRevalidationOutbox(odoo);

  await expect.poll(async () => {
    await publicPage.reload();
    return cssVar(publicPage, '--primary');
  }, { timeout: 15_000 }).toBe(NEW_PRIMARY);
  await anonymous.close();
});

test('the dark-mode toggle flips .dark and swaps the palette on the public page', async ({ browser }) => {
  const anonymous = await browser.newContext({ colorScheme: 'light' });
  const publicPage = await anonymous.newPage();
  await publicPage.goto('/');

  // Default (light) background is white.
  expect(await cssVar(publicPage, '--background')).toBe('oklch(1.00 0 0)');
  await expect(publicPage.locator('html')).not.toHaveClass(/\bdark\b/);

  // Cycle the toggle (light -> dark -> system) until it reads 'dark'.
  const toggle = publicPage.getByTestId('dark-toggle');
  await expect(toggle).toBeVisible();
  for (let i = 0; i < 3 && (await toggle.getAttribute('data-choice')) !== 'dark'; i += 1) {
    await toggle.click();
  }
  expect(await toggle.getAttribute('data-choice')).toBe('dark');

  await expect(publicPage.locator('html')).toHaveClass(/\bdark\b/);
  // The .dark block overrides the colour variables; background is now near-black.
  expect(await cssVar(publicPage, '--background')).toBe('oklch(0.20 0 0)');
  const bodyBg = await publicPage.evaluate(() => getComputedStyle(document.body).backgroundColor);
  // oklch(0.20 0 0) renders as a dark grey, far from white.
  expect(bodyBg).not.toBe('rgb(255, 255, 255)');
  await anonymous.close();
});

test('the theme endpoints refuse non-editors', async ({ page }) => {
  const anonymous = await page.request.get('/api/v1/composer/theme');
  expect(anonymous.status()).toBe(401);
  const put = await page.request.put('/api/v1/composer/theme', { data: { tokens: {} } });
  expect([401, 403]).toContain(put.status());
});

test('the public theme read is cacheable and well-formed', async ({ request }) => {
  const response = await request.get('/api/v1/theme');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control'] ?? '').not.toContain('no-store');
  const body = await response.json();
  expect(body.data.tokens.light.primary).toMatch(/^oklch\(/);
  expect(body.data.tokens.dark.background).toMatch(/^oklch\(/);
});

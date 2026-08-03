import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo, callKw, drainRevalidationOutbox,
  getConfigParam, setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

/**
 * The theming loop, end to end: pick a preset in the composer, publish,
 * the PUBLIC page's computed styles change; a draft alone changes nothing.
 * Asserts computed CSS values, never class names - the whole feature is
 * "the same markup, different variables".
 */

const ORIGINS_PARAM = 'website_api.allowed_origins';
const SECRET_PARAM = 'website_api.revalidate_secret';
const REVALIDATE_SECRET = process.env.REVALIDATE_SECRET ?? 'dev-secret';
const EDITOR_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const EDITOR_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';

let odoo: APIRequestContext;
let originalOrigins: string | false;
let originalSecret: string | false;
let themeIds: number[] = [];

async function signIn(page: Page, login: string, password: string) {
  await page.goto('/login');
  await page.getByTestId('login-input').fill(login);
  await page.getByTestId('password-input').fill(password);
  await page.getByTestId('login-submit').click();
  await expect.poll(() => page.evaluate(async () =>
    Boolean((await (await fetch('/api/v1/me', { cache: 'no-store', credentials: 'same-origin' })).json())?.data?.authenticated),
  ), { timeout: 15_000 }).toBe(true);
}

const headerBg = (page: Page) =>
  page.getByTestId('site-header').evaluate((el) => getComputedStyle(el).backgroundColor);

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);
  await setConfigParam(odoo, 'website_api.revalidate_url', `${BASE_URL}/api/revalidate`);
  // The outbox drain signs its POST with this secret; if the developer's DB
  // stores a different one, the receiver rejects the purge and the publish
  // test times out for reasons unrelated to theming.
  originalSecret = await getConfigParam(odoo, SECRET_PARAM);
  await setConfigParam(odoo, SECRET_PARAM, REVALIDATE_SECRET);
  // Start from NO theme record: the suite must find the default, and
  // teardown restores that state.
  themeIds = await callKw<number[]>(odoo, 'website_api.theme', 'search', [[]]);
  if (themeIds.length) await callKw(odoo, 'website_api.theme', 'unlink', [themeIds]);
  // The suite BUILDS before this hook runs, so pages were prerendered with
  // whatever theme was published at build time - e.g. the dark preset a
  // developer just tried in /editor/theme, which happens to be this spec's
  // TARGET colour and turns "did it change" into a coin toss. Purge the tag
  // through the real outbox so the first measurement is the default theme.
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

test('publishing a preset restyles the public site; a draft alone does not', async ({ page, browser }) => {
  await signIn(page, EDITOR_LOGIN, EDITOR_PASSWORD);
  await page.goto('/editor/theme');
  await expect(page.getByTestId('theme-panel')).toBeVisible();

  const anonymous = await browser.newContext();
  const publicPage = await anonymous.newPage();
  await publicPage.goto('/');
  const before = await headerBg(publicPage);

  // A DARK preset so the change is unmistakable in computed styles.
  await page.getByTestId('preset-default-light-2').click();
  await page.getByTestId('color-o-color-4').fill('#191a1e'); // cc1 bg -> dark
  await page.getByTestId('btn-secondary-style').selectOption('fill');
  await expect(page.getByTestId('theme-status')).toHaveText('Saved', { timeout: 10_000 });

  // Draft saved, NOT published: the public page must be unchanged.
  await publicPage.reload();
  expect(await headerBg(publicPage)).toBe(before);

  await page.getByTestId('theme-publish').click();
  await expect(page.getByTestId('theme-status')).toHaveText('Published');
  await drainRevalidationOutbox(odoo);

  await expect.poll(async () => {
    await publicPage.reload();
    return headerBg(publicPage);
  }, { timeout: 15_000 }).not.toBe(before);
  // rgb(25, 26, 30) is #191A1E - the value we set, resolved through the
  // cc derivation and served to an anonymous visitor.
  expect(await headerBg(publicPage)).toBe('rgb(25, 26, 30)');
  // default-light-2's o-color-2 is #FFE2EF. The selected secondary fill
  // style must reach the public CSS independently from the primary style.
  // Asserted on the tokens rather than a rendered button: page content is
  // editor-owned now and no block is guaranteed to carry a secondary
  // button — but the variable and the <body> attribute the buttons consume
  // must be present for ANY page that renders one.
  expect(await publicPage.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--o-cc1-btn-secondary').trim(),
  )).toBe('#FFE2EF');
  expect(await publicPage.evaluate(() =>
    document.body.getAttribute('data-btn-secondary-style'),
  )).toBe('fill');
  await anonymous.close();
});

test('published v2 tokens reach the public page as CSS variables', async ({ page, browser }) => {
  // Tokens v2 (spec 2026-08-03): density and type scale chosen in the panel
  // must land on the anonymous visitor's <html> — that is the whole feature.
  await signIn(page, EDITOR_LOGIN, EDITOR_PASSWORD);
  await page.goto('/editor/theme');
  await expect(page.getByTestId('theme-panel')).toBeVisible();

  await page.getByTestId('spacing-density').selectOption('compact');
  await page.getByTestId('type-scale').selectOption('display');
  await page.getByTestId('heading-weight').selectOption('semibold');
  await expect(page.getByTestId('theme-status')).toHaveText('Saved', { timeout: 10_000 });
  await page.getByTestId('theme-publish').click();
  await expect(page.getByTestId('theme-status')).toHaveText('Published');
  await drainRevalidationOutbox(odoo);

  const anonymous = await browser.newContext();
  const publicPage = await anonymous.newPage();
  const cssVar = (name: string) =>
    publicPage.evaluate(
      (variable) => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(),
      name,
    );
  await expect.poll(async () => {
    await publicPage.goto('/');
    return cssVar('--theme-heading-weight');
  }, { timeout: 15_000 }).toBe('600');
  expect(await cssVar('--section-py')).toBe('clamp(3rem, 6vw, 4.5rem)');
  expect(await cssVar('--type-display')).toBe('clamp(2.75rem, 7vw, 5.75rem)');
  // And the variables must be CONSUMED: the hero's vertical padding at the
  // compact density is strictly below the editorial minimum of 5rem = 80px.
  const heroPad = await publicPage.evaluate(() => {
    const hero = document.querySelector('.py-section, .py-section-tight');
    return hero ? parseFloat(getComputedStyle(hero).paddingTop) : null;
  });
  expect(heroPad).not.toBeNull();
  expect(heroPad!).toBeLessThan(80);
  await anonymous.close();
});

test('the theme endpoints refuse non-editors', async ({ page }) => {
  const anonymous = await page.request.get('/api/v1/composer/theme');
  expect(anonymous.status()).toBe(401);
  const put = await page.request.put('/api/v1/composer/theme', {
    data: { tokens: {} } });
  expect([401, 403]).toContain(put.status());
});

test('the public theme read is cacheable and well-formed', async ({ request }) => {
  const response = await request.get('/api/v1/theme');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control'] ?? '').not.toContain('no-store');
  const body = await response.json();
  expect(body.data.tokens.colors['o-color-1']).toMatch(/^#[0-9A-F]{6}$/i);
});

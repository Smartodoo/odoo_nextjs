import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  authenticatedOdoo,
  createProduct,
  deleteProductsByName,
  deleteRedirectsMatching,
  drainRevalidationOutbox,
  getConfigParam,
  setConfigParam,
  writeProduct,
} from './odoo';
import { BASE_URL } from '../playwright.config';

const PREFIX = 'E2E Catalog';
const REVALIDATE_URL_PARAM = 'website_api.revalidate_url';

let odoo: APIRequestContext;
let productId: number;
let originalRevalidateUrl: string | false;

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();

  // /shop and /sitemap.xml are ISR-cached for an hour and were prerendered at
  // build time, i.e. before this fixture existed. They only become correct
  // because Odoo POSTs cache tags after the create below - so the webhook has
  // to point at the server Playwright actually started, not at whatever this
  // machine has stored.
  originalRevalidateUrl = await getConfigParam(odoo, REVALIDATE_URL_PARAM);
  await setConfigParam(odoo, REVALIDATE_URL_PARAM, `${BASE_URL}/api/revalidate`);

  await deleteProductsByName(odoo, PREFIX);
  await deleteRedirectsMatching(odoo, 'e2e-catalog-widget');
  productId = await createProduct(odoo, {
    name: `${PREFIX} Widget`,
    list_price: 42.0,
    is_published: true,
    description_sale: 'A very testable widget.',
    seo_name: 'e2e-catalog-widget',
  });
  // The create queued a sitemap/product-list purge in the outbox. Deliver it
  // now rather than racing the one-minute cron the drain normally runs on.
  await drainRevalidationOutbox(odoo);
});

test.afterAll(async () => {
  await deleteProductsByName(odoo, PREFIX);
  await deleteRedirectsMatching(odoo, 'e2e-catalog-widget');
  await setConfigParam(
    odoo,
    REVALIDATE_URL_PARAM,
    originalRevalidateUrl === false ? null : originalRevalidateUrl,
  );
  await odoo.dispose();
});

test('lists published products on the PLP', async ({ page }) => {
  await page.goto('/shop');
  const grid = page.getByTestId('product-grid');
  // The PLP renders one page of `?limit=24` ordered `id asc` (catalog.py:40 —
  // ascending is what keeps the keyset cursor monotonic), so a product created
  // in beforeAll is always the NEWEST and therefore the LAST. On a database
  // with demo data the 27 seeded products fill that page and the fixture is
  // simply not on it. Asserting the fixture here would only be testing how many
  // products this particular database happens to hold.
  await expect(grid.locator('li').first()).toBeVisible();

  // The fixture's presence in the catalogue is still worth proving, so ask the
  // listing endpoint for the scoped page instead of the front page.
  const listed = await page.request.get(
    `/api/v1/catalog/products?q=${encodeURIComponent(PREFIX)}`);
  expect(listed.status()).toBe(200);
  const names = ((await listed.json()).data.items as { name: string }[])
    .map((item) => item.name);
  expect(names).toContain(`${PREFIX} Widget`);
});

test('renders a product detail page with its anonymous price', async ({ page }) => {
  await page.goto(`/shop/e2e-catalog-widget-${productId}`);
  await expect(page.getByTestId('product-name')).toHaveText(`${PREFIX} Widget`);
  await expect(page.getByTestId('price')).toContainText('42.00');
});

test('emits Product JSON-LD matching the anonymous price', async ({ page }) => {
  await page.goto(`/shop/e2e-catalog-widget-${productId}`);
  const raw = await page.locator('script[type="application/ld+json"]').first().textContent();
  const jsonLd = JSON.parse(raw ?? '{}');
  expect(jsonLd['@type']).toBe('Product');
  // Structured data must match the cacheable render, never a personalised price.
  expect(jsonLd.offers.price).toBe(42);
});

test('publishes a sitemap and a robots policy', async ({ request }) => {
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  expect(await sitemap.text()).toContain(`/shop/e2e-catalog-widget-${productId}`);

  const robots = await request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  const policy = await robots.text();
  // Crawlers must never be pointed at the API or at personalised surfaces.
  for (const path of ['/api/', '/cart', '/checkout', '/account']) {
    expect(policy).toContain(`Disallow: ${path}`);
  }
  expect(policy).toContain('Sitemap:');
});

test('301s an old slug after it is renamed in Odoo', async ({ page }) => {
  await writeProduct(odoo, productId, { seo_name: 'e2e-catalog-widget-renamed' });
  await drainRevalidationOutbox(odoo);

  await expect(async () => {
    const response = await page.goto(`/shop/e2e-catalog-widget-${productId}`);
    // Followed redirect: final URL must be the new slug, not a 404.
    expect(page.url()).toContain('e2e-catalog-widget-renamed');
    expect(response?.status()).toBe(200);

    // ...and it must be a PERMANENT redirect. Landing on the right page is not
    // enough: a 302 tells crawlers to keep indexing the old URL, which is the
    // exact ranking loss this feature exists to prevent.
    const hop = response?.request().redirectedFrom();
    expect(hop, 'the browser was not redirected at all').toBeTruthy();
    expect((await hop!.response())?.status()).toBe(301);
  }).toPass({ timeout: 30_000 });
});

test('does not expose an unpublished product', async ({ page }) => {
  const hiddenId = await createProduct(odoo, {
    name: `${PREFIX} Hidden`, list_price: 5.0, is_published: false, seo_name: 'e2e-hidden',
  });
  const response = await page.goto(`/shop/e2e-hidden-${hiddenId}`);
  expect(response?.status()).toBe(404);
});

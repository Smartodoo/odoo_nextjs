import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  authenticatedOdoo,
  createPage,
  deletePagesBySlug,
  drainRevalidationOutbox,
  getConfigParam,
  pageContent,
  setConfigParam,
  writePage,
} from './odoo';
import { BASE_URL } from '../playwright.config';

const PUBLISHED_SLUG = 'e2e-published';
const DRAFT_SLUG = 'e2e-draft';
const CACHE_SLUG = 'e2e-cache';
const ALL_SLUGS = [PUBLISHED_SLUG, DRAFT_SLUG, CACHE_SLUG];

const REVALIDATE_URL_PARAM = 'website_api.revalidate_url';
const REVALIDATE_SECRET = process.env.REVALIDATE_SECRET ?? 'dev-secret';

let odoo: APIRequestContext;
let publishedPageId: number;
let cachePageId: number;
let originalRevalidateUrl: string | false;

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();

  // Aim the webhook at the server Playwright actually started. The developer's
  // stored value points at port 3000, which on a typical machine belongs to some
  // other project's dev server — the POST would land there and this suite would
  // "prove" revalidation against an app it has never built.
  originalRevalidateUrl = await getConfigParam(odoo, REVALIDATE_URL_PARAM);
  await setConfigParam(odoo, REVALIDATE_URL_PARAM, `${BASE_URL}/api/revalidate`);

  await deletePagesBySlug(odoo, ALL_SLUGS);

  publishedPageId = await createPage(odoo, {
    name: 'E2E Published',
    slug: PUBLISHED_SLUG,
    is_published: true,
    published_json: pageContent([
      { type: 'hero', props: { title: 'Published by Odoo', subtitle: 'Rendered by Next.js' } },
      // rich_text carries `html`, not `text`. With `text` the block parses to
      // empty html and renders NOTHING, so the assertion below could never pass.
      { type: 'rich_text', props: { html: '<p>First paragraph.</p><p>Second paragraph.</p>' } },
    ]),
  });

  await createPage(odoo, {
    name: 'E2E Draft',
    slug: DRAFT_SLUG,
    is_published: false,
    draft_json: pageContent([{ type: 'hero', props: { title: 'TOP SECRET DRAFT' } }]),
  });

  cachePageId = await createPage(odoo, {
    name: 'E2E Cache',
    slug: CACHE_SLUG,
    is_published: true,
    published_json: pageContent([{ type: 'hero', props: { title: 'Cache Version One' } }]),
  });
  // These creates queued page/sitemap purges in the outbox. Deliver them now
  // rather than racing the one-minute cron the drain normally runs on.
  await drainRevalidationOutbox(odoo);
});

test.afterAll(async () => {
  await deletePagesBySlug(odoo, ALL_SLUGS);
  await setConfigParam(
    odoo,
    REVALIDATE_URL_PARAM,
    originalRevalidateUrl === false ? null : originalRevalidateUrl,
  );
  await odoo.dispose();
});

test('renders a published page authored in Odoo', async ({ page }) => {
  await page.goto(`/${PUBLISHED_SLUG}`);
  await expect(page.getByRole('heading', { name: 'Published by Odoo' })).toBeVisible();
  await expect(page.getByText('Rendered by Next.js')).toBeVisible();
  await expect(page.getByText('First paragraph.')).toBeVisible();
});

test('renders unknown block types as nothing instead of crashing', async ({ page }) => {
  await writePage(odoo, publishedPageId, {
    published_json: pageContent([
      { type: 'hero', props: { title: 'Still Fine' } },
      { type: 'not_a_real_block_type', props: { whatever: true } },
    ]),
  });
  await drainRevalidationOutbox(odoo);
  await expect(async () => {
    await page.goto(`/${PUBLISHED_SLUG}`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Still Fine' })).toBeVisible();
  }).toPass({ timeout: 30_000 });
});

test('does not expose an unpublished draft', async ({ page }) => {
  const response = await page.goto(`/${DRAFT_SLUG}`);
  expect(response?.status()).toBe(404);
  await expect(page.getByText('TOP SECRET DRAFT')).toHaveCount(0);
});

test('propagates an Odoo edit to the rendered page via revalidation', async ({ page }) => {
  await page.goto(`/${PUBLISHED_SLUG}`);

  await writePage(odoo, publishedPageId, {
    published_json: pageContent([{ type: 'hero', props: { title: 'Updated In Odoo' } }]),
  });
  await drainRevalidationOutbox(odoo);

  // The drain POSTs to /api/revalidate, which calls revalidateTag. Still poll
  // rather than assert once: delivery is synchronous now, but Next rebuilding
  // the entry is not.
  await expect(async () => {
    await page.goto(`/${PUBLISHED_SLUG}`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Updated In Odoo' })).toBeVisible();
  }).toPass({ timeout: 30_000 });
});

/**
 * The polling test above proves content eventually propagates, but it cannot
 * distinguish a real cache purge from stale-while-revalidate: a soft
 * invalidation also goes green, just one page load later. This test pins the
 * semantics down by driving the receiver directly with the webhook muted, so
 * every cache transition is observed rather than raced.
 */
test('purges the cached render immediately rather than serving one more stale hit', async ({
  page,
  request,
}) => {
  await setConfigParam(odoo, REVALIDATE_URL_PARAM, null);
  try {
    // Prime the ISR entry.
    await page.goto(`/${CACHE_SLUG}`);
    await expect(page.getByRole('heading', { name: 'Cache Version One' })).toBeVisible();

    await writePage(odoo, cachePageId, {
      published_json: pageContent([{ type: 'hero', props: { title: 'Cache Version Two' } }]),
    });

    // No webhook fired, so the old render must still be served. If this fails the
    // route is not cached at all and every other cache assertion here is vacuous.
    await page.goto(`/${CACHE_SLUG}`);
    await expect(page.getByRole('heading', { name: 'Cache Version One' })).toBeVisible();

    const response = await request.post('/api/revalidate', {
      headers: { 'X-Revalidate-Secret': REVALIDATE_SECRET },
      data: { tags: [`page:${CACHE_SLUG}`] },
    });
    expect(response.status()).toBe(200);

    // The FIRST load after revalidation must already be fresh. A named cache
    // profile such as revalidateTag(tag, 'max') would serve the old render once
    // more and only refresh on the load after this one.
    await page.goto(`/${CACHE_SLUG}`);
    await expect(page.getByRole('heading', { name: 'Cache Version Two' })).toBeVisible();
  } finally {
    await setConfigParam(odoo, REVALIDATE_URL_PARAM, `${BASE_URL}/api/revalidate`);
  }
});

test('rejects a revalidation request that does not carry the shared secret', async ({ request }) => {
  const response = await request.post('/api/revalidate', {
    headers: { 'X-Revalidate-Secret': 'wrong-secret' },
    data: { tags: [`page:${CACHE_SLUG}`] },
  });
  expect(response.status()).toBe(401);
});

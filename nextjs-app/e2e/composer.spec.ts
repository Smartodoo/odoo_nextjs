import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo,
  callKw,
  createPortalUser,
  deleteUsersByLogin,
  getConfigParam,
  setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

/**
 * The composer, driven as a user drives it.
 *
 * The load-bearing test here is the DENIAL: everything else is convenience,
 * but a non-editor reaching the draft is the whole security boundary of the
 * feature. It is first on purpose.
 *
 * Note these specs edit the SEEDED homepage and restore it in afterAll. The
 * seed helper deliberately never overwrites an existing page
 * (models/website_block.py `_seed_default_pages`), so a failed restore does
 * NOT self-heal on the next `-u website_api` — it would leave the edit as the
 * live homepage indefinitely.
 */

const PORTAL_LOGIN = 'e2e-composer-portal@example.com';
const PORTAL_PASSWORD = 'composer-portal-pw-1';
const EDITOR_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const EDITOR_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';

const ORIGINS_PARAM = 'website_api.allowed_origins';
// Must match the PREVIEW_SECRET the Next server was started with, or the
// live-preview test fails on the token signature rather than on the feature.
const PREVIEW_PARAM = 'website_api.preview_secret';
const PREVIEW_SECRET = process.env.PREVIEW_SECRET ?? 'dev-preview-secret';

let odoo: APIRequestContext;
let originalOrigins: string | false;
let originalPreviewSecret: string | false;
let originalDraft: unknown;
let originalPublished: unknown;
let originalVersion: number;
let pageId: number;

async function signIn(page: Page, login: string, password: string) {
  await page.goto('/login');
  await page.getByTestId('login-input').fill(login);
  await page.getByTestId('password-input').fill(password);
  await page.getByTestId('login-submit').click();
  // Wait for the SESSION, not for the click. Navigating on to /editor before
  // Odoo has minted the cookie makes the editor load anonymously and render
  // the denied screen — which would fail the editor tests and, worse, pass
  // the denial test for entirely the wrong reason.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const response = await fetch('/api/v1/me', {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          const body = await response.json();
          return Boolean(body?.data?.authenticated);
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
}

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  // Pin the origin allowlist to the port Playwright actually started, rather
  // than inheriting whatever this machine has stored. Every login here posts
  // from BASE_URL, and an allowlist pointing elsewhere rejects it with
  // "Origin not allowed" — which looks exactly like a broken editor guard.
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);
  originalPreviewSecret = await getConfigParam(odoo, PREVIEW_PARAM);
  await setConfigParam(odoo, PREVIEW_PARAM, PREVIEW_SECRET);

  await deleteUsersByLogin(odoo, PORTAL_LOGIN);
  await createPortalUser(odoo, {
    name: 'E2E Composer Portal',
    login: PORTAL_LOGIN,
    email: PORTAL_LOGIN,
    password: PORTAL_PASSWORD,
  });

  const [home] = await callKw<
    { id: number; draft_json: unknown; published_json: unknown; published_version: number }[]
  >(odoo, 'website_api.block_page', 'search_read', [
    [['slug', '=', 'home']],
    ['draft_json', 'published_json', 'published_version'],
  ]);
  pageId = home.id;
  originalDraft = home.draft_json;
  originalPublished = home.published_json;
  originalVersion = home.published_version;
});

test.afterAll(async () => {
  // Restore byte-for-byte, including published_version: it is a cache key, and
  // handing back a different one than we found is a silent change to every
  // consumer keyed on it.
  await callKw(odoo, 'website_api.block_page', 'write', [
    [pageId],
    {
      draft_json: originalDraft,
      published_json: originalPublished,
      published_version: originalVersion,
    },
  ]);
  await deleteUsersByLogin(odoo, PORTAL_LOGIN);
  // Pages the CMS-loop spec created through the UI.
  const created = await callKw<number[]>(odoo, 'website_api.block_page', 'search', [
    [['slug', 'like', 'e2e-cms-%']],
  ]);
  if (created.length) await callKw(odoo, 'website_api.block_page', 'unlink', [created]);
  await setConfigParam(odoo, ORIGINS_PARAM, originalOrigins === false ? null : originalOrigins);
  await setConfigParam(
    odoo, PREVIEW_PARAM, originalPreviewSecret === false ? null : originalPreviewSecret);
  await odoo.dispose();
});

test('an authenticated NON-editor cannot reach the composer', async ({ page }) => {
  await signIn(page, PORTAL_LOGIN, PORTAL_PASSWORD);
  await page.goto('/editor/home');

  await expect(page.getByTestId('editor-denied')).toBeVisible();
  await expect(page.getByTestId('editor-shell')).toHaveCount(0);

  // The UI state is not the boundary — Odoo is. Assert the API refuses this
  // session too, so a future redesign of the denied screen cannot quietly
  // turn a 403 into a rendered draft.
  const draft = await page.evaluate(async () => {
    const response = await fetch('/api/v1/pages/home/draft', {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    return { status: response.status, body: await response.json() };
  });
  expect(draft.status).toBe(403);
  expect(draft.body?.error?.code).toBe('forbidden');
  // 'forbidden', NOT 'csrf_failed': the CSRF guard answers 403 for a missing
  // cookie too, so asserting only the status would pass without the
  // authorization check ever running.
});

test('an anonymous visitor cannot reach the composer', async ({ page }) => {
  await page.goto('/editor/home');
  await expect(page.getByTestId('editor-denied')).toBeVisible();
  await expect(page.getByTestId('editor-shell')).toHaveCount(0);
});

test.describe('as an editor', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, EDITOR_LOGIN, EDITOR_PASSWORD);
    await page.goto('/editor/home');
    await expect(page.getByTestId('editor-shell')).toBeVisible();
  });

  test('loads the seeded homepage draft', async ({ page }) => {
    // editor-slug lives on the /editor PICKER, not the shell — assert what
    // this page actually renders.
    await expect(page.getByTestId('editor-version')).toContainText('published');
    // The homepage is LIVE content the editor changes at will, so the spec
    // must not pin a block count. Assert against the draft the API serves:
    // every block the server holds gets a card, and there is at least one.
    const draft = await page.request.get('/api/v1/pages/home/draft');
    const body = await draft.json();
    const blockCount = body.data.draft.blocks.length;
    expect(blockCount).toBeGreaterThan(0);
    await expect(page.getByTestId('block-card')).toHaveCount(blockCount);
    // Case-insensitive: the card shows a humanised label ("Hero"), not the
    // raw block type key.
    await expect(page.getByTestId('block-type').first()).toContainText(/hero/i);
  });

  test('reordering persists across a reload', async ({ page }) => {
    const typesBefore = await page.getByTestId('block-type').allInnerTexts();

    // Move the SECOND block up, so the first two swap.
    await page.getByTestId('block-down').first().click();
    await expect(page.getByTestId('editor-dirty')).toBeVisible();

    const expected = [typesBefore[1], typesBefore[0], ...typesBefore.slice(2)];
    await expect(page.getByTestId('block-type')).toHaveText(expected);

    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId('editor-shell')).toBeVisible();
    await expect(page.getByTestId('block-type')).toHaveText(expected);
  });

  test('a draft edit does NOT change the public page until publish', async ({ page }) => {
    // The previous spec reorders and SAVES, so "first block" is whatever the
    // swap left there — not guaranteed to have a Title field. Edit the hero
    // specifically, wherever it now sits.
    const heroCard = page.getByTestId('block-card').filter({ hasText: /hero/i }).first();
    await heroCard.getByTestId('block-edit').click();
    await expect(page.getByTestId('block-form')).toBeVisible();

    const marker = `E2E Draft Only ${Date.now()}`;
    const title = page.getByTestId('block-form').getByLabel(/title/i).first();
    await title.fill(marker);
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);

    // The whole point of the draft/published split: saving publishes nothing.
    const response = await page.request.get('/api/v1/pages/home');
    const body = await response.json();
    expect(JSON.stringify(body.data.blocks)).not.toContain(marker);
  });

  test('an inserted preset passes server validation on save', async ({ page }) => {
    // THE twin-parity check for presets: the save round-trips through
    // Python validate_content, so a preset that drifts from the server
    // contract (a bad prop, an over-cap string, a hard-coded image) fails
    // here instead of in an author's hands.
    const before = await page.getByTestId('block-card').count();

    await page.getByTestId('preset-product-launch').click();
    await expect(page.getByTestId('block-card')).toHaveCount(before + 4);
    await expect(page.getByTestId('editor-dirty')).toBeVisible();

    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);
    await expect(page.getByTestId('editor-error')).toHaveCount(0);
    await expect(page.getByTestId('editor-message')).toContainText('Draft saved');
  });

  test('the whole CMS loop: create a page, insert a preset, publish, public', async ({ page }) => {
    const slug = `e2e-cms-${Date.now()}`;
    await page.goto('/editor');
    await expect(page.getByTestId('pages-screen')).toBeVisible();
    // The list shows existing pages (the seeded homepage at minimum).
    await expect(page.getByTestId('page-row-home')).toBeVisible();

    await page.getByTestId('new-page-name').fill('E2E CMS Page');
    await page.getByTestId('new-page-slug').fill(slug);
    await page.getByTestId('new-page-create').click();

    // Creation routes straight into the composer for the new page.
    await expect(page.getByTestId('editor-shell')).toBeVisible();
    await expect(page.getByTestId('editor-empty')).toBeVisible();

    await page.getByTestId('preset-story').click();
    await expect(page.getByTestId('block-card')).toHaveCount(4);
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);
    await page.getByTestId('editor-publish').click();
    await expect(page.getByTestId('editor-version')).toContainText('v1 published');

    // A brand-new page was never cached, so the public render is fresh.
    const response = await page.request.get(`/api/v1/pages/${slug}`);
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(JSON.stringify(body.data.blocks)).toContain('Say the one thing');
  });

  test('typing on the canvas edits the block and survives the save', async ({ page }) => {
    await page.getByTestId('editor-live-preview').click();
    const frame = page.frameLocator('[data-testid="editor-preview-frame"]');
    await expect(frame.getByTestId('draft-preview')).toBeVisible({ timeout: 15_000 });

    // Click the hero ON THE PAGE: the matching card must expand.
    const heroTitle = frame.locator('[data-block-id] [data-editable="title"]').first();
    await heroTitle.click();
    await expect(page.getByTestId('block-form')).toBeVisible();

    // Type in place; the bridge posts each input into the editor's state.
    const marker = `E2E Canvas ${Date.now()}`;
    await heroTitle.fill(marker);
    await expect(page.getByTestId('editor-dirty')).toBeVisible();
    // The side form is the same state — it must show the canvas text.
    await expect(page.getByTestId('block-form').getByLabel(/title/i).first()).toHaveValue(marker);

    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);
    const draft = await page.request.get('/api/v1/pages/home/draft');
    expect(JSON.stringify((await draft.json()).data.draft.blocks)).toContain(marker);
  });

  test('the live preview pane renders the saved draft through the real page route', async ({ page }) => {
    await page.getByTestId('editor-live-preview').click();
    const frame = page.frameLocator('[data-testid="editor-preview-frame"]');
    // The pane walked /api/draft/enable: token verified, editor group
    // re-checked against Odoo, draft cookie set — the amber draft banner is
    // the page route's own draft branch rendering inside the iframe.
    await expect(frame.getByTestId('draft-preview')).toBeVisible({ timeout: 15_000 });

    const heroCard = page.getByTestId('block-card').filter({ hasText: /hero/i }).first();
    await heroCard.getByTestId('block-edit').click();
    await expect(page.getByTestId('block-form')).toBeVisible();
    const marker = `E2E Live Preview ${Date.now()}`;
    await page.getByTestId('block-form').getByLabel(/title/i).first().fill(marker);
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);

    // Save reloads the pane; the marker arrives via the production block
    // component, not an editor-side mock.
    await expect(frame.getByText(marker)).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('editor-live-preview').click();
    await expect(page.getByTestId('editor-preview-frame')).toHaveCount(0);
  });

  test('a layout variant chosen in the editor survives save and reload', async ({ page }) => {
    const heroCard = page.getByTestId('block-card').filter({ hasText: /hero/i }).first();
    await heroCard.getByTestId('block-edit').click();
    await expect(page.getByTestId('block-form')).toBeVisible();

    const layout = page.getByTestId('block-form').getByTestId('field-variant');
    await layout.selectOption('split');
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);
    await expect(page.getByTestId('editor-error')).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId('editor-shell')).toBeVisible();
    const reloadedHero = page.getByTestId('block-card').filter({ hasText: /hero/i }).first();
    await reloadedHero.getByTestId('block-edit').click();
    await expect(
      page.getByTestId('block-form').getByTestId('field-variant'),
    ).toHaveValue('split');
  });
});

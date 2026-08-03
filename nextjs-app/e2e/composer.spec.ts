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
  const frame = (page: Page) => page.frameLocator('[data-testid="editor-preview-frame"]');

  const sectionIds = (page: Page) =>
    frame(page)
      .locator('[data-block-id]')
      .evaluateAll((elements) => elements.map((element) => (element as HTMLElement).dataset.blockId));

  test.beforeEach(async ({ page }) => {
    await signIn(page, EDITOR_LOGIN, EDITOR_PASSWORD);
    await page.goto('/editor/home');
    await expect(page.getByTestId('editor-shell')).toBeVisible();
    // The canvas auto-opens (design v2): the amber banner inside the frame is
    // the page route's own draft branch rendering through the preview gate.
    await expect(frame(page).getByTestId('draft-preview')).toBeVisible({ timeout: 20_000 });
  });

  test('the canvas shows the saved draft and the sidebar counts it', async ({ page }) => {
    const draft = await page.request.get('/api/v1/pages/home/draft');
    const body = await draft.json();
    const blockCount = body.data.draft.blocks.length;
    expect(blockCount).toBeGreaterThan(0);
    await expect(page.getByTestId('editor-count')).toContainText(`${blockCount} blocks`);
    await expect(frame(page).locator('[data-block-id]')).toHaveCount(blockCount);
  });

  test('clicking a section on the canvas opens its Customize form', async ({ page }) => {
    await frame(page).locator('[data-block-type="hero"]').first().click();
    await expect(page.getByTestId('tab-customize')).toHaveAttribute('data-on', 'true');
    await expect(page.getByTestId('block-form')).toBeVisible();
    await expect(page.getByTestId('customize-head')).toContainText(/hero/i);
    // The canvas marks the selection with Odoo-style chrome.
    await expect(
      frame(page).locator('[data-block-type="hero"][data-canvas-selected]').first(),
    ).toBeVisible();
  });

  test('moving a block from Customize autosaves and persists', async ({ page }) => {
    const before = await sectionIds(page);
    await frame(page).locator(`[data-block-id="${before[0]}"]`).click();
    await page.getByTestId('customize-down').click();
    await expect(page.getByTestId('editor-message')).toContainText('Draft saved');

    await page.reload();
    await expect(frame(page).getByTestId('draft-preview')).toBeVisible({ timeout: 20_000 });
    const after = await sectionIds(page);
    expect(after[0]).toBe(before[1]);
    expect(after[1]).toBe(before[0]);
  });

  test('undo reverts a structural change and saves the reverted state', async ({ page }) => {
    const before = await sectionIds(page);
    await frame(page).locator(`[data-block-id="${before[0]}"]`).click();
    await page.getByTestId('customize-remove').click();
    await expect(page.getByTestId('editor-count')).toContainText(`${before.length - 1} blocks`);

    await page.getByTestId('editor-undo').click();
    await expect(page.getByTestId('editor-count')).toContainText(`${before.length} blocks`);
    await expect(page.getByTestId('editor-message')).toContainText('Undone');
    // Undo persisted: the server draft holds the restored block again.
    const draft = await page.request.get('/api/v1/pages/home/draft');
    const body = await draft.json();
    expect(body.data.draft.blocks.length).toBe(before.length);
  });

  test('an edit is not public before Save, and IS public after (live-only model)', async ({ page }) => {
    await frame(page).locator('[data-block-type="hero"]').first().click();
    await expect(page.getByTestId('block-form')).toBeVisible();

    const marker = `E2E Live ${Date.now()}`;
    await page.getByTestId('block-form').getByLabel(/title/i).first().fill(marker);
    await expect(page.getByTestId('editor-dirty')).toBeVisible();

    // In-progress edits are the editor's working copy — not public.
    let response = await page.request.get('/api/v1/pages/home');
    expect(JSON.stringify((await response.json()).data.blocks)).not.toContain(marker);

    // Save = live (the Publish button is gone by design).
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-message')).toContainText('live');
    await expect(page.getByTestId('editor-publish')).toHaveCount(0);

    response = await page.request.get('/api/v1/pages/home');
    expect(JSON.stringify((await response.json()).data.blocks)).toContain(marker);
  });

  test('an inserted preset passes server validation on autosave', async ({ page }) => {
    // THE twin-parity check for presets: the autosave round-trips Python
    // validate_content, so preset drift fails here, not in an author's hands.
    const before = await frame(page).locator('[data-block-id]').count();
    await page.getByTestId('tile-preset-product-launch').click();
    await expect(page.getByTestId('editor-message')).toContainText('Draft saved');
    await expect(page.getByTestId('editor-error')).toHaveCount(0);
    await expect(page.getByTestId('editor-count')).toContainText(`${before + 4} blocks`);
  });

  test('typing on the canvas edits the block and survives the save', async ({ page }) => {
    const heroTitle = frame(page)
      .locator('[data-block-type="hero"] [data-editable="title"]')
      .first();
    await heroTitle.click();
    await expect(page.getByTestId('block-form')).toBeVisible();

    const marker = `E2E Canvas ${Date.now()}`;
    await heroTitle.fill(marker);
    await expect(page.getByTestId('editor-dirty')).toBeVisible();
    // Two-way sync: the side form mirrors what was typed on the page.
    await expect(page.getByTestId('block-form').getByLabel(/title/i).first()).toHaveValue(marker);

    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);
    const draft = await page.request.get('/api/v1/pages/home/draft');
    expect(JSON.stringify((await draft.json()).data.draft.blocks)).toContain(marker);
  });

  test('dropping a tile on a canvas drop zone inserts at that position', async ({ page }) => {
    const before = await frame(page).locator('[data-block-id]').count();

    // Synthetic HTML5 drag INSIDE the frame: dragenter builds the Odoo-style
    // dashed zones (one per boundary + one at the end), drop on the first
    // zone inserts before the first section.
    await frame(page).locator('body').evaluate((body) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.setData(
        'application/x-composer',
        JSON.stringify({ kind: 'block', type: 'cta' }),
      );
      body.dispatchEvent(new DragEvent('dragenter', { bubbles: true, dataTransfer }));
      const zone = document.querySelector('.cx-zone') as HTMLElement;
      const rect = zone.getBoundingClientRect();
      zone.dispatchEvent(new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        dataTransfer,
      }));
    });

    await expect(page.getByTestId('editor-message')).toContainText('Draft saved');
    await expect(page.getByTestId('editor-count')).toContainText(`${before + 1} blocks`);
    // The autosave reloaded the canvas: the NEW first section is the CTA.
    await expect(frame(page).locator('[data-block-id]').first())
      .toHaveAttribute('data-block-type', 'cta', { timeout: 15_000 });
  });

  test('a layout variant chosen in the editor survives save and reload', async ({ page }) => {
    await frame(page).locator('[data-block-type="hero"]').first().click();
    await expect(page.getByTestId('block-form')).toBeVisible();
    await page.getByTestId('block-form').getByTestId('field-variant').selectOption('split');
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-dirty')).toHaveCount(0);
    await expect(page.getByTestId('editor-error')).toHaveCount(0);

    await page.reload();
    await expect(frame(page).getByTestId('draft-preview')).toBeVisible({ timeout: 20_000 });
    await frame(page).locator('[data-block-type="hero"]').first().click();
    await expect(
      page.getByTestId('block-form').getByTestId('field-variant'),
    ).toHaveValue('split');
  });

  test('every block type inserts, saves live, and renders publicly', async ({ page }) => {
    // The stress pass: one page carrying ALL 13 block types, driven through
    // the real tiles (each insert autosaves through Odoo validation), then
    // saved live and read back from the public API and the canvas.
    const ALL_TYPES = [
      'hero', 'image_text', 'columns', 'feature_grid', 'stats', 'cta',
      'rich_text', 'testimonials', 'pricing_table', 'faq', 'logo_strip',
      'newsletter', 'product_grid',
    ];
    const slug = `e2e-cms-all-${Date.now()}`;
    await page.goto('/editor');
    await page.getByTestId('new-page-name').fill('E2E All Blocks');
    await page.getByTestId('new-page-slug').fill(slug);
    await page.getByTestId('new-page-create').click();
    await expect(frame(page).getByTestId('draft-preview')).toBeVisible({ timeout: 20_000 });

    for (const [index, type] of ALL_TYPES.entries()) {
      await page.getByTestId('tab-blocks').click();
      await page.getByTestId(`tile-${type}`).click();
      await expect(page.getByTestId('editor-count')).toContainText(`${index + 1} blocks`);
      await expect(page.getByTestId('editor-error')).toHaveCount(0);
    }

    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-version')).toContainText('v1 live');

    const response = await page.request.get(`/api/v1/pages/${slug}`);
    expect(response.status()).toBe(200);
    const body = await response.json();
    const publicTypes = (body.data.blocks as { type: string }[]).map((block) => block.type);
    for (const type of ALL_TYPES) expect(publicTypes).toContain(type);
    // And the canvas renders every one of them as a real section.
    await expect(frame(page).locator('[data-block-id]')).toHaveCount(ALL_TYPES.length, {
      timeout: 15_000,
    });
  });

  test('the whole CMS loop: create a page, insert a preset, publish, public', async ({ page }) => {
    const slug = `e2e-cms-${Date.now()}`;
    await page.goto('/editor');
    await expect(page.getByTestId('pages-screen')).toBeVisible();
    await expect(page.getByTestId('page-row-home')).toBeVisible();

    await page.getByTestId('new-page-name').fill('E2E CMS Page');
    await page.getByTestId('new-page-slug').fill(slug);
    await page.getByTestId('new-page-create').click();

    await expect(page.getByTestId('editor-shell')).toBeVisible();
    await expect(frame(page).getByTestId('draft-preview')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('editor-count')).toContainText('0 blocks');

    await page.getByTestId('tile-preset-story').click();
    await expect(page.getByTestId('editor-count')).toContainText('4 blocks');
    await expect(page.getByTestId('editor-message')).toContainText('Draft saved');
    await page.getByTestId('editor-save').click();
    await expect(page.getByTestId('editor-version')).toContainText('v1 live');

    // A brand-new page was never cached, so the public render is fresh.
    const response = await page.request.get(`/api/v1/pages/${slug}`);
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(JSON.stringify(body.data.blocks)).toContain('Say the one thing');
  });
});

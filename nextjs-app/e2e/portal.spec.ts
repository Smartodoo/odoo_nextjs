import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo,
  callKw,
  createConfirmedOrder,
  createPortalUser,
  deletePickingsForProducts,
  deleteUsersByLogin,
  getConfigParam,
  partnerIdOf,
  unlinkOrders,
  setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

/**
 * Two customers, two browser contexts, one assertion that matters: neither
 * sees the other's documents.
 *
 * The load-bearing test is `a foreign order id is a 404, not someone else's
 * order`. Everything above it is the positive twin that proves the route
 * works at all — without which a 404 from a broken route would read as a
 * passing security test.
 */

const ALPHA_LOGIN = 'e2e-portal-alpha@example.com';
const BRAVO_LOGIN = 'e2e-portal-bravo@example.com';
const PASSWORD = 'e2e-portal-pw-1';
const PRODUCT_NAME = 'E2E Portal Widget';
const ORIGINS_PARAM = 'website_api.allowed_origins';

let odoo: APIRequestContext;
let originalOrigins: string | false;
let alphaOrderId: number;
let bravoOrderId: number;
let productId: number;

async function signIn(page: Page, login: string) {
  await page.goto('/login');
  await page.getByTestId('login-input').fill(login);
  await page.getByTestId('password-input').fill(PASSWORD);
  await page.getByTestId('login-submit').click();
  // Wait for the SESSION, not the click: navigating to /account before Odoo
  // has minted the cookie redirects to /login and would pass the disjointness
  // assertions for entirely the wrong reason.
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const response = await fetch('/api/v1/me', {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          return Boolean((await response.json())?.data?.authenticated);
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
}

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);

  await deleteUsersByLogin(odoo, ALPHA_LOGIN);
  await deleteUsersByLogin(odoo, BRAVO_LOGIN);

  const alphaUserId = await createPortalUser(odoo, {
    name: 'E2E Portal Alpha',
    login: ALPHA_LOGIN,
    email: ALPHA_LOGIN,
    password: PASSWORD,
  });
  const bravoUserId = await createPortalUser(odoo, {
    name: 'E2E Portal Bravo',
    login: BRAVO_LOGIN,
    email: BRAVO_LOGIN,
    password: PASSWORD,
  });

  productId = await callKw<number>(odoo, 'product.product', 'create', [
    { name: PRODUCT_NAME, list_price: 30, is_published: true, sale_ok: true },
  ]);

  // The order belongs to the PARTNER, and the portal rule scopes on
  // partner_id child_of commercial_partner_id — so the order must hang off
  // the user's own contact, not a fresh one.
  alphaOrderId = await createConfirmedOrder(odoo, await partnerIdOf(odoo, alphaUserId), productId);
  bravoOrderId = await createConfirmedOrder(odoo, await partnerIdOf(odoo, bravoUserId), productId);
});

test.afterAll(async () => {
  // Strict order, each step unblocking the next:
  //   orders   — sale.order.line.product_id and the required partner_id make
  //              Postgres refuse the product and user unlinks while one lives;
  //   pickings — action_confirm launches a stock rule even for a `consu`
  //              product, and CANCELLING an order does not delete the
  //              stock.move it left behind. Measured here: without this step
  //              the product unlink fails with stock_move_product_id_fkey.
  //              Moves are only deletable in draft/cancel, so this must come
  //              after the orders are cancelled;
  //   product, then users.
  await unlinkOrders(odoo, [alphaOrderId, bravoOrderId]);
  await deletePickingsForProducts(odoo, PRODUCT_NAME);
  await callKw(odoo, 'product.product', 'unlink', [[productId]]);
  await deleteUsersByLogin(odoo, ALPHA_LOGIN);
  await deleteUsersByLogin(odoo, BRAVO_LOGIN);
  await setConfigParam(odoo, ORIGINS_PARAM, originalOrigins === false ? null : originalOrigins);
  await odoo.dispose();
});

test('a customer sees their own order and not the other customer\'s', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);
  await page.goto('/account/orders');
  await expect(page.getByTestId('document-table')).toBeVisible();

  await expect(page.locator(`[data-document-id="${alphaOrderId}"]`)).toBeVisible();
  await expect(page.locator(`[data-document-id="${bravoOrderId}"]`)).toHaveCount(0);
});

test('two customers in two contexts see disjoint sets', async ({ browser }) => {
  const alphaContext = await browser.newContext();
  const bravoContext = await browser.newContext();
  try {
    const alphaPage = await alphaContext.newPage();
    const bravoPage = await bravoContext.newPage();

    await signIn(alphaPage, ALPHA_LOGIN);
    await signIn(bravoPage, BRAVO_LOGIN);
    await alphaPage.goto('/account/orders');
    await bravoPage.goto('/account/orders');

    await expect(alphaPage.locator(`[data-document-id="${alphaOrderId}"]`)).toBeVisible();
    await expect(alphaPage.locator(`[data-document-id="${bravoOrderId}"]`)).toHaveCount(0);
    await expect(bravoPage.locator(`[data-document-id="${bravoOrderId}"]`)).toBeVisible();
    await expect(bravoPage.locator(`[data-document-id="${alphaOrderId}"]`)).toHaveCount(0);
  } finally {
    await alphaContext.close();
    await bravoContext.close();
  }
});

test('a foreign order id is a 404, not someone else\'s order', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);

  const api = await page.request.get(`/api/v1/portal/orders/${bravoOrderId}`);
  expect(api.status()).toBe(404);
  expect((await api.json())?.error?.code).toBe('not_found');

  const pdf = await page.request.get(`/api/v1/portal/orders/${bravoOrderId}/pdf`);
  expect(pdf.status()).toBe(404);
  // Not merely "not 200": assert it is not a PDF, because a leak arrives as
  // bytes with a 200 and this is the assertion that would catch it.
  expect((await pdf.body()).subarray(0, 4).toString()).not.toBe('%PDF');
});

test('a customer can download their own order PDF', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);
  const response = await page.request.get(`/api/v1/portal/orders/${alphaOrderId}/pdf`);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/pdf');
  expect((await response.body()).subarray(0, 4).toString()).toBe('%PDF');
});

test('portal responses are marked uncacheable', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);
  const response = await page.request.get('/api/v1/portal/orders');
  expect(response.headers()['cache-control']).toContain('no-store');
});

test('an anonymous visitor is sent to the login page', async ({ page }) => {
  await page.goto('/account/orders');
  await expect(page).toHaveURL(/\/login/);
});

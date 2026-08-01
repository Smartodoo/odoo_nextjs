import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo,
  callKw,
  createInternalUser,
  createPortalUser,
  createProduct,
  createVariantAttribute,
  deleteAttributesByName,
  deleteCartsForProducts,
  deleteProductsByName,
  deleteRedirectsMatching,
  deleteUsersByLogin,
  getConfigParam,
  readRecord,
  setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

const PRODUCT_PREFIX = 'E2E Cart Probe';
const ATTRIBUTE_NAME = 'E2E Cart Probe Finish';
const LOGIN = 'e2e.cart.probe@example.com';
const PASSWORD = 'e2e-cart-probe-pw-1';
const UNIT_PRICE = 100.0;

const ORIGINS_PARAM = 'website_api.allowed_origins';
const INTERNAL_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const INTERNAL_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';

let odoo: APIRequestContext;
let templateId: number;
let variantId: number;
let slug: string;
let originalOrigins: string | false;

type Envelope = {
  status: number;
  body: {
    data?: { cart?: { id: number | null; cart_quantity: number; lines: CartLine[]; warning: string } };
    error?: { code: string; message: string };
  };
};

type CartLine = { id: number; product_id: number; qty: number };

/**
 * Issue an API call from inside the page, exactly the way the islands do:
 * same-origin, cookies attached, double-submit token read from document.cookie.
 * A Playwright APIRequestContext would send a different (and more forgiving)
 * set of headers, so the CSRF assertions here have to originate in the browser.
 */
async function browserFetch(
  page: Page,
  path: string,
  init: { method: string; token?: string; body?: unknown } = { method: 'GET' },
): Promise<Envelope> {
  return page.evaluate(
    async ({ path, method, token, body }) => {
      const cookie = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
      const response = await fetch(path, {
        method,
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': token ?? (cookie ? decodeURIComponent(cookie[1]) : ''),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
    { path, method: init.method, token: init.token, body: init.body },
  );
}

async function readCart(page: Page) {
  const envelope = await browserFetch(page, '/api/v1/cart');
  expect(envelope.status).toBe(200);
  return envelope.body.data!.cart!;
}

/**
 * Wait for the double-submit cookie and return it.
 *
 * Not optional bookkeeping: the guard rejects a mutation when the cookie is
 * MISSING with the same 403/csrf_failed it uses for a mismatched token. A test
 * that fires before the cookie has landed therefore goes green without ever
 * exercising the comparison it claims to test. `browserFetch` is awaited inside
 * the page, so by the time it returns the Set-Cookie has been applied.
 */
async function primeCsrf(page: Page): Promise<string> {
  await browserFetch(page, '/api/v1/me');
  const token = (await page.context().cookies())
    .find((cookie) => cookie.name === 'csrf_token')?.value;
  expect(token, 'the guard did not seed a CSRF cookie').toBeTruthy();
  return token!;
}

async function addFromPdp(page: Page, quantity?: number) {
  await page.goto(`/shop/${slug}`);
  if (quantity !== undefined) await page.getByTestId('add-qty').fill(String(quantity));
  // Wait for the SUCCESSFUL POST, not the first one. On a fresh context the
  // parallel island GETs each seed a different csrf_token (none carried a
  // cookie when they started), and if the last Set-Cookie lands between the
  // client reading the token and the browser attaching the jar, the first POST
  // legitimately answers 403 csrf_failed and lib/api.ts retries once with the
  // settled cookie. Asserting on the first response would fail a flow that
  // recovered by design; a genuinely broken POST still fails loudly here,
  // as a timeout carrying no 200.
  const posted = page.waitForResponse((response) =>
    response.url().includes('/api/v1/cart/lines')
    && response.request().method() === 'POST'
    && response.status() === 200);
  await page.getByTestId('add-button').click();
  await posted;
  await expect(page.getByTestId('mini-cart-count')).toHaveText(String(quantity ?? 1));
}

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();

  // Pin the allowlist to the port Playwright actually started rather than
  // inheriting this machine's stored value: the origin test below has to be
  // able to tell "allowed" from "rejected", and it cannot if the parameter is
  // empty (the check is skipped) or points somewhere else (everything is 403).
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);

  await deleteCartsForProducts(odoo, PRODUCT_PREFIX);
  await deleteProductsByName(odoo, PRODUCT_PREFIX);
  await deleteAttributesByName(odoo, ATTRIBUTE_NAME);
  await deleteUsersByLogin(odoo, LOGIN);
  await deleteRedirectsMatching(odoo, 'e2e-cart-probe');

  const attributeId = await createVariantAttribute(odoo, ATTRIBUTE_NAME, ['Matte', 'Gloss']);
  const attribute = await readRecord<{ value_ids: number[] }>(
    odoo, 'product.attribute', attributeId, ['value_ids']);
  const variantLines = [[0, 0, {
    attribute_id: attributeId,
    value_ids: [[6, 0, attribute.value_ids]],
  }]];

  // A decoy, purely to desynchronise the two id sequences. product.template and
  // product.product ids advance together in a dev DB seeded with single-variant
  // products, so template id and variant id COINCIDE — measured, not assumed:
  // without this the fixture's own "the ids differ" assertion fails. Two
  // variants for one template moves product.product one ahead for good, which
  // is what makes the template-vs-variant confusion detectable below.
  await createProduct(odoo, {
    name: `${PRODUCT_PREFIX} Decoy`,
    list_price: UNIT_PRICE,
    is_published: false,
    type: 'consu',
    attribute_line_ids: variantLines,
  });

  templateId = await createProduct(odoo, {
    name: `${PRODUCT_PREFIX} Widget`,
    list_price: UNIT_PRICE,
    sale_ok: true,
    is_published: true,
    type: 'consu',
    attribute_line_ids: variantLines,
  });

  const template = await readRecord<{
    website_url: string;
    product_variant_ids: number[];
  }>(odoo, 'product.template', templateId, ['website_url', 'product_variant_ids']);
  slug = template.website_url.replace('/shop/', '');
  variantId = template.product_variant_ids[0];

  // The fixture is only worth anything if the two ids really do differ.
  expect(template.product_variant_ids.length).toBeGreaterThan(1);
  expect(variantId).not.toBe(templateId);

  await createPortalUser(odoo, { name: 'E2E Cart Probe', login: LOGIN, password: PASSWORD });
});

test.afterAll(async () => {
  await deleteCartsForProducts(odoo, PRODUCT_PREFIX);
  await deleteUsersByLogin(odoo, LOGIN);
  await deleteProductsByName(odoo, PRODUCT_PREFIX);
  await deleteAttributesByName(odoo, ATTRIBUTE_NAME);
  await deleteRedirectsMatching(odoo, 'e2e-cart-probe');
  await setConfigParam(odoo, ORIGINS_PARAM, originalOrigins === false ? null : originalOrigins);
  await odoo.dispose();
});

test('the PDP adds the default VARIANT, never the template', async ({ page }) => {
  await addFromPdp(page, 2);

  const cart = await readCart(page);
  expect(cart.lines).toHaveLength(1);
  // _cart_add takes a product.product id. The template id is a different record
  // entirely on this fixture, so a route that passed it through would either
  // 422 or stock the wrong product — both visible right here.
  expect(cart.lines[0].product_id).toBe(variantId);
  expect(cart.lines[0].product_id).not.toBe(templateId);
  expect(cart.lines[0].qty).toBe(2);
});

test('the cart page renders Odoo\'s own totals, not a recomputation', async ({ page }) => {
  await addFromPdp(page, 2);

  await page.goto('/cart');
  await expect(page.getByTestId('cart-line')).toHaveCount(1);

  // THE ORACLE ASSERTION, end to end. /api/v1/quote is a second, independent
  // projection of the same sale.order, so the rendered figures must match it
  // character for character. Any TypeScript arithmetic — a qty * price_unit, a
  // subtotal + tax, even a toFixed(2) — shows up here as a mismatch.
  const quote = (await browserFetch(page, '/api/v1/quote')).body.data as unknown as {
    quote: { subtotal: number; grand_total: number };
  };
  expect(quote.quote.grand_total).toBeGreaterThan(0);
  await expect(page.getByTestId('cart-total')).toHaveText(String(quote.quote.grand_total));
  await expect(page.getByTestId('cart-subtotal')).toHaveText(String(quote.quote.subtotal));
});

test('changing a line quantity and removing it round-trips through Odoo', async ({ page }) => {
  await addFromPdp(page);

  await page.goto('/cart');
  const qty = page.getByTestId('cart-line-qty');
  await expect(qty).toHaveValue('1');

  await qty.fill('4');
  // The input is controlled by the cart Odoo hands back, so it only settles on
  // 4 if the PATCH actually landed; a no-op handler snaps it back to 1.
  await expect(qty).toHaveValue('4');
  await expect.poll(async () => (await readCart(page)).lines[0].qty).toBe(4);

  await page.getByTestId('cart-line-remove').click();
  await expect(page.getByTestId('cart-empty')).toBeVisible();
  expect((await readCart(page)).lines).toHaveLength(0);
});

test('cart and quote responses are never shared-cacheable', async ({ page }) => {
  await page.goto('/cart');
  for (const path of ['/api/v1/cart', '/api/v1/quote']) {
    const response = await page.request.get(path);
    expect(response.status()).toBe(200);
    // A shared cache entry for either of these serves one shopper's lines and
    // prices to the next one.
    expect(response.headers()['cache-control']).toContain('no-store');
  }
});

test('a second browser session never sees the first cart', async ({ page, browser }) => {
  await addFromPdp(page);

  const stranger = await browser.newContext({ baseURL: BASE_URL });
  try {
    const strangerPage = await stranger.newPage();
    await strangerPage.goto('/cart');
    await expect(strangerPage.getByTestId('cart-empty')).toBeVisible();
    expect((await readCart(strangerPage)).lines).toHaveLength(0);
  } finally {
    await stranger.close();
  }

  // ...and the first session still has its line: the isolation is not just the
  // stranger seeing nothing, it is nobody's cart being reset by the other.
  await page.goto('/cart');
  await expect(page.getByTestId('cart-line')).toHaveCount(1);
});

test('a write carrying a forged CSRF token is rejected and changes nothing', async ({ page }) => {
  await page.goto('/cart');
  const token = await primeCsrf(page);
  const body = { product_id: variantId, quantity: 1 };

  const forged = await browserFetch(page, '/api/v1/cart/lines', {
    method: 'POST', token: `${token}-tampered`, body,
  });
  expect(forged.status).toBe(403);
  expect(forged.body.error?.code).toBe('csrf_failed');

  // The status code alone would not prove the write was refused — only that the
  // response said so.
  expect((await readCart(page)).lines).toHaveLength(0);

  // The very same request with the cookie's real token succeeds. Without this
  // half the test would still pass if the request were malformed, or if the
  // cookie had simply never been seeded — both of which also answer 403.
  const honest = await browserFetch(page, '/api/v1/cart/lines', { method: 'POST', body });
  expect(honest.status).toBe(200);
  expect((await readCart(page)).lines).toHaveLength(1);
});

test('an off-origin write is rejected while the same write from the storefront is not',
  async ({ page }) => {
    await page.goto('/cart');
    const csrf = await primeCsrf(page);

    // Same cookies, same valid token, same body: the ONLY difference between
    // these two requests is the Origin header. If the allowlist were dropped
    // the second call would succeed, and the pair is what proves the check
    // discriminates rather than rejecting (or accepting) everything.
    const payload = {
      headers: { 'X-CSRF-Token': csrf },
      data: { product_id: variantId, quantity: 1 },
    };
    const allowed = await page.request.post('/api/v1/cart/lines', {
      ...payload, headers: { ...payload.headers, Origin: BASE_URL },
    });
    expect(allowed.status()).toBe(200);

    const rejected = await page.request.post('/api/v1/cart/lines', {
      ...payload, headers: { ...payload.headers, Origin: 'http://evil.example' },
    });
    expect(rejected.status()).toBe(403);
    expect((await rejected.json()).error.code).toBe('origin_rejected');
  });

test('a line id from another shopper\'s cart cannot be mutated', async ({ page, browser }) => {
  await addFromPdp(page);
  const victimLine = (await readCart(page)).lines[0];

  const attacker = await browser.newContext({ baseURL: BASE_URL });
  try {
    const attackerPage = await attacker.newPage();
    // The attacker needs a cart of their own, or the request short-circuits on
    // the empty-cart branch and never reaches the membership check under test.
    await attackerPage.goto(`/shop/${slug}`);
    await attackerPage.getByTestId('add-button').click();
    await expect(attackerPage.getByTestId('mini-cart-count')).toHaveText('1');

    const attempt = await browserFetch(attackerPage, `/api/v1/cart/lines/${victimLine.id}`, {
      method: 'PATCH',
      body: { quantity: 99 },
    });
    // Deliberately NOT 404: answering "no such line" only for ids that exist in
    // someone else's cart turns this route into an id oracle.
    expect(attempt.status).toBe(200);
    expect(attempt.body.data?.cart?.warning).toBeTruthy();

    const attackerCart = await readCart(attackerPage);
    expect(attackerCart.lines.every((line) => line.id !== victimLine.id)).toBe(true);
    expect(attackerCart.lines[0].qty).toBe(1);
  } finally {
    await attacker.close();
  }

  const victimCart = await readCart(page);
  expect(victimCart.lines[0].id).toBe(victimLine.id);
  expect(victimCart.lines[0].qty).toBe(1);
});

test('logging in merges the guest cart into the cart already on the account',
  async ({ page }) => {
    // The account must already own a cart, or this test proves nothing about
    // OUR merge: Odoo's own _get_and_cache_current_cart reassigns a session
    // cart to the partner on login (website.py:802-808), so the "no user cart"
    // case goes green with merge_guest_cart deleted. Two carts is the case
    // Odoo does NOT handle — it silently prefers one and loses the other.
    // The guest cart is created FIRST so the account's cart can be pinned to the
    // very website the storefront is serving. merge_guest_cart is scoped by
    // website, and demo data ships a second one ("My Website 2"), so neither
    // "assume there is exactly one" nor "take the lowest id" is safe — a user
    // cart on the wrong website is simply invisible to the merge, and the test
    // would fail claiming our merge is broken when the fixture was.
    await addFromPdp(page, 3);
    const guestCartId = (await readCart(page)).id;
    const guestCart = await readRecord<{ website_id: [number, string] }>(
      odoo, 'sale.order', guestCartId!, ['website_id']);

    const [userId] = await callKw<number[]>(
      odoo, 'res.users', 'search', [[['login', '=', LOGIN]]]);
    const user = await readRecord<{ partner_id: [number, string] }>(
      odoo, 'res.users', userId, ['partner_id']);

    const userCartId = await callKw<number>(odoo, 'sale.order', 'create', [{
      partner_id: user.partner_id[0],
      website_id: guestCart.website_id[0],
    }]);
    await callKw(odoo, 'sale.order.line', 'create', [{
      order_id: userCartId, product_id: variantId, product_uom_qty: 1,
    }]);

    expect(guestCartId).not.toBe(userCartId);

    await page.goto('/login');
    await page.getByTestId('login-input').fill(LOGIN);
    await page.getByTestId('password-input').fill(PASSWORD);
    await page.getByTestId('login-submit').click();

    await expect(page).toHaveURL(/\/cart$/);
    // 3 (guest) + 1 (account) summed onto ONE line, because both sides are the
    // same variant. Without the merge this reads 3 or 1, never 4.
    await expect(page.getByTestId('mini-cart-count')).toHaveText('4');
    await expect(page.getByTestId('cart-line')).toHaveCount(1);

    const merged = await readCart(page);
    expect(merged.id, "the merge target must be the user's own cart").toBe(userCartId);
    expect(merged.lines).toHaveLength(1);
    expect(merged.lines[0].qty).toBe(4);

    // Cancelled, never deleted: the guest order stays on file for support.
    const guest = await readRecord<{ state: string }>(
      odoo, 'sale.order', guestCartId!, ['state']);
    expect(guest.state).toBe('cancel');
  });

const EMPLOYEE_LOGIN = 'e2e-plain-employee@example.com';
const EMPLOYEE_PASSWORD = 'plain-employee-pw-1';

test.describe('storefront login is closed to employees', () => {
  let employeeOdoo: APIRequestContext;

  test.beforeAll(async () => {
    employeeOdoo = await authenticatedOdoo();
    await deleteUsersByLogin(employeeOdoo, EMPLOYEE_LOGIN);
    await createInternalUser(employeeOdoo, {
      name: 'E2E Plain Employee',
      login: EMPLOYEE_LOGIN,
      email: EMPLOYEE_LOGIN,
      password: EMPLOYEE_PASSWORD,
    });
  });

  test.afterAll(async () => {
    await deleteUsersByLogin(employeeOdoo, EMPLOYEE_LOGIN);
    await employeeOdoo.dispose();
  });

  test('a plain employee cannot sign in through the storefront', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-input').fill(EMPLOYEE_LOGIN);
    await page.getByTestId('password-input').fill(EMPLOYEE_PASSWORD);
    await page.getByTestId('login-submit').click();

    await expect(page.getByTestId('login-error')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);

    // The credentials were CORRECT - Odoo minted a session and the guard has to
    // have burned it. If it only returned 403 the browser would still hold an
    // employee session cookie, which is the whole vulnerability.
    const me = await browserFetch(page, '/api/v1/me');
    expect(me.status).toBe(200);
    expect((me.body.data as unknown as { authenticated: boolean }).authenticated).toBe(false);
  });

  // The other half of the same rule. Without this the guard could be tightened
  // to a blanket employee ban and the suite would stay green while the composer
  // became unreachable - an editor who cannot log in cannot edit at all.
  test('an editor CAN sign in, because the composer needs the session', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-input').fill(INTERNAL_LOGIN);
    await page.getByTestId('password-input').fill(INTERNAL_PASSWORD);
    await page.getByTestId('login-submit').click();

    await expect(page).not.toHaveURL(/\/login$/);
    const me = await browserFetch(page, '/api/v1/me');
    expect((me.body.data as unknown as { authenticated: boolean }).authenticated).toBe(true);
  });
});

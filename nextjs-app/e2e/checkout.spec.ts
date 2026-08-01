import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo,
  callKw,
  countPaymentsForTransaction,
  countPspEvents,
  createCarrier,
  createPortalUser,
  createProduct,
  deleteCarriers,
  deleteCartsForProducts,
  deleteOrdersByPartnerEmail,
  deletePartnersWithoutUser,
  deletePickingsForProducts,
  deleteProductsByName,
  deleteRedirectsMatching,
  deleteUsersByLogin,
  getConfigParam,
  getOrderByRef,
  getTransactionByProviderReference,
  readRecord,
  resolveXmlId,
  searchRead,
  setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

const PRODUCT_PREFIX = 'E2E Checkout Probe';
const FLAT_CARRIER = `${PRODUCT_PREFIX} Flat`;
const EXPRESS_CARRIER = `${PRODUCT_PREFIX} Express`;
const UNIT_PRICE = 100.0;
const FLAT_PRICE = 9.0;
const EXPRESS_PRICE = 19.0;

/**
 * A STABLE guest email, deliberately.
 *
 * `resolve_guest_partner` reuses a partner whose email matches, so every run
 * lands on the same res.partner instead of minting a new one. That matters
 * because the contact is pinned by the ledger: once a run posts an
 * account.payment, the payment and its payment.transaction both reference this
 * partner, and neither is deletable (a posted payment is an accounting fact,
 * not test litter). Reuse keeps that at exactly one row forever.
 */
const GUEST_EMAIL = 'e2e.checkout.guest@example.com';
const MEMBER_LOGIN = 'e2e.checkout.member@example.com';
const MEMBER_PASSWORD = 'e2e-checkout-member-pw-1';

const ORIGINS_PARAM = 'website_api.allowed_origins';
const SECRET_PARAM = 'website_api.psp_shared_secret';

let odoo: APIRequestContext;
let slug: string;
let flatCarrierId: number;
let expressCarrierId: number;
let countryId: number;
let originalOrigins: string | false;
let originalSecret: string | false;

/**
 * The secret the Next server under test will actually sign settle calls with.
 *
 * Next resolves PSP_SHARED_SECRET from the real environment first and only
 * falls back to `.env.local`, and Playwright spawns its webServer as a child of
 * this process — so resolving it in the same order here guarantees the value we
 * push into Odoo is the one that server holds. Reading the machine's stored
 * Odoo parameter instead would make every settle assertion pass or fail for
 * reasons that have nothing to do with this codebase.
 */
function nextServerSecret(): string {
  const fromEnv = process.env.PSP_SHARED_SECRET;
  if (fromEnv) return fromEnv;
  const envLocal = readFileSync(join(__dirname, '..', '.env.local'), 'utf8');
  const match = envLocal.match(/^\s*PSP_SHARED_SECRET\s*=\s*(.*)$/m);
  if (!match) {
    throw new Error(
      'PSP_SHARED_SECRET is set neither in the environment nor in nextjs-app/.env.local; '
      + 'the settle HMAC cannot be pinned and the payment specs would be meaningless');
  }
  return match[1].trim().replace(/^["']|["']$/g, '');
}

// ---------------------------------------------------------------------------
// In-page request helpers
// ---------------------------------------------------------------------------

type Envelope<T> = { status: number; headers: Record<string, string>; body: T };

/**
 * Issue an API call from inside the page, exactly the way the islands do:
 * same-origin, cookies attached, double-submit token read from document.cookie.
 * A Playwright APIRequestContext sends a different (and more forgiving) set of
 * headers, so the CSRF assertions have to originate in the browser.
 *
 * `token: ''` sends an EMPTY token while the cookie is present, which is the
 * only way to exercise the comparison itself — the guard answers the same
 * 403/csrf_failed when the cookie is merely missing.
 */
async function browserFetch<T = unknown>(
  page: Page,
  path: string,
  init: { method?: string; token?: string; body?: unknown } = {},
): Promise<Envelope<T>> {
  return page.evaluate(
    async ({ path, method, token, body }) => {
      const cookie = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
      const response = await fetch(path, {
        method: method ?? 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': token ?? (cookie ? decodeURIComponent(cookie[1]) : ''),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => { headers[key] = value; });
      return { status: response.status, headers, body: await response.json() };
    },
    { path, method: init.method, token: init.token, body: init.body },
  );
}

interface Summary {
  order_id: number;
  order_ref: string;
  currency: string;
  amount_untaxed: number;
  amount_tax: number;
  amount_delivery: number;
  amount_total: number;
  amount_total_minor: number;
  lines: Array<{ id: number; qty: number; price_subtotal: number; is_delivery: boolean }>;
  carrier: null | { id: number; name: string };
  steps: { contact: boolean; address: boolean; delivery: boolean; ready_to_pay: boolean };
}

interface Method {
  carrier_id: number; name: string; price: number; currency: string;
}

async function getSummary(page: Page): Promise<Summary> {
  const envelope = await browserFetch<{ data: { summary: Summary } }>(
    page, '/api/v1/checkout/summary');
  expect(envelope.status, JSON.stringify(envelope.body)).toBe(200);
  return envelope.body.data.summary;
}

async function getMethods(page: Page): Promise<Method[]> {
  const envelope = await browserFetch<{ data: { methods: Method[] } }>(
    page, '/api/v1/checkout/delivery-methods');
  expect(envelope.status, JSON.stringify(envelope.body)).toBe(200);
  return envelope.body.data.methods;
}

/** The CSRF cookie must exist before any mutation, or 403s prove nothing. */
async function primeCsrf(page: Page): Promise<void> {
  await browserFetch(page, '/api/v1/me');
  const token = (await page.context().cookies())
    .find((cookie) => cookie.name === 'csrf_token')?.value;
  expect(token, 'the guard did not seed a CSRF cookie').toBeTruthy();
}

async function addToCart(page: Page) {
  await page.goto(`/shop/${slug}`);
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
  await expect(page.getByTestId('mini-cart-count')).toHaveText('1');
}

/**
 * Cart → contact → address, through the API rather than the form.
 *
 * The denial specs below are about a single control each; driving three forms
 * first would only add ways for them to fail for an unrelated reason. Spec 1
 * covers the rendered path.
 */
async function seedCartAndAddress(page: Page): Promise<Summary> {
  await addToCart(page);
  await primeCsrf(page);

  const contact = await browserFetch<{ data: { summary: Summary } }>(
    page, '/api/v1/checkout/contact',
    { method: 'POST', body: { email: GUEST_EMAIL, name: 'E2E Checkout Probe' } });
  expect(contact.status, JSON.stringify(contact.body)).toBe(200);

  const address = await browserFetch<{ data: { summary: Summary } }>(
    page, '/api/v1/checkout/address', {
      method: 'PUT',
      body: {
        name: 'E2E Checkout Probe',
        street: '1 Navy Yard',
        city: 'Arlington',
        zip: '22202',
        country_id: countryId,
        phone: '+1 555 0100',
      },
    });
  expect(address.status, JSON.stringify(address.body)).toBe(200);
  return address.body.data.summary;
}

async function chooseCarrier(page: Page, carrierId: number): Promise<Summary> {
  const response = await browserFetch<{ data: { summary: Summary } }>(
    page, '/api/v1/checkout/delivery', { method: 'POST', body: { carrier_id: carrierId } });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.data.summary;
}

interface Intent { clientSecret: string; orderRef: string; config: { driver?: string } }

/**
 * Ask our own Next route for a payment intent, optionally with a tampered body.
 *
 * Nothing in the body may influence the charge — the route re-reads the total
 * from Odoo with this session's cookie — so `tamper` is how spec 6 proves it.
 */
async function createIntent(
  page: Page,
  tamper?: Record<string, unknown>,
): Promise<Envelope<Intent>> {
  return page.evaluate(async (body) => {
    const response = await fetch('/api/psp/create-intent', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: body === null ? undefined : JSON.stringify(body),
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => { headers[key] = value; });
    return { status: response.status, headers, body: await response.json() };
  }, (tamper ?? null) as Record<string, unknown> | null);
}

/**
 * The fake driver's clientSecret is `${intentId}_secret_${orderRef}`, which is
 * how the browser recovers the provider reference it is never handed directly.
 */
function providerReferenceOf(intent: Intent): string {
  const reference = intent.clientSecret.split('_secret_')[0];
  expect(reference, 'the fake clientSecret did not carry an intent id').toMatch(/^pi_fake_/);
  return reference;
}

/**
 * Stand in for "the customer completed payment at the PSP".
 *
 * Omit `amountMinor`/`currency` for the normal case: the fake PSP then captures
 * what the intent AUTHORIZED, which is the only thing a real one can do. Pass
 * them to play a client lying about the capture.
 */
async function fakeConfirm(
  page: Page,
  args: { providerReference: string; amountMinor?: number; currency?: string },
) {
  return page.request.post('/api/psp/fake-confirm', { data: args });
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * Blank the reused guest contact's address.
 *
 * `resolve_guest_partner` reuses the partner that owns this email, so its
 * street/city/country survive the previous run — and CheckoutFlow derives the
 * open step from the SERVER's own `steps` flags, not from what the shopper
 * clicked. A pre-filled address therefore makes the rendered flow jump straight
 * to delivery, and spec 1 would never see the address form it means to fill.
 * Found by running the suite twice, not by reading the code.
 */
async function resetGuestAddress(context: APIRequestContext) {
  const [partner] = await searchRead<{ id: number }>(
    context, 'res.partner', [['email', '=ilike', GUEST_EMAIL]], ['id']);
  if (!partner) return;
  await callKw(context, 'res.partner', 'write', [[partner.id], {
    street: false, street2: false, city: false, zip: false,
    state_id: false, country_id: false, phone: false,
  }]);
}

/**
 * Everything this suite creates, dropped in the only order the database allows:
 * orders → pickings → carriers → products → user → partner. Run before AND
 * after, so a crashed run does not poison the next one.
 *
 * The MEMBER email needs its own sweep. If the takeover guard ever fails — or
 * the fixture forgets to give the member partner an email — `checkout/contact`
 * creates a plain guest partner carrying that address, and that leftover has no
 * login, so the NEXT run's guard would find it, see no `user_ids` and happily
 * bind to it. The denial spec would then go green-then-red for a reason that
 * has nothing to do with the control. Deleting it keeps the fixture honest.
 * `user_ids = false` protects the real member's own contact, which
 * deleteUsersByLogin owns.
 */
async function sweep() {
  await deleteOrdersByPartnerEmail(odoo, GUEST_EMAIL);
  await deleteOrdersByPartnerEmail(odoo, MEMBER_LOGIN);
  await deleteCartsForProducts(odoo, PRODUCT_PREFIX);
  await deletePickingsForProducts(odoo, PRODUCT_PREFIX);
  await deleteCarriers(odoo, PRODUCT_PREFIX);
  await deleteProductsByName(odoo, PRODUCT_PREFIX);
  await deleteUsersByLogin(odoo, MEMBER_LOGIN);
  await deletePartnersWithoutUser(odoo, MEMBER_LOGIN);
  await deleteRedirectsMatching(odoo, 'e2e-checkout-probe');
  // The GUEST partner is deliberately NOT deleted: the account.payment and
  // payment.transaction rows a successful run posts both reference it, and a
  // posted payment is a ledger entry, not litter. The email is stable so the
  // next run reuses this one contact instead of creating another.
}

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();

  // Both parameters are pinned to what this run actually uses, never inherited
  // from the machine: the origin allowlist has to name the port Playwright
  // started, and the settle secret has to equal the Next server's own.
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  originalSecret = await getConfigParam(odoo, SECRET_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);
  await setConfigParam(odoo, SECRET_PARAM, nextServerSecret());

  await sweep();
  await resetGuestAddress(odoo);

  countryId = await resolveXmlId(odoo, 'base', 'us');

  const templateId = await createProduct(odoo, {
    name: `${PRODUCT_PREFIX} Widget`,
    list_price: UNIT_PRICE,
    sale_ok: true,
    is_published: true,
    type: 'consu',
    weight: 2.0,
  });
  const template = await readRecord<{ website_url: string; product_variant_ids: number[] }>(
    odoo, 'product.template', templateId, ['website_url', 'product_variant_ids']);
  slug = template.website_url.replace('/shop/', '');

  /**
   * One delivery product PER CARRIER — they cannot be shared.
   *
   * `delivery.carrier.fixed_price` is not a field of its own: it is
   * `compute='_compute_fixed_price', inverse='_set_product_fixed_price',
   * store=True` over `product_id.list_price`
   * (delivery/models/delivery_carrier.py:385-390). Two carriers pointing at one
   * product therefore quote ONE price — the second create silently reprices the
   * first. Measured: the flat carrier came back rating 19.
   *
   * The product is also what `_create_delivery_line` puts on the order, so it
   * carries the suite prefix and gets swept with the rest. Taxes are pinned
   * empty so `amount_delivery` is comparable to the quoted rate without this
   * test having to know the company's default sale tax.
   */
  async function deliveryProduct(label: string, price: number): Promise<number> {
    const templateId = await createProduct(odoo, {
      name: `${PRODUCT_PREFIX} Delivery ${label}`,
      type: 'service',
      invoice_policy: 'order',
      sale_ok: false,
      purchase_ok: false,
      list_price: price,
      taxes_id: [[6, 0, []]],
    });
    const template = await readRecord<{ product_variant_ids: number[] }>(
      odoo, 'product.template', templateId, ['product_variant_ids']);
    return template.product_variant_ids[0];
  }

  flatCarrierId = await createCarrier(odoo, {
    name: FLAT_CARRIER,
    delivery_type: 'fixed',
    fixed_price: FLAT_PRICE,
    product_id: await deliveryProduct('Flat', FLAT_PRICE),
    is_published: true,
  });
  // A second carrier exists purely so the CSRF denial can attempt a REAL state
  // change: re-posting the carrier already on the order would leave nothing to
  // observe if the guard were removed.
  expressCarrierId = await createCarrier(odoo, {
    name: EXPRESS_CARRIER,
    delivery_type: 'fixed',
    fixed_price: EXPRESS_PRICE,
    product_id: await deliveryProduct('Express', EXPRESS_PRICE),
    is_published: true,
  });

  await createPortalUser(odoo, {
    name: 'E2E Checkout Member',
    login: MEMBER_LOGIN,
    password: MEMBER_PASSWORD,
    // Without this the delegated res.partner has an EMPTY email, the takeover
    // guard's partner lookup misses, and spec 10 fails for a fixture reason
    // rather than a security one. Measured on the first run.
    email: MEMBER_LOGIN,
  });
});

test.afterAll(async () => {
  await sweep();
  await setConfigParam(odoo, ORIGINS_PARAM, originalOrigins === false ? null : originalOrigins);
  await setConfigParam(odoo, SECRET_PARAM, originalSecret === false ? null : originalSecret);
  await odoo.dispose();
});

// ---------------------------------------------------------------------------
// 1. The whole guest path, through the rendered UI
// ---------------------------------------------------------------------------

test('a guest completes checkout and the order only confirms once the webhook lands',
  async ({ page }) => {
    await addToCart(page);
    await page.goto('/checkout');
    await expect(page.getByTestId('checkout-flow')).toBeVisible();

    await page.getByTestId('contact-email').fill(GUEST_EMAIL);
    await page.getByTestId('contact-name').fill('E2E Checkout Probe');
    await page.getByTestId('contact-submit').click();
    await expect(page.getByTestId('step-contact-done')).toHaveText(GUEST_EMAIL);

    await page.getByTestId('address-name').fill('E2E Checkout Probe');
    await page.getByTestId('address-street').fill('1 Navy Yard');
    await page.getByTestId('address-city').fill('Arlington');
    await page.getByTestId('address-zip').fill('22202');
    await page.getByTestId('address-country').fill(String(countryId));
    await page.getByTestId('address-phone').fill('+1 555 0100');
    await page.getByTestId('address-submit').click();
    await expect(page.getByTestId('step-address-done')).toContainText('Arlington');

    await expect(page.getByTestId('delivery-methods')).toBeVisible();
    await page.getByTestId(`delivery-method-${flatCarrierId}`).locator('input').check();
    await expect(page.getByTestId('step-delivery-done')).toHaveText(FLAT_CARRIER);

    const summary = await getSummary(page);
    expect(summary.steps.ready_to_pay).toBe(true);

    // Swallow the browser's own confirm call so the PSP webhook does NOT fire
    // yet. Everything else — create-intent, the Odoo transaction, the redirect
    // to the confirmation page — happens exactly as it would in production.
    await page.route('**/api/psp/fake-confirm', (route) => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ delivered: true }),
    }));
    const intentResponse = page.waitForResponse((r) => r.url().includes('/api/psp/create-intent'));
    await page.getByTestId('pay-now').click();
    const intent = (await (await intentResponse).json()) as Intent;
    expect(intent.orderRef).toBe(summary.order_ref);

    // BEFORE the webhook: the customer is on the confirmation page and it says
    // processing. Nothing the browser did can have confirmed the order.
    await expect(page).toHaveURL(new RegExp(`/checkout/confirmation\\?ref=${summary.order_ref}`));
    await expect(page.getByTestId('confirmation-processing')).toBeVisible();
    expect((await getOrderByRef(odoo, summary.order_ref))?.state).toBe('draft');

    // AFTER the webhook: the same open page flips to confirmed, because it is
    // polling Odoo rather than trusting anything it was handed.
    await page.unroute('**/api/psp/fake-confirm');
    const confirmed = await fakeConfirm(page, {
      providerReference: providerReferenceOf(intent),
    });
    expect(confirmed.status()).toBe(200);

    await expect(page.getByTestId('confirmation-confirmed')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('confirmation-ref')).toHaveText(summary.order_ref);
    await expect(page.getByTestId('confirmation-total')).toHaveText(String(summary.amount_total));
    await expect(page.getByTestId('confirmation-paid')).toBeVisible();

    const order = await getOrderByRef(odoo, summary.order_ref);
    expect(order?.state).toBe('sale');
    const tx = await getTransactionByProviderReference(odoo, providerReferenceOf(intent));
    expect(tx?.state).toBe('done');
    expect(await countPaymentsForTransaction(odoo, tx!.id)).toBe(1);
  });

// ---------------------------------------------------------------------------
// 2. The rendered totals ARE Odoo's
// ---------------------------------------------------------------------------

test('every figure on the checkout page is the one Odoo computed', async ({ page }) => {
  await seedCartAndAddress(page);
  await chooseCarrier(page, flatCarrierId);

  await page.goto('/checkout');
  await expect(page.getByTestId('checkout-summary')).toBeVisible();

  // A second, independent projection of the same sale.order. Any TypeScript
  // arithmetic — a qty * price, a subtotal + tax, even a toFixed(2) — shows up
  // here as a mismatch, because both sides are printed unformatted.
  const summary = await getSummary(page);
  expect(summary.amount_total).toBeGreaterThan(0);

  await expect(page.getByTestId('checkout-subtotal')).toHaveText(String(summary.amount_untaxed));
  await expect(page.getByTestId('checkout-delivery')).toHaveText(String(summary.amount_delivery));
  await expect(page.getByTestId('checkout-tax')).toHaveText(String(summary.amount_tax));
  await expect(page.getByTestId('checkout-total')).toHaveText(String(summary.amount_total));

  const productLines = summary.lines.filter((line) => !line.is_delivery);
  await expect(page.getByTestId('summary-line')).toHaveCount(productLines.length);
  await expect(page.getByTestId('summary-line-subtotal').first())
    .toHaveText(String(productLines[0].price_subtotal));
});

// ---------------------------------------------------------------------------
// 3. Choosing a carrier moves the total by exactly the rated amount
// ---------------------------------------------------------------------------

test('selecting a delivery method raises the total by the rate Odoo quoted', async ({ page }) => {
  const before = await seedCartAndAddress(page);
  expect(before.carrier).toBeNull();
  expect(before.amount_delivery).toBe(0);

  const methods = await getMethods(page);
  const flat = methods.find((method) => method.carrier_id === flatCarrierId);
  expect(flat, 'the fixture carrier was not offered for this address').toBeTruthy();
  // Deliberately NOT compared to FLAT_PRICE. A quoted rate is not the carrier's
  // raw fixed_price: the delivery product is a product like any other, so an
  // active pricelist reprices it — Odoo's demo data ships a "Benelux" pricelist
  // on website 1 with a global 10% rule, which turns a 9.00 carrier into 8.10.
  // Pinning the literal here would assert "this database has no pricelist",
  // which is not what this test is about. What matters is below: whatever Odoo
  // quotes is exactly what gets charged.
  expect(flat!.price).toBeGreaterThan(0);

  await page.goto('/checkout');
  await expect(page.getByTestId('delivery-methods')).toBeVisible();
  await page.getByTestId(`delivery-method-${flatCarrierId}`).locator('input').check();
  await expect(page.getByTestId('step-delivery-done')).toHaveText(FLAT_CARRIER);

  const after = await getSummary(page);
  expect(after.carrier?.id).toBe(flatCarrierId);
  // The charged amount is the rate Odoo quoted, and the grand total moved by
  // exactly that — the delivery line went through set_delivery_line, it was not
  // added to a total somewhere in TypeScript.
  expect(after.amount_delivery).toBeCloseTo(flat!.price, 2);
  expect(after.amount_total - before.amount_total).toBeCloseTo(after.amount_delivery, 2);
  await expect(page.getByTestId('checkout-delivery')).toHaveText(String(after.amount_delivery));
});

// ---------------------------------------------------------------------------
// 4. DENIAL — the PSP redirect is not truth
// ---------------------------------------------------------------------------

test('a spoofed redirect_status cannot render a success page for an unpaid order',
  async ({ page }) => {
    const summary = await seedCartAndAddress(page);
    await chooseCarrier(page, flatCarrierId);

    // A REAL intent, so the session ledger owns this reference and the poller
    // gets an authoritative 200 answer rather than the 404 it also treats as
    // "keep waiting". Without this the page would show processing for a ref
    // that does not exist, and the spec would prove nothing.
    const intent = await createIntent(page);
    expect(intent.status).toBe(200);
    expect((await getOrderByRef(odoo, summary.order_ref))?.state).toBe('draft');

    await page.goto(
      `/checkout/confirmation?ref=${summary.order_ref}&redirect_status=succeeded`);
    await expect(page.getByTestId('confirmation-processing')).toBeVisible();

    // Two more poll cycles (the poller starts at 1s and backs off): the page
    // must still refuse to claim success, because Odoo still says draft.
    await page.waitForTimeout(3_000);
    await expect(page.getByTestId('confirmation-processing')).toBeVisible();
    await expect(page.getByTestId('confirmation-confirmed')).toHaveCount(0);
    await expect(page.getByTestId('confirmation-paid')).toHaveCount(0);
    expect((await getOrderByRef(odoo, summary.order_ref))?.state).toBe('draft');
  });

// ---------------------------------------------------------------------------
// 5. DENIAL — a webhook with a bad signature settles nothing
// ---------------------------------------------------------------------------

test('a forged webhook is rejected and leaves the order unconfirmed', async ({ page }) => {
  await seedCartAndAddress(page);
  const priced = await chooseCarrier(page, flatCarrierId);
  const intent = await createIntent(page);
  expect(intent.status).toBe(200);
  const providerReference = providerReferenceOf(intent.body);

  // Everything about this request is valid EXCEPT the digest: a well-formed
  // `t=,v1=` header inside the tolerance window, and a body that would settle
  // this exact intent — the amount is the one Odoo quoted AFTER the carrier was
  // chosen, so it passes _validate_amount. The signature comparison is then the
  // only thing standing between this request and a confirmed order. (Sending
  // the pre-carrier total instead still turns the spec red under mutation, but
  // via the amount check, which is a different control than the name claims.)
  const body = JSON.stringify({
    id: `evt_e2e_forged_${Date.now()}`,
    type: 'payment_intent.succeeded',
    providerReference,
    capturedAmountMinor: priced.amount_total_minor,
    capturedCurrency: priced.currency,
  });
  const forged = await page.request.post('/api/psp/webhook', {
    headers: {
      'Content-Type': 'application/json',
      'psp-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
    },
    data: body,
  });
  expect(forged.status()).toBe(400);
  expect((await forged.json()).error).toBe('bad_signature');

  // The status code alone would only prove the response said so.
  expect((await getOrderByRef(odoo, priced.order_ref))?.state).toBe('draft');
  const tx = await getTransactionByProviderReference(odoo, providerReference);
  expect(tx?.state).toBe('draft');
  expect(await countPspEvents(odoo, providerReference)).toBe(0);
});

// ---------------------------------------------------------------------------
// 6. DENIAL — the client does not get to choose the amount
// ---------------------------------------------------------------------------

test('a client-supplied amount reaches neither the transaction nor the ledger',
  async ({ page }) => {
    await seedCartAndAddress(page);
    const priced = await chooseCarrier(page, flatCarrierId);
    expect(priced.amount_total).toBeGreaterThan(UNIT_PRICE);

    // Every name the route could plausibly have read, all set to one cent.
    const intent = await createIntent(page, {
      amount: 1, amountMinor: 1, amount_total: 1, amount_total_minor: 1, currency: 'USD',
    });
    expect(intent.status).toBe(200);
    const providerReference = providerReferenceOf(intent.body);

    const tx = await getTransactionByProviderReference(odoo, providerReference);
    expect(tx, 'no transaction was registered for the intent').toBeTruthy();
    // Odoo re-read amount_total server-side; the body was never consulted.
    expect(tx!.amount).toBeCloseTo(priced.amount_total, 2);
    expect(tx!.amount).not.toBeCloseTo(0.01, 2);

    // Settle with NO override, so the fake PSP captures exactly what the intent
    // was authorized for. This is what gives the tamper above teeth: had the
    // request body reached `createIntent`, the intent would carry one cent,
    // this capture would be one cent, and Odoo would refuse to confirm.
    expect((await fakeConfirm(page, { providerReference })).status()).toBe(200);

    const settled = await getTransactionByProviderReference(odoo, providerReference);
    expect(settled?.state).toBe('done');
    expect(settled?.amount).toBeCloseTo(priced.amount_total, 2);
    expect((await getOrderByRef(odoo, priced.order_ref))?.state).toBe('sale');
    expect(await countPaymentsForTransaction(odoo, tx!.id)).toBe(1);

    // ---- and the barrier on the way OUT, on a SECOND order ----
    //
    // A fresh cart is required, not tidiness: `_process` re-reads
    // `tx.state == 'error'` AFTER _validate_amount and returns early
    // (payment/models/payment_transaction.py:736-738), so a transaction a
    // tampering client has poisoned can never be settled again — reusing the
    // one above would make this assertion untestable in either direction.
    await seedCartAndAddress(page);
    const second = await chooseCarrier(page, flatCarrierId);
    const secondIntent = await createIntent(page);
    expect(secondIntent.status).toBe(200);
    const secondReference = providerReferenceOf(secondIntent.body);

    // `amountMinor` here explicitly overrides what the intent authorized —
    // exactly what a browser lying about the capture would send.
    const lying = await fakeConfirm(page, {
      providerReference: secondReference, amountMinor: 1, currency: second.currency,
    });
    expect(lying.status()).toBe(502);
    expect((await getOrderByRef(odoo, second.order_ref))?.state).toBe('draft');
    const poisoned = await getTransactionByProviderReference(odoo, secondReference);
    expect(poisoned?.state).toBe('error');
    expect(await countPaymentsForTransaction(odoo, poisoned!.id)).toBe(0);
  });

// ---------------------------------------------------------------------------
// 7. A redelivered webhook does not pay twice
// ---------------------------------------------------------------------------

test('the same payment delivered twice posts exactly one account.payment',
  async ({ page }) => {
    await seedCartAndAddress(page);
    const priced = await chooseCarrier(page, flatCarrierId);
    const intent = await createIntent(page);
    expect(intent.status).toBe(200);
    const providerReference = providerReferenceOf(intent.body);

    const args = { providerReference };
    expect((await fakeConfirm(page, args)).status()).toBe(200);
    expect((await fakeConfirm(page, args)).status()).toBe(200);

    // Two distinct events really did reach Odoo — otherwise this would be
    // testing the replay store's event_id dedup, not the double-payment guard
    // at account_payment's call site, and the name would be a lie.
    expect(await countPspEvents(odoo, providerReference)).toBe(2);

    const tx = await getTransactionByProviderReference(odoo, providerReference);
    expect(tx?.state).toBe('done');
    expect(await countPaymentsForTransaction(odoo, tx!.id)).toBe(1);
    expect((await getOrderByRef(odoo, priced.order_ref))?.state).toBe('sale');
  });

// ---------------------------------------------------------------------------
// 8. DENIAL — CSRF on a checkout mutation
// ---------------------------------------------------------------------------

test('a checkout mutation without a valid CSRF token changes nothing', async ({ page }) => {
  await seedCartAndAddress(page);

  // POSITIVE CONTROL FIRST. Without it the denial below would also pass on a
  // malformed request, an unavailable carrier, or a cookie that was never
  // seeded — all of which answer 403 or 422 too.
  const honest = await chooseCarrier(page, flatCarrierId);
  expect(honest.carrier?.id).toBe(flatCarrierId);

  const forged = await browserFetch<{ error: { code: string } }>(
    page, '/api/v1/checkout/delivery',
    { method: 'POST', token: '', body: { carrier_id: expressCarrierId } });
  expect(forged.status).toBe(403);
  expect(forged.body.error.code).toBe('csrf_failed');

  // The carrier is still the one the honest call set: the write was refused,
  // not merely reported as refused.
  const after = await getSummary(page);
  expect(after.carrier?.id).toBe(flatCarrierId);
});

// ---------------------------------------------------------------------------
// 9. Routing — the two tiers answer their own paths
// ---------------------------------------------------------------------------

test('/api/psp/ reaches Next and /api/v1/ reaches Odoo, neither cacheable',
  async ({ page }) => {
    await seedCartAndAddress(page);
    await chooseCarrier(page, flatCarrierId);

    // Next's own handler answers with its JSON error shape. Routed to Odoo this
    // would be an HTML 404 page instead.
    const webhook = await page.request.post('/api/psp/webhook', {
      headers: { 'Content-Type': 'application/json', 'psp-signature': 'garbage' },
      data: '{}',
    });
    expect(webhook.status()).toBe(400);
    expect((await webhook.json()).error).toBe('bad_signature');
    expect(webhook.headers()['cache-control'] ?? '').toContain('no-store');

    // Odoo answers with the {data,meta} envelope, private and per-session.
    const summary = await browserFetch(page, '/api/v1/checkout/summary');
    expect(summary.status).toBe(200);
    expect(summary.headers['cache-control']).toContain('no-store');
    expect(summary.headers['vary']).toContain('Cookie');

    // The Next-owned payment route is no-store too: it carries the order total.
    const intent = await createIntent(page);
    expect(intent.status).toBe(200);
    expect(intent.headers['cache-control'] ?? '').toContain('no-store');
  });

// ---------------------------------------------------------------------------
// 10. DENIAL — a guest cannot attach a cart to somebody's account
// ---------------------------------------------------------------------------

test('the guest contact step refuses an email that already owns an account',
  async ({ page }) => {
    await addToCart(page);
    await page.goto('/checkout');
    await expect(page.getByTestId('contact-form')).toBeVisible();

    await page.getByTestId('contact-email').fill(MEMBER_LOGIN);
    await page.getByTestId('contact-submit').click();

    // The shopper is told to sign in, not silently bound to the account.
    await expect(page.getByTestId('contact-account-exists')).toBeVisible();
    await expect(page.getByTestId('step-contact-done')).toHaveCount(0);

    const denied = await browserFetch<{ error: { code: string } }>(
      page, '/api/v1/checkout/contact', { method: 'POST', body: { email: MEMBER_LOGIN } });
    expect(denied.status).toBe(409);
    expect(denied.body.error.code).toBe('account_exists');

    // And the cart really was not re-pointed at the member's partner — a 409
    // that still wrote would be the takeover this test exists to prevent.
    const [member] = await searchRead<{ partner_id: [number, string] }>(
      odoo, 'res.users', [['login', '=', MEMBER_LOGIN]], ['partner_id']);

    const cart = await browserFetch<{ data: { cart: { id: number | null } } }>(
      page, '/api/v1/cart');
    const order = await readRecord<{ partner_id: [number, string] | false }>(
      odoo, 'sale.order', cart.body.data.cart.id!, ['partner_id']);
    const boundPartnerId = order.partner_id === false ? null : order.partner_id[0];
    expect(boundPartnerId).not.toBe(member.partner_id[0]);
  });

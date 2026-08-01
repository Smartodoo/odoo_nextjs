import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';

const ODOO_BASE_URL = process.env.ODOO_BASE_URL ?? 'http://127.0.0.1:8069';
const ODOO_DB = process.env.ODOO_DB ?? 'odoo_nextjs';
const ODOO_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const ODOO_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';

/**
 * Authenticate against Odoo's own JSON-RPC.
 *
 * The e2e suite seeds fixtures through Odoo's back office rather than our REST
 * API on purpose: the point is to prove that a change made in the ERP reaches
 * the rendered frontend, so the test must not use the same path it is verifying.
 */
export async function authenticatedOdoo(): Promise<APIRequestContext> {
  const context = await playwrightRequest.newContext({ baseURL: ODOO_BASE_URL });
  const response = await context.post('/web/session/authenticate', {
    data: {
      jsonrpc: '2.0',
      method: 'call',
      params: { db: ODOO_DB, login: ODOO_LOGIN, password: ODOO_PASSWORD },
    },
  });
  const body = await response.json();
  if (body.error || !body.result?.uid) {
    throw new Error(`Odoo authentication failed: ${JSON.stringify(body.error ?? body)}`);
  }
  return context;
}

export async function callKw<T>(
  context: APIRequestContext,
  model: string,
  method: string,
  args: unknown[],
  kwargs: Record<string, unknown> = {},
): Promise<T> {
  const response = await context.post('/web/dataset/call_kw', {
    data: { jsonrpc: '2.0', method: 'call', params: { model, method, args, kwargs } },
  });
  const body = await response.json();
  if (body.error) {
    throw new Error(`${model}.${method} failed: ${JSON.stringify(body.error)}`);
  }
  return body.result as T;
}

const PAGE_MODEL = 'website_api.block_page';
const CONFIG_MODEL = 'ir.config_parameter';

export async function deletePagesBySlug(context: APIRequestContext, slugs: string[]) {
  const ids = await callKw<number[]>(context, PAGE_MODEL, 'search', [[['slug', 'in', slugs]]]);
  if (ids.length) await callKw(context, PAGE_MODEL, 'unlink', [ids]);
}

/** The canonical page-content envelope. Slice 4 split `content_json` into
 *  `draft_json` (composer working copy) and `published_json` (what the public
 *  endpoint serves); the old column no longer exists, so writing it raises. */
export type PageContent = { schema_version: 1; blocks: unknown[] };

export const pageContent = (blocks: unknown[]): PageContent => ({
  schema_version: 1,
  blocks,
});

export async function createPage(
  context: APIRequestContext,
  values: {
    name: string;
    slug: string;
    is_published: boolean;
    published_json?: PageContent;
    draft_json?: PageContent;
  },
): Promise<number> {
  return callKw<number>(context, PAGE_MODEL, 'create', [values]);
}

export async function writePage(
  context: APIRequestContext,
  id: number,
  values: Record<string, unknown>,
): Promise<boolean> {
  return callKw<boolean>(context, PAGE_MODEL, 'write', [[id], values]);
}

/** `false` when the parameter is unset — that is what Odoo's get_param returns. */
export async function getConfigParam(
  context: APIRequestContext,
  key: string,
): Promise<string | false> {
  return callKw<string | false>(context, CONFIG_MODEL, 'get_param', [key]);
}

/**
 * Point an Odoo config parameter somewhere, or remove it when value is null.
 *
 * The suite uses this to aim `website_api.revalidate_url` at the ephemeral port
 * Playwright actually started, instead of trusting whatever the developer's
 * machine happens to have configured. Without it the webhook fires into
 * whatever else owns port 3000 and the revalidation test passes or fails for
 * reasons that have nothing to do with this codebase.
 */
export async function setConfigParam(
  context: APIRequestContext,
  key: string,
  value: string | null,
): Promise<void> {
  if (value === null) {
    const ids = await callKw<number[]>(context, CONFIG_MODEL, 'search', [[['key', '=', key]]]);
    if (ids.length) await callKw(context, CONFIG_MODEL, 'unlink', [ids]);
    return;
  }
  await callKw(context, CONFIG_MODEL, 'set_param', [key, value]);
}

const PRODUCT_MODEL = 'product.template';
const REDIRECT_MODEL = 'website_api.redirect';

export async function createProduct(
  context: APIRequestContext,
  values: Record<string, unknown>,
): Promise<number> {
  return callKw<number>(context, PRODUCT_MODEL, 'create', [values]);
}

export async function writeProduct(
  context: APIRequestContext,
  id: number,
  values: Record<string, unknown>,
): Promise<boolean> {
  return callKw<boolean>(context, PRODUCT_MODEL, 'write', [[id], values]);
}

export async function deleteProductsByName(context: APIRequestContext, prefix: string) {
  const ids = await callKw<number[]>(
    context, PRODUCT_MODEL, 'search', [[['name', 'like', prefix]]]);
  if (ids.length) await callKw(context, PRODUCT_MODEL, 'unlink', [ids]);
}

/**
 * Redirect rows outlive the products that produced them, by design — that is
 * the whole point of a 301 store. The suite still has to sweep its own, or
 * every run leaves another dead row in the map the proxy hydrates.
 */
export async function deleteRedirectsMatching(context: APIRequestContext, fragment: string) {
  const ids = await callKw<number[]>(
    context, REDIRECT_MODEL, 'search',
    [[['from_path', 'like', fragment]]],
    { context: { active_test: false } },
  );
  if (ids.length) await callKw(context, REDIRECT_MODEL, 'unlink', [ids]);
}

const VARIANT_MODEL = 'product.product';
const ATTRIBUTE_MODEL = 'product.attribute';
const ORDER_MODEL = 'sale.order';
const USER_MODEL = 'res.users';
const PARTNER_MODEL = 'res.partner';

/**
 * Create an attribute with `create_variant='always'`, so a template carrying it
 * explodes into several product.product rows.
 *
 * The cart takes a VARIANT id, never a template id. In this dev DB every
 * single-variant product happens to get a variant id equal to its template id,
 * so a route that confuses the two passes here and breaks on the first real
 * multi-variant catalog. A fixture whose ids cannot coincide is the only way to
 * make that bug visible from a test.
 */
export async function createVariantAttribute(
  context: APIRequestContext,
  name: string,
  values: string[],
): Promise<number> {
  return callKw<number>(context, ATTRIBUTE_MODEL, 'create', [{
    name,
    create_variant: 'always',
    value_ids: values.map((value) => [0, 0, { name: value }]),
  }]);
}

export async function deleteAttributesByName(context: APIRequestContext, name: string) {
  const ids = await callKw<number[]>(
    context, ATTRIBUTE_MODEL, 'search', [[['name', '=', name]]]);
  if (ids.length) await callKw(context, ATTRIBUTE_MODEL, 'unlink', [ids]);
}

export async function readRecord<T>(
  context: APIRequestContext,
  model: string,
  id: number,
  fields: string[],
): Promise<T> {
  const [record] = await callKw<T[]>(context, model, 'read', [[id], fields]);
  return record;
}

export async function searchRead<T>(
  context: APIRequestContext,
  model: string,
  domain: unknown[],
  fields: string[],
): Promise<T[]> {
  return callKw<T[]>(
    context, model, 'search_read', [domain, fields],
    { context: { active_test: false } },
  );
}

/**
 * `check_object_reference` is the only PUBLIC xmlid resolver on ir.model.data —
 * `_xmlid_to_res_id` and friends are underscore-prefixed and call_kw refuses
 * them. It answers [model, id]; we only ever want the id.
 */
export async function resolveXmlId(
  context: APIRequestContext,
  module: string,
  name: string,
): Promise<number> {
  const [, id] = await callKw<[string, number]>(
    context, 'ir.model.data', 'check_object_reference', [module, name]);
  return id;
}

/**
 * Drop orders, cancelling whatever is past draft on the way.
 *
 * Two Odoo guards make the naive `unlink` fail once checkout is in play:
 *   - `_unlink_except_draft_or_cancel` (sale/models/sale_order.py:1003) refuses
 *     to delete a CONFIRMED order outright, and this suite confirms orders;
 *   - `action_cancel` (:1295) refuses a LOCKED one, which is what "Lock
 *     Confirmed Sales" produces.
 * So: unlock, cancel, then unlink. Cancelling also cascades into
 * `sale_stock._action_cancel` (:252-258), which cancels the delivery pickings —
 * without that the stock.move rows keep a reference to our products and the
 * product unlink further down the teardown is refused.
 */
export async function unlinkOrders(context: APIRequestContext, orderIds: number[]) {
  if (!orderIds.length) return;
  await callKw(context, ORDER_MODEL, 'write', [orderIds, { locked: false }]);
  const live = await callKw<number[]>(
    context, ORDER_MODEL, 'search',
    [[['id', 'in', orderIds], ['state', 'not in', ['draft', 'cancel']]]]);
  if (live.length) await callKw(context, ORDER_MODEL, 'action_cancel', [live]);
  await callKw(context, ORDER_MODEL, 'unlink', [orderIds]);
}

/**
 * Sweep the carts this suite caused.
 *
 * Must run BEFORE the products and the portal user are unlinked: sale.order.line
 * points at product.product and sale.order.partner_id is required, so both
 * deletions are refused by the database while a draft cart still references
 * them. Leaving the orders behind would therefore not just litter — it would
 * silently defeat the rest of the teardown.
 */
export async function deleteCartsForProducts(context: APIRequestContext, prefix: string) {
  const variantIds = await callKw<number[]>(
    context, VARIANT_MODEL, 'search', [[['name', 'like', prefix]]],
    { context: { active_test: false } },
  );
  if (!variantIds.length) return;
  const orderIds = await callKw<number[]>(
    context, ORDER_MODEL, 'search', [[['order_line.product_id', 'in', variantIds]]]);
  await unlinkOrders(context, orderIds);
}

/** Every order a given customer email owns, confirmed ones included. */
export async function deleteOrdersByPartnerEmail(context: APIRequestContext, email: string) {
  const orderIds = await callKw<number[]>(
    context, ORDER_MODEL, 'search', [[['partner_id.email', '=ilike', email]]]);
  await unlinkOrders(context, orderIds);
}

/**
 * Drop the delivery paperwork confirmation produced.
 *
 * A `consu` product is still stock-managed enough for `sale_stock` to launch a
 * stock rule, so `action_confirm` leaves a picking + stock.move pointing at the
 * product — measured on this database, not assumed. Those references outlive
 * the order and would block `deleteProductsByName`. Moves are only deletable in
 * draft/cancel (stock/models/stock_move.py:2138-2141), which is why the orders
 * must have been cancelled first.
 */
export async function deletePickingsForProducts(context: APIRequestContext, prefix: string) {
  const variantIds = await callKw<number[]>(
    context, VARIANT_MODEL, 'search', [[['name', 'like', prefix]]],
    { context: { active_test: false } },
  );
  if (!variantIds.length) return;
  const moves = await searchRead<{ id: number; picking_id: [number, string] | false }>(
    context, 'stock.move', [['product_id', 'in', variantIds]], ['picking_id']);
  if (!moves.length) return;
  const pickingIds = [...new Set(moves.map((m) => m.picking_id).filter(Boolean)
    .map((p) => (p as [number, string])[0]))];
  if (pickingIds.length) {
    await callKw(context, 'stock.picking', 'action_cancel', [pickingIds]);
    await callKw(context, 'stock.picking', 'unlink', [pickingIds]);
  }
  const orphans = await callKw<number[]>(
    context, 'stock.move', 'search', [[['id', 'in', moves.map((m) => m.id)]]]);
  if (orphans.length) await callKw(context, 'stock.move', 'unlink', [orphans]);
}

const CARRIER_MODEL = 'delivery.carrier';

export async function createCarrier(
  context: APIRequestContext,
  values: Record<string, unknown>,
): Promise<number> {
  return callKw<number>(context, CARRIER_MODEL, 'create', [values]);
}

/**
 * Carriers go AFTER the orders and BEFORE the products: `delivery.carrier`
 * holds a required `product_id` (delivery/models/delivery_carrier.py:56), and
 * that same delivery product is what `_create_delivery_line` puts on every
 * order line, so either deletion is refused while the other side survives.
 */
export async function deleteCarriers(context: APIRequestContext, prefix: string) {
  const ids = await callKw<number[]>(
    context, CARRIER_MODEL, 'search', [[['name', 'like', prefix]]],
    { context: { active_test: false } },
  );
  if (ids.length) await callKw(context, CARRIER_MODEL, 'unlink', [ids]);
}

export interface OdooOrder {
  id: number;
  name: string;
  state: string;
  amount_total: number;
  carrier_id: [number, string] | false;
  partner_id: [number, string] | false;
}

/** The order as the ERP sees it — the oracle every confirmation assertion uses. */
export async function getOrderByRef(
  context: APIRequestContext,
  ref: string,
): Promise<OdooOrder | null> {
  const [order] = await searchRead<OdooOrder>(
    context, ORDER_MODEL, [['name', '=', ref]],
    ['name', 'state', 'amount_total', 'carrier_id', 'partner_id']);
  return order ?? null;
}

export interface OdooTransaction {
  id: number;
  reference: string;
  state: string;
  amount: number;
  provider_reference: string;
  payment_id: [number, string] | false;
}

export async function getTransactionByProviderReference(
  context: APIRequestContext,
  providerReference: string,
): Promise<OdooTransaction | null> {
  const [tx] = await searchRead<OdooTransaction>(
    context, 'payment.transaction', [['provider_reference', '=', providerReference]],
    ['reference', 'state', 'amount', 'provider_reference', 'payment_id']);
  return tx ?? null;
}

/**
 * How many `account.payment` rows a transaction produced.
 *
 * The double-payment guard lives at the CALL SITE, not inside `_create_payment`
 * (account_payment/models/payment_transaction.py:106-121), so this count is the
 * only end-to-end evidence that a redelivered webhook did not post the money
 * to the ledger twice.
 */
export async function countPaymentsForTransaction(
  context: APIRequestContext,
  txId: number,
): Promise<number> {
  const ids = await callKw<number[]>(
    context, 'account.payment', 'search', [[['payment_transaction_id', '=', txId]]],
    { context: { active_test: false } },
  );
  return ids.length;
}

/** Rows in the shared replay store — proof a settle really reached Odoo. */
export async function countPspEvents(
  context: APIRequestContext,
  providerReference: string,
): Promise<number> {
  const ids = await callKw<number[]>(
    context, 'website_api.psp_event', 'search',
    [[['provider_reference', '=', providerReference]]]);
  return ids.length;
}

/**
 * `email` is separate from `login` on purpose, and specs that exercise anything
 * email-driven must pass it: `res.users.create` does NOT copy the login onto
 * the delegated res.partner, so a user created without it owns a contact whose
 * `email` is empty. Anything searching partners by address — the guest-checkout
 * anti-takeover guard, for one — then finds nothing and behaves as if the
 * account did not exist.
 */
export async function createPortalUser(
  context: APIRequestContext,
  values: { name: string; login: string; password: string; email?: string },
): Promise<number> {
  // check_object_reference is the only PUBLIC xmlid resolver on ir.model.data;
  // _xmlid_to_res_id and friends are underscore-prefixed and call_kw refuses
  // them. It answers [model, id].
  const [, groupId] = await callKw<[string, number]>(
    context, 'ir.model.data', 'check_object_reference', ['base', 'group_portal']);
  return callKw<number>(context, USER_MODEL, 'create', [{
    ...values,
    group_ids: [[6, 0, [groupId]]],
  }]);
}

/**
 * A plain EMPLOYEE: base.group_user and nothing else.
 *
 * Specifically NOT an editor. The storefront login guard refuses internal
 * users but carves out website_api.group_website_api_editor so the composer
 * is reachable, and `admin` qualifies for that carve-out transitively
 * (website.group_website_designer implies it). Asserting the refusal against
 * admin therefore tests nothing — it is the carve-out, not the guard. This
 * fixture is the user the guard is actually supposed to stop.
 */
export async function createInternalUser(
  context: APIRequestContext,
  values: { name: string; login: string; password: string; email?: string },
): Promise<number> {
  const [, groupId] = await callKw<[string, number]>(
    context, 'ir.model.data', 'check_object_reference', ['base', 'group_user']);
  return callKw<number>(context, USER_MODEL, 'create', [{
    ...values,
    group_ids: [[6, 0, [groupId]]],
  }]);
}

/**
 * Delete a user AND the partner it delegates to.
 *
 * res.users `_inherits` res.partner, and the ORM's unlink does not follow the
 * delegation — dropping only the user would leave a growing pile of orphan
 * contacts in the customer list, one per suite run.
 */
export async function deleteUsersByLogin(context: APIRequestContext, login: string) {
  const users = await callKw<{ id: number; partner_id: [number, string] }[]>(
    context, USER_MODEL, 'search_read',
    [[['login', '=', login]], ['partner_id']],
    { context: { active_test: false } },
  );
  if (!users.length) return;
  await callKw(context, USER_MODEL, 'unlink', [users.map((user) => user.id)]);
  const partnerIds = users.map((user) => user.partner_id[0]);
  const surviving = await callKw<number[]>(
    context, PARTNER_MODEL, 'search', [[['id', 'in', partnerIds]]],
    { context: { active_test: false } },
  );
  if (surviving.length) await callKw(context, PARTNER_MODEL, 'unlink', [surviving]);
}

/**
 * Drop loginless contacts carrying an email, leaving any real user's own
 * contact alone (`deleteUsersByLogin` owns that one). Used to sweep the guest
 * partners a checkout run can mint behind a fixture's back.
 */
export async function deletePartnersWithoutUser(context: APIRequestContext, email: string) {
  const ids = await callKw<number[]>(
    context, PARTNER_MODEL, 'search',
    [[['email', '=ilike', email], ['user_ids', '=', false]]],
    { context: { active_test: false } },
  );
  if (ids.length) await callKw(context, PARTNER_MODEL, 'unlink', [ids]);
}

/** The res.partner behind a res.users id — orders belong to the partner. */
export async function partnerIdOf(context: APIRequestContext, userId: number): Promise<number> {
  const [user] = await callKw<{ partner_id: [number, string] }[]>(
    context, USER_MODEL, 'read', [[userId], ['partner_id']]);
  return user.partner_id[0];
}

/**
 * A confirmed order for `partnerId`. Tear it down with `unlinkOrders`, which
 * already knows the unlock → cancel → unlink dance and the stock cascade.
 */
export async function createConfirmedOrder(
  context: APIRequestContext,
  partnerId: number,
  productId: number,
): Promise<number> {
  const orderId = await callKw<number>(context, ORDER_MODEL, 'create', [{
    partner_id: partnerId,
    order_line: [[0, 0, { product_id: productId, product_uom_qty: 2 }]],
  }]);
  await callKw(context, ORDER_MODEL, 'action_confirm', [[orderId]]);
  return orderId;
}

/**
 * Drain the revalidation outbox NOW instead of waiting for its cron.
 *
 * Since Slice 5b a cache purge is a row in website_api.revalidation_outbox,
 * committed with the change and POSTed by an ir.cron that runs every minute.
 * That is deliberate — it is what makes a purge survive a crash — but it means
 * a spec that writes through Odoo and immediately re-reads the page is racing
 * a 60-second timer it cannot see. Three specs failed exactly that way when
 * the outbox landed.
 *
 * Calling drain() is better than lengthening the timeout: it is deterministic,
 * it does not add a minute to the suite, and it exercises the real delivery
 * path rather than a sleep.
 */
export async function drainRevalidationOutbox(context: APIRequestContext) {
  await callKw(context, 'website_api.revalidation_outbox', 'drain', []);
}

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

export async function createPage(
  context: APIRequestContext,
  values: { name: string; slug: string; is_published: boolean; content_json: unknown },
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
  if (orderIds.length) await callKw(context, ORDER_MODEL, 'unlink', [orderIds]);
}

export async function createPortalUser(
  context: APIRequestContext,
  values: { name: string; login: string; password: string },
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

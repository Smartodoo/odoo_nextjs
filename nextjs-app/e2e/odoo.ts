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

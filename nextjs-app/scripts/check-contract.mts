/**
 * Assert a LIVE Odoo answers with the shapes deploy/openapi.yaml promises.
 *
 * Deliberately narrow: it checks the envelope and the required keys of each
 * `data` payload, not every field's type. A full validator would be a second
 * implementation of the schema and would drift from it — which is the exact
 * problem this script exists to catch.
 *
 * Run against a running Odoo:  npm run check:contract
 *
 * .mts, not .ts: top-level await needs ESM, and tsx compiles a bare .ts in
 * this CommonJS-package repo to cjs, where it is a syntax error.
 */

const BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

type Check = { path: string; required: string[] };

const ANONYMOUS: Check[] = [
  { path: '/api/v1/me', required: ['authenticated', 'partner'] },
  { path: '/api/v1/catalog/products', required: ['items', 'next_cursor'] },
  { path: '/api/v1/pages/home', required: ['blocks', 'name', 'slug', 'seo', 'published_version'] },
  { path: '/api/v1/cart', required: ['cart'] },
];

// The portal routes must REFUSE an anonymous caller — an empty 200 would mean
// the record-rule scoping silently stopped applying, which is worse than any
// missing field.
const ANONYMOUS_DENIED: string[] = ['/api/v1/portal/orders', '/api/v1/portal/invoices'];

let failures = 0;

for (const check of ANONYMOUS) {
  const response = await fetch(`${BASE}${check.path}`, { headers: { Accept: 'application/json' } });
  const body = await response.json();

  if (!response.ok) {
    console.error(`FAIL ${check.path}: HTTP ${response.status}`);
    failures += 1;
    continue;
  }
  // The envelope itself is part of the contract: a route that forgets it
  // breaks every consumer at once.
  if (!('data' in body) || !('meta' in body) || !('request_id' in body.meta)) {
    console.error(`FAIL ${check.path}: envelope missing data/meta.request_id`);
    failures += 1;
    continue;
  }
  const missing = check.required.filter((key) => !(key in body.data));
  if (missing.length) {
    console.error(`FAIL ${check.path}: data is missing ${missing.join(', ')}`);
    failures += 1;
    continue;
  }
  console.log(`ok   ${check.path}`);
}

for (const path of ANONYMOUS_DENIED) {
  const response = await fetch(`${BASE}${path}`, { headers: { Accept: 'application/json' } });
  const body = await response.json().catch(() => null);
  if (response.status !== 401 || body?.error?.code !== 'unauthorized') {
    console.error(`FAIL ${path}: anonymous expected 401 unauthorized, got HTTP ${response.status} ${body?.error?.code ?? ''}`);
    failures += 1;
    continue;
  }
  console.log(`ok   ${path} (401 for anonymous)`);
}

if (failures) {
  console.error(`\n${failures} contract check(s) failed`);
  process.exit(1);
}
console.log('\ncontract ok');

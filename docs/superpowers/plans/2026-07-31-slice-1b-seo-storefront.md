# Slice 1b — SEO, Redirects & Storefront — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render the catalog in Next.js with correct SEO, and stop slug changes from silently killing ranked URLs.

**Architecture:** Next.js renders an anonymous, ISR-cached shell (name, description, image, anonymous list price) and fetches per-customer price and live stock as `no-store` client islands. A new `website_api.redirect` model records a 301 whenever a product slug changes; Next.js middleware serves those redirects from an in-memory map hydrated once, never per-request. JSON-LD is emitted from the **anonymous** list price so structured data always matches the cacheable render.

**Tech Stack:** Odoo 19 (`website_sale`), Next.js 16 App Router, Playwright.

**Depends on:** Slice 1a (catalog API + context seam). **Spec:** [`2026-07-31-slice-1-catalog-read-design.md`](../specs/2026-07-31-slice-1-catalog-read-design.md) — its **Reconciliation resolutions** section is authoritative.

---

## Environment facts

| Thing | Value |
|---|---|
| Workspace | `/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs` — **quote it** (space and `&`) |
| Next.js port | **3100** |
| Odoo | port 8069, DB `odoo_nextjs`; seeded products exist (ids 373–375: Blue Office Chair, Oak Desk, Desk Lamp) and categories 1–2 |
| Baseline | **63 Odoo tests + 6 Playwright tests passing** — must not regress |

Stop Odoo before the unit suite (`lsof -ti :8069 | xargs kill`), restart after (`nohup python3 server/odoo-bin -c odoo.conf > /tmp/odoo-slice1.log 2>&1 &`).

## Verified APIs

- `website.seo.metadata` fields — `server/addons/website/models/mixins.py:23-28`: `website_meta_title`, `website_meta_description`, `website_meta_keywords`, `website_meta_og_img`, `seo_name`. **Reuse these; never invent parallel SEO fields.** `product.template` already inherits this mixin.
- `_get_combination_info` returns `price`, `list_price`, `has_discounted_price` (`website_sale/models/product_template.py:457`).
- Odoo 19: `models.Constraint('unique(...)', 'msg')`, NOT `_sql_constraints`.
- Next 16: `revalidateTag(tag, { expire: 0 })` for a hard purge (`'max'` is stale-while-revalidate); `cookies()` and route `params` are async.
- Slice 0 provides `_register_revalidate(env, tags)` — **always use it, never inline `postcommit.add`.**

## File structure

| File | Responsibility |
|---|---|
| `odoo-addon/website_api/models/redirect.py` | NEW — `website_api.redirect` + `website_api.slug_redirect.mixin` |
| `odoo-addon/website_api/models/product_template.py` | NEW — inherit the mixin, expose the SEO slug |
| `odoo-addon/website_api/controllers/seo.py` | NEW — redirects hydration + sitemap enumeration |
| `nextjs-app/app/shop/page.tsx` | NEW — PLP (ISR) |
| `nextjs-app/app/shop/[slug]/page.tsx` | NEW — PDP (ISR) + JSON-LD |
| `nextjs-app/components/PriceIsland.tsx`, `StockIsland.tsx` | NEW — client islands, `no-store` |
| `nextjs-app/middleware.ts` | NEW — 301 redirect serving |
| `nextjs-app/app/sitemap.ts`, `app/robots.ts` | NEW |

---

## Task 1: The redirect store and slug mixin

A renamed slug must 301, not 404 — otherwise ranked URLs and inbound links die silently, with no error and no test catching it.

**Files:** Create `models/redirect.py`, `models/product_template.py`; modify `models/__init__.py`, `security/ir.model.access.csv`; create `tests/test_redirect.py`; modify `tests/__init__.py`

- [ ] **Step 1: Write the failing test**

Create `odoo-addon/website_api/tests/test_redirect.py`:

```python
from odoo.tests import HttpCase, TransactionCase, tagged


@tagged('post_install', '-at_install')
class TestSlugRedirect(TransactionCase):

    def _slugs(self, from_path):
        return self.env['website_api.redirect'].search([('from_path', '=', from_path)])

    def test_renaming_a_product_slug_creates_a_301(self):
        product = self.env['product.template'].create({
            'name': 'Redirect Probe', 'is_published': True, 'seo_name': 'redirect-probe',
        })
        product.write({'seo_name': 'redirect-probe-renamed'})
        redirect = self._slugs('/shop/redirect-probe')
        self.assertTrue(redirect, 'no redirect row was created for the old slug')
        self.assertEqual(redirect.to_path, '/shop/redirect-probe-renamed')
        self.assertEqual(redirect.code, '301')

    def test_no_redirect_when_the_slug_is_unchanged(self):
        product = self.env['product.template'].create({
            'name': 'Stable Probe', 'is_published': True, 'seo_name': 'stable-probe',
        })
        product.write({'name': 'Stable Probe Renamed Title'})
        self.assertFalse(self._slugs('/shop/stable-probe'))

    def test_renaming_back_does_not_create_a_redirect_loop(self):
        product = self.env['product.template'].create({
            'name': 'Loop Probe', 'is_published': True, 'seo_name': 'loop-a',
        })
        product.write({'seo_name': 'loop-b'})
        product.write({'seo_name': 'loop-a'})
        # A row whose target equals its source would send the browser in circles.
        for redirect in self.env['website_api.redirect'].search([]):
            self.assertNotEqual(redirect.from_path, redirect.to_path)


@tagged('post_install', '-at_install')
class TestRedirectEndpoint(HttpCase):

    def test_hydration_endpoint_lists_active_redirects(self):
        self.env['website_api.redirect'].create({
            'from_path': '/shop/old', 'to_path': '/shop/new', 'code': '301',
        })
        body = self.url_open('/api/v1/seo/redirects').json()
        pairs = {(item['from'], item['to']) for item in body['data']['items']}
        self.assertIn(('/shop/old', '/shop/new'), pairs)
```

Append `from . import test_redirect` to `tests/__init__.py`.

- [ ] **Step 2: Run and see it fail** (`--test-tags /website_api:TestSlugRedirect`). Expected: `KeyError`/`ValueError` — the model `website_api.redirect` does not exist.

- [ ] **Step 3: Implement the models**

Create `odoo-addon/website_api/models/redirect.py`:

```python
from odoo import fields, models

from ..utils.revalidate import _register_revalidate


class Redirect(models.Model):
    """Editor-managed 301/302 store.

    Next.js redirects() in next.config is build-time only and cannot be edited
    without a redeploy, so it cannot serve editor-driven slug changes. This model
    is the source of truth; middleware serves it from a hydrated in-memory map.
    """

    _name = 'website_api.redirect'
    _description = 'Headless URL Redirect'
    _order = 'from_path'

    from_path = fields.Char(required=True, index=True)
    to_path = fields.Char(required=True)
    code = fields.Selection([('301', 'Permanent'), ('302', 'Temporary')],
                            default='301', required=True)
    active = fields.Boolean(default=True)

    _from_path_uniq = models.Constraint(
        'unique(from_path)', 'A redirect already exists for this path.')


class SlugRedirectMixin(models.AbstractModel):
    """Records a 301 whenever a model's public slug changes.

    Without this, the first rename silently 404s a previously ranked URL - the
    single most invisible SEO regression in a headless migration.
    """

    _name = 'website_api.slug_redirect.mixin'
    _description = 'Slug Redirect Mixin'

    def _slug_field(self):
        """Field holding the public slug. Override per model."""
        return 'seo_name'

    def _slug_url(self, slug):
        """Public URL for a slug. Override per model."""
        raise NotImplementedError

    def write(self, vals):
        slug_field = self._slug_field()
        if slug_field not in vals:
            return super().write(vals)

        previous = {record.id: record[slug_field] for record in self}
        result = super().write(vals)

        Redirect = self.env['website_api.redirect'].sudo()
        for record in self:
            old, new = previous.get(record.id), record[slug_field]
            if not old or not new or old == new:
                continue
            from_path, to_path = self._slug_url(old), self._slug_url(new)
            if from_path == to_path:
                continue
            existing = Redirect.search([('from_path', '=', from_path)], limit=1)
            if existing:
                existing.write({'to_path': to_path, 'active': True})
            else:
                Redirect.create({'from_path': from_path, 'to_path': to_path, 'code': '301'})
            # Renaming back would otherwise leave a row pointing at itself.
            Redirect.search([('from_path', '=', to_path), ('to_path', '=', from_path)]).unlink()
            _register_revalidate(self.env, {'redirects', f'product:{record.id}'})
        return result
```

Create `odoo-addon/website_api/models/product_template.py`:

```python
from odoo import models


class ProductTemplate(models.Model):
    _name = 'product.template'
    _inherit = ['product.template', 'website_api.slug_redirect.mixin']

    def _slug_url(self, slug):
        return f'/shop/{slug}'
```

Replace `models/__init__.py` (keep existing lines, order matters — the mixin must load before the model that inherits it):

```python
from . import redirect
from . import website_block
from . import product_template
```

Add to `security/ir.model.access.csv`:

```csv
access_redirect_admin,redirect.admin,model_website_api_redirect,base.group_system,1,1,1,1
access_redirect_public,redirect.public,model_website_api_redirect,,1,0,0,0
```

- [ ] **Step 4: Implement the endpoint**

Create `odoo-addon/website_api/controllers/seo.py`:

```python
from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.response import success

# Minimal fields only: this endpoint is polled for the whole URL set, so reading
# full records would put avoidable load on the ERP.
SITEMAP_FIELDS = ['id', 'seo_name', 'name', 'write_date']


class SeoController(http.Controller):

    @http.route('/api/v1/seo/redirects', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def redirects(self, **kwargs):
        """Full redirect map. Next.js middleware hydrates this ONCE and serves
        from memory - never one Odoo call per request."""
        rows = request.env['website_api.redirect'].search_read(
            [('active', '=', True)], ['from_path', 'to_path', 'code'])
        return success({'items': [
            {'from': r['from_path'], 'to': r['to_path'], 'code': r['code']} for r in rows
        ]})

    @http.route('/api/v1/seo/sitemap', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def sitemap(self, **kwargs):
        """Minimal URL enumeration for sitemap generation."""
        products = request.env['product.template'].search_read(
            [('website_published', '=', True)], SITEMAP_FIELDS)
        return success({'items': [
            {
                'path': f"/shop/{p['seo_name'] or p['id']}",
                'lastmod': p['write_date'].isoformat() if p.get('write_date') else None,
            }
            for p in products
        ]})
```

Append `from . import seo` to `controllers/__init__.py`.

- [ ] **Step 5: Run tests until green**, then the FULL suite (expect ≥ 67). **Step 6: Commit** — `feat: add slug-change 301 redirect store and SEO enumeration endpoints`

---

## Task 2: Storefront PLP and PDP with client islands

**Files:** Create `nextjs-app/app/shop/page.tsx`, `app/shop/[slug]/page.tsx`, `components/PriceIsland.tsx`, `components/StockIsland.tsx`

- [ ] **Step 1: Create the islands**

Create `nextjs-app/components/PriceIsland.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';

type Offer = { price: number; list_price: number; has_discounted_price: boolean };

/**
 * Per-customer price. A client island on purpose: the pricelist depends on WHO
 * is asking, so this must never be baked into the shared ISR payload. The
 * anonymous list price is rendered server-side as the initial value.
 */
export default function PriceIsland({ productId, fallback }: { productId: number; fallback: number }) {
  const [offer, setOffer] = useState<Offer | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/catalog/products/${productId}/offer`, { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => { if (!cancelled && body) setOffer(body.data); })
      .catch(() => { /* keep the anonymous price on failure */ });
    return () => { cancelled = true; };
  }, [productId]);

  const price = offer?.price ?? fallback;
  return (
    <p className="text-2xl font-semibold" data-testid="price">
      {price.toFixed(2)}
      {offer?.has_discounted_price ? (
        <span className="ml-2 text-base text-gray-500 line-through">{offer.list_price.toFixed(2)}</span>
      ) : null}
    </p>
  );
}
```

Create `nextjs-app/components/StockIsland.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';

/** Live stock. Never cached: it changes constantly and is not per-page content. */
export default function StockIsland({ productId }: { productId: number }) {
  const [inStock, setInStock] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/catalog/products/${productId}/availability`, { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => { if (!cancelled && body) setInStock(body.data.in_stock); })
      .catch(() => { /* stay silent rather than claim a stock state we don't know */ });
    return () => { cancelled = true; };
  }, [productId]);

  if (inStock === null) return null;
  return (
    <p data-testid="stock" className={inStock ? 'text-green-700' : 'text-red-700'}>
      {inStock ? 'In stock' : 'Out of stock'}
    </p>
  );
}
```

- [ ] **Step 2: Create the PLP** — `nextjs-app/app/shop/page.tsx`:

```tsx
import Link from 'next/link';
import { odooFetch } from '@/lib/odoo';

type ProductListItem = {
  id: number; name: string; slug: string; list_price: number; image: string;
};

export const revalidate = 3600;

export default async function ShopPage() {
  const { items } = await odooFetch<{ items: ProductListItem[] }>(
    '/api/v1/catalog/products?limit=24',
    { tags: ['product-list'], revalidate },
  );

  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="mb-6 text-3xl font-bold">Shop</h1>
      <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3" data-testid="product-grid">
        {items.map((product) => (
          <li key={product.id} className="rounded border p-4">
            <Link href={`/shop/${product.slug}`}>
              <h2 className="font-semibold">{product.name}</h2>
              {/* Anonymous list price only - the shared cache must stay anonymous. */}
              <p className="mt-2 text-gray-700">{product.list_price.toFixed(2)}</p>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
```

- [ ] **Step 3: Create the PDP** — `nextjs-app/app/shop/[slug]/page.tsx`:

```tsx
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { odooFetch, OdooApiError } from '@/lib/odoo';
import PriceIsland from '@/components/PriceIsland';
import StockIsland from '@/components/StockIsland';

type ProductDetail = {
  id: number; name: string; sku: string | null; description: string | null;
  list_price: number; image: string;
  seo: { title: string; description: string | null; og_image: string | null };
  default_combination: { price: number | null };
};

export const revalidate = 3600;

// The slug carries a trailing id (e.g. "blue-office-chair-373"), which is what
// the API resolves by. Keeping the words in the URL is what makes it a good slug.
function productIdFromSlug(slug: string): number | null {
  const id = Number(slug.split('-').pop());
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadProduct(slug: string): Promise<ProductDetail> {
  const id = productIdFromSlug(slug);
  if (id === null) notFound();
  try {
    return await odooFetch<ProductDetail>(`/api/v1/catalog/products/${id}`, {
      tags: [`product:${id}`], revalidate,
    });
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }
}

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const { slug } = await params;
  const product = await loadProduct(slug);
  return {
    title: product.seo.title,
    description: product.seo.description ?? undefined,
    openGraph: { images: product.seo.og_image ? [product.seo.og_image] : undefined },
  };
}

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const product = await loadProduct(slug);

  // JSON-LD uses the ANONYMOUS list price so structured data always matches the
  // cacheable render. Emitting a personalised price here would misreport offers.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description: product.description ?? undefined,
    sku: product.sku ?? undefined,
    offers: {
      '@type': 'Offer',
      price: product.list_price,
      priceCurrency: 'USD',
      availability: 'https://schema.org/InStock',
    },
  };

  return (
    <main className="mx-auto max-w-3xl px-4 py-8">
      <script type="application/ld+json"
              dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <h1 className="text-3xl font-bold" data-testid="product-name">{product.name}</h1>
      {product.description ? <p className="mt-4 text-gray-700">{product.description}</p> : null}
      <div className="mt-6">
        <PriceIsland productId={product.id} fallback={product.list_price} />
        <StockIsland productId={product.id} />
      </div>
    </main>
  );
}
```

> The islands call `/api/v1/...` on the SAME origin. In dev, Next runs on 3100 and Odoo on 8069, so add a `rewrites()` entry in `next.config.ts` mapping `/api/v1/:path*` → `http://127.0.0.1:8069/api/v1/:path*`. In production Nginx already does this. Add the rewrite and say so in your report.

- [ ] **Step 4: Build.** `cd "…/nextjs-app" && npm run build 2>&1 | tail -15` — must pass. **Step 5: Commit** — `feat: add storefront PLP and PDP with price and stock islands`

---

## Task 3: Redirect middleware, sitemap and robots

**Files:** Create `nextjs-app/middleware.ts`, `app/sitemap.ts`, `app/robots.ts`

- [ ] **Step 1: Create the middleware**

Create `nextjs-app/middleware.ts`:

```ts
import { NextResponse, type NextRequest } from 'next/server';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

type RedirectRow = { from: string; to: string; code: string };

/**
 * Redirects are hydrated once per server lifetime and cached, so a hot request
 * never costs an Odoo round-trip. The ISR revalidation tag 'redirects' is fired
 * by Odoo when the table changes.
 */
let cache: Map<string, RedirectRow> | null = null;

async function redirectMap(): Promise<Map<string, RedirectRow>> {
  if (cache) return cache;
  try {
    const response = await fetch(`${ODOO_API_BASE}/api/v1/seo/redirects`, {
      next: { tags: ['redirects'], revalidate: 300 },
    });
    const body = await response.json();
    cache = new Map((body.data.items as RedirectRow[]).map((row) => [row.from, row]));
  } catch {
    cache = new Map(); // never block traffic because the ERP is unreachable
  }
  return cache;
}

export async function middleware(request: NextRequest) {
  const match = (await redirectMap()).get(request.nextUrl.pathname);
  if (!match) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = match.to;
  return NextResponse.redirect(url, match.code === '302' ? 302 : 301);
}

export const config = {
  // Never intercept API, Next internals, or static files.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
```

- [ ] **Step 2: Create `nextjs-app/app/sitemap.ts`:**

```ts
import type { MetadataRoute } from 'next';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';
const SITE_URL = process.env.SITE_URL ?? 'http://127.0.0.1:3100';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const response = await fetch(`${ODOO_API_BASE}/api/v1/seo/sitemap`, {
    next: { tags: ['sitemap'], revalidate: 3600 },
  });
  const body = await response.json();
  const items = (body.data.items ?? []) as { path: string; lastmod: string | null }[];
  return [
    { url: `${SITE_URL}/shop`, changeFrequency: 'daily', priority: 0.8 },
    ...items.map((item) => ({
      url: `${SITE_URL}${item.path}`,
      lastModified: item.lastmod ? new Date(item.lastmod) : undefined,
    })),
  ];
}
```

- [ ] **Step 3: Create `nextjs-app/app/robots.ts`:**

```ts
import type { MetadataRoute } from 'next';

const SITE_URL = process.env.SITE_URL ?? 'http://127.0.0.1:3100';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // Never let crawlers into the API or personalised surfaces.
      disallow: ['/api/', '/cart', '/checkout', '/account'],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
```

- [ ] **Step 4: Build and commit** — `feat: serve editor-managed redirects, sitemap and robots`

---

## Task 4: Playwright e2e — the slice exit gate

**Files:** Modify `nextjs-app/e2e/odoo.ts`; create `nextjs-app/e2e/catalog.spec.ts`

- [ ] **Step 1: Extend the Odoo helper**

Append to `nextjs-app/e2e/odoo.ts`:

```ts
export async function createProduct(
  context: APIRequestContext,
  values: Record<string, unknown>,
): Promise<number> {
  return callKw<number>(context, 'product.template', 'create', [values]);
}

export async function writeProduct(
  context: APIRequestContext,
  id: number,
  values: Record<string, unknown>,
): Promise<boolean> {
  return callKw<boolean>(context, 'product.template', 'write', [[id], values]);
}

export async function deleteProductsByName(context: APIRequestContext, prefix: string) {
  const ids = await callKw<number[]>(
    context, 'product.template', 'search', [[['name', 'like', prefix]]]);
  if (ids.length) await callKw(context, 'product.template', 'unlink', [ids]);
}
```

- [ ] **Step 2: Write the specs** — create `nextjs-app/e2e/catalog.spec.ts`:

```ts
import { test, expect, type APIRequestContext } from '@playwright/test';
import { authenticatedOdoo, createProduct, deleteProductsByName, writeProduct } from './odoo';

const PREFIX = 'E2E Catalog';
let odoo: APIRequestContext;
let productId: number;

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  await deleteProductsByName(odoo, PREFIX);
  productId = await createProduct(odoo, {
    name: `${PREFIX} Widget`,
    list_price: 42.0,
    is_published: true,
    description_sale: 'A very testable widget.',
    seo_name: 'e2e-catalog-widget',
  });
});

test.afterAll(async () => {
  await deleteProductsByName(odoo, PREFIX);
  await odoo.dispose();
});

test('lists published products on the PLP', async ({ page }) => {
  await page.goto('/shop');
  await expect(page.getByTestId('product-grid')).toContainText(`${PREFIX} Widget`);
});

test('renders a product detail page with its anonymous price', async ({ page }) => {
  await page.goto(`/shop/e2e-catalog-widget-${productId}`);
  await expect(page.getByTestId('product-name')).toHaveText(`${PREFIX} Widget`);
  await expect(page.getByTestId('price')).toContainText('42.00');
});

test('emits Product JSON-LD matching the anonymous price', async ({ page }) => {
  await page.goto(`/shop/e2e-catalog-widget-${productId}`);
  const raw = await page.locator('script[type="application/ld+json"]').first().textContent();
  const jsonLd = JSON.parse(raw ?? '{}');
  expect(jsonLd['@type']).toBe('Product');
  // Structured data must match the cacheable render, never a personalised price.
  expect(jsonLd.offers.price).toBe(42);
});

test('301s an old slug after it is renamed in Odoo', async ({ page }) => {
  await writeProduct(odoo, productId, { seo_name: 'e2e-catalog-widget-renamed' });

  await expect(async () => {
    const response = await page.goto(`/shop/e2e-catalog-widget-${productId}`);
    // Followed redirect: final URL must be the new slug, not a 404.
    expect(page.url()).toContain('e2e-catalog-widget-renamed');
    expect(response?.status()).toBe(200);
  }).toPass({ timeout: 30_000 });
});

test('does not expose an unpublished product', async ({ page }) => {
  const hiddenId = await createProduct(odoo, {
    name: `${PREFIX} Hidden`, list_price: 5.0, is_published: false, seo_name: 'e2e-hidden',
  });
  const response = await page.goto(`/shop/e2e-hidden-${hiddenId}`);
  expect(response?.status()).toBe(404);
});
```

- [ ] **Step 3: Run the FULL e2e suite**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run test:e2e 2>&1 | tail -30
```
Expected: **11 passed** (6 existing + 5 new). If anything fails, **fix the underlying bug, not the test.**

The redirect test is the one most likely to surface a real defect: the middleware caches the map for the server's lifetime, so a redirect created after boot may not be visible. If that happens, that is a genuine design bug — the `redirects` revalidation tag must actually invalidate the middleware's cached fetch. Diagnose it properly and report what you found.

- [ ] **Step 4: Run the full Odoo suite** — must be green. **Step 5: Commit** — `test: add catalog, JSON-LD and redirect e2e coverage`

---

## Definition of done

- [ ] Renaming a product slug in Odoo creates a 301 and the old URL redirects (proved in a browser).
- [ ] PLP and PDP render from the catalog API; price/stock are client islands, never in the ISR payload.
- [ ] JSON-LD carries the anonymous list price.
- [ ] `/sitemap.xml` and `/robots.txt` serve; robots disallows `/api/`, cart, checkout, account.
- [ ] Unpublished products 404 in the browser.
- [ ] **Full Odoo suite green (≥ 67) and Playwright green (11).**

## Risks carried forward

- The middleware's redirect cache is per-process; a multi-instance deployment needs shared invalidation (Slice 5).
- Currency is hardcoded `USD` in JSON-LD — must come from the pricelist currency once multi-currency matters.
- Slug parsing assumes a trailing numeric id. If Slice 4 introduces slugs without ids, this must change.

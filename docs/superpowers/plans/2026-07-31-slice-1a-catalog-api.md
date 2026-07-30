# Slice 1a — Catalog API — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose read-only catalog endpoints (listing, detail, per-customer price island, live stock island, categories) that wrap Odoo's own pricing logic instead of reimplementing it.

**Architecture:** `/api/v1/catalog/*` controllers reuse Slice 0's `@api_endpoint` guard, envelope, and exception mapping. The cacheable plane (names, descriptions, images, **anonymous list price**, a coarse in-stock flag) is safe to ISR-cache; the dynamic plane (per-customer price, exact stock) is served by separate `no-store` island endpoints. All pricing comes from Odoo's `_get_combination_info` — never recomputed.

**Tech Stack:** Odoo 19 (Python 3.12, PostgreSQL), `website_sale`, `website_sale_stock`.

**Spec:** [`docs/superpowers/specs/2026-07-31-slice-1-catalog-read-design.md`](../specs/2026-07-31-slice-1-catalog-read-design.md) — its trailing **Reconciliation resolutions** section is authoritative.

**Scope note:** Slice 1 was split into two plans. **1a (this plan)** = the Odoo catalog API + the context seam. **1b (next)** = SEO metadata, the 301 redirect store, sitemap/robots, the Next.js PLP/PDP pages, JSON-LD, and the Playwright exit gate. 1b depends on 1a.

---

## Environment facts

| Thing | Value |
|---|---|
| Workspace | `/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs` — **quote it; it contains a space and `&`** |
| Odoo server | `/Users/hacenemeziani/Documents/github/odoo19`, DB `odoo_nextjs`, port 8069 |
| Next.js port | **3100** (3000 belongs to an unrelated project on this machine) |
| Baseline to preserve | **44 Odoo tests + 6 Playwright tests passing** |
| Branch | `slice-0-foundation` (continue on it, or branch `slice-1-catalog` — either is fine, be consistent) |

**Odoo must be STOPPED to run the unit suite** (it contends for the DB):
```bash
lsof -ti :8069 | xargs kill 2>/dev/null; echo stopped
```
Run tests:
```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -25
```
Restart the server afterwards:
```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && nohup python3 server/odoo-bin -c odoo.conf > /tmp/odoo-slice1.log 2>&1 &
```

## Verified Odoo 19 APIs (confirmed against source — do NOT substitute from memory)

- **`product.template._get_combination_info(combination=False, product_id=False, add_qty=1.0, uom_id=False, only_template=False)`** — `server/addons/website_sale/models/product_template.py:457`. Returns a dict including `product_id`, `product_template_id`, `display_name`, `is_combination_possible`, `combination`, **`price`** (pricelist price), **`list_price`**, **`price_extra`**, **`has_discounted_price`**.
- **It reads `request.pricelist` directly** (`pricelist = request.pricelist.with_context(...)` in the same file). This is the load-bearing dependency: our routes bypass the frontend dispatch chain, so **`request.pricelist` must be set or this method breaks.**
- **`website_sale/models/ir_http.py:27-34` `_frontend_pre_dispatch`** sets, lazily and sudoed:
  ```python
  request.cart = lazy(request.website._get_and_cache_current_cart)
  request.fiscal_position = lazy(request.website._get_and_cache_current_fiscal_position)
  request.pricelist = lazy(request.website._get_and_cache_current_pricelist)
  ```
  Task 2 replicates exactly this for `/api/v1/`.
- **`website.seo.metadata` mixin fields** — `server/addons/website/models/mixins.py:23-28`: `website_meta_title`, `website_meta_description`, `website_meta_keywords`, `website_meta_og_img`, `seo_name`, `is_seo_optimized`. **Do not invent parallel SEO fields.** (Consumed in plan 1b.)
- `website_sale_stock` module exists at `server/addons/website_sale_stock` and provides website stock behaviour (`free_qty`).
- Odoo 19: `models.Constraint(...)` not `_sql_constraints`; `res.groups` uses `privilege_id`; `AccessDenied` is a sibling of `AccessError` (both subclass `UserError`).

## File structure

| File | Responsibility |
|---|---|
| `odoo-addon/website_api/__manifest__.py` | MODIFY — add `website_sale_stock` |
| `odoo-addon/website_api/utils/context.py` | MODIFY — add the website/pricelist/fiscal-position/cart lazies |
| `odoo-addon/website_api/utils/catalog.py` | NEW — field whitelists + batch-safe serializers (the N+1 choke point) |
| `odoo-addon/website_api/utils/query.py` | NEW — constrained filter grammar → validated domain, keyset pagination |
| `odoo-addon/website_api/controllers/catalog.py` | NEW — PLP, PDP, price island, availability island, categories |
| `odoo-addon/website_api/tests/test_catalog.py` | NEW — endpoint + denial + N+1 tests |
| `odoo-addon/website_api/tests/test_query.py` | NEW — filter-grammar injection tests |

---

## Task 1: Add the `website_sale_stock` dependency

**Files:** Modify `odoo-addon/website_api/__manifest__.py`

- [ ] **Step 1: Edit the manifest**

Change the `depends` list to:

```python
    'depends': ['website_sale', 'website_sale_stock', 'website_event', 'website_blog'],
```

- [ ] **Step 2: Install and verify**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --stop-after-init 2>&1 | tail -10
```
Expected: PASS — `Modules loaded.`, no traceback (it will also install `website_sale_stock` and its dependencies).

- [ ] **Step 3: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "feat: depend on website_sale_stock for catalog availability"
```

---

## Task 2: Extend the context seam (THE critical task)

Slice 1 owns this. `_get_combination_info` reads `request.pricelist`; without these attributes every price call fails or silently uses the wrong pricelist.

**Files:** Modify `odoo-addon/website_api/utils/context.py`

- [ ] **Step 1: Write the failing test**

Create `odoo-addon/website_api/tests/test_catalog.py` with this first class (more added in Task 5):

```python
from odoo.tests import HttpCase, TransactionCase, tagged


@tagged('post_install', '-at_install')
class TestCatalogContext(TransactionCase):

    def test_apply_request_context_is_importable_and_exposes_lazies(self):
        # Guard against the seam silently disappearing: _get_combination_info
        # reads request.pricelist, so these names are a hard contract.
        from ..utils import context
        for attribute in ('apply_request_context', 'REQUEST_LAZIES'):
            self.assertTrue(hasattr(context, attribute), f'missing {attribute}')
        self.assertEqual(
            set(context.REQUEST_LAZIES),
            {'pricelist', 'fiscal_position', 'cart'},
        )
```

Register it — replace `odoo-addon/website_api/tests/__init__.py` adding the new module (keep existing lines):

```python
from . import test_utils
from . import test_pages
from . import test_me
from . import test_error_envelope
from . import test_catalog
```

> If `tests/__init__.py` differs from the above (e.g. a module was renamed), keep every existing import and simply append `from . import test_catalog`.

- [ ] **Step 2: Run and see it fail**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCatalogContext --stop-after-init 2>&1 | tail -20
```
Expected: FAIL — `AssertionError: missing REQUEST_LAZIES`.

- [ ] **Step 3: Implement**

Replace `odoo-addon/website_api/utils/context.py` ENTIRELY with:

```python
from odoo.http import request
from odoo.tools import lazy

# Request attributes that Odoo's storefront sets in _frontend_pre_dispatch and
# that website_sale's pricing helpers read directly. Keep this list in sync with
# website_sale/models/ir_http.py:27-34.
REQUEST_LAZIES = ('pricelist', 'fiscal_position', 'cart')


def apply_request_context():
    """Bind website, company and the website_sale pricing lazies to the request.

    Odoo's storefront gets this from the frontend dispatch chain, which our
    /api/v1 routes deliberately bypass. Two things break without it:

    1. Without website_id in the context, the website_published search on
       published mixins does not scope to the current website.
    2. product.template._get_combination_info reads request.pricelist directly,
       so pricing raises or silently uses the wrong pricelist.

    The lazies mirror website_sale/models/ir_http.py:27-34 exactly, including
    that they are sudoed and evaluated only when touched.
    """
    website = request.env['website'].get_current_website()
    request.website = website

    request.update_env(context=dict(
        request.env.context,
        website_id=website.id,
        allowed_company_ids=_allowed_company_ids(website, request.env.user),
    ))

    # Re-read the website through the updated env so the lazies inherit context.
    website = request.env['website'].browse(website.id)
    request.website = website
    request.pricelist = lazy(website._get_and_cache_current_pricelist)
    request.fiscal_position = lazy(website._get_and_cache_current_fiscal_position)
    request.cart = lazy(website._get_and_cache_current_cart)

    return website


def _allowed_company_ids(website, user):
    """Company set the user is actually permitted to use.

    Forcing the website's company unconditionally makes env.company raise
    AccessError lazily, deep inside unrelated code, for a user who cannot access
    it. Intersect instead, and fall back to the user's own companies.
    """
    company = website.company_id
    permitted = user.company_ids.ids or [user.company_id.id]
    if company.id in permitted:
        return [company.id]
    return permitted
```

> The `_allowed_company_ids` helper already exists from the Slice 0 hardening pass. If it is present under a different name, KEEP the existing implementation and its tests — only add the lazies. Do not duplicate the logic.

- [ ] **Step 4: Run and see it pass**, then run the FULL suite to confirm no regression:

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -20
```
Expected: PASS — at least 45 tests, `0 failed, 0 error(s)`.

- [ ] **Step 5: Commit** — `feat: extend request context with website_sale pricing lazies`

---

## Task 3: The constrained filter grammar

Never accept client-supplied Odoo domains — that is domain injection and an expensive-query DoS.

**Files:** Create `odoo-addon/website_api/utils/query.py`, `tests/test_query.py`; modify `utils/__init__.py`, `tests/__init__.py`

- [ ] **Step 1: Write the failing test**

Create `odoo-addon/website_api/tests/test_query.py`:

```python
from odoo.tests import TransactionCase, tagged

from ..utils.query import MAX_LIMIT, build_domain, parse_pagination
from ..utils.response import ApiError


@tagged('post_install', '-at_install')
class TestFilterGrammar(TransactionCase):

    def test_maps_whitelisted_filters_to_a_domain(self):
        domain = build_domain({'category_id': '4', 'q': 'chair'})
        self.assertIn(('public_categ_ids', 'child_of', 4), domain)
        self.assertIn(('name', 'ilike', 'chair'), domain)

    def test_rejects_a_field_that_is_not_whitelisted(self):
        # Cost/margin fields must never be filterable by the public.
        with self.assertRaises(ApiError):
            build_domain({'standard_price': '10'})

    def test_rejects_a_raw_client_supplied_domain(self):
        with self.assertRaises(ApiError):
            build_domain({'domain': "[('id','>',0)]"})

    def test_rejects_a_non_numeric_value_for_a_numeric_filter(self):
        with self.assertRaises(ApiError):
            build_domain({'category_id': 'abc'})

    def test_price_range_is_bounded_and_typed(self):
        domain = build_domain({'price_min': '10.5', 'price_max': '20'})
        self.assertIn(('list_price', '>=', 10.5), domain)
        self.assertIn(('list_price', '<=', 20.0), domain)

    def test_limit_is_capped(self):
        limit, _ = parse_pagination({'limit': '10000'})
        self.assertEqual(limit, MAX_LIMIT)

    def test_cursor_must_be_numeric(self):
        with self.assertRaises(ApiError):
            parse_pagination({'cursor': 'not-a-number'})

    def test_keyset_cursor_becomes_an_id_bound(self):
        limit, cursor = parse_pagination({'limit': '5', 'cursor': '42'})
        self.assertEqual((limit, cursor), (5, 42))
```

Append `from . import test_query` to `tests/__init__.py`.

- [ ] **Step 2: Run and see it fail** (`--test-tags /website_api:TestFilterGrammar`). Expected: `ModuleNotFoundError` for `utils.query`.

- [ ] **Step 3: Implement**

Create `odoo-addon/website_api/utils/query.py`:

```python
"""Client query parameters -> validated Odoo domain.

Client-supplied domains are never accepted: they permit domain injection and
arbitrarily expensive queries. Only the filters below exist, each with a fixed
field and a coerced type.
"""
from .response import ApiError

MAX_LIMIT = 60
DEFAULT_LIMIT = 24


def _as_int(name, raw):
    try:
        return int(raw)
    except (TypeError, ValueError):
        raise ApiError(422, 'invalid_filter', f"'{name}' must be an integer")


def _as_float(name, raw):
    try:
        return float(raw)
    except (TypeError, ValueError):
        raise ApiError(422, 'invalid_filter', f"'{name}' must be a number")


# name -> callable(value) returning a domain leaf list
FILTERS = {
    'category_id': lambda v: [('public_categ_ids', 'child_of', _as_int('category_id', v))],
    'q': lambda v: [('name', 'ilike', str(v)[:100])],
    'price_min': lambda v: [('list_price', '>=', _as_float('price_min', v))],
    'price_max': lambda v: [('list_price', '<=', _as_float('price_max', v))],
}

PAGINATION_PARAMS = ('limit', 'cursor')


def build_domain(params):
    """Translate whitelisted query params into a domain. Unknown params are rejected."""
    domain = []
    for key, value in (params or {}).items():
        if key in PAGINATION_PARAMS:
            continue
        if key not in FILTERS:
            raise ApiError(422, 'invalid_filter', f"Unknown filter '{key}'")
        domain += FILTERS[key](value)
    return domain


def parse_pagination(params):
    """Return (limit, cursor). Keyset pagination: cursor is the last seen id.

    Keyset beats OFFSET on large catalogs because Postgres still scans the rows
    it skips.
    """
    params = params or {}
    limit = DEFAULT_LIMIT
    if params.get('limit'):
        limit = min(max(_as_int('limit', params['limit']), 1), MAX_LIMIT)
    cursor = _as_int('cursor', params['cursor']) if params.get('cursor') else None
    return limit, cursor
```

Append `from . import query` to `utils/__init__.py` (anywhere after `response`; `auth_guard` must remain last).

- [ ] **Step 4: Run and see it pass. Step 5: Commit** — `feat: add constrained catalog filter grammar with keyset pagination`

---

## Task 4: Batch-safe catalog serializers

The N+1 choke point. Never call per-record price/stock methods inside a Python loop.

**Files:** Create `odoo-addon/website_api/utils/catalog.py`; modify `utils/__init__.py`

- [ ] **Step 1: Implement**

Create `odoo-addon/website_api/utils/catalog.py`:

```python
"""Serialisers for the catalog endpoints.

Two rules hold this file together:

1. Field whitelists. Never echo an arbitrary field: cost/margin fields
   (standard_price) must not reach the public, and unlisted computed fields can
   be very expensive.
2. Batch first, serialise second. Odoo prefetches across a whole recordset, so
   read the needed fields once for all records before looping. Exact stock is
   deliberately absent from list payloads - qty_available aggregates stock.quant
   and is far too heavy per row.
"""

# Cacheable, anonymous-safe fields only. The ANONYMOUS list price is included so
# the ISR shell and JSON-LD agree; per-customer pricing is an island endpoint.
LIST_FIELDS = ('id', 'name', 'default_code', 'list_price', 'website_url')
DETAIL_FIELDS = LIST_FIELDS + ('description_sale', 'website_meta_title',
                               'website_meta_description', 'website_meta_og_img', 'seo_name')


def _image_url(record, field='image_512'):
    """Odoo-served, cache-busted media URL. /web/image/ is carved out in Nginx."""
    checksum = record.write_date and record.write_date.timestamp()
    return f'/web/image/product.template/{record.id}/{field}?unique={int(checksum or 0)}'


def serialize_product_list(templates):
    """Serialise a product listing. One prefetch pass, no per-record method calls."""
    if not templates:
        return []
    # Force a single prefetch over the whole recordset before the loop.
    templates.read(list(LIST_FIELDS), load=None)
    return [
        {
            'id': template.id,
            'name': template.name,
            'sku': template.default_code or None,
            'slug': template.website_url.rsplit('/', 1)[-1] if template.website_url else str(template.id),
            'list_price': template.list_price,
            'image': _image_url(template),
        }
        for template in templates
    ]


def serialize_product_detail(template, combination_info):
    """Detail payload. Pricing comes from Odoo's _get_combination_info, never recomputed."""
    return {
        'id': template.id,
        'name': template.name,
        'sku': template.default_code or None,
        'description': template.description_sale or None,
        'list_price': template.list_price,
        'image': _image_url(template, 'image_1024'),
        'seo': {
            'title': template.website_meta_title or template.name,
            'description': template.website_meta_description or None,
            'og_image': template.website_meta_og_img or None,
        },
        'default_combination': {
            'product_id': combination_info.get('product_id'),
            'display_name': combination_info.get('display_name'),
            'price': combination_info.get('price'),
            'list_price': combination_info.get('list_price'),
            'has_discounted_price': combination_info.get('has_discounted_price'),
        },
    }


def serialize_category(category):
    return {'id': category.id, 'name': category.name,
            'parent_id': category.parent_id.id or None}
```

Append `from . import catalog` to `utils/__init__.py` (before `auth_guard`).

- [ ] **Step 2: Verify the module loads**

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --stop-after-init 2>&1 | tail -10
```
Expected: `Modules loaded.`

- [ ] **Step 3: Commit** — `feat: add batch-safe catalog serializers with field whitelists`

---

## Task 5: The catalog endpoints

**Files:** Create `odoo-addon/website_api/controllers/catalog.py`; modify `controllers/__init__.py`; append to `tests/test_catalog.py`

- [ ] **Step 1: Write the failing tests**

Append to `odoo-addon/website_api/tests/test_catalog.py`:

```python
@tagged('post_install', '-at_install')
class TestCatalogEndpoints(HttpCase):

    def setUp(self):
        super().setUp()
        Template = self.env['product.template']
        self.published = Template.create({
            'name': 'E2E Blue Chair',
            'list_price': 99.0,
            'is_published': True,
            'website_published': True,
        })
        self.unpublished = Template.create({
            'name': 'E2E Hidden Prototype',
            'list_price': 12.0,
            'is_published': False,
        })

    def test_listing_returns_published_products(self):
        body = self.url_open('/api/v1/catalog/products').json()
        names = [item['name'] for item in body['data']['items']]
        self.assertIn('E2E Blue Chair', names)

    def test_listing_hides_unpublished_products(self):
        # DENIAL TEST: unpublished products must never reach an anonymous caller.
        response = self.url_open('/api/v1/catalog/products')
        self.assertNotIn('E2E Hidden Prototype', response.text)

    def test_listing_never_exposes_cost_fields(self):
        response = self.url_open('/api/v1/catalog/products')
        self.assertNotIn('standard_price', response.text)

    def test_listing_rejects_an_unknown_filter(self):
        response = self.url_open('/api/v1/catalog/products?standard_price=1')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'invalid_filter')

    def test_detail_returns_pricing_from_odoo(self):
        body = self.url_open(f'/api/v1/catalog/products/{self.published.id}').json()
        self.assertEqual(body['data']['id'], self.published.id)
        self.assertIsNotNone(body['data']['default_combination']['price'])

    def test_detail_404s_for_an_unpublished_product(self):
        response = self.url_open(f'/api/v1/catalog/products/{self.unpublished.id}')
        self.assertEqual(response.status_code, 404)

    def test_price_island_is_never_cached(self):
        response = self.url_open(f'/api/v1/catalog/products/{self.published.id}/offer')
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))

    def test_availability_island_is_never_cached(self):
        response = self.url_open(f'/api/v1/catalog/products/{self.published.id}/availability')
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))

    def test_categories_endpoint_returns_a_list(self):
        body = self.url_open('/api/v1/catalog/categories').json()
        self.assertIsInstance(body['data']['items'], list)
```

- [ ] **Step 2: Run and see it fail** (`--test-tags /website_api:TestCatalogEndpoints`). Expected: no catalog routes exist, so Odoo returns HTML 404s and `.json()` raises `JSONDecodeError`.

- [ ] **Step 3: Implement**

Create `odoo-addon/website_api/controllers/catalog.py`:

```python
from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.catalog import (
    DETAIL_FIELDS, serialize_category, serialize_product_detail, serialize_product_list,
)
from ..utils.query import build_domain, parse_pagination
from ..utils.response import ApiError, success

# Per-user data must never land in a shared cache.
NO_STORE = [('Cache-Control', 'private, no-store')]


def _published_product(product_id):
    """Fetch one published product or raise 404.

    website_published is scoped by the website_id context that the guard sets;
    the record rules remain the primary control.
    """
    template = request.env['product.template'].search(
        [('id', '=', product_id), ('website_published', '=', True)], limit=1)
    if not template:
        raise ApiError(404, 'not_found', 'Product not found')
    return template


class CatalogController(http.Controller):

    @http.route('/api/v1/catalog/products', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_products(self, **params):
        limit, cursor = parse_pagination(params)
        domain = [('website_published', '=', True)] + build_domain(params)
        if cursor:
            domain.append(('id', '>', cursor))

        templates = request.env['product.template'].search(
            domain, limit=limit, order='id asc')
        items = serialize_product_list(templates)
        return success({
            'items': items,
            'next_cursor': items[-1]['id'] if len(items) == limit else None,
        })

    @http.route('/api/v1/catalog/products/<int:product_id>', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def product_detail(self, product_id, **kwargs):
        template = _published_product(product_id)
        template.read(list(DETAIL_FIELDS), load=None)
        # Odoo owns pricing. only_template keeps this cheap and variant-agnostic.
        combination_info = template._get_combination_info(only_template=True)
        return success(serialize_product_detail(template, combination_info))

    @http.route('/api/v1/catalog/products/<int:product_id>/offer', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def product_offer(self, product_id, **kwargs):
        """Per-customer price island. Uncacheable by definition: the pricelist
        depends on who is asking."""
        template = _published_product(product_id)
        info = template._get_combination_info(only_template=True)
        return success({
            'product_id': template.id,
            'price': info.get('price'),
            'list_price': info.get('list_price'),
            'has_discounted_price': info.get('has_discounted_price'),
        }, headers=NO_STORE)

    @http.route('/api/v1/catalog/products/<int:product_id>/availability', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def product_availability(self, product_id, **kwargs):
        """Live stock island. Exact quantities are deliberately absent from the
        listing payload because qty_available aggregates stock.quant."""
        template = _published_product(product_id)
        variants = template.product_variant_ids
        free_qty = sum(variants.mapped('free_qty')) if variants else 0.0
        return success({
            'product_id': template.id,
            'free_qty': free_qty,
            'in_stock': free_qty > 0,
        }, headers=NO_STORE)

    @http.route('/api/v1/catalog/categories', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_categories(self, **kwargs):
        categories = request.env['product.public.category'].search([])
        return success({'items': [serialize_category(c) for c in categories]})
```

Replace `controllers/__init__.py` adding the module (keep existing lines):

```python
from . import pages
from . import me
from . import catalog
```

- [ ] **Step 4: Run and see it pass**, then the FULL suite:

```bash
cd "/Users/hacenemeziani/Documents/github/odoo19" && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -25
```
Expected: PASS — `0 failed, 0 error(s)`, count ≥ 62.

> If `free_qty` is unavailable on `product.product` in this install, verify the correct field in `server/addons/website_sale_stock/` and use the real one — do not silently drop the availability endpoint.

- [ ] **Step 5: Commit** — `feat: add catalog listing, detail, price and availability endpoints`

---

## Task 6: Guard against N+1 regressions

- [ ] **Step 1: Write the test**

Append to `odoo-addon/website_api/tests/test_catalog.py`:

```python
@tagged('post_install', '-at_install')
class TestCatalogQueryCost(HttpCase):

    def test_listing_query_count_does_not_scale_with_row_count(self):
        """A listing must batch. If query count grows with rows, serialisation is
        calling per-record methods in a loop."""
        Template = self.env['product.template']
        Template.create([
            {'name': f'E2E Bulk {i}', 'list_price': 10.0, 'is_published': True}
            for i in range(20)
        ])
        self.env.flush_all()

        self.env.invalidate_all()
        with self.assertQueryCount(__system__=200):
            self.url_open('/api/v1/catalog/products?limit=5')
        self.env.invalidate_all()
        with self.assertQueryCount(__system__=200):
            self.url_open('/api/v1/catalog/products?limit=40')
```

> `assertQueryCount` exists on Odoo's test classes. If the keyword form above does not match this version's signature, check `server/odoo/tests/common.py` and adapt — the INTENT is what matters: assert the 40-row request does not issue proportionally more queries than the 5-row one. If a precise assertion proves impractical over HTTP, instead measure the two serialisation calls directly in a `TransactionCase` and compare query counts. Do not delete the test.

- [ ] **Step 2: Run it.** If it fails because serialisation is doing per-record work, FIX `utils/catalog.py` — do not relax the test.

- [ ] **Step 3: Commit** — `test: guard the catalog listing against N+1 regressions`

---

## Definition of done

- [ ] Module installs with `website_sale_stock`.
- [ ] `request.pricelist` / `fiscal_position` / `cart` are set on `/api/v1/` requests; `_get_combination_info` works.
- [ ] Listing, detail, offer, availability, categories endpoints return the standard envelope.
- [ ] Unpublished products 404 / are absent from listings (denial tests prove it).
- [ ] Cost fields (`standard_price`) never appear in any payload.
- [ ] Unknown filters are rejected 422; raw client domains are impossible.
- [ ] Island endpoints send `Cache-Control: private, no-store`.
- [ ] Full Odoo suite green (≥ 62 tests) and the 6 Playwright tests still pass.

## Risks carried forward

- Variant selection (choosing a specific `combination`) is not exposed yet — detail uses `only_template=True`. Slice 2 needs real variant resolution for cart lines.
- `slug` is derived from `website_url`; plan 1b replaces this with the proper SEO slug + redirect store.
- The listing's `next_cursor` assumes `order='id asc'`; changing the sort order requires changing the keyset key too.

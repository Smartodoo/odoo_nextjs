# Slice 1 — Catalog READ (PLP / PDP, SEO, Redirects, Sitemap)
**Date:** 2026-07-31
**Status:** Draft for review
**Depends on:** Slice 0 (foundation: envelope, exception mapping, `@api_endpoint`/`@require_user`, `utils/context.py`, `block_page` + ISR + post-commit revalidation, Nginx skeleton)
**Blocks:** Slice 2 (Cart — reuses PDP variant resolution + product identity), Slice 4 (Content/Composer — reuses `website_api.redirect` and the SEO surfacing pattern), Slice 5 (Productionize — hardens the sitemap route, robots, and durable revalidation outbox)

## 1. Purpose
When this slice is done, the storefront can render category listing pages (PLP) and product detail pages (PDP) entirely in Next.js, backed by read-only `/api/v1/catalog/*` endpoints that wrap Odoo's `product.template`/`product.product`. Anonymous, non-personalized content (names, descriptions, images, categories, an **anonymous list price**, and a coarse in-stock flag) is served as a cacheable ISR shell; **per-customer price and live stock are fetched separately as no-store client islands** and are never baked into the cache. The slice also ships crawlable SEO (per-page meta/canonical/noindex reusing Odoo's `website.seo.metadata` mixin), Product JSON-LD, editor-safe 301 redirects on slug changes, an efficient chunked sitemap, and robots.txt.

## 2. Scope

### In scope
- **PLP** — `GET /api/v1/catalog/products` (listing/facets) with a **constrained filter grammar**, keyset pagination, field whitelist, anonymous list price, coarse `in_stock` boolean.
- **PDP** — `GET /api/v1/catalog/products/{slug}` returning the template shell, variant matrix, attribute lines, images, SEO block, JSON-LD source data — all anonymous/cacheable.
- **Price island** — `GET /api/v1/catalog/products/{id}/offer` (no-store): authoritative per-customer price/tax/discount via Odoo's `_get_combination_info`, batched.
- **Availability island** — `GET /api/v1/catalog/products/{id}/availability` (no-store): exact `free_qty` per variant.
- **Category tree** — `GET /api/v1/catalog/categories` for nav/breadcrumbs (cacheable).
- **Redirects** — new `website_api.redirect` model + auto-insert on slug change (override `write` on `product.template`, `product.public.category`, and Slice 0's `block_page`); `GET /api/v1/catalog/redirects` hydration endpoint; Next.js middleware in-memory map.
- **Sitemap** — `GET /api/v1/catalog/sitemap-index` minimal enumeration; Next.js `generateSitemaps()` chunking; `app/robots.ts`.
- **SEO** — surface `website_meta_title`/`website_meta_description`/`website_meta_og_img` + canonical + `noindex`. Product JSON-LD from anonymous list price.

### Out of scope (deferred)
- Cart / add-to-cart / quote totals → **Slice 2** (this slice never writes a `sale.order`; it never computes totals).
- Search relevance / full-text / typeahead → **Slice 2+** (Slice 1 exposes only exact/`ilike`/range filters on whitelisted fields; no fuzzy ranking).
- Wishlist, product comparison, stock-notification signup, reviews/ratings → later.
- Blog / events read + the block composer + Draft Mode preview → **Slice 4** (Slice 1 only wires the `block_page` `write`-override redirect hook shared with Slice 4).
- Portal / order history → **Slice 5**.
- i18n locale variants of URLs/sitemaps — schema is designed to fan out but only the default `lang` is emitted now (see §6).

### Open decisions resolved here
1. **Host + trailing-slash canonicalization is fixed now** (Phase-1, because slugs are editable and redirects must have one canonical target): single canonical host (**apex `example.com`**, `www` → apex), **no trailing slash** (`trailingSlash: false`). Host + slash normalization is a **Nginx 301** (cheap, before Next), *not* an application redirect. Slug-change 301s are application redirects (below).
2. **The "list price" baked into ISR is the anonymous public price** — computed once under the public user against the website's default pricelist, deterministic and cache-safe. Personalized pricelist prices are island-only.
3. **Redirect storage is a dedicated `website_api.redirect`**, distinct from Odoo's built-in `website.rewrite` (which targets controller *routes*, not content slugs — `website/models/website_rewrite.py:52`). We do not overload `website.rewrite`.
4. **Filter grammar is server-mapped**: clients send named, typed params; the server maps them to a validated Odoo `Domain`. Raw client domains are never accepted.

## 3. Architecture

Data flow, reusing Slice 0 primitives (`@api_endpoint`, envelope, exception-mapping decorator, `utils/context.py`):

```
                         Nginx (same-origin, X-Request-Id, host/slash 301)
                          |                         |
   /api/v1/catalog/*  ->  Odoo:8069            everything else -> Next:3000
                          |                              |
        website_api controllers (type='http',           |
        auth='public', @api_endpoint)                    |
          |                                              |
   utils/context.py  ── resolves website/company/        |
   pricelist AND sets request.website /                  |
   request.pricelist / request.fiscal_position /         |
   request.cart  (REQUIRED by _get_combination_info)     |
          |                                              |
   product.template / product.product / .public.category |
   product.template._get_combination_info(...)  <────────┘  (island calls only)
```

Two rendering planes:
- **Cacheable plane (ISR):** PLP shell, PDP shell, category tree, sitemap, redirects map. Served to the **public user**, no session cookie leaked into cache, tagged for revalidation.
- **Dynamic plane (client islands, `no-store`):** price + availability, fetched with the browser's session cookie so Odoo's pricelist/record rules apply. Nginx must never cache any response carrying the session cookie (locked decision).

**Load-bearing integration requirement (verified):** `product.template._get_combination_info` reads `request.website`, `request.pricelist`, `request.fiscal_position`, and (with `website_sale_stock`) `request.cart` — these are populated only by the *frontend* dispatch chain (`website_sale/models/ir_http.py:32-34` `_frontend_pre_dispatch`; `website/models/ir_http.py:266`). Our `/api/v1/*` routes are **not** `website=True` (we must avoid the frontend lang-redirect machinery). Therefore `utils/context.py` MUST be extended in this slice to explicitly set these request attributes (lazily) before any endpoint calls `_get_combination_info`:
```python
from odoo.tools import lazy
request.website = env['website'].get_current_website().with_context(env.context)
request.pricelist = lazy(request.website._get_and_cache_current_pricelist)
request.fiscal_position = lazy(request.website._get_and_cache_current_fiscal_position)
request.cart = lazy(request.website._get_and_cache_current_cart)  # island endpoints only
```
This is the single most error-prone integration point; it is a hard requirement, not advice.

## 4. Data model

### 4.1 Odoo models READ (never written by this slice)
- **`product.template`** — `_inherit` includes `website.seo.metadata` and `website.published.multi.mixin` (`server/addons/website_sale/models/product_template.py:34-39`). Fields consumed: `name`, `description_sale`, `default_code`, `list_price`, `currency_id`, `public_categ_ids` (M2M → `product.public.category`, line 108), `product_image_ids`/`image_1920`, `website_ribbon_id` (line 100), `website_sequence` (line 101), `website_url` (computed `"/shop/%s"` via `_slug`, lines 245-249), `is_published`/`website_published`/`website_id` (published mixin, `server/addons/website/models/mixins.py:201-202,270-275`), and the SEO fields (§4.4).
- **`product.product`** — variants; `product_template_attribute_value_ids`, `website_url` (`server/addons/website_sale/models/product_product.py:45-78`), `barcode`, `default_code`.
- **`product.public.category`** — `_parent_store`, `parent_id`, `parent_path`, `child_id`, `name`, `product_tmpl_ids`, `has_published_products`, `sequence`, `website_description` (`server/addons/website_sale/models/product_public_category.py:9-60`). `child_of` domain operator used for descendant filtering (product_template.py:862).
- **`product.pricelist`** — batch API `_get_products_price(products, quantity, currency=, uom=, date=)` → `{product_id: price}` (`server/addons/product/models/product_pricelist.py:90`).
- **`website` (stock)** — `_get_product_available_qty(product)` → `product.free_qty` (`server/addons/website_sale_stock/models/website.py:11`).

### 4.2 New model: `website_api.redirect`
| field | type | notes |
|---|---|---|
| `from_path` | Char, required, indexed | source path, normalized (leading `/`, no host, no query, no trailing slash) |
| `to_path` | Char, required | destination path (same normalization) |
| `code` | Selection `[('301','301'),('302','302')]`, default `301` | slug-rename ⇒ 301 |
| `active` | Boolean, default True | soft-disable without delete |
| `source_model` | Char | e.g. `product.template` (provenance/debug) |
| `source_res_id` | Integer | record that generated it |
| `website_id` | Many2one `website`, ondelete cascade | multi-site scoping (nullable = all) |

Constraints: `_sql_constraints` unique `(from_path, website_id)`; a Python `@api.constrains` rejects `from_path == to_path` and rejects a `from_path` that equals an existing live target (basic loop guard). On insert, if a live redirect already exists with `to_path == new.from_path`, **retarget it** to the new destination (chain collapse: A→B then B→C becomes A→C and B→C) so the middleware never needs multi-hop resolution.

### 4.3 Auto-redirect hook (write override)
Add a small `AbstractModel` mixin `website_api.slug_redirect.mixin` (method `_website_api_slugged_url()` returning the canonical public path, and `_website_api_slug_fields()` returning the fields whose change alters the URL — e.g. `seo_name`, `name`). Have `product.template`, `product.public.category`, and Slice 0's `block_page` `_inherit` it and override `write`:
```
old_urls = {rec.id: rec._website_api_slugged_url() for rec in self}
res = super().write(vals)
if set(vals) & set(self._website_api_slug_fields()):
    for rec in self:
        new = rec._website_api_slugged_url()
        if old_urls[rec.id] and new and old_urls[rec.id] != new:
            self.env['website_api.redirect']._upsert_from_change(
                old_urls[rec.id], new, rec._name, rec.id, rec.website_id.id)
    # fire revalidation for the moved record + the redirects tag (post-commit, §6)
```
Because Odoo slugs embed the record id (`{slugify(name)}-{id}`, `server/addons/http_routing/models/ir_http.py:55-66`), the id-based canonical path is stable; only the human slug segment changes, which is exactly what generates the 301. Revalidation of `product:<id>` and the `redirects` tag is enqueued in the **post-commit** hook (`self.env.cr.postcommit.add`), never inline in `write` (locked decision).

### 4.4 SEO fields (reused, not reinvented — verified)
From `website.seo.metadata` (`server/addons/website/models/mixins.py:18-28`): `website_meta_title` (:24), `website_meta_description` (:25), `website_meta_keywords` (:26), `website_meta_og_img` (:27), `seo_name` (:28), `is_seo_optimized` (:23). **No parallel SEO fields are created.** `noindex` is *derived* server-side (not a stored field): true when the record is not `website_published`, or when the request URL carries facet/sort/page query params (canonical points back to the bare category).

### 4.5 Security (ACL + ir.rule)
- `website_api.redirect`: ACL — public/portal `read` only via the hydration endpoint (which runs `sudo()` after auth-gating output to active rows); write/create/unlink restricted to `base.group_system` + the write-override (which runs in the record's own context). No public write.
- Product visibility: rely entirely on Odoo's existing `ir.rule` on `product.template`/`product.product` that restricts the public/portal user to `website_published = True` records (the published-multi mixin domain, `server/addons/website/models/mixins.py:299-310`; enforced in shop domain at product_template.py:277). We **never** add `is_published=True` only in the Python domain and call it security — the record rule is the real boundary; the domain is an optimization/UX filter. Endpoints run `auth='public'` so `request.env.user` is the actual (possibly logged-in) user and rules apply automatically.

## 5. Endpoints

All wrapped by Slice 0's `@api_endpoint(auth='public')` (exception mapping + envelope + context). All are **`type='http'`, GET, idempotent, read-only**; no CSRF token needed (safe methods), but all still enforce the Origin/Referer allowlist inherited from the guard for consistency. Field lists below are **explicit whitelists** passed to `search_read` — never `*`.

### 5.1 `GET /api/v1/catalog/products` — PLP (cacheable)
- **Auth:** public. **Cache:** `Cache-Control: public, s-maxage=...`; ISR tag `product-list` (+ `category:<id>` when a category filter is present).
- **Query (constrained grammar, all optional):** `category` (id or slug → mapped to `('public_categ_ids','child_of', id)`), `attr` (repeatable `attr=<attribute_id>:<value_id>`), `price_min`/`price_max` (numeric, mapped to `list_price` range), `sort` (enum: `seq`|`name_asc`|`name_desc`|`price_asc`|`price_desc` → mapped to a whitelisted `order` string; default `website_sequence, id`), `cursor` (opaque keyset token), `limit` (default 24, **hard cap 60**).
- **Server-side grammar mapping (mandatory):** a `FILTER_SPEC` dict maps each allowed param to `(field, operator, caster)`. Anything not in the spec is a `422 unprocessable` (`error.code = "invalid_filter"`). **No client-supplied Odoo domain is ever accepted** (domain-injection / DoS). Selectable/filterable fields are whitelisted; `standard_price`, `cost`, `margin`, and any accounting field are explicitly **denied**.
- **Pagination:** **keyset/cursor**, not offset. Order is `(website_sequence, id)`; the cursor encodes the last `(website_sequence, id)` tuple; the domain gets `['|',('website_sequence','>',s),'&',('website_sequence','=',s),('id','>',last_id)]`. Never `offset=` on deep pages.
- **Fields:** `search_read(['id','name','seo_name','list_price','currency_id','website_url','image_1920' (as URL, see §6),'website_ribbon_id','public_categ_ids'])`. Then **one forced prefetch pass** over the whole recordset before serialization; `in_stock` (coarse boolean) computed batched (see below); **`qty_available`/`free_qty` are NOT returned** on the list (exact stock is PDP/island only).
- **Anonymous list price:** returned from the public price = `request.pricelist._get_products_price(templates, 1.0)` (batch, one call — `product/models/product_pricelist.py:90`) under the public user. **Never loop `_get_combination_info` per row.**
- **Coarse `in_stock`:** batched — read `is_storable`/`allow_out_of_stock_order` for all rows in one read; for storables that don't allow out-of-stock, do a single batched `free_qty` read over the recordset (Odoo computes `free_qty` as a batched compute); map to boolean. No per-record method call in a loop.
- **Success:** `{ data: { items: [...], page_info: { next_cursor, has_next } }, meta:{ request_id } }`.
- **Errors:** `422 invalid_filter` (unknown/oversized param), `422` (bad cursor), envelope-mapped `500`.

### 5.2 `GET /api/v1/catalog/products/{slug}` — PDP shell (cacheable)
- **Auth:** public. **Cache:** ISR tag `product:<id>` (+ `product-list` invalidation on unpublish).
- **Resolution:** parse `{slug}` via `ir.http._unslug` → `(name, id)` (`server/addons/http_routing/models/ir_http.py:69-76`). Load the template by id (record rule enforces published); **if the slug segment differs from the current canonical slug, return `200` with a `canonical` pointing at the correct URL** (Next issues the client-visible 301 via the redirect map / `notFound`+redirect — see §6). `MissingError` → `404 not_found`.
- **Body (anonymous):** template fields (`name`, `description_sale`, `description_ecommerce` if present, `default_code`, `list_price` anonymous, `currency_id`, `public_categ_ids` w/ breadcrumb path, images list from `product_image_ids`), **variant matrix** (attribute lines → `product.template.attribute.value` ids/names/`price_extra`), the list of `product.product` variant ids with `product_template_attribute_value_ids`, SEO block (§4.4), and JSON-LD source (§6). **No pricelist price beyond anonymous list price; no exact stock.**
- **Variant/price logic is NOT recomputed:** the shell only lists the combination structure. Authoritative selected-combination price/availability is the island (§5.3/5.4), which delegates to `_get_combination_info`.
- **Success:** `{ data: { product, variants, attributes, seo, jsonld }, meta }`.

### 5.3 `GET /api/v1/catalog/products/{id}/offer` — price island (dynamic, no-store)
- **Auth:** public (session cookie forwarded ⇒ per-customer pricelist + fiscal position via record context). **Cache:** `Cache-Control: private, no-store`; never cached by Nginx (carries/depends on session).
- **Query:** `combination` (optional CSV of `product.template.attribute.value` ids) and/or `product_id` (variant). No combination ⇒ first possible combination.
- **Wraps:** `product.template._get_combination_info(combination=?, product_id=?, add_qty=1.0, only_template=?)` (`server/addons/website_sale/models/product_template.py:457-570`), or `product.product._get_combination_info_variant(**)` (`server/addons/.../product_product.py:122-127`). **Odoo is the pricing oracle** — TS never computes money.
- **Returns (whitelisted subset of the combination_info dict, verified keys at product_template.py:535-678):** `price`, `list_price`, `has_discounted_price`, `compare_list_price` (when present), `currency` id/name, `is_combination_possible`, `product_id`, `display_name`, `price_extra`. Tax presentation follows website config (`_get_combination_info` already applies fiscal-position tax mapping, lines 634-649). We forward the computed numbers verbatim; we do **not** re-derive tax.
- **Batching contract:** this endpoint is called **once per PDP** (single template, `ensure_one`), so no N+1. If a caller needs a matrix of prices (e.g. a size grid), it passes multiple combinations in one request and the controller loops within a single prefetched recordset — but **PLP price never routes here**; PLP uses the batch pricelist API (§5.1).
- **Errors:** `404 not_found` (bad id), `422` (malformed combination).

### 5.4 `GET /api/v1/catalog/products/{id}/availability` — stock island (dynamic, no-store)
- **Auth:** public. **Cache:** `private, no-store`.
- **Query:** `product_id` (variant) optional; default = template's variants.
- **Wraps:** `website._get_product_available_qty(product)` (`server/addons/website_sale_stock/models/website.py:11`) per requested variant, prefetched in one pass; returns `{ variant_id, free_qty, is_in_stock, allow_out_of_stock_order, show_availability }`. Exact `free_qty` is **only** here / PDP, never on PLP. If `website_sale_stock` is not installed, returns `is_in_stock: true` degradation (ASSUMPTION: stock module present in this deployment — verify in implementation).

### 5.5 `GET /api/v1/catalog/categories` — category tree (cacheable)
- **Auth:** public. **Cache:** ISR tag `category-tree` (+ `category:<id>`).
- **Fields:** `search_read(['id','name','seo_name','parent_id','parent_path','sequence','has_published_products'])`, ordered `sequence, name, id`; build the tree in Python from `parent_path` (no recursive queries). Unpublished/empty categories filtered by `has_published_products`.

### 5.6 `GET /api/v1/catalog/redirects` — redirect map hydration (cacheable)
- **Auth:** public. **Cache:** ISR tag `redirects`, short `s-maxage` fallback.
- **Returns:** `{ data: { redirects: [ {from, to, code} ... ], version: <max write_date epoch> } }` for `active=True` rows, `sudo()` read. Consumed once by Next middleware bootstrap and refreshed on the `redirects` revalidation tag — **never called per user request** (O(1) middleware lookup, §6).

### 5.7 `GET /api/v1/catalog/sitemap-index` — enumeration (cacheable)
- **Auth:** public. **Cache:** ISR tag `sitemap`.
- **Returns minimal fields only:** `search_read` of published `product.template` and `product.public.category` for `['id','seo_name','write_date']` (+ implicit lang), plus static route entries. Mirrors Odoo's own `website._enumerate_pages` intent (`server/addons/website/models/website.py:1527`) but purpose-built and lean — **no full-record reads**, no price/stock. Returns total count so Next can compute chunk count.

## 6. Frontend / rendering

| Surface | Mode | Why |
|---|---|---|
| PLP grid (names, images, categories, anonymous list price, `in_stock`) | **ISR** (`revalidate` TTL + tags `product-list`, `category:<id>`) | Non-personalized, high-traffic, crawlable. |
| PDP shell (copy, images, variant structure, SEO, JSON-LD) | **ISR** (tag `product:<id>`) | Same content for everyone; first paint + SEO. |
| Category nav / breadcrumbs | **ISR** (tag `category-tree`) | Rarely changes. |
| **Price** (per-customer, discounts, tax) | **Client island**, `fetch(..., {cache:'no-store'})` | Pricelist is personalized (locked: never cache pricelist-derived price). |
| **Live stock** (exact `free_qty`) | **Client island**, `no-store` | Live/volatile; must not be baked into ISR. |
| robots.txt | `app/robots.ts` | Static per deploy. |
| sitemap | `app/sitemap.ts` + `generateSitemaps()` | Chunked; see below. |

- **Cache correctness (hard rules):** ISR endpoints are fetched server-side **without** the visitor's session cookie (public identity), so no per-user data can leak into a shared cache. Island endpoints are fetched **client-side with credentials**, tagged `no-store`, and Nginx is configured (Slice 0 skeleton) to never cache any response bearing the session cookie. First paint shows the anonymous list price; the price island hydrates the authoritative number and reconciles (skeleton/opacity swap) to avoid CLS.
- **Revalidation tags (fired from Odoo post-commit hook):** `product:<id>` (publish/unpublish/price/SEO/slug change), `product-list` (any publish state or ordering change), `category:<id>` / `category-tree` (category edits), `redirects` (new/updated redirect), `sitemap` (any published-URL set change). All enqueued via `self.env.cr.postcommit.add` with per-transaction dedup; time-based TTL is the self-healing fallback (locked decision). Fan-out to locale variants (`product:<id>:<lang>`) is stubbed in the tag builder for future i18n but only the default lang is emitted now.
- **Redirects in Next.js:** `middleware.ts` holds an **in-memory Map** hydrated at cold start from `/api/v1/catalog/redirects` and refreshed when the `redirects` tag revalidates (background revalidation of the cached hydration route; the middleware reads the cached JSON, O(1) per request — **never a per-request Odoo call**). Host (`www`→apex) and trailing-slash normalization are handled **before** this by an **Nginx 301** and `trailingSlash:false`, so middleware only handles content-slug 301s.
- **PDP slug drift:** if the resolved template's current canonical slug ≠ requested slug, the route `redirect()`s (301) to the canonical `website_url`; this covers the window between a slug edit and redirect-map propagation.
- **Sitemap:** `app/sitemap.ts` uses `generateSitemaps()` to page the enumeration into **≤50k-URL / ≤50MB** chunks (Google cap); each chunk reads only `id/seo_name/write_date`. Route is cached and revalidated on the `sitemap` tag. `<lastmod>` = `write_date`.
- **JSON-LD:** `Product` schema emitted server-side in the PDP ISR render, with `offers.price` = **anonymous list price** and `offers.priceCurrency` from the template currency, `availability` from the coarse published/in-stock signal — so structured data matches the cacheable render (not the personalized island). Facet/sort/paginated PLP URLs emit `<link rel="canonical">` back to the bare category URL and set `noindex` (via `robots` meta) to avoid crawl-budget waste and duplicate content.
- **robots.txt:** `Disallow: /api`, `/cart`, `/checkout`, `/account`, `/preview`; `Sitemap:` points at the sitemap index.

## 7. Security
- **Authorization lives in Odoo, not Next.js.** Every catalog read runs `auth='public'`; a forwarded session cookie makes `request.env.user` the real user and Odoo's `ir.rule` on `product.template`/`product.product` (published-multi mixin domain, `server/addons/website/models/mixins.py:299-310`) is the enforcement boundary. Next.js never decides visibility; it only renders what the API returns. Unpublished products are invisible to the public user **by rule**, so even a guessed id/slug 404s (`MissingError` → `404`).
- **Draft/preview leakage:** ISR renders under the public identity, so an editor's draft product can never bleed into the shared cache. (Editor preview of drafts is a Slice 4 concern via signed per-editor tokens; Slice 1 does not expose any draft.)
- **Domain injection / DoS:** the constrained filter grammar (§5.1) is the mitigation — server-side `FILTER_SPEC` mapping, whitelisted filterable/selectable fields, denied cost/margin fields, hard `limit` cap (60), keyset (not deep offset) pagination. A raw client domain is structurally impossible to submit.
- **CSRF:** all Slice 1 endpoints are GET/idempotent, so no state-changing CSRF surface; the double-submit token requirement applies to Slice 2+ mutations. Origin/Referer allowlist from the guard still applies.
- **PCI / money:** N/A here (no payment), but the pricing-oracle rule is honored — TS never computes price/tax; the island forwards Odoo's `_get_combination_info` numbers verbatim.
- **Redirect model:** public can only *read* active rows via the hydration endpoint; create/write is system-only + the write-override running in-record. Loop/chain guard (§4.2) prevents redirect cycles reaching the middleware.
- **No cost leakage:** `standard_price`/cost/margin are never in any whitelist, filterable or selectable, at any endpoint.

## 8. Testing

**HttpCase (Odoo, Postgres + real HTTP):**
1. PLP happy path — published products returned, fields exactly the whitelist, `in_stock` present, no `qty_available`/cost keys in payload (assert absent).
2. PLP filter mapping — `category` slug and `attr=a:v` map to correct domain; result set matches a direct ORM query.
3. **DENIAL — filter injection:** `standard_price>0`, an unknown param, or a raw domain-shaped param ⇒ `422 invalid_filter`; assert no data leak and no 500.
4. **DENIAL — limit abuse:** `limit=100000` clamped to 60; malformed `cursor` ⇒ `422`.
5. Keyset pagination — walking `next_cursor` yields every published product exactly once, no dupes/gaps across the boundary; no `offset` used (assert via query log / no deep-offset).
6. PDP happy path — variant matrix + attribute lines correct; SEO block uses `website_meta_*` values; anonymous list price present, **no** pricelist/stock personalization in the shell.
7. **DENIAL — unpublished product:** guessed id/slug for `website_published=False` ⇒ `404 not_found` for public user; **passes** for an authorized internal user (record-rule proof).
8. **DENIAL — cross-context price:** offer island under public user returns default-pricelist price; under a portal user assigned a discount pricelist returns the discounted number — proving Odoo (not TS) is the oracle and that pricelist is honored per-user.
9. Offer island wraps `_get_combination_info` — returned `price`/`list_price`/`has_discounted_price` equal the method's output for the same combination (golden compare); assert TS-side has no arithmetic.
10. Availability island — `free_qty` matches `website._get_product_available_qty`; coarse `in_stock` on PLP is consistent with exact qty sign.
11. **N+1 guard:** with 50 products, assert PLP issues a bounded number of SQL queries (snapshot the query count; fail on regression) — proves batch pricelist + single prefetch, no per-row `_get_combination_info`.
12. Redirect auto-insert — renaming a `product.template` `seo_name`/`name` creates one `website_api.redirect` (301, correct `from`/`to`); renaming twice collapses the chain (A→C), no cycle; a `block_page` and `product.public.category` rename do the same via the shared mixin.
13. Redirect hydration endpoint returns only `active` rows + a `version`; public cannot write the model (ACL denial test).
14. Sitemap enumeration returns only `id/seo_name/write_date`, only published URLs, correct total count.
15. Post-commit revalidation — a publish enqueues `product:<id>`+`product-list` in the post-commit hook (spy), deduped per transaction, and **not** fired from `write` directly.

**Next.js e2e (Playwright):**
16. PLP/PDP render server-side (view-source contains product name, JSON-LD, canonical, correct `robots` meta); faceted URL is `noindex` + canonical to bare category.
17. Price/stock islands fetched `no-store` with credentials; anonymous first paint then hydrated authoritative price (assert network: island request carries cookie, ISR document did not).
18. Slug-change 301 — editing a slug then hitting the old URL 301s to the new (middleware map), and a stale PDP slug 301s to canonical via the route guard.
19. Host/slash canonicalization — `www.` and trailing-slash variants 301 to canonical at Nginx (before Next).
20. `generateSitemaps()` chunks a >50k fixture into multiple valid sub-sitemaps; robots.txt disallows `/api,/cart,/checkout,/account,/preview` and links the sitemap.
21. Cache isolation — two different logged-in users never see each other's price in the shared ISR document (only islands differ); assert the ISR HTML is byte-identical across users.

## 9. Definition of done
- PLP, PDP, category, offer island, availability island, redirects, sitemap-index endpoints live under `/api/v1/catalog/*`, all through Slice 0's envelope + exception-mapping + `@api_endpoint`, with `utils/context.py` extended to set `request.website/pricelist/fiscal_position/cart`.
- No endpoint accepts a raw domain; the `FILTER_SPEC` grammar, field whitelists (cost/margin denied), `limit` cap, and keyset pagination are enforced and tested (incl. denial tests).
- Anonymous list price + coarse `in_stock` are the only price/stock signals in cacheable responses; per-customer price and exact stock exist **only** on `no-store` islands; ISR HTML is provably user-independent.
- `_get_combination_info` / `_get_combination_info_variant` are the sole source of island price/availability; zero money math in TS; PLP price uses the batch pricelist API (N+1 guard test green).
- SEO surfaced from `website.seo.metadata` fields only (no parallel fields); canonical + `noindex` on facet URLs; Product JSON-LD from anonymous list price and consistent with the cached render.
- `website_api.redirect` model + shared slug write-override on `product.template`/`product.public.category`/`block_page`; middleware serves redirects from an in-memory map refreshed on the `redirects` tag with no per-request Odoo call; host + trailing-slash policy fixed (apex, no slash) at Nginx.
- Sitemap chunked via `generateSitemaps()` under the 50k/50MB cap from a minimal-field enumeration; robots.txt shipped.
- Revalidation for `product:<id>`, `product-list`, `category:<id>`, `category-tree`, `redirects`, `sitemap` fires from the **post-commit** hook with per-transaction dedup + TTL fallback.
- Full HttpCase + Playwright suites (§8) green in CI.

## 10. Risks carried forward
- **`request.*` frontend attributes:** if `website_sale`/`website_sale_stock`'s lazy `request.pricelist`/`fiscal_position`/`cart` API shape changes across Odoo point releases, the context extension breaks `_get_combination_info`. Mitigation: a single choke-point in `utils/context.py` + test #9/#10 catch it. Marked ASSUMPTION where `website_sale_stock` presence is assumed (§5.4).
- **Revalidation storm:** a bulk repricing or mass-publish could fan out many `product:<id>` invalidations. Slice 5 introduces the durable outbox + `ir.cron` batching; Slice 1 relies on per-transaction dedup + TTL as the stopgap.
- **Redirect map growth:** the in-memory middleware map is fine at thousands of entries; at very large scale (100k+ slug churn) it needs an edge KV. Deferred; the hydration endpoint's `version` field is the seam for incremental sync.
- **Facet crawl budget:** even with `noindex`+canonical, aggressive crawlers can hammer filtered PLP URLs. Rate limiting / `Disallow` tuning is a Slice 5 productionization concern.
- **i18n:** URLs, slugs, sitemaps, and SEO are single-locale now; the tag builder and sitemap chunker are stubbed for locale fan-out but multi-lang canonical/hreflang is unbuilt and must be revisited before enabling additional `res.lang`.
- **Stock accuracy vs. cache:** the coarse `in_stock` on PLP is TTL-bounded and can lag reality between revalidations; the authoritative signal is always the availability island. Acceptable for listing UX; called out so Slice 2/3 cart validation does not trust the PLP flag.


---

## Reconciliation resolutions (2026-07-31, applied post cross-slice review)

These decisions are **authoritative** and override any contradictory statement earlier in this document.

1. **Manifest dependency (this slice owns it):** add `website_sale_stock` to `__manifest__.py` `depends` — it provides `free_qty`/website stock used by the availability island and the coarse `in_stock` flag. (Slice 0 already added `website_sale`, `website_event`, `website_blog`; Slice 3 adds `delivery`/`payment`.)
2. **Context seam ownership:** this slice is the sole owner of extending `utils/context.py` to set the lazy `request.website` / `request.pricelist` / `request.fiscal_position` / `request.cart` attributes required by `_get_combination_info`. Slice 2 reuses this seam and must not redefine it.
3. **Slug-redirect mixin is per-model:** `website_api.slug_redirect.mixin` keys each model on its real slug source — `block_page` uses its Slice-0 `slug` field (not `seo_name`). Slice 4 attaches this same mixin to `blog.post` and `event.event`, which is what makes this spec's "Blocks: Slice 4 reuses `website_api.redirect`" claim true.
4. **Sitemap is extended by Slice 4:** the `/api/v1/catalog/sitemap-index` here enumerates catalog + static routes only. Blog posts, events, and composed pages are added to the sitemap source by Slice 4 (documented extension point).
5. **robots / preview alignment:** Slice 4 gates drafts with `X-Robots-Tag: noindex` + Draft Mode (not a public `/preview` path). Align `robots.txt` to disallow Slice 4's actual draft route rather than a non-existent `/preview`.

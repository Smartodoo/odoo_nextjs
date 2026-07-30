# Slice 2 — Cart + Quote (Odoo is the Pricing Oracle)
**Date:** 2026-07-31
**Status:** Draft for review
**Depends on:** Slice 0 (foundation: envelope, exception mapping, `@api_endpoint`/`@require_user`/CSRF guard, context helper, ISR skeleton, Nginx). Slice 1 (Catalog READ: product/variant read, `_get_combination_info` island, context helper extended with pricelist).
**Blocks:** Slice 3 (Checkout + PSP — consumes the authoritative quote and the draft `sale.order`). Slice 5 (Portal READ — reuses the login/session primitives introduced here).

## 1. Purpose
When this slice is done, an anonymous or logged-in shopper can build a cart that **is** a real Odoo draft `sale.order`, add/change/remove lines by product-variant, and read back line prices, taxes, discounts, and cart totals that are **computed by Odoo and only by Odoo** — never in TypeScript. This slice also introduces the first authenticated writes: a headless login/logout backed by Odoo's own credential + 2FA machinery (portal/website customers only, internal users rejected), and a deterministic guest→user cart merge on login. Every cart/quote response is per-customer (pricelist-dependent) and therefore uncacheable.

## 2. Scope

### In scope
- Cart lifecycle as a draft `sale.order` via Odoo 19's native cart model methods (`request.website._get_and_cache_current_cart`, `_create_cart`, `sale.order._cart_add`, `sale.order._cart_update_line_quantity`). **No parallel cart JSON.**
- Endpoints: `GET /api/v1/cart`, `POST /api/v1/cart/lines`, `PATCH /api/v1/cart/lines/<id>`, `DELETE /api/v1/cart/lines/<id>`, and an explicit `GET /api/v1/quote` returning Odoo's authoritative totals breakdown.
- Oracle round-trip discipline: each mutation writes through Odoo, then re-reads Odoo-computed `price_unit`, `discount`, `price_subtotal`, `price_tax`, `price_total` per line and `amount_untaxed`/`amount_tax`/`amount_total`/`tax_totals` for the order.
- Auth: `POST /api/v1/auth/login`, `POST /api/v1/auth/mfa` (TOTP second factor), `POST /api/v1/auth/logout`, backed by Odoo `request.session.authenticate` / `res.users.authenticate`. Reject internal users (`share=False`). Per-account + per-IP throttling/lockout.
- Anonymous cart tied to the public session; **explicit line-dedup merge** into the portal user's cart on login.
- CSRF guard from Slice 0 now actually exercised on every mutation (double-submit token + Origin/Referer allowlist), with a forged-Origin denial test.
- Extend Slice 0's `utils/context.py` to populate `request.cart`, `request.pricelist`, `request.fiscal_position` as lazies on `/api/v1/*` routes (these are otherwise only set by website_sale's `_frontend_pre_dispatch`, which does not run for our non-`website=True` controllers — see §3).

### Out of scope (deferred)
- Address entry, delivery-carrier selection, payment, order confirmation → **Slice 3**.
- Loyalty/coupons/gift cards, combo & optional-product configurators, wishlist, "cart accessories/suggested products" → **not in this project's cart** (deferred; if ever needed, a later slice). We call the base `_cart_add`/`_cart_update_line_quantity` which already tolerate loyalty overrides but we do not expose them.
- Guest checkout email capture, abandoned-cart recovery emails → **Slice 3+**.
- Portal order/invoice history → **Slice 5**.
- Password reset, self-signup account creation → **deferred** (account creation is a Prohibited action for this agent; customers self-register in Odoo). Login only, here.

### Open decisions resolved here
1. **Cart storage.** Resolved: the cart is the Odoo draft `sale.order` reached through `request.cart`; we never invent a JSON cart or mirror line state in Next.js. Optimistic UI is allowed but Odoo's returned numbers are authoritative and reconcile the client.
2. **`_cart_update` no longer exists in Odoo 19.** Resolved: the monolithic `sale.order._cart_update(...)` used by older Odoo was **split** in Odoo 19 into `_cart_add(product_id, quantity, *, uom_id, **kwargs)` (`server/addons/website_sale/models/sale_order.py:305`) and `_cart_update_line_quantity(line_id, quantity, **kwargs)` (`:400`). We bind to the new pair. There is **no `_cart_update`** anywhere in Odoo 19 website_sale (grep-verified). `sale_get_order()` is likewise gone, replaced by `request.website._get_and_cache_current_cart()` (`server/addons/website_sale/models/website.py:773`, wired at `models/ir_http.py:32`).
3. **2FA in a headless API.** Resolved: **honored, two-step.** `request.session.authenticate` finalizes the session immediately only when MFA is not required; when the user has TOTP enabled it leaves a *partial* session (`pre_uid` set, `uid` still `None`) and we return `mfa_required`. The client then posts the code to `/api/v1/auth/mfa`, which validates via `_check_credentials` and `request.session.finalize`. See §5 and §7.
4. **Merge helper.** Resolved: Odoo 19 has **no line-level dedup merge helper.** `_get_and_cache_current_cart` merely *reassigns* the anonymous session cart to the logged-in partner (`website.py:808`), and the abandoned-cart "merge" revive in `controllers/cart.py:47-49` blindly reparents lines with no dedup or qty-sum. We therefore implement our own merge rule (§4.4) on top of `_cart_add`.
5. **Money never computed in TS.** Resolved and enforced structurally: the TS layer has no price arithmetic; all money fields originate from an Odoo read.

## 3. Architecture

Data flow for a mutation (add line):

```
Browser (client island, has session cookie + X-CSRF-Token)
   │  POST /api/v1/cart/lines  {product_id, quantity, no_variant_attribute_value_ids?}
   ▼
Nginx  (same-origin split; /api/* -> Odoo:8069)  — NEVER caches: request carries session cookie
   ▼
Odoo http.Controller  @api_endpoint(auth='public')  [Slice 0]
   ├─ exception-mapping + envelope wrapper                        [Slice 0]
   ├─ CSRF guard: double-submit token + Origin allowlist          [Slice 0]  (now EXERCISED)
   ├─ context.apply(): with_company + allowed_company_ids +
   │     request.website / request.pricelist / request.fiscal_position / request.cart lazies  [Slice 0/1, extended here]
   │
   ├─ order_sudo = request.cart or request.website._create_cart()        (website.py:773 / :661)
   ├─ order_sudo._cart_add(product_id, quantity, uom_id=..., **variant)  (sale_order.py:305)   ← ORACLE WRITE
   ├─ order_sudo._verify_cart_after_update()                             (recompute deliverability/rewards)
   └─ serialize_cart(order_sudo)                                          ← ORACLE READ (Odoo's numbers)
   ▼
Response envelope { data: {cart...}, meta:{request_id} }
   Cache-Control: private, no-store            ← per-customer pricing, never shared
```

Key reuse of Slice 0/1 primitives:
- **Controllers are `type='http'`** (never `type='json'`/`'jsonrpc'`). Odoo's own `/shop/cart/*` controllers are `type='jsonrpc'` (`controllers/cart.py:77, 222, 282`) — we deliberately do **not** reuse those controllers; we reuse the **model methods** they call. This keeps us on the locked substrate and lets Slice 0's envelope/exception/CSRF wrappers own the HTTP surface.
- **Cart is session-bound, sudoed, and never addressed by id.** `_get_and_cache_current_cart` returns a `sudo()` order resolved from `request.session['sale_order_id']` (`website.py:24` `CART_SESSION_CACHE_KEY = 'sale_order_id'`). **No endpoint accepts an order id.** The only client-supplied id is a *line* id, which is validated by membership in `request.cart.order_line` inside `_cart_update_line_quantity` (`sale_order.py:413`). This is the IDOR-proof shape (§7).
- **Context seam (must-build).** `request.cart` / `request.pricelist` / `request.fiscal_position` are lazies set by website_sale's `_frontend_pre_dispatch` (`models/ir_http.py:32-34`) which runs **only for `website=True` frontend routes**. Our `/api/v1/*` routes are raw controllers, so `_frontend_pre_dispatch` does not fire. Slice 0's `utils/context.py` MUST, after resolving the current website, set these three lazies exactly as website_sale does (`request.pricelist = lazy(request.website._get_and_cache_current_pricelist)`, etc.). `_create_cart` reads `request.pricelist.id` and `request.fiscal_position.id` (`website.py:687-688`); without the seam it raises. This is the single most important integration requirement of the slice.

## 4. Data model

This slice adds **no new `website_api.*` model.** The cart is Odoo's own `sale.order`. We read/write existing Odoo models through their native cart methods and expose a whitelisted projection.

### 4.1 Odoo models read/written
- **`sale.order`** (draft cart). Written via `_cart_add`/`_cart_update_line_quantity`; created via `request.website._create_cart()` (`website.py:661`) which sets `company_id`, `partner_id`, `pricelist_id=request.pricelist.id`, `fiscal_position_id`, `team_id`, `website_id` (`_prepare_sale_order_values`, `website.py:680-692`). Read fields (whitelist): `id`, `state`, `amount_untaxed`, `amount_tax`, `amount_total` (all `store=True`, compute `_compute_amounts`, `sale_order.py:231-233`), `amount_undiscounted` (`:294`), `tax_totals` (Binary compute `_compute_tax_totals`, `:315`), `currency_id`, `cart_quantity` (`:44`), `website_order_line` (visible lines, `:34`/`:55`).
- **`sale.order.line`.** Read fields (whitelist): `id`, `product_id`, `product_template_id`, `name`/`display_name`, `product_uom_qty`, `product_uom_id`, `price_unit` (`sale_order_line.py:176`), `discount` (`:183`), `price_subtotal` (`:189`), `price_tax` (`:193`), `price_total` (`:197`), `tax_id`, `product_no_variant_attribute_value_ids`, `linked_line_id`. Only lines where `_show_in_cart()` is true (i.e. `website_order_line`) are serialized.
- **`product.product`.** Read for validity: `_is_add_to_cart_allowed()` (`models/product_product.py:138`) gates every add. Variant resolution uses `product.template._get_combination_info(combination=False, product_id=..., add_qty=..., uom_id=...)` (`product_template.py:457`) — reused from Slice 1's PDP island, not re-implemented.
- **`res.users` / `res.partner`.** Read for auth (`_is_internal`/`_is_public`/`share`) and for cart owner on merge.

### 4.2 No schema changes, but two constraints we rely on
- `sale.order.line` display-type/product SQL constraint (`sale_order_line.py:25`) — we never create display-type lines from the API.
- `_cart_find_product_line` dedup domain (`sale_order.py:380-386`): matches `product_id`, `product_uom_id`, empty custom attributes, `linked_line_id`, `combo_item_id`. This is what makes "add same variant twice" sum quantities rather than create a second line — load-bearing for our merge rule (§4.4).

### 4.3 Security (ACL + ir.rule)
- **No new ACL.** All cart access is `sudo()` and **session-scoped**, mirroring Odoo's own website flow — the security boundary is "the session owns exactly one `sale_order_id`," not a record rule on the cart. We add **no** ir.rule that would widen `sale.order` visibility.
- The public user must remain unable to read arbitrary `sale.order` records through any *other* endpoint; this slice introduces none. `GET /api/v1/cart`/`/quote` return only `request.cart`.
- Auth endpoints run under `@api_endpoint(auth='public')` (they must, since the caller is not yet authenticated) but perform the internal-user rejection themselves (§7).

### 4.4 Guest → user cart merge (defined rule)
Trigger: a successful login (session finalized) where an anonymous session cart existed **and** the now-logged-in partner already had a pre-existing draft cart (abandoned or from another device). Because Odoo's native path would silently discard one of them, we run an explicit merge in the login controller *after* `finalize`, in a non-readonly cursor:

```
guest_cart   = the sale.order whose id was in the pre-login session (anonymous)
user_cart    = existing draft sale.order for partner (search state='draft', website_id, partner_id), if any
if guest_cart and user_cart and guest_cart != user_cart:
    for line in guest_cart.website_order_line:
        user_cart._cart_add(                                  # sums qty on dedup match (sale_order.py:318-324)
            product_id=line.product_id.id,
            quantity=line.product_uom_qty,
            uom_id=line.product_uom_id.id,
            no_variant_attribute_value_ids=line.product_no_variant_attribute_value_ids.ids,
        )
    guest_cart.sudo().action_cancel()                          # retire the guest cart (not deleted)
    request.session['sale_order_id'] = user_cart.id
    user_cart._verify_cart()                                   # re-eval pricelist/fiscal position for the partner
elif guest_cart and not user_cart:
    # keep Odoo's native behavior: reassign guest cart to partner
    guest_cart._update_address(partner.id, ['partner_id'])     # website.py:808 path, re-evals pricelist
```

Merge rule, stated: **line dedup by `_cart_find_product_line` identity; quantities summed; the target is the logged-in user's existing cart; pricelist and taxes are re-evaluated for the portal partner (guest anonymous/geo pricelist is discarded); the guest cart is cancelled, never hard-deleted.** No money is summed by us — `_cart_add` recomputes every line under the user's pricelist.

## 5. Endpoints

All under `/api/v1/`, `type='http'`, wrapped by Slice 0's `@api_endpoint` (envelope + exception mapping + context) and CSRF guard on mutations. All cart/quote/auth responses set `Cache-Control: private, no-store`. Success = `{ data, meta:{request_id} }`; error = `{ error:{code,message,details}, meta:{request_id} }`.

### 5.1 `GET /api/v1/cart` — read current cart
- **Auth:** `@api_endpoint(auth='public')`. Works for anonymous (public session) and logged-in.
- **Request:** none.
- **Odoo:** `order_sudo = request.cart` (`website.py:_get_and_cache_current_cart:773`). If falsy → return an **empty cart** projection (do **not** create a cart on GET — creation happens on first add).
- **Success 200:**
```json
{ "data": { "cart": {
  "id": 4213, "state": "draft", "currency": "QAR", "cart_quantity": 3,
  "lines": [ { "id": 88, "product_id": 512, "product_template_id": 77,
    "name": "Widget (Red)", "qty": 2, "uom_id": 1,
    "price_unit": 100.0, "discount": 10.0,
    "price_subtotal": 180.0, "price_tax": 9.0, "price_total": 189.0 } ],
  "amount_untaxed": 180.0, "amount_tax": 9.0, "amount_total": 189.0 }
}, "meta": { "request_id": "..." } }
```
- **Errors:** 500 internal only (read is exception-mapped).

### 5.2 `POST /api/v1/cart/lines` — add a variant
- **Auth:** `@api_endpoint(auth='public')` + **CSRF guard** (double-submit + Origin allowlist).
- **Request body (JSON, but posted to a `type='http'` route — parse the raw body ourselves as Slice 0 does):**
```json
{ "product_id": 512, "quantity": 2,
  "uom_id": 1,                                  // optional; defaults to product uom
  "no_variant_attribute_value_ids": [1002],     // optional; dynamic/no_variant selection
  "product_custom_attribute_values": [ {"custom_product_template_attribute_value_id": 30, "custom_value": "ABC"} ] }
```
- **Validation before write:** `product = env['product.product'].browse(product_id).exists()`; reject with 422 if `not product or not product._is_add_to_cart_allowed()` (`product_product.py:138`). `quantity = int(quantity)` (ecommerce is integer-qty by default, mirroring `controllers/cart.py:114`); reject non-positive add.
- **Odoo:** `order_sudo = request.cart or request.website._create_cart()` then
  `order_sudo._cart_add(product_id=..., quantity=..., uom_id=..., no_variant_attribute_value_ids=..., product_custom_attribute_values=...)` (`sale_order.py:305`). `_cart_add` internally dedups via `_cart_find_product_line` and routes to `_cart_update_line_quantity` on a match (`:318-324`). Then `order_sudo._verify_cart_after_update()`.
- **Success 200:** the full cart projection (§5.1) plus `"warning"` (string, may be empty — sourced from `_cart_add`'s returned `warning`, e.g. stock-limited quantity). The client reconciles optimistic state to `data.cart`.
- **Errors:** 422 unprocessable (unknown/unpublished/not-addable product, or `UserError` "combination does not exist" from `_prepare_order_line_values`, `sale_order.py:554`); 403/409/500 per Slice 0 mapping; **403 forbidden** if CSRF/Origin check fails.

### 5.3 `PATCH /api/v1/cart/lines/<int:line_id>` — set quantity
- **Auth:** public + CSRF guard.
- **Request:** `{ "quantity": 5 }` (absolute quantity, not a delta).
- **Odoo:** `request.cart._cart_update_line_quantity(line_id, int(quantity))` (`sale_order.py:400`). The method itself validates that `line_id` belongs to `request.cart.order_line` (`:413`) — a foreign/stale line id yields a benign `{'warning': ...}` (no cross-cart write). `quantity <= 0` deletes the line via `_cart_update_order_line` → `unlink()` (`:461-463`); we recommend clients use DELETE for removal but PATCH-to-0 is accepted and behaves identically.
- **Success 200:** full cart projection + `warning`.
- **Errors:** 422 (bad qty), 403 (CSRF). A non-existent/foreign `line_id` returns 200 with an unchanged cart and a `warning` (Odoo semantics — "refresh your page", `sale_order.py:419`), **not** a 404, to avoid leaking line-id existence across sessions.

### 5.4 `DELETE /api/v1/cart/lines/<int:line_id>` — remove a line
- **Auth:** public + CSRF guard.
- **Odoo:** `request.cart._cart_update_line_quantity(line_id, 0)` → unlink.
- **Success 200:** full cart projection (line gone).
- **Errors:** as PATCH.

### 5.5 `GET /api/v1/quote` — authoritative totals breakdown
- **Auth:** public.
- **Purpose:** the single source of truth for money that Slice 3 checkout renders. Returns Odoo's `tax_totals` summary verbatim-projected, so the UI shows real tax groups.
- **Odoo:** read `request.cart`; project `amount_untaxed`, `amount_tax`, `amount_total`, `amount_undiscounted` (for strike-through savings display), `currency_id`, and the `tax_totals` structure produced by `account.tax._get_tax_totals_summary` (`server/addons/account/models/account_tax.py:2572`; documented keys `base_amount_currency`, `tax_amount_currency`, `total_amount_currency`, and `subtotals[].tax_groups[].{group_name, base_amount_currency, tax_amount_currency}`).
- **Success 200:**
```json
{ "data": { "quote": {
  "currency": "QAR",
  "subtotal": 180.0, "undiscounted_subtotal": 200.0,
  "tax_groups": [ { "name": "VAT 5%", "base": 180.0, "amount": 9.0 } ],
  "tax_total": 9.0,
  "delivery": null,                         // populated in Slice 3
  "grand_total": 189.0
} }, "meta": { "request_id": "..." } }
```
- **Requirement:** the TS layer copies these numbers; it does not add `subtotal + tax` itself. `grand_total` is Odoo's `amount_total`, not a client sum.

### 5.6 `POST /api/v1/auth/login`
- **Auth:** `@api_endpoint(auth='public')` + CSRF guard (login is a state-changing POST). No `@require_user`.
- **Request:** `{ "login": "cust@x.com", "password": "•••" }`.
- **Odoo:** build `credential = {'type': 'password', 'login': login, 'password': password}` and call `request.session.authenticate(request.env, credential)` (`server/odoo/http.py:1192`) which delegates to `res.users.authenticate` → `_login` → `_check_credentials` (`res_users.py:781/757/312`), honoring password hashing and the linear per-IP cooldown in `_assert_can_auth` (`res_users.py:1212`).
- **Internal-user rejection (mandatory):** after `authenticate` resolves a uid, load `user = env['res.users'].browse(uid)`; if `user._is_internal()` (`res_users.py:1162`, i.e. `share == False` / member of `base.group_user`) → **immediately `request.session.logout()` and return 403 forbidden** `code: "internal_login_forbidden"`. Only `share=True` portal/website customers keep a session. This check must run whether or not MFA is pending (guard on `pre_uid` as well).
- **2FA branch:** inspect the session after `authenticate`. If `request.session.uid` is set → login is complete (Odoo finalized because MFA was not required, `http.py:1224`); run the merge (§4.4) and return the user + cart. If `request.session.uid` is `None` but `request.session.get('pre_uid')` is set → **MFA required**; return 200 with `{ "data": { "mfa_required": true } }` and **do not** run the merge yet.
- **Success 200 (no MFA):** `{ "data": { "user": {"id":.., "name":.., "email":..}, "cart": { ...projection... }, "mfa_required": false } }`.
- **Errors:** 401 unauthorized (`AccessDenied` → map to `code:"invalid_credentials"`, generic message, no user-enumeration detail); 403 forbidden (internal user, CSRF, or account/IP locked → `code:"login_throttled"`); 429-style throttle is surfaced as 403 with `Retry-After` semantics in `details` when the in-app counter trips (§7).

### 5.7 `POST /api/v1/auth/mfa` — TOTP second factor
- **Auth:** public + CSRF guard. Valid only when a partial session exists (`pre_uid` present).
- **Request:** `{ "totp_token": "123456" }`.
- **Odoo:** mirror `auth_totp/controllers/home.py:43-56`:
```python
user = env['res.users'].browse(request.session['pre_uid'])
with user._assert_can_auth(user=user.id):                       # same IP cooldown covers TOTP brute force
    user._check_credentials({'type': user._mfa_type(), 'token': int(clean(totp_token))}, {'interactive': True})
request.session.finalize(request.env)                            # http.py:1233 — mints the real uid + session_token
```
  Re-assert the internal-user rejection after finalize (defense in depth), then run the merge (§4.4).
- **Success 200:** same shape as §5.6 success.
- **Errors:** 401 (`AccessDenied` → `code:"invalid_totp"`); 422 (`ValueError` on non-numeric token → `code:"invalid_totp_format"`); 409/403 if no `pre_uid` in session (`code:"no_pending_mfa"`).
- **Trusted-device cookie:** out of scope this slice (we do not honor/set `TRUSTED_DEVICE_COOKIE`); every login requires the code. Note for Slice 5 if UX demands "remember this device."

### 5.8 `POST /api/v1/auth/logout`
- **Auth:** `@require_user` + CSRF guard.
- **Odoo:** `request.session.logout(keep_db=True)` (`http.py:1253`) → clears uid/session_token, sets `should_rotate` so the session cookie is rotated. The anonymous cart from before login is not restored (its id was consumed by the merge / left on the finalized user's session); a fresh public session starts empty.
- **Success 200:** `{ "data": { "logged_out": true } }`.
- **Errors:** 401 if not logged in; 403 CSRF.

## 6. Frontend / rendering

| Surface | Strategy | Why |
|---|---|---|
| Cart page shell (empty chrome, headings, "your cart" scaffold) | **ISR / static** (revalidate on `page:cart` tag if editor-managed via block_page, else static) | No per-user data in the shell. |
| Cart contents (lines, prices, totals) | **Client island**, fetch `GET /api/v1/cart` on mount | Per-customer pricelist ⇒ pricing is personal; must never be baked into ISR (locked decision). |
| Add-to-cart button on PDP/PLP | **Client island**, `POST /api/v1/cart/lines` | Mutation; needs session cookie + CSRF token. |
| Mini-cart / header count | **Client island**, hydrated from `GET /api/v1/cart` (`cart_quantity`) | Personal, live. |
| Quote/summary block (checkout preview) | **Client island**, `GET /api/v1/quote` | Money is Odoo's; personal. |
| Login / MFA forms | **Client island (SSR-safe, no data)**, POST to auth endpoints | Credentials never touch the server component; no secrets in HTML. |

- **Optimistic UI, authoritative reconcile:** on add/patch/delete the island may optimistically adjust the local line list, but it **must** overwrite local state with `data.cart` from the response. If the two disagree (stock cap, pricelist tier crossed, `warning` present) Odoo wins and the UI corrects. The island never computes `qty * price`; it renders `price_subtotal`/`price_total` from Odoo.
- **Revalidation tags:** none of these responses participate in ISR revalidation. Cart/quote are `no-store` client fetches. The **product** ISR pages (Slice 1) are unaffected by cart activity, so no `revalidateTag` fires from cart writes. (Post-commit revalidation from Slice 0 stays reserved for content/catalog writes.)
- **Cache correctness (hard requirement):** every response in §5 carries `Cache-Control: private, no-store` and, because it is produced only when the session cookie is present, Nginx's rule "never cache any response carrying the session cookie" (locked decision) covers it. Add a defense-in-depth assertion in the Nginx test suite: a `GET /api/v1/cart` with a session cookie must show `X-Cache: MISS`/bypass and no `Set-Cookie`-independent shared caching. `Vary: Cookie` is set as belt-and-suspenders.

## 7. Security

- **Authorization lives in Odoo, and specifically in the session→cart binding.** No cart endpoint accepts an order id; the cart is always `request.cart` derived from `request.session['sale_order_id']`. The only client id is a line id, validated by membership in `request.cart.order_line` inside `_cart_update_line_quantity` (`sale_order.py:413`). A line id from another session's cart cannot be mutated — it produces a no-op + warning, not a cross-cart write. This is the IDOR defense and it is enforced by Odoo, not by TS.
- **CSRF now exercised (first mutating slice).** Every `POST/PATCH/DELETE` in §5 runs the Slice 0 CSRF guard: double-submit `X-CSRF-Token` header vs cookie + server-side Origin/Referer allowlist. This slice adds the **denial tests** that Slice 0 could only stub (see §8). The webhook carve-out does not exist yet (Slice 3); every route here is guarded.
- **Login/auth hardening:**
  - Credentials go straight into Odoo's `authenticate`; we never hash, compare, or store passwords — consistent with "no custom JWT, forward Odoo's native session." The agent itself never fills these fields; the browser posts them.
  - **Internal users rejected** (`_is_internal()`/`share=False`) with an immediate `session.logout()` so no employee session is ever minted through the storefront API. Verified group basis: `base.group_user` (`res_users.py:1164`).
  - **2FA honored** via the partial-session protocol (§5.6/5.7); a TOTP-enabled customer cannot obtain a usable session by password alone because `session.authenticate` withholds `finalize` (`http.py:1224`).
  - **Throttling/lockout (layered):** (a) Odoo's built-in per-IP linear cooldown `_assert_can_auth` / `_on_login_cooldown` (`res_users.py:1212/1280`, configurable via `base.login_cooldown_after` default 5, `base.login_cooldown_duration`) — reused as-is and covering both password and TOTP attempts; (b) an **in-app per-account counter** (login string) in a short-TTL store (registry-local dict acceptable single-worker; Redis in Slice 5's multi-instance world) to defeat IP rotation against one account; (c) **Nginx `limit_req`** on `/api/v1/auth/*` as the front line. Lockout responses are generic (`code:"login_throttled"`) and never reveal whether the account exists.
  - **No user enumeration:** invalid login and unknown login both return the same 401 `invalid_credentials`.
- **PCI / idempotency:** N/A this slice (no payment). The idempotency machinery arrives in Slice 3; the cart write path is naturally idempotent per line only through `_cart_find_product_line` dedup, which we rely on but do not present as payment-grade idempotency.
- **Draft/preview leakage:** the cart is a draft `sale.order`; it is only ever reachable through the session-bound `request.cart`, never enumerable. Product data shown in the cart is already the published catalog from Slice 1; unpublished/`sale_ok=False` products are blocked at add time by `_is_add_to_cart_allowed()`.
- **Sudo scope discipline:** cart methods run `sudo()` (Odoo's own design), so we must keep the surface minimal — the sudo cart is only ever the session's own cart, and we never echo raw Odoo error tracebacks (Slice 0 exception mapping guarantees this).

## 8. Testing

**HttpCase (Python, `server/addons/website_api/tests`)** — real cursor + session, exercising the actual Odoo methods:
1. `test_cart_lifecycle`: anonymous `GET /cart` (empty) → `POST /lines` creates a draft `sale.order`, returns Odoo `price_subtotal`/`price_total` → `PATCH` qty → `DELETE` → empty. Assert the returned `amount_total == order.amount_total` read directly from the ORM (oracle equality).
2. `test_add_dedup_sums_qty`: adding the same variant twice yields **one** line with summed qty (asserts `_cart_find_product_line` path, `sale_order.py:318`), not two lines.
3. `test_variant_selection`: add with `no_variant_attribute_value_ids` resolves the right variant via `_get_combination_info`/`_prepare_order_line_values`; assert line `product_id` matches the expected variant.
4. `test_price_is_pricelist_dependent`: same product, two partners on different pricelists ⇒ different `price_unit` in the response; assert neither equals a TS-computed value (there is none) and both equal the ORM's `price_unit`.
5. `test_totals_breakdown`: `GET /quote` `tax_groups` sum to `amount_tax`, `grand_total == amount_total`; a two-tax-group cart is represented faithfully.
6. `test_login_password_only`: portal user, no TOTP → login finalizes, `mfa_required:false`, subsequent `GET /cart` sees the user's cart.
7. `test_login_totp_required`: TOTP-enabled portal user → login returns `mfa_required:true` with **no** finalized uid; `/auth/mfa` with a valid code (generated from the user's secret) finalizes; with a wrong code returns 401 `invalid_totp` and session stays partial.
8. `test_merge_on_login`: anonymous cart with lines A(2), B(1); pre-existing user cart with A(3), C(1); after login, user cart = A(5), B(1), C(1) with prices re-evaluated under the user's pricelist; guest cart is `cancel`ed. (Directly asserts §4.4.)
9. `test_logout_clears_session`: after logout, `GET /cart` sees a fresh empty anonymous cart; `should_rotate` caused a new session cookie.

**DENIAL / negative tests (required):**
10. `test_internal_user_rejected`: an internal (`share=False`) user's correct credentials → 403 `internal_login_forbidden`, and `request.session.uid` is `None` afterward (session was logged out).
11. `test_cross_cart_line_denied`: session A's `line_id` PATCH'd from session B → session B's cart unchanged, response is a warning (no cross-cart mutation), and session A's line is untouched. Assert at ORM level that line A's qty did not change.
12. `test_csrf_forged_origin_denied`: `POST /cart/lines` with a valid session cookie but `Origin: https://evil.example` (not in allowlist) → 403 forbidden, **no line created** (assert `order.order_line` count unchanged). Also a missing/`mismatched X-CSRF-Token` variant.
13. `test_login_throttle`: N failed logins for one account/IP trip the cooldown; the (N+1)th correct-password attempt is still refused during the window (`_on_login_cooldown`), returning generic `login_throttled`.
14. `test_no_order_id_surface`: confirm there is no route accepting an order id (contract test over the URL map) — guards against a future IDOR regression.

**Next.js e2e (Playwright):**
15. Add-to-cart from PDP island → mini-cart count updates from `cart_quantity`; totals shown equal `GET /quote` values (scrape and compare — must be byte-equal, proving no TS math).
16. Optimistic-then-reconcile: force a stock-capped add (mock Odoo warning) and assert the UI corrects the optimistic qty to Odoo's returned qty and shows the warning.
17. Cache assertion: `GET /api/v1/cart` response has `Cache-Control: private, no-store`; a second identical request with a *different* session cookie never returns the first user's lines (proves Nginx doesn't share-cache cookie responses).
18. Login → MFA → cart-visible happy path; and a forged-Origin fetch from the browser console is rejected (403).

## 9. Definition of done
- `GET /api/v1/cart`, `POST/PATCH/DELETE /api/v1/cart/lines/<id>`, `GET /api/v1/quote` implemented as `type='http'` controllers wrapped by Slice 0's envelope/exception/CSRF, each round-tripping `_cart_add`/`_cart_update_line_quantity` and returning Odoo-computed line and order money. No price arithmetic exists anywhere in the TS/Next.js codebase (grep-clean).
- `utils/context.py` extended to set `request.website`, `request.pricelist`, `request.fiscal_position`, `request.cart` lazies on `/api/v1/*` routes; `_create_cart` succeeds from an API route.
- `POST /api/v1/auth/login` + `/auth/mfa` + `/auth/logout` implemented; internal users rejected; TOTP honored via partial-session protocol; per-account + per-IP throttling in place and fronted by an Nginx `limit_req` zone for `/api/v1/auth/*`.
- Guest→user cart merge (§4.4) implemented with line dedup + qty-sum + pricelist re-eval; guest cart cancelled not deleted.
- CSRF guard exercised on all mutations; forged-Origin and cross-cart denial tests green.
- All §8 HttpCase + Playwright tests pass in CI; every cart/quote/auth response verified to carry `Cache-Control: private, no-store` and to be bypassed by Nginx caching.
- Docstring/decision note recorded that Odoo 19 uses `_cart_add`/`_cart_update_line_quantity` (not `_cart_update`) so future upgrades re-verify the signatures.

## 10. Risks carried forward
- **Odoo cart-API churn.** `_cart_add`/`_cart_update_line_quantity` replaced `_cart_update` in 19; signatures may shift again. Mitigation: thin adapter around exactly these two methods + `_get_and_cache_current_cart`/`_create_cart`, plus test #1's ORM-equality assertions as an early-warning tripwire on upgrade.
- **Context-seam fragility.** Because `/api/v1/*` is not `website=True`, we manually replicate `_frontend_pre_dispatch`'s lazies (`ir_http.py:32-34`). If Odoo adds new request lazies the cart methods start depending on, `_create_cart` could break subtly. Mitigation: pin the seam in one place (`utils/context.py`) and add a smoke test that `_create_cart` from an API route succeeds.
- **Throttle correctness under multiple workers.** Odoo's `_login_failures` map and any registry-local per-account counter are **per-process, not shared** (documented at `res_users.py:1224-1228`). Real lockout depends on the Nginx `limit_req` front line until Slice 5 moves counters to Redis. Mitigation: Nginx zone is mandatory now; the app counter is best-effort defense-in-depth; Slice 5 owns the durable/shared implementation.
- **Merge race / double-tab login.** Two concurrent logins could both try to merge the same guest cart. Mitigation: merge runs in a single non-readonly transaction and cancels the guest cart, so the second run finds a cancelled guest cart and no-ops; add a select-for-update or state re-check before reparenting in implementation.
- **2FA UX without trusted-device cookie.** Every login demands a code; power users may find it heavy. Deferred trusted-device support noted for Slice 5. No security risk, only friction.
- **Pricelist re-eval on merge changing prices under the user.** After merge, a line's `price_unit` may differ from what the guest saw (different pricelist). This is correct (oracle discipline) but must be surfaced in the UI as "prices updated for your account," not silently. Flagged for Slice 3 checkout copy.


---

## Reconciliation resolutions (2026-07-31, applied post cross-slice review)

These decisions are **authoritative** and override any contradictory statement earlier in this document.

1. **Do not redefine the context seam:** the `request.website`/`pricelist`/`fiscal_position`/`cart` lazy extension of `utils/context.py` is owned by **Slice 1**. This slice only *reuses* it; keep just a smoke test asserting `_create_cart`/`_cart_update` succeed from an `/api/v1` route.
2. **CSRF token origin:** the double-submit `csrf_token` cookie is seeded by the Slice 0 guard on a safe `GET` (e.g. `/api/v1/me`). This slice is the first to *exercise* CSRF; reference that seeding rather than minting a new cookie, and include a forged-`Origin` denial test.
3. **Single cart-serialization helper name:** the addon's own read-back helper must have one consistent name across the spec (the draft used two: `_verify_cart_after_update()` and `_verify_cart()`). Standardize on **`_serialize_cart()`** (reads the Odoo `sale.order` and returns Odoo-computed lines + totals) and use it everywhere.
4. **Login hardening (restated as hard requirements):** authenticate via Odoo's own `res.users`/`session.authenticate` so hashing + `auth_totp` are honored; **reject internal (`share=False`) users**; add per-account + per-IP throttling. Document the 2FA decision explicitly.
5. **Partner-binding boundary with Slice 3:** a logged-in checkout uses *this slice's* guest→user cart-merge outcome; Slice 3's guest-at-checkout partner binding must **not** re-run for an already-authenticated user (prevents a double `partner_id` rewrite + pricelist re-eval).

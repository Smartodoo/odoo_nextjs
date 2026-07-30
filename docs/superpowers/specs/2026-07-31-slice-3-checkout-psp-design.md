# Slice 3 — Checkout + Custom PSP

**Date:** 2026-07-31
**Status:** Draft for review
**Depends on:** Slice 0 (foundation: envelope, exception-mapping, `auth_guard`, `context`, session-auth, Nginx skeleton, ISR/revalidation), Slice 1 (catalog read / PDP), Slice 2 (cart = Odoo draft `sale.order`, authoritative totals, anonymous cart + login + guest→user merge, per-customer pricelist)
**Blocks:** Slice 5 (Portal READ reuses confirmed-order/invoice records; productionization hardens the `/payment/*` + webhook Nginx carve-outs and adds the durable revalidation outbox this slice's post-commit hooks feed)

## 1. Purpose

When this slice is done a customer can take a Slice 2 cart through a fully custom Next.js checkout — contact/address, delivery method, payment — and receive a confirmed Odoo `sale.order` with a recorded `account.payment`. Every number on the checkout (line totals, taxes, shipping, grand total) is Odoo's, obtained by round-tripping a real `sale.order`; the delivery price is computed by a rule-based `delivery.carrier` and pushed onto the order so `amount_total` already includes shipping. Payment runs through a custom Stripe integration owned by Next.js, but the **signature-verified, idempotent webhook is the sole source of truth** that confirms the order and registers the payment server-to-server in Odoo. The confirmation page reflects Odoo order state, never the browser redirect.

## 2. Scope

### In scope
- Custom TS checkout UX: **contact → address → delivery → payment → confirmation**, driven by an authoritative `GET /api/v1/checkout/summary`.
- **Single shipping+billing address** (v1). Guest checkout with email and a strict partner-binding rule (below).
- **Rule-based delivery** only: `delivery.carrier` of `delivery_type` `fixed` and `base_on_rule` (flat / weight-tiered). The selected carrier's Odoo-computed price is written to the order via `set_delivery_line`.
- **Custom Stripe PSP in Next.js**, encoding all five non-negotiables (amount-from-Odoo, hosted fields / SAQ-A, webhook-as-truth, Odoo records the payment idempotently, order-state-from-Odoo).
- Odoo internal, shared-secret settle endpoint that reuses `payment.transaction` state machine + `sale.order.action_confirm` + `account_payment._create_payment`.
- Nginx carve-outs so the Stripe webhook and create-intent routes reach Next.js and are never cookie-cached, ordered before the `/api/*`→Odoo split.
- Idempotency + the three failure races (redirect-vs-webhook, order-without-payment, payment-without-order) with defined resolutions.

### Out of scope (deferred)
- **Multi-address book / separate billing address** → Slice 3.x follow-up (address is single for v1).
- **Live carrier-rate APIs** (FedEx/UPS/Easypost/Sendcloud) → not in v1; only `fixed` + `base_on_rule`.
- **Refunds, cancellations, partial captures, tokenized/saved cards, subscriptions** → **v1.1** (noted in §10). No `payment.token` reuse in v1.
- **Pickup-point / click-and-collect** (`_get_pickup_locations`, delivery/models/sale_order.py:92) → deferred.
- **Durable revalidation outbox + `ir.cron`, workers/proxy_mode hardening** → Slice 5. This slice fires post-commit revalidation directly (best-effort) and relies on TTL fallback.
- **Portal order/invoice history UI** → Slice 5.

### Open decisions resolved here
1. **Stripe SDK + secret key live in the Next.js server tier, not Odoo.** Odoo holds no PSP credentials; it holds the `payment.provider`/`payment.transaction`/`account.payment` ledger only. "Server-side amount" (non-negotiable #1) is satisfied by the Next.js Route Handler reading `amount_total` from Odoo, not from the browser.
2. **Webhook lands on Next.js, then calls Odoo server-to-server.** Stripe signature verification happens in Next.js (it owns the signing secret); Odoo's settle endpoint is authenticated by a separate shared-secret HMAC. Two independent secrets, two independent verifications.
3. **Nginx namespace for Next-owned PSP routes = `^~ /api/psp/`**, carved out *before* the generic `/api/`→Odoo location. Webhook = `POST /api/psp/webhook`; create-intent = `POST /api/psp/create-intent`. (This is the concrete form of the brief's "`/api/webhooks/psp`".)
4. **Odoo is the confirm authority.** No browser-reachable endpoint transitions the order to `sale`. Only the settle path (webhook-driven) confirms.
5. **Guest partner binding rule** (anti-takeover): never silently attach a guest cart to a partner that owns a login user.

## 3. Architecture

Everything reuses Slice 0/2 primitives: `@api_endpoint(auth='public')` + exception-mapping decorator + envelope (`{data,meta:{request_id}}` / `{error:{code,message,details},meta}`), `utils/context.py` (website/company/pricelist resolution) run before every query, CSRF double-submit on mutations, and the session-cookie-forwarding scheme. The cart is the Slice 2 draft `sale.order` bound to the session; checkout mutates *that same order*.

Three trust tiers:

```
 Browser (untrusted)                Next.js server (trusted tier)              Odoo (ERP-of-record, oracle)
 ─────────────────────              ─────────────────────────────             ─────────────────────────────
 checkout islands  ──cookie──▶  (proxied by Nginx /api/* ─────────────────▶  /api/v1/checkout/*  auth=public
  summary/address/                                                            operate on session cart SO
  delivery (client                                                            totals/taxes/shipping = Odoo
  islands, no-store)                                                          set_delivery_line(carrier,amt)
        │
        │ "pay"
        ▼
 create-intent  ─────────────▶  POST /api/psp/create-intent (Next route)
                                  1. GET /api/v1/checkout/summary (fwd cookie)
                                     └─ amount_total, currency  ◀────────────  re-read sale.order.amount_total
                                  2. stripe.paymentIntents.create(amount)      (NEVER client amount)
                                  3. POST /api/v1/checkout/transaction ───────▶ create payment.transaction
                                     {intent_id, ...}                           provider_reference=intent_id
                                  4. return client_secret                       amount=order.amount_total
        │                                                                       (idempotent on intent_id)
        ▼ Stripe.js Payment Element (hosted fields, PAN never touches us)
   Stripe ──confirmCardPayment──▶ Stripe
        │                                    Stripe ──event──▶ POST /api/psp/webhook (Next route, NO cookie/CSRF)
        │ redirect (UX hint only)                              verify Stripe signature + idempotency(event.id)
        ▼                                                      on payment_intent.succeeded:
 /checkout/confirmation ─poll─▶ GET /api/v1/checkout/order/<ref>   │ HMAC(shared secret)
   render Odoo order.state       ◀── state=sale / draft ──────────┤
                                                                   ▼
                                          POST /api/v1/internal/psp/settle (Odoo, HMAC, no cookie/CSRF)
                                            re-read amount_total; verify == captured
                                            tx._set_done(); tx._post_process()
                                              └─ sale override → action_confirm()  (order → 'sale')
                                              └─ account_payment override → _create_payment() (account.payment)
                                            post-commit → revalidateTag('order:<ref>')
```

Data-flow invariants (hard requirements):
- **Money only flows Odoo → out.** Every amount shown or charged originates from a `sale.order` read. Next.js/TS never computes a price, tax, discount, or total. The Stripe intent amount is set by the Next.js server from `GET /api/v1/checkout/summary`, and Odoo re-reads `amount_total` at tx-creation *and* at settle.
- **No N+1 in summary/delivery.** `GET /api/v1/checkout/summary` reads the order + lines in one `read`/`read_group` with an explicit field whitelist (reuse Slice 1's whitelisting); delivery-method rating iterates carriers already prefetched (`self.env['delivery.carrier'].search(...)` then `.rate_shipment(order)` per carrier — carriers are few, and `_get_price_available` sudo-reads lines once per carrier; acceptable, but batch the carrier search + prefetch `price_rule_ids`).
- **Confirmation is derived from Odoo**, fetched as a client island / SSR read of order state — never baked into ISR, never inferred from Stripe's browser redirect.

## 4. Data model

Manifest note: `__manifest__.py` currently declares `depends: ['website','sale','event','blog']`. This slice **adds** `'delivery'`, `'payment'`, and `'account_payment'` (the last brings `_create_payment`/journal wiring). No new `website_api.*` persistent model is strictly required; the ledger is Odoo-native. We add thin `_inherit` extensions (the addon already has empty stub files at `models/payment_transaction.py`, `models/payment_provider.py`, `models/sale_order.py`, `models/delivery_carrier.py` to fill in).

### Odoo models read/written (native, reused — do not re-implement)

- **`sale.order`** (the cart, Slice 2). Read: `amount_untaxed`, `amount_tax`, `amount_total`, `currency_id`, `order_line`, `partner_id/partner_shipping_id/partner_invoice_id`, `carrier_id`, `state`, `require_payment` (sale/models/sale_order.py:115), `transaction_ids`. Written via native methods only:
  - `set_delivery_line(carrier, amount)` — delivery/models/sale_order.py:67 (calls `_remove_delivery_line` :54 then `_create_delivery_line` :232; sets `carrier_id`, appends the `is_delivery` product line so `amount_total` includes shipping).
  - `action_confirm()` — sale/models/sale_order.py:1137 → `_prepare_confirmation_values()` (:1189, writes `state:'sale'`) → `_action_confirm()` (:1202). **Called only from the settle path.**
  - `_is_confirmation_amount_reached()` — sale/models/sale_order.py:2085 (compares `amount_paid` vs `_get_prepayment_required_amount()` :2070); used indirectly by `_check_amount_and_confirm_order`.
- **`delivery.carrier`** — read only. `delivery_type` selection includes `fixed`, `base_on_rule` (delivery/models/delivery_carrier.py:42). `rate_shipment(order)` (:306) dispatches to `fixed_rate_shipment` (:396) / `base_on_rule_rate_shipment` (:413 → `_get_price_available` :451 → `_get_price_from_picking` :492) and returns `{success, price, error_message, warning_message, carrier_price}`. We store nothing on the carrier.
- **`payment.provider`** — one seed record. Model at payment/models/payment_provider.py:22; `code` selection :33, `state` :40, `journal_id` (account_payment/models/payment_provider.py:10). We register a dedicated provider (see below) with `state='enabled'` and a bank `journal_id` so `_create_payment` can resolve `inbound_payment_method_line_ids` (account_payment/models/payment_transaction.py:148).
- **`payment.transaction`** — created & transitioned. Fields: `reference` (unique constraint `_reference_uniq` — payment/models/payment_transaction.py:135), `provider_reference` (:55) = **Stripe PaymentIntent id**, `provider_id`, `provider_code`, `amount`, `currency_id`, `partner_id`, `state`, `sale_order_ids` (M2M — sale/models/payment_transaction.py:14). Transitions via native setters (`_set_pending` :897, `_set_done` :931, `_set_error` :967, `_set_canceled` :949) which route through the **idempotent** `_update_state` (:984 — skips a tx already in the target state, logs, no-ops).
- **`account.payment`** — created by `_create_payment` (account_payment/models/payment_transaction.py:133) inside `_post_process`, guarded by `not tx.payment_id` (:118) → duplicate settle cannot double-post.

### New model extensions (fill the existing stubs)

- **`payment.provider`** (`_inherit`): extend the `code` `Selection` with `('stripe_api', 'Stripe (website_api)')`. Implement the minimal feature-support so the provider is valid: return no tokenization/express support in `_compute_feature_support_fields` (payment/models/payment_provider.py:242). **ASSUMPTION (verify in implementation):** the exact minimal override set (`_get_default_payment_method_codes`, `_get_supported_currencies` :210) needed for a headless provider that renders no Odoo inline/redirect form — we render nothing server-side in Odoo; the provider exists only to anchor tx + accounting. Seed the record via `data/payment_provider.xml` with `noupdate="1"`, `state='enabled'`, journal configured per-company.
- **`payment.transaction`** (`_inherit`): add helper `_website_api_settle(self, captured_amount, captured_currency)` — asserts `self.state in ('draft','pending','authorized')`, re-reads linked `sale.order.amount_total`, verifies `captured_amount`/currency equality (minor-units, `currency.compare_amounts`), then `self._set_done()` + `self._post_process()`. Idempotent: if already `done`, returns without side effects (relies on `_update_state` skip + `not tx.payment_id`). No new field.
- **`sale.order`** (`_inherit`): `_website_api_checkout_summary()` returning the whitelisted authoritative dict (amounts, per-line breakdown, currency, selected carrier, `require_payment`, step-completeness flags). Read-only aggregation; **no price math in Python beyond reading Odoo fields.**
- **`delivery.carrier`** (`_inherit`): `_website_api_available_for(order)` → list of `{id, name, price, currency, is_free_over}` by filtering carriers by `website_id`/company/`_match_address` and calling `rate_shipment(order)`; whitelist output. No rate math of our own.

### Security ACL + `ir.rule`
- Checkout endpoints run `auth='public'`; the acting user is the session user (logged-in partner or the public user with a session-bound cart). **Record rules do the authorization** — a session may only read/write the `sale.order` it owns (Slice 2's cart-ownership rule: `partner_id = user.partner_id` for logged-in, plus the session `sale_order_id` binding for guests). No `partner_id` is ever accepted from the request body for reads.
- `payment.transaction` / `account.payment` creation happens **sudo** inside controllers (public user cannot create these). Sudo is scoped to the resolved cart order id — we `browse` the order under the session env first (record-rule check), then `sudo()` only the tx/payment writes. This prevents a public user from creating a transaction against someone else's order.
- The internal settle endpoint runs as an internal system user (sudo) but is gated by HMAC (§7), and only ever acts on the tx resolved by `provider_reference`.
- No new field is publicly readable that leaks another partner's data; `provider_reference` (the Stripe intent id) is never returned to the browser.

## 5. Endpoints

Envelope + exception mapping (Slice 0) apply to all Odoo endpoints. All mutating Odoo endpoints require the CSRF double-submit token (`X-CSRF-Token` header + cookie) and pass the Origin/Referer allowlist. Context helper runs first on every one.

### Odoo — checkout (auth='public', operate on session cart)

**`GET /api/v1/checkout/summary`** — auth public. Resolves the session cart. Returns authoritative snapshot.
- Response `data`: `{ order_ref, state, currency, amount_untaxed, amount_tax, amount_delivery, amount_total, lines:[{id,name,qty,price_unit,price_subtotal,price_total,tax_labels}], partner:{set:bool,email,shipping_summary}, carrier:{id,name,price}|null, require_payment, steps:{contact,address,delivery,ready_to_pay} }`.
- Wraps `sale.order._website_api_checkout_summary()` reading native fields (amounts computed by `sale/account`, delivery amount by the `is_delivery` line). No Odoo method mutated.
- Errors: `404 not_found` (no active cart), `422` (empty cart).

**`POST /api/v1/checkout/contact`** — auth public, CSRF. Body `{email, name?}` (guest) or empty (logged-in). Applies the **guest binding rule** (§7): logged-in → `partner_id = env.user.partner_id`; guest → find/create `res.partner` by email, refusing partners that own a login user. Sets `order.partner_id` (and shipping/invoice defaults). Wraps a `res.partner.search`/`create` + `order.write`.
- Success: updated summary. Errors: `409 conflict` (`{code:"account_exists"}` when email owns a user → client must log in), `422` (invalid email).

**`PUT /api/v1/checkout/address`** — auth public, CSRF. Body `{name,street,street2?,city,zip,country_id,state_id?,phone?}`. Single address → written to the partner (guest partner) or a child delivery contact; sets `partner_shipping_id`/`partner_invoice_id`. Triggers Odoo tax/fiscal-position recompute (address changes taxes → totals change). **Side effect:** cancels any existing pending tx for this order (§7 stale-intent guard). Wraps `order.write({partner_shipping_id,…})`.
- Success: recomputed summary. Errors: `422` (validation), `404` (no cart).

**`GET /api/v1/checkout/delivery-methods`** — auth public. Requires address set (else `422`). Returns rated carriers.
- Response `data`: `[{carrier_id,name,price,currency,free_over_applied}]`.
- Wraps `delivery.carrier._website_api_available_for(order)` → per-carrier `rate_shipment(order)` (delivery/models/delivery_carrier.py:306). Prices are Odoo's; never a client fallback.
- Errors: `422` (`no_address` / `no_carrier_available`).

**`POST /api/v1/checkout/delivery`** — auth public, CSRF. Body `{carrier_id}`. Server re-rates the chosen carrier (does **not** trust any client price), then `order.set_delivery_line(carrier, rate['price'])` (delivery/models/sale_order.py:67). **Side effect:** cancels any pending tx (total changed). Errors: `422` (`carrier_unavailable`), `409`.

**`POST /api/v1/checkout/transaction`** — auth public, CSRF. Called by the Next.js create-intent route (server-to-server, forwarding the user cookie). Body `{provider_reference (Stripe intent id), currency}`. Under record-rule-checked order browse, then sudo:
  - **Idempotency:** `payment.transaction.search([('provider_reference','=',intent_id),('provider_code','=','stripe_api')], limit=1)`; if found, return its `{reference, amount}` unchanged.
  - Else create tx: `amount = order.amount_total` (**re-read, authoritative**), `currency_id = order.currency_id`, `provider_id = stripe_api provider`, `partner_id = order.partner_id.commercial_partner_id`, `sale_order_ids = [(6,0,[order.id])]`, `reference = _compute_reference('stripe_api', sale_order_ids=order.ids)` (payment/models/payment_transaction.py:357), `state='pending'` via `_set_pending()`.
- Response `data`: `{reference, amount, currency}`. The reference is echoed into Stripe metadata by the caller. `provider_reference` is **not** returned to the browser.
- Errors: `422` (`order_not_ready` — no partner/delivery), `409` (amount race).

**`GET /api/v1/checkout/order/<ref>`** — auth public (record-rule scoped) — confirmation read. Returns `{state, is_confirmed, amount_total, currency, payment_state}` from the live `sale.order`. This is what the confirmation page polls. Never trusts client/Stripe redirect params. Cache-Control `private, no-store`.

### Odoo — internal settle (HMAC, **bypasses cookie/CSRF guard**)

**`POST /api/v1/internal/psp/settle`** — a dedicated controller route with `auth='public'` but **excluded from the CSRF/Origin guard** and instead authenticated by `X-WebsiteApi-Signature: HMAC-SHA256(shared_secret, raw_body)` + a timestamp/nonce window (replay guard). Body `{event_id, provider_reference (intent id), captured_amount, captured_currency, status}`.
- Logic (all idempotent): look up tx by `provider_reference`; if none → `404` (payment-without-order branch, §7). `tx._website_api_settle(captured_amount, captured_currency)` → verifies amount == `order.amount_total`, then `_set_done()` + `_post_process()`. `_post_process` fans out through the **sale override** (sale/models/payment_transaction.py:40 → `_check_amount_and_confirm_order` :109 → `action_confirm()`) and the **account_payment override** (account_payment/models/payment_transaction.py:98 → `_create_payment()` :133).
- **Duplicate webhook:** second call finds tx already `done`; `_update_state` skips (payment/models/payment_transaction.py:1018) and `_create_payment` is guarded by `not tx.payment_id` (:118) → no double payment.
- **Amount mismatch:** `_set_error()` (:967), do **not** confirm; return `422 {code:"amount_mismatch"}`; ops alert + manual refund (v1.1).
- Post-commit: `self.env.cr.postcommit.add(lambda: revalidate('order:<ref>'))` — never from `write()` directly (locked decision). Response `{settled:bool, order_state}`.

Native Odoo `/payment/*` (portal.py: `/payment/transaction`, `/payment/confirmation`) is **not used** by our flow but the path stays proxied to Odoo (Nginx) so any residual native asset/redirect keeps working; we never route users into it.

### Next.js server routes (carved to Next in Nginx, secrets live here)

**`POST /api/psp/create-intent`** — Next Route Handler. Forwards the user's session cookie to `GET /api/v1/checkout/summary` to obtain `amount_total`+`currency` (**amount authority**), creates a Stripe PaymentIntent server-side with that amount + `metadata:{order_ref, tx_reference}`, then `POST /api/v1/checkout/transaction` with `provider_reference=intent.id`. Returns `{client_secret}` only. `Cache-Control: private, no-store`. Rejects if the client tries to send an amount.

**`POST /api/psp/webhook`** — Next Route Handler, **no cookie, no CSRF, no auth guard**; authenticated solely by Stripe signature (`stripe.webhooks.constructEvent(rawBody, sig, endpointSecret)`). Idempotent on `event.id` (persisted seen-set / DB unique). On `payment_intent.succeeded`: call `POST /api/v1/internal/psp/settle` with HMAC. On `payment_intent.payment_failed`/`canceled`: call settle with a cancel/fail status → `tx._set_canceled/_set_error`. Returns `200` fast; retries are safe (idempotent both hops). Must read the **raw** request body (no framework body-parsing) for signature verification.

## 6. Frontend / rendering

- **Checkout shell** (`/checkout`): **SSR / client, never ISR.** It is entirely personalized (cart contents, per-customer pricelist prices, taxes by address) and gated by the session cookie. All data comes from `GET /api/v1/checkout/summary` as a **client island** with `Cache-Control: private, no-store`; Nginx must never cache any response carrying the session cookie (locked decision). No summary number is ever computed in TS.
- **Contact/address/delivery steps:** client islands issuing the mutating endpoints; after each mutation they re-fetch `summary` (authoritative totals reflect the new address taxes / shipping line). Optimistic UI is allowed for field entry but **totals only ever render Odoo's returned values**.
- **Payment step:** Stripe Payment Element (provider-hosted fields → PCI **SAQ-A**; raw PAN never reaches our origin or `/api`). `client_secret` obtained from `/api/psp/create-intent`. `stripe.confirmPayment` handles the redirect; the `return_url` points at `/checkout/confirmation?ref=<order_ref>` — treated as a **UX hint only**.
- **Confirmation page** (`/checkout/confirmation`): reads order truth from `GET /api/v1/checkout/order/<ref>` (SSR read + short client poll). States: `pending` (webhook not yet landed → "Payment processing…", poll/backoff up to ~60s), `sale` (confirmed → success + order summary), `draft` after failure (→ retry). **Never** renders success from Stripe's redirect status. `Cache-Control: private, no-store`.
- **Revalidation tags:** on settle-driven confirm, the post-commit hook fires `revalidateTag('order:<ref>')`; if the order transition also changes a publicly cacheable surface (e.g. product availability affected by stock reservation on confirm), the same post-commit dedup batch fires the relevant Slice 1 tags. TTL fallback covers a dropped revalidation (Slice 5 makes it durable).
- **Nothing in this slice is ISR.** Checkout and confirmation are inherently per-customer and are excluded from ISR by construction.

## 7. Security

- **Authorization is Odoo's, not Next.js's.** Every checkout read/write resolves the order under the session env so the Slice 2 cart-ownership `ir.rule` runs; a caller can only touch its own cart. `partner_id`/`order_id` are never taken from the request for authorization. Cross-partner access is impossible even with a forged body because the browse happens before any sudo.
- **CSRF:** all mutating checkout endpoints use the Slice 0 double-submit token + Origin/Referer allowlist. The **two exceptions are signature-authenticated**: the Stripe webhook (`/api/psp/webhook`, verified by Stripe signature in Next) and the Odoo settle endpoint (`/api/v1/internal/psp/settle`, verified by shared-secret HMAC + timestamp/nonce replay window). These are the only routes exempt from the cookie/CSRF guard, matching non-negotiable #3/#5.
- **PCI:** Stripe Payment Element hosted fields → **SAQ-A**. No raw card data ever transits `/api/*` or our servers. The webhook and create-intent handle tokens/secrets only.
- **Amount integrity (non-negotiable #1):** the charge amount is set server-side from `sale.order.amount_total`, re-read at (a) create-intent (Next reads summary), (b) tx creation (Odoo re-reads), (c) settle (Odoo re-reads and compares to Stripe's captured amount via `currency.compare_amounts`). A client-supplied amount is rejected; a mismatch aborts confirm.
- **Idempotency (non-negotiable #4):** three independent guards — Stripe `event.id` de-dup in the webhook, `provider_reference` uniqueness at tx creation, and Odoo's native idempotent `_update_state` (payment/models/payment_transaction.py:984/1018) + `not tx.payment_id` guard in `_create_payment` (account_payment/…:118). Replayed webhooks and Stripe's at-least-once delivery are safe.
- **Guest-partner anti-takeover rule:** on guest contact, `res.partner.search([('email','=ilike',email)])` scoped to the current website's company. If a match **owns a login user** (`partner.user_ids` present) → refuse binding, return `409 account_exists` and force login (prevents attaching an anonymous cart/order to a real account and prevents order-history leakage). If a match exists with **no** user → reuse (prior guest). If no match → create a fresh contact. The guest partner never gains portal access. **ASSUMPTION (verify in implementation):** `res.partner.user_ids` is the correct inverse to test (standard base field) and there is no active portal-invite edge case to also exclude.
- **Draft/preview & data leakage:** confirmation and summary are `no-store`, session-scoped, and Nginx never caches cookie-bearing responses; the Stripe intent id (`provider_reference`) is never returned to the browser. Settle is server-to-server only.
- **Confirm authority:** no browser-reachable endpoint calls `action_confirm`. Only the HMAC settle path (driven by the verified webhook) can move the order to `sale`, so a spoofed browser redirect cannot confirm an unpaid order.

## 8. Testing

**Odoo `HttpCase` / TransactionCase**
1. **Summary is authoritative:** totals from `/checkout/summary` equal `sale.order.amount_total`; no TS math path exists (assert endpoint reflects a pricelist/tax change after address set).
2. **Delivery flow:** `set_delivery_line` adds an `is_delivery` line; `amount_total` increases by the rated price; `base_on_rule` weight tier and `fixed` both covered; `free_over` yields price 0 but keeps the line.
3. **Delivery denial:** carrier not matching the address (`_match_address` fail) → `rate_shipment.success=False` → endpoint `422 carrier_unavailable`; server ignores any client-sent price.
4. **Transaction idempotency:** two `POST /checkout/transaction` with the same `provider_reference` create exactly one `payment.transaction`.
5. **Settle happy path:** settle with matching amount → tx `done`, order `state='sale'`, exactly one `account.payment` posted, `revalidateTag('order:<ref>')` queued in post-commit.
6. **Settle duplicate (webhook replay):** call settle twice → still one payment, tx stays `done`, no exception (verifies `_update_state` skip + `_create_payment` guard).
7. **Amount mismatch (DENIAL):** settle with `captured_amount != amount_total` → tx `error`, order stays `draft`, `422 amount_mismatch`, no payment created.
8. **Cross-partner access (DENIAL):** user B calls `/checkout/summary` / `/checkout/order/<ref>` for user A's order → `404 not_found` (record rule), not another partner's totals.
9. **Guest takeover (DENIAL):** guest contact with an email that owns a portal user → `409 account_exists`, no order bound, no partner mutated.
10. **CSRF (DENIAL):** mutating checkout call without the token → rejected; settle **without** valid HMAC → rejected; settle with stale timestamp/replayed nonce → rejected.
11. **Confirm authority (DENIAL):** assert no public route transitions the order to `sale`; only settle does.
12. **Stale intent guard:** create tx, then change address/delivery → prior tx `canceled`; a settle for the canceled intent does not confirm.

**Next.js e2e (Playwright + Stripe test mode / mocked webhook)**
13. Full path: cart → contact → address → delivery → Payment Element (test card) → confirmation flips to success **only after** the (test) webhook → settle round-trip; before that it shows "processing".
14. **Redirect-vs-webhook race:** land on confirmation before webhook; page shows pending, then success on poll — never success from redirect params alone.
15. **Webhook signature (DENIAL):** POST `/api/psp/webhook` with a bad signature → `400`, no settle call, order stays `draft`.
16. **Amount tamper (DENIAL):** client attempts to pass an amount to `/api/psp/create-intent` → ignored; intent amount equals Odoo `amount_total`.
17. **No PAN through `/api`:** assert (network capture) card data goes only to Stripe, never to our origin.
18. **Nginx routing:** `/api/psp/webhook` reaches Next (not an Odoo 404), `/api/v1/checkout/*` reaches Odoo, cookie-bearing responses are `no-store` and uncached.

## 9. Definition of done

- A logged-in customer and a guest can complete checkout end-to-end and see an Odoo-confirmed order with a posted `account.payment`.
- Delivery price (`fixed` + `base_on_rule`) is computed by Odoo via `rate_shipment` and included in `amount_total` through `set_delivery_line`.
- All five payment non-negotiables demonstrably hold: amount from Odoo (triple re-read), SAQ-A hosted fields, webhook-as-truth on a cookie/CSRF-exempt signature-authenticated route, Odoo records the payment idempotently on the intent id, order state derived from Odoo.
- Every state transition (contact/address/delivery/tx/settle) is idempotent; replayed webhooks and Stripe at-least-once delivery cause no double confirm or double payment.
- The three failure races have defined, tested resolutions (below). No browser path can confirm an order.
- Nginx carve-outs verified: `^~ /api/psp/`→Next ordered before `/api/`→Odoo; `/web/image/*` and `/payment/*`→Odoo; no cookie-bearing response is cached.
- Manifest depends updated (`delivery`, `payment`, `account_payment`); seed `payment.provider` (`stripe_api`, enabled, journal set) loads with `noupdate`.
- HttpCase + Playwright suites (incl. all DENIAL cases) green in CI.

## 10. Risks carried forward

- **Payment-without-order / order-without-payment:** resolved by construction (only settle confirms, guarded by amount + tx idempotency), but a settle that succeeds at Stripe yet fails in Odoo (amount mismatch, deleted cart, DB error) leaves captured money with no confirmed order. v1: tx set to `error`, ops alerted, manual refund; **needs the durable reconciliation outbox + retry cron in Slice 5** so settle failures are retried rather than lost. The Next webhook must return non-200 on settle failure so Stripe retries.
- **Stale-intent amount drift:** address/delivery changes after intent creation are handled by canceling the pending tx; the residual race (user pays on an intent for an order that changed in a concurrent tab) is caught by settle's amount check → `error`, refund. Acceptable for v1; tighten with an optimistic order-version token in v1.1.
- **Provider-record correctness:** the headless `stripe_api` `payment.provider` reuses Odoo accounting machinery without Odoo rendering any payment form; the minimal feature-support/currency override set is an ASSUMPTION to confirm during implementation, and the journal/inbound-payment-method-line config is a deployment prerequisite for `_create_payment`.
- **Refunds, cancellations, partial captures, saved cards** are **v1.1** — no `payment.token`, no `account.payment` reversal path yet; a cancellation after confirm is manual in Odoo.
- **Revalidation durability:** post-commit `revalidateTag('order:<ref>')` is best-effort in this slice; a dropped fire is masked by TTL until Slice 5 lands the durable outbox.
- **Multi-address, live carrier rates, pickup points** deferred; re-rating logic will need revisiting when real carrier APIs arrive (their `rate_shipment` may be slow/failing, requiring async + fallback, unlike the synchronous rule-based carriers here).


---

## Reconciliation resolutions (2026-07-31, applied post cross-slice review)

These decisions are **authoritative** and override any contradictory statement earlier in this document.

1. **No `revalidateTag('order:<ref>')`:** the order-confirmation surface (`GET /api/v1/checkout/order/<ref>`) is `Cache-Control: private, no-store` and client-polled — there is no ISR entry tagged `order:<ref>` to invalidate. Remove that fire from the settle post-commit hook. Only fire genuinely-public tags (e.g. a Slice 1 stock/availability tag) if order confirmation reserves stock and changes a cached PLP badge.
2. **Server-to-server CSRF is satisfied, not exempted:** the Next BFF create-intent route calls Odoo `POST /api/v1/checkout/transaction` by **forwarding the incoming browser request's `session_id` cookie and `X-CSRF-Token` header**, from the allowlisted Next origin. The Slice 0 double-submit + `Origin`/`Referer` checks therefore pass normally.
3. **Invoice producer is explicit:** the headless checkout does **not** create `account.move`. It confirms the order (`action_confirm`) and records the payment (`payment.transaction` / `account.payment`), idempotent on the PSP intent id. Customer invoices are generated by standard Odoo back-office invoicing (or a later slice) — this is the documented producer for Slice 5's `/portal/invoices`.
4. **Replay/nonce store is shared:** the settle HMAC timestamp/nonce replay window must live in a shared store (DB/Redis), not per-process memory, because Slice 5 sets `workers ≥ 2`. Intent-id idempotency alone does not cover replay of a distinct event within the window.
5. **Manifest (this slice owns it):** add `delivery`, `payment` (and `account_payment` if used) to `__manifest__.py` `depends`.
6. **Nginx:** `/api/webhooks/psp` and `/api/psp/*` are Next.js routes covered by the project rule "`/api/v1/*` → Odoo, other `/api/*` → Next". As defense-in-depth, Slice 5 may additionally block `/api/v1/internal/*` from external origins (HMAC remains the primary control).

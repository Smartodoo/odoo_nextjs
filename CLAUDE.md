# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Replace Odoo 19's `website` module with a standalone **Next.js** app, keeping Odoo as the ERP-of-record. The custom addon `website_api` exposes a versioned REST API; Next.js owns all rendering.

Deployment: same server behind Nginx. **Routing standard — `/api/v1/*` → Odoo (`:8069`); ALL other `/api/*` → Next.js (`:3100`); everything else → Next.js.** Keeping Next-owned API routes outside `/api/v1/` avoids per-route carve-outs.

## Current state

**Slices 0–3 are COMPLETE and verified.** Slice 3 shipped the checkout API (contact/address/delivery/transaction/order-read), the HMAC settle endpoint, the PSP driver seam, and the Next.js checkout flow.

**Slice 4 (content + composer) — Odoo side COMPLETE: 277 unit tests, 0 failures.** Shipped: the `block_page` `draft_json`/`published_json` split with `action_publish` and migration `19.0.2.0.0`; the 13-block typed validator; composer endpoints (draft read/write, publish, expiring HMAC preview tokens); the `ir.attachment` media library; blog and event read APIs; free-ticket registration; newsletter subscribe; a sitemap covering pages/blog/events; and a **seeded odoo.com-style homepage** (slug `home`). The Next.js side shipped with it.

**Slices 5a (portal read) and 5b (productionize) are COMPLETE, and every carried-forward gap is closed: 345 unit tests, 49 e2e, 0 failures.** 5b's Phase A/B (outbox + cron drain, shared login throttle, request-id logging, health endpoints, Redis ISR cache, multi-worker audit) is verified by test; its Phase C deploy artifacts (`deploy/` Nginx/systemd/CI/OpenAPI/RUNBOOK) are **reviewed but unexecuted** — no nginx, systemd or CI runner exists on this machine. `deploy/RUNBOOK.md` §6 is the authoritative list of what has never run.

**This project now targets Odoo 19 COMMUNITY.** The server lives at `/Users/hacenemeziani/Documents/github/odoo19` and the config to use is **`odoo-ce.conf`** (not `odoo.conf`, which still points at an Enterprise addons overlay). The database `odoo_nextjs` is loaded **with demo data** — 7 published blog posts, 7 published events (5 free / 5 paid tickets), 27 published products, **two websites**, and a "Benelux" pricelist carrying a global 10% rule that reprices delivery products. Logins: backoffice `admin`/`admin`, demo portal user `portal`/`portal`.

**Deployment prerequisites:** a chart of accounts must be loaded or no payment can post — run `odoo-addon/website_api/tools/load_chart_of_accounts.py` once per database (idempotent). Slice 4 adds a second: `website_api.preview_secret` (Odoo `ir.config_parameter`) must match `PREVIEW_SECRET` (Next.js env) or draft previews fail closed with 503. Slice 5b adds two more: `website_api.revalidate_url`/`revalidate_secret` must be set or the outbox fills without draining (it waits, by design — no attempts are burned), and `REDIS_URL` must be set for both `next build` and every `next start` when running more than one Next instance. The full list lives in `deploy/RUNBOOK.md`.

Work is organised as slices. Read [`docs/superpowers/specs/2026-07-31-roadmap.md`](docs/superpowers/specs/2026-07-31-roadmap.md) first — it holds the decision log and links every slice spec. Each spec ends with an authoritative **Reconciliation resolutions** section that overrides contradictory body text.

**Per-slice exit gate (do not skip):** Playwright e2e + the Odoo unit suite must pass, and bugs found must be fixed, *before* starting the next slice.

## Locked architectural decisions

- **Auth = Odoo's native session cookie.** No JWT (an earlier JWT design was deleted). With `auth='public'`, a valid session means `request.env.user` is already the real user and record rules apply — no manual env rebinding.
- **Authorization is enforced by Odoo record rules, never re-derived in Next.js.** Never blanket-`sudo()` to fetch business records; that is an IDOR waiting to happen. `sudo()` is acceptable only for infrastructure reads like `ir.config_parameter`.
- **Odoo is the pricing oracle.** Never compute money (tax, pricelists, promotions) in TypeScript; round-trip a real `sale.order`.
- **REST, `type='http'` only.** Never `type='json'` — it re-imposes a JSON-RPC envelope and breaks the custom one.
- **ISR revalidation fires post-commit**, never from inside `write()`.
- **Payment (Slice 3), five non-negotiables.** The charge amount comes from `sale.order.amount_total`, re-read at summary, at tx creation and at settle — never from the client. Card fields are provider-hosted (PCI SAQ-A). **The signature-verified webhook is the sole source of truth**: no browser-reachable route calls `action_confirm`. Odoo records the payment idempotently on the PSP intent id. Order state on the confirmation page is polled from Odoo, never inferred from the PSP redirect. **PSP credentials live in Next.js only**; Odoo holds the `payment.transaction` / `account.payment` ledger and no secrets.

## Repository layout

```
odoo-addon/website_api/
  utils/response.py     envelope {data,meta} / {error,meta} + exception→HTTP mapping
  utils/auth_guard.py   @api_endpoint (context + CSRF + error enveloping), @require_user
  utils/context.py      binds current website + safe company set into request env
  utils/revalidate.py   _register_revalidate() — the ONLY way to trigger ISR revalidation
                        (writes website_api.revalidation_outbox rows; ir.cron drains)
  utils/body.py         json_body() + require_int/require_id_list for type='http' routes
  utils/merge.py        merge_guest_cart() — the guest→user cart reconciliation
  utils/throttle.py     per-account login throttle on website_api.login_attempt —
                        OWN cursor per op (see Productionize gotchas); Nginx zone is the front line
  utils/checkout.py     checkout summary projection (zero money arithmetic)
  utils/partner.py      guest binding anti-takeover rule + address writes
  utils/hmac_guard.py   settle signature + replay window; FAILS CLOSED on an unset secret
  utils/blocks.py       the 13 typed blocks — strict validate_content() on write,
                        lenient sanitize_published() on read; twin of lib/blocks.ts
  controllers/          pages.py, me.py, catalog.py, seo.py, cart.py, auth.py,
                        checkout.py, psp_internal.py (the sole confirm authority),
                        composer.py (draft/publish/preview-token), media.py,
                        blog.py, events.py, newsletter.py
  models/website_block.py   website_api.block_page (model name differs from file name);
                            draft/published split + action_publish + _seed_default_pages
  models/psp_event.py       website_api.psp_event — shared webhook dedup + HMAC nonce store
  models/revalidation_outbox.py  the durable purge queue: enqueue/drain/vacuum + partial unique index
  models/login_attempt.py   website_api.login_attempt — the shared throttle counter table
  utils/logging.py          RequestIdFilter — total; twin of nextjs-app/lib/log.ts
  data/ir_cron.xml          the outbox drain (1 min) and vacuum (1 day) crons
  models/redirect.py        website_api.redirect + slug_redirect.mixin (product/blog/event/page)
  models/blog_post.py, models/event_event.py   slug redirects + revalidation hooks
  migrations/19.0.2.0.0/post-migrate.py  content_json → draft_json/published_json
  data/pages.xml        <function> seeding the composed homepage (idempotent, runs on -u)
  tools/load_chart_of_accounts.py   deploy prerequisite; no CoA ⇒ no payment can post
nextjs-app/             App Router; lib/odoo.ts, lib/cart.ts, lib/checkout.ts, lib/odooSettle.ts,
                        lib/psp/ (driver seam: stripe | fake, sharing one signature verifier),
                        components/blocks/, components/checkout/, components/*Island.tsx,
                        app/[[...slug]], app/shop, app/cart, app/login, app/checkout,
                        app/api/revalidate, app/api/psp/{create-intent,webhook,fake-confirm}
nextjs-app/cache-handler.js    Redis ISR cache (cacheHandler SINGULAR; see 5b gotchas)
deploy/                   nginx.conf.example, odoo.prod.conf.example, systemd/, openapi.yaml,
                          RUNBOOK.md (deploy order, rotation, multi-worker sign-off, the
                          not-verified list), scripts/throttle-probe.sh
docs/architecture.md      the one-page system diagram + the four load-bearing flows
docs/superpowers/{specs,plans}/
```

## Odoo environment

Server lives **outside this repo** at `/Users/hacenemeziani/Documents/github/odoo19`. Its `odoo.conf` already includes this workspace's `odoo-addon/` on the addons path and targets DB `odoo_nextjs`. `python3 server/odoo-bin` works with the system Python (deps are installed globally).

Run all commands from `/Users/hacenemeziani/Documents/github/odoo19`:

```bash
python3 server/odoo-bin -c odoo.conf -u website_api --stop-after-init
```
```bash
python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
Single test — `--test-tags /website_api:TestClass.test_method`. Start the dev server with `python3 server/odoo-bin -c odoo.conf` (auto-reloads via `dev_mode`).

**The unit suite needs the server stopped** (it contends for the DB): `lsof -ti :8069 | xargs kill`.

Frontend + e2e (Playwright manages its own Next server; Odoo must already be running):
```bash
cd nextjs-app && npm run test:e2e
```

## Odoo 19 API gotchas (verified — do not "fix" these back)

- **`_sql_constraints` is gone.** Use `_name = models.Constraint('unique(...)', 'message')`.
- **`res.groups.category_id` is gone.** Use `privilege_id` → `res.groups.privilege` (e.g. `website.res_groups_privilege_website`).
- **`AccessError`, `MissingError`, `ValidationError` all subclass `UserError`**, and `AccessDenied` is a *sibling* of `AccessError`. Exception-map ordering is load-bearing.
- `fields.Json` stores falsy values as SQL NULL and reads them back as **`False`**, not `[]` — consumers must use `value or []`.
- `env.cr.postcommit` is a `Callbacks` with `.add()` and a `.data` dict; `.data` is the per-transaction dedup mechanism.
- Guard bodies call `request.env.cr.flush()` (not `flush_all()`) so precommit-callback failures are also enveloped.
- **`@api_endpoint` must NOT envelope `SerializationFailure` / `DeadlockDetected` / `LockNotAvailable`.** Odoo retries exactly those three, up to 5 times (`odoo/service/model.py:29-30`), and `retrying()` sits one frame ABOVE the decorator — so it only ever sees what escapes. Returning an envelope consumes the exception and turns a conflict that would have succeeded on retry into a hard 500. It cost a failed payment settle before it was found; `PG_RETRY_EXCEPTIONS` in `utils/auth_guard.py` re-raises them now. Symptom to recognise: the e2e suite failing **a different test on every run**, with `could not serialize access due to concurrent update` in the Odoo log.
- Concurrency here is real even with one Playwright worker: a single page load fires several island fetches at once (price, stock, mini-cart), each its own Odoo request.

### Cart and session (Slice 2)

- **`sale.order._cart_update` does not exist in Odoo 19.** It was split into `_cart_add(product_id, quantity, *, uom_id, **kwargs)` and `_cart_update_line_quantity(line_id, quantity, **kwargs)`. `sale_get_order()` is likewise gone — the cart comes from `website._get_and_cache_current_cart()`. Both new methods already call `_verify_cart_after_update` internally (`sale_order.py:343`, `:440`); calling it again just doubles the work.
- **`_cart_add` takes a `product.product` (VARIANT) id, never a `product.template` id.** The PDP therefore reads `default_combination.product_id`, and `_get_combination_info()` must be called **without** `only_template=True` — that flag short-circuits before Odoo resolves a variant and returns `product_id=False` (`product_template.py:457`). The `/offer` route may keep `only_template=True` because it only wants a price.
- **Never pass `save_session=False` on a cart or auth route.** The catalog routes set it because they are stateless; the cart lives in `request.session['sale_order_id']` and the login in `request.session['uid']`, so suppressing the session save silently recreates the cart on every request.
- **After `session.authenticate` / `session.finalize`, re-run `apply_request_context()`** and `request.update_env(user=request.session.uid)`, plus `request.website.sale_reset()`. The `pricelist` / `fiscal_position` / `cart` lazies were bound over the public user's env at guard time and would otherwise price the first authenticated response anonymously.
- `_get_and_cache_current_cart` **reassigns** a session cart to the logged-in partner (`website.py:802-808`) and searches for an abandoned cart when the session has none (`:809-830`). Capture the guest cart id from the session *before* touching `request.cart` after login, or the merge has nothing to merge. Note this also means a merge test with **no** pre-existing user cart passes even with `merge_guest_cart` deleted — Odoo's own reassignment covers that case. Only the two-carts case tests our code.
- With MFA pending, `http.py:1226` still runs `request.env = env(user=self.uid, ...)` with `self.uid` None, and `Environment.__call__` reads None as "keep the current user" — i.e. `pre_uid`. Nothing after that line may read business data or echo the user back.
- Route `readonly` defaults to `auth == 'none'` (`http.py:924`), so `auth='public'` routes get a read/write cursor — cart writes work without an explicit flag.
- **The CSRF guard answers the same `403 csrf_failed` for a MISSING cookie as for a mismatched token.** Any test that fires a mutation before the cookie has been seeded goes green without exercising the comparison. Await a safe GET first, then assert the cookie exists.

### Checkout and payment (Slice 3)

**Accounting is a hard prerequisite.** `_create_payment` needs a bank journal plus an `account.payment.method.line` carrying an outstanding-receipts account, or `action_post()` raises "You can't create a new payment without an outstanding payments/receipts account" (`account/models/account_payment.py:285-288`). Odoo *does* try to auto-load a chart on install, but the hook at `account/models/ir_module.py:64-84` is guarded by `len(self) == 1` on the `ir.module.module` write — install several modules in one `-i` batch and it silently never arms. That is how this DB ended up with `account` installed and zero `account_account` rows. Loading `generic_coa` also forces the company currency to **USD** (`template_generic_coa.py:37` + `chart_template.py:505-509`).

- **`post_init_hook` does not fire on `-u` (upgrade), only on install** (`odoo/modules/loading.py:227-230`). Setup logic a running database needs must live in an idempotent model method invoked from a `<function>` element **outside** any `noupdate="1"` block.
- **`_activate_default_pms()` only runs from `payment.provider.write()` when a provider leaves `disabled`** (`payment/models/payment_provider.py:344-356`). A record created by XML already in `state='test'` never triggers it, so its `payment.method` stays `active=False`. Call it explicitly, and *after* `_setup_provider` — `_ensure_payment_method_line` returns silently (`account_payment/models/payment_provider.py:29-30`) if the `account.payment.method` does not exist yet.
- **`payment.transaction.payment_method_id` is `required=True`** (`payment_transaction.py:41-43`). All 214 shipped `payment.method` records are `active=False`.
- **Odoo 19 replaced the provider pipeline.** It is `_process(provider_code, payment_data)` → `_validate_amount` → `_apply_updates` (`payment_transaction.py:725-742`). `_handle_notification_data` and `_finalize_post_processing` **do not exist** (0 hits repo-wide). Providers override `_extract_reference`, `_extract_amount_data` and `_apply_updates`; returning `None` from `_extract_amount_data` skips amount validation (correct for a failed capture of 0).
- **`_process` returns early when `tx.state == 'error'`** (`:736-738`), so a transaction poisoned by a bad capture can **never** be settled again — even by a correct retry. `_set_done` accepting `'error'` as a source state is irrelevant because `_apply_updates` is never reached.
- **`_update_state` is idempotent and returns only the records it actually transitioned** (`:1011-1040`); already-in-target is skipped with an info log, wrong-state gets a warning. Neither raises. **A second `_set_done()` returns an empty recordset** — never assert on its truthiness.
- `_set_error(message)` takes a **positional** message; `_set_done(*, state_message=…)` is **keyword-only**. The cancelled state key is **`'cancel'`**, not `'canceled'`.
- **The double-payment guard is at the call site**, not inside `_create_payment` (`account_payment/models/payment_transaction.py:106-121`): `operation != 'validation'` AND `not tx.payment_id` AND no child tx in `done`/`cancel`.
- **A `pending`/`authorized`/`done` transaction EVICTS the session cart.** `_get_and_cache_current_cart` calls `sale_reset()` whenever `get_portal_last_transaction()` is in those states (`website_sale/models/website.py:789-796`), and `_get_last` skips drafts. This is why `POST /checkout/transaction` leaves the tx in **`draft`** until settle — calling `_set_pending()` there makes every subsequent `request.cart` route 404, including the payment retry. Post-settle eviction is desired (the shopper gets a fresh cart).
- **`account.payment.state` is `in_process`, not `paid`, after settle.** `paid` needs an `asset_cash` outstanding account (`account/models/account_payment.py:1055-1058`); `generic_coa`'s Outstanding Receipts is `asset_current`, so `paid` only arrives with bank reconciliation.
- **`delivery.carrier.free_over` is a Boolean; the threshold is the separate `amount` field** (`delivery_carrier.py:90-95`), and free-over is skipped entirely for `delivery_type='base_on_rule'` (`:339-347`). `rate_shipment` returns both `price` (charged) and `carrier_price` (pre-free-over).
- **`delivery.carrier.fixed_price` is stored on `product_id.list_price`** (`delivery_carrier.py:385-390`). Two carriers sharing one delivery product quote **one** price — creating the second silently reprices the first.
- **Do NOT depend on `payment_stripe`.** It exists in core addons, but it stores the PSP secret key on the `payment.provider` record and ships its own `/payment/stripe/webhook` controller — a second uncontrolled path that can confirm an order. We reuse only `payment/utils.py` (`to_minor_currency_units` / `to_major_currency_units`, `:124-169`), which is the only sanctioned place a monetary value changes units.
- **Order names are sequential (`S00042`), so a reference authorizes nothing**, and after `action_confirm` the order is no longer the session cart. `GET /checkout/order/<ref>` authorizes on `request.session['website_api_order_refs']` or commercial-partner match, and answers the **same 404** for "unknown" and "not yours".
- Odoo 19 renamed `res.users.groups_id` → **`group_ids`** (`base/models/res_users.py:257`).
- `res.users.create` does **not** copy `login` onto the delegated `res.partner.email`. A fixture user created without an explicit `email` is invisible to the guest anti-takeover guard.
- `%` and `_` are legal in email local parts, so an `=ilike` partner lookup must wrap the value in `odoo.tools.escape_psql` or it matches other partners.

### Content and composer (Slice 4)

- **`@api_endpoint` RETURNS the error envelope, it does not raise — so the transaction COMMITS.** Anything written before an `ApiError` survives the "failure". The media upload had to explicitly `unlink()` a rejected file, or a disallowed SVG stayed in the library carrying `res_model='website_api.media'`, which is exactly what makes an attachment embeddable by an image block. Any handler that creates-then-rejects must clean up before returning.
- **HttpCase shares ONE transaction and ONE ORM cache with the request under test.** A record created via `self.env` is already cached, so the route reads it *without* consulting record rules — a denial test resting on a rule then passes even with the rule bypassed. Call `self.env.invalidate_all()` before the request when the assertion depends on access control.
- **x2many traversal FILTERS rule-excluded rows; a many2one `.name` RAISES `AccessError`.** `event.organizer_id.name` therefore 403s the whole endpoint for anonymous visitors (`base.res_partner_portal_public_rule` limits public partner reads), while `event.tag_ids` silently drops hidden tags. On public endpoints resolve m2o display names via `recordset._filtered_access('read')` — the Odoo 19 API; `_filter_access_rules` is the deprecated 18.0 alias — never `sudo()`.
- `event.address_id.contact_address_complete` **does not exist**. The public-safe venue string is `event.event.address_inline` (`compute_sudo=True`).
- **`csrf=True` on `@http.route` engages Odoo's own form-CSRF**, which answers a bare `400` outside the envelope. Every mutating route here uses `csrf=False` plus `@api_endpoint()`'s double-submit check (cookie `csrf_token` + header `X-CSRF-Token` + Origin allowlist).
- `ir.attachment._check_access` reads a **falsy `res_id` as "creator only"** for write/unlink, so a *shared* media library needs `sudo().unlink()` after pinning `res_model` (authorization is `require_editor` + that pin).
- A corrupt image raises **`OSError` _or_ `SyntaxError`** from PIL depending on where decoding gives up, and `_postprocess_contents` catches only `UserError` → 500. Pre-validate with `odoo.tools.image.ImageProcess` before `create()`. It sets `image = False` (not `None`) for SVG and WebP, so an `is not None` check rejects every legitimate WebP.
- **`res.users.all_group_ids` is a computed TRANSITIVE closure** of implied groups, so `implied_ids` grants apply without rows in `res_groups_users_rel` — an empty membership table is not evidence a user lacks the group. `website.group_website_designer` implies `website_api.group_website_api_editor`, which is how admin reaches the composer.
- **`blog.post`'s `post_date <= now` filter is controller-side in native Odoo, not in the record rule** — our endpoint must apply it or scheduled-but-unpublished posts leak.
- Link validation must reject `/\host` as well as `//host`: browsers read both as protocol-relative (same scheme, **new host**), so a positive `/`-prefix whitelist alone ships an open redirect.
- The block library is a **closed set of 13 typed blocks** with `utils/blocks.py` (Python, authoritative on write) and `nextjs-app/lib/blocks.ts` (Zod, fail-closed on render) as hand-kept twins. Unknown types are rejected on write and render as nothing. Image props must carry a `/web/image/<id>` URL whose id matches `attachment_id`, or the delete-time reference scan checks one image while the page renders another.
- Draft writes deliberately fire **no** revalidation (`PUBLIC_FIELDS` gate in `models/website_block.py`); publishing does, together with `sitemap`.
- **Blog covers are MODULE ASSETS, not attachments.** `cover_properties` holds `url('/website_blog/static/src/img/cover_3.jpg')`, so a `/web/image/` whitelist blanks every cover the demo data ships. `_cover_url` now accepts any site-relative URL and rejects `//` and `/\` for the same reason `_href` does. It is also **total** — a non-string `background-image` used to reach `.startswith()` and 500 the whole article.
- **Odoo's own `blog.post.write()` `json.loads()` `cover_properties`**, so malformed JSON cannot be written through the ORM at all. Test the parser directly; an HTTP-level test of malformed input only ever proves Odoo rejected the fixture.
- `_string`/`_html` length caps are measured on the **raw input, before sanitization**, and `html_sanitize` GROWS a string by escaping entities (`&` → `&amp;`). A near-cap value is therefore stored *above* its cap, legitimately — which is why `lib/blocks.ts` does not re-check html length on read.

### Portal read (Slice 5a)

- **`sale.sale_order_rule_portal` carries `perm_write=True` AND `perm_unlink=True`** (`sale/security/ir_rules.xml:29-31`). A portal user is already authorized to modify their own orders through the ORM. "Read-only portal" is the *endpoint surface* — five GET routes — not the rule; adding a portal write route is a bigger decision than it looks.
- **Never label an order line from `product_id.display_name`.** `website_sale` scopes `product.product` to published records for `base.group_portal`, and a many2one traversal RAISES where an x2many filters — so one later-unpublished product 403s the whole order for a customer who did nothing wrong. `line.name` is the line's own stored description and is the text printed on the document. A test unpublishes the product and asserts the detail still returns 200.
- **`check_access(operation)` is the Odoo 19 spelling** (`odoo/orm/models.py:4100`). `check_access_rights`/`check_access_rule` (`:4162`, `:4176`) are the deprecated 18.0 pair.
- **A keyset cursor must be on the column the query orders by.** The slice-5 spec paired `order='date_order desc, id desc'` with a `?cursor=<last id>`, which drops and duplicates rows whenever two documents share a date. `utils/portal.py` orders by `id desc` and cursors on `id`.
- **`_render_qweb_pdf` silently degrades to `_render_qweb_html` under `test_enable`** (`ir_actions_report.py:1027`), and Odoo's own portal `_get_http_headers` (`portal/controllers/portal.py:1035`) labels the body from the *requested* type — so a fallback render ships HTML announced as `application/pdf`, which a `nosniff` browser refuses to open. `controllers/portal.py` sets the Content-Type from the type the render **returned**, and passes `force_report_rendering=True` so the PDF tests exercise the real PDF path rather than only proving we do not leak HTML. A host without `wkhtmltopdf` now fails those two tests loudly.
- The invoice report action **is** group-gated to `account.group_account_invoice`/`group_account_readonly` (`account/views/account_report.xml:17`), so the sudo render is required; the as-user `read_own` check must stay ahead of it. Measured: reducing `read_own` to a bare `browse()` makes the foreign-invoice PDF test fail `200 != 404` — it really does hand partner A a rendered copy of partner B's invoice.
- The invoice report's `attachment` field is **empty**, so rendering creates no `ir.attachment`. Do not "optimize" by enabling attachment caching — that would store a customer's PDF under a sudo-created record.
- **Cancelling an order does NOT delete the `stock.move` it left behind.** `action_confirm` launches a stock rule even for a `consu` product, so an e2e teardown must run `unlinkOrders` → `deletePickingsForProducts` → product unlink, in that order, or the product unlink fails with `stock_move_product_id_fkey`.

### Productionize (Slice 5b)

- **The outbox row is written IN the business transaction; only the HTTP call is post-commit, from the cron.** This does not contradict the locked "revalidation fires post-commit" rule: that rule forbids calling the *frontend* pre-commit (it would cache the pre-commit row, and a frontend outage would fail the ERP write). Inserting a local row has neither problem, and it closes the durability hole where a process dying between COMMIT and the callback dropped the tags with nothing to replay. The price: purge latency went from milliseconds to up to one minute (the cron interval), which is why the frontend TTL stays.
- **A partial unique index cannot be a `models.Constraint`** — it has no `WHERE`. Use `tools.create_index(cr, name, table, ['col'], where="state = 'pending'", unique=True)` from `init()`.
- **Coalescing uses `INSERT ... ON CONFLICT DO NOTHING`**, never search-then-create: two workers pass the Python check simultaneously and the `IntegrityError` would poison a request transaction — for a cache hint.
- **Raw SQL does not see buffered ORM writes.** Both `enqueue()` and `vacuum()` must `flush_model()` first or they act on stale rows — measured twice: an enqueue silently swallowed by a not-yet-flushed `state='done'`, and a vacuum test red because the flush stamped `write_date` over a backdated value.
- **The throttle reads AND writes on its own cursor.** Odoo connects `ISOLATION_LEVEL_REPEATABLE_READ` (`sql_db.py:373`), so a read on the caller's cursor sees a snapshot from the start of the request and misses failures other workers committed since — measured: switching `is_locked` to the caller's cursor fails `test_an_account_locks_after_the_configured_failures` outright. A shared table read through a stale snapshot is still a per-process throttle.
- **`cacheHandler` (singular) serves ISR; `cacheHandlers` (plural) serves `'use cache'` only** and would be a handler that is never called. Pair with `cacheMaxMemorySize: 0` or an instance answers from its own memory after another purged Redis.
- **A page's cache tags do NOT arrive in the handler's `ctx.tags`.** Only FETCH entries get those; APP_PAGE/APP_ROUTE/PAGES carry theirs in the entry's `x-next-cache-tags` header (`file-system-cache.js:216`). A handler reading only `ctx.tags` stores pages with no tags and `revalidateTag` purges nothing — measured before fixing `cache-handler.js`.
- **A logging filter must be TOTAL.** Cron, shell and module loading log with no request in scope; a filter that raises or omits the attribute makes the formatter die and the line vanish. `'-'` is the placeholder. Install at module load, not `post_init_hook` (which never fires on `-u`).
- **`log_format` is NOT an Odoo 19 config option** — it is stored unparsed and silently ignored (found live by the compose shakedown, not by review). The supported mechanism is `log_config` pointing at a `logging.dictConfig` JSON (`deploy/log_config.json`); the formatter needs `defaults={"request_id": "-"}` because startup lines log before the addon's filter exists. Werkzeug ACCESS lines always show `-` — they emit after the request unbinds; correlate on in-dispatch lines.
- **Every hand-rolled error boundary must re-raise `PG_RETRY_EXCEPTIONS`.** The guard does; `psp_internal.settle` did not (it cannot use the guard — webhooks have no CSRF cookie) and the 5b exit gate reproduced the exact documented symptom: a different e2e test failing per run, `could not serialize access` in the log. Grep for `except Exception` next to `map_exception` when adding any new boundary.
- **The CSRF cookie seed races on first touch.** Parallel island GETs each start cookie-less, so each response seeds a different token and the last Set-Cookie wins; a mutation dispatched in that window legitimately 403s. `lib/api.ts` retries once on `csrf_failed` (safe: the 403 pre-dates the handler body; the attacker still cannot read the cookie), and the e2e add-to-cart helpers wait for the *successful* POST.
- **Odoo prefork does not serve requests on this macOS machine** (HTTP workers churn, the port never answers; unit tests refuse worker mode by design). The multi-worker property was proven with two independent Odoo processes on one database — see `deploy/RUNBOOK.md` §5. A real `workers ≥ 2` boot belongs to the first Linux deploy.
- **e2e specs that mutate content must call `drainRevalidationOutbox(odoo)`** (e2e/odoo.ts) instead of polling: delivery now rides a one-minute cron the spec cannot see.
- **Rotation:** `/api/revalidate` accepts `REVALIDATE_SECRET_PREV` during overlap. Rotation order is in `deploy/RUNBOOK.md` §4.

### Themes

- **`utils/theme_tokens.py` (Python, strict on write) and `lib/theme.ts` (Zod, fail-closed to the DEFAULT theme on read) are hand-kept twins** — same pairing convention as `utils/blocks.py`/`lib/blocks.ts`. Change one, change the other.
- **The cache tag is the constant `theme`, and purging it purges the whole site** — the layout's theme fetch is part of every page's data. Publish enqueues ONLY `theme`; adding page tags would double-purge. (A per-website tag is impossible anyway: fetch tags are set before the response reveals the website id.)
- **`next/font` needs literal calls per family**, so `lib/fonts.ts` registers all nine theme fonts at build time with **`preload: false`** — otherwise every page ships nine `<link rel=preload>`. The browser only fetches the two families the published CSS actually uses.
- **Twin parity traps:** Python's `$` matches before a trailing newline — hex colours use `re.fullmatch`; and `len()` counts code points where JS `.length` counts UTF-16 units — `lib/theme.ts` measures `palette_name` with `[...value].length`.
- **The preset extractor emits 31 core literal palettes:** 17 `generic-*` plus 14 `default-light-*`. Generic palettes carry menu/footer fields after `o-color-5`; the parser must tolerate that suffix or it silently drops the whole family.
- **Derived combination text chooses whichever of `#111827` and `#FFFFFF` has the higher WCAG contrast ratio.** A fixed luminance cutoff makes medium-tone palettes unreadable. Primary and secondary button styles are independent `<body>` data attributes and both are editor-controlled.
- **First theme creation goes through `_create_for_website()`.** Its unique-conflict conversion is deliberately a retryable `SerializationFailure` with a real `40001` pgcode; do not replace it with search-then-create, which races under Odoo's REPEATABLE READ requests. Composer reads/writes stay as-user — only the narrow public published projection uses `sudo()`.
- **Never reintroduce hardcoded `neutral-*`/`dark:` colour classes on themed surfaces.** Colour, font and radius come from CSS variables, and a `ccN` background must pair with the *same* N's text colour (`--o-ccN-bg` with `--o-ccN-text`) or a dark palette makes the surface illegible.

### Editorial design (2026-08-03 visual redesign — verified, do not "fix" back)

- **The editorial primitives (`.kicker`, `.link-editorial`, `.input-theme`/`.select-theme`) MUST stay inside `@layer components`** in `globals.css`. Unlayered custom CSS beats Tailwind v4's layered utilities regardless of specificity — measured: `.input-theme`'s `width:100%` silently defeated `w-16` on quantity inputs until the block was layered.
- **`--theme-border` is ONE global `color-mix(in srgb, currentColor 15%, transparent)`**, consumed via the `border-hairline`/`ring-hairline`/`divide-hairline` utilities. `currentColor` resolves at the using element, so dark bands get light hairlines for free — do not convert it to per-cc variants, and never reintroduce `border-black/10`.
- **`kicker` is an optional 80-code-point string prop on 11 block types** (all except `rich_text` and `logo_strip`), hand-kept in BOTH twins (`utils/blocks.py` + `lib/blocks.ts`). Absent renders nothing; no migration existed or is needed.
- Default theme fonts are **Noto Serif headings / Inter body** in both twins. Applying a preset in the theme panel copies the preset's fonts too — restoring a palette can silently un-serif the site; re-pick the fonts after.
- Section rhythm and heading scale are **theme-driven since tokens v2** (spec 2026-08-03): blocks use `.py-section`/`.py-section-tight` and `.text-display`/`.text-title` (all in `@layer components`), fed by `--section-py*`/`--type-*`/`--theme-heading-weight` from `resolveCssVariables()`. Do not reintroduce hardcoded `py-20 sm:py-28` or `text-3xl font-medium sm:text-4xl` on content blocks; body links use `.link-editorial`, chrome nav uses uppercase `tracking-[0.14em]` micro-labels.
- **The theme's `typography`/`spacing` dicts are OPTIONAL top-level keys** (`OPTIONAL_TOP_KEYS` in `theme_tokens.py`; `.nullish().transform()` in `lib/theme.ts`). Making them required would make `sanitize_published` reset every pre-v2 published theme to the default on read. Preset application in the panel deliberately preserves the current `typography`/`spacing` — presets are palettes and predate v2.

## Next.js gotchas

- The installed major is **Next 16**, not 15 as older docs say. `cookies()` and route `params` are **async** — `await` them.
- **The revalidate receiver REFUSES to purge while Odoo is down** (`app/api/revalidate/route.ts` health-checks `/web/health`, 2s timeout, answers 503). `expire: 0` DELETES the cache entry, so a purge landing during an outage would destroy the last good copy and the page 500s until Odoo returns — measured. The 503 hands the purge back to the outbox, whose retry cap redelivers it; the stale page serves meanwhile. `app/error.tsx` covers the residual window with an auto-retrying outage page, and `themeStyle()` falls back to the default theme so uncached pages still render.
- **`revalidateTag(tag, 'max')` does NOT hard-purge** — `'max'` means `expire: 31536000`, i.e. stale-while-revalidate, so the first visitor after a publish sees stale content. Use `revalidateTag(tag, { expire: 0 })`. A regression test covers this.
- The page route is an **optional** catch-all `app/[[...slug]]` (double brackets) so `/` resolves too.
- **`middleware.ts` is deprecated in Next 16 — it is now `proxy.ts`**, exporting `proxy()` (Node runtime by default; `export const runtime` throws there). `next build` only warns, so the old name silently keeps working.
- **In proxy, `cache`, `next.revalidate` and `next.tags` on `fetch` are documented no-ops.** Nothing fetched in proxy is in the Data Cache, so `revalidateTag` can never purge it and a module-scope map hydrated there is frozen for the process lifetime. Put the tag-cached read in a route handler and let proxy memoise that with a short TTL — see `proxy.ts` + `app/api/redirects/route.ts`.
- Odoo's storefront slug is `<seo_name-or-name>-<id>` (`ir.http._slug`), and `seo_name` is **empty** on most products, so the slug usually comes from the name. Never assume `seo_name` is populated.
- Port **3100** — 3000 is used by an unrelated project on this machine.
- **A `<Link>` in the root layout is in the viewport of every page, so Next prefetches its target on every page view** — and those RSC prefetches never settle, so `page.goto(..., { waitUntil: 'networkidle' })` hangs until the test times out. The layout links carry `prefetch={false}`; do not add a prefetching `<Link>` to global chrome, and prefer explicit locator assertions over `networkidle` in new specs.
- **Next's Data Cache lives in `.next/cache` and SURVIVES a rebuild.** Changing an Odoo *serializer* fires no revalidation (the records did not change), so a fresh `npm run build` happily re-prerenders pages from the cached old-shape response and the fix appears not to work. `rm -rf .next/cache` before rebuilding whenever an API's SHAPE changed rather than its data.
- **Never write a bare `JSON.stringify` into a `<script>` body.** It does not escape `<`, so a record named `</script><img src=x onerror=…>` breaks out of the element and executes — stored XSS reachable from the Odoo backoffice. Use `lib/jsonLd.ts`'s `jsonLdScript()`, which escapes `<>&` plus U+2028/9 and still round-trips through `JSON.parse`.
- **Python `len()` counts CODE POINTS; JS `.length` counts UTF-16 units**, so `'👍'` is 1 to Odoo's validator and 2 to Zod's `.max()`. A block that fails validation on the read side does not error, it silently vanishes from the page — so `lib/blocks.ts` counts with `[...value].length`.
- Odoo module assets (`/<addon>/static/...`) are rewritten to Odoo in both `next.config.ts` and the Nginx example, because blog covers and in-article images reference them. The **`(?!_next)` exclusion is load-bearing**: without it `/_next/static/*` matches too and every Next.js bundle gets proxied to Odoo.
- `next.config.ts` rewrites `/api/v1/:path*` to Odoo so the islands work without Nginx in front. The rewrite **does** forward `Origin` and pass `Set-Cookie`/`Cache-Control` back — the origin-allowlist and no-store e2e assertions depend on that and would fail loudly if it changed.

## e2e fixture gotchas

`nextjs-app/e2e/odoo.ts` seeds fixtures through Odoo's own JSON-RPC, never through the REST API under test. Things learned the hard way:

- **In this dev DB a single-variant product's `product.product` id EQUALS its `product.template` id**, because both sequences advanced together. A route that confuses the two therefore passes here and breaks on a real multi-variant catalog. `cart.spec.ts` creates a throwaway two-variant "decoy" first to desynchronise the sequences, then asserts the ids really do differ before relying on them.
- **Delete the carts before the products and the user.** `sale.order.line.product_id` and the required `sale.order.partner_id` make the database refuse both unlinks while a draft cart survives — silently defeating the rest of the teardown.
- **`res.users` `_inherits` `res.partner`, and the ORM's `unlink` does not follow the delegation.** Dropping only the user leaves one orphan contact per suite run.
- `ir.model.data.check_object_reference(module, xmlid)` is the only **public** xmlid resolver; `_xmlid_to_res_id` and friends are underscore-prefixed and `call_kw` refuses them.
- Specs that depend on a config parameter (`website_api.revalidate_url`, `website_api.allowed_origins`) pin it to the port Playwright actually started and restore it in `afterAll`, instead of trusting whatever this machine has stored.

## Python import chains

`__init__.py` files import submodules at load time, so only ever import modules that exist; adding an import for a not-yet-created file makes the whole addon unimportable. In `utils/`, `auth_guard` must be imported **last** (it imports `context` and `response`).

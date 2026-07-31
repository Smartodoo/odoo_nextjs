# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Replace Odoo 19's `website` module with a standalone **Next.js** app, keeping Odoo as the ERP-of-record. The custom addon `website_api` exposes a versioned REST API; Next.js owns all rendering.

Deployment: same server behind Nginx. **Routing standard — `/api/v1/*` → Odoo (`:8069`); ALL other `/api/*` → Next.js (`:3100`); everything else → Next.js.** Keeping Next-owned API routes outside `/api/v1/` avoids per-route carve-outs.

## Current state

**Slices 0, 1 and 2 are COMPLETE and verified**: 128 Odoo tests + 22 Playwright e2e passing, 0 failures. Slice 2 shipped the cart/quote API, headless login (password + TOTP), the guest→user cart merge, and the Next.js cart/login islands. Slices 3–5 are specced but not implemented.

Work is organised as slices. Read [`docs/superpowers/specs/2026-07-31-roadmap.md`](docs/superpowers/specs/2026-07-31-roadmap.md) first — it holds the decision log and links every slice spec. Each spec ends with an authoritative **Reconciliation resolutions** section that overrides contradictory body text.

**Per-slice exit gate (do not skip):** Playwright e2e + the Odoo unit suite must pass, and bugs found must be fixed, *before* starting the next slice.

## Locked architectural decisions

- **Auth = Odoo's native session cookie.** No JWT (an earlier JWT design was deleted). With `auth='public'`, a valid session means `request.env.user` is already the real user and record rules apply — no manual env rebinding.
- **Authorization is enforced by Odoo record rules, never re-derived in Next.js.** Never blanket-`sudo()` to fetch business records; that is an IDOR waiting to happen. `sudo()` is acceptable only for infrastructure reads like `ir.config_parameter`.
- **Odoo is the pricing oracle.** Never compute money (tax, pricelists, promotions) in TypeScript; round-trip a real `sale.order`.
- **REST, `type='http'` only.** Never `type='json'` — it re-imposes a JSON-RPC envelope and breaks the custom one.
- **ISR revalidation fires post-commit**, never from inside `write()`.

## Repository layout

```
odoo-addon/website_api/
  utils/response.py     envelope {data,meta} / {error,meta} + exception→HTTP mapping
  utils/auth_guard.py   @api_endpoint (context + CSRF + error enveloping), @require_user
  utils/context.py      binds current website + safe company set into request env
  utils/revalidate.py   _register_revalidate() — the ONLY way to trigger ISR revalidation
  utils/body.py         json_body() + require_int/require_id_list for type='http' routes
  utils/merge.py        merge_guest_cart() — the guest→user cart reconciliation
  utils/throttle.py     per-account login throttle (PROCESS-local; Nginx zone is the real line)
  controllers/          pages.py, me.py, catalog.py, seo.py, cart.py, auth.py
  models/website_block.py   website_api.block_page (model name differs from file name)
nextjs-app/             App Router; lib/odoo.ts, lib/cart.ts, components/blocks/, components/*Island.tsx,
                        app/[[...slug]], app/shop, app/cart, app/login, app/api/revalidate
deploy/nginx.conf.example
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

### Cart and session (Slice 2)

- **`sale.order._cart_update` does not exist in Odoo 19.** It was split into `_cart_add(product_id, quantity, *, uom_id, **kwargs)` and `_cart_update_line_quantity(line_id, quantity, **kwargs)`. `sale_get_order()` is likewise gone — the cart comes from `website._get_and_cache_current_cart()`. Both new methods already call `_verify_cart_after_update` internally (`sale_order.py:343`, `:440`); calling it again just doubles the work.
- **`_cart_add` takes a `product.product` (VARIANT) id, never a `product.template` id.** The PDP therefore reads `default_combination.product_id`, and `_get_combination_info()` must be called **without** `only_template=True` — that flag short-circuits before Odoo resolves a variant and returns `product_id=False` (`product_template.py:457`). The `/offer` route may keep `only_template=True` because it only wants a price.
- **Never pass `save_session=False` on a cart or auth route.** The catalog routes set it because they are stateless; the cart lives in `request.session['sale_order_id']` and the login in `request.session['uid']`, so suppressing the session save silently recreates the cart on every request.
- **After `session.authenticate` / `session.finalize`, re-run `apply_request_context()`** and `request.update_env(user=request.session.uid)`, plus `request.website.sale_reset()`. The `pricelist` / `fiscal_position` / `cart` lazies were bound over the public user's env at guard time and would otherwise price the first authenticated response anonymously.
- `_get_and_cache_current_cart` **reassigns** a session cart to the logged-in partner (`website.py:802-808`) and searches for an abandoned cart when the session has none (`:809-830`). Capture the guest cart id from the session *before* touching `request.cart` after login, or the merge has nothing to merge. Note this also means a merge test with **no** pre-existing user cart passes even with `merge_guest_cart` deleted — Odoo's own reassignment covers that case. Only the two-carts case tests our code.
- With MFA pending, `http.py:1226` still runs `request.env = env(user=self.uid, ...)` with `self.uid` None, and `Environment.__call__` reads None as "keep the current user" — i.e. `pre_uid`. Nothing after that line may read business data or echo the user back.
- Route `readonly` defaults to `auth == 'none'` (`http.py:924`), so `auth='public'` routes get a read/write cursor — cart writes work without an explicit flag.
- **The CSRF guard answers the same `403 csrf_failed` for a MISSING cookie as for a mismatched token.** Any test that fires a mutation before the cookie has been seeded goes green without exercising the comparison. Await a safe GET first, then assert the cookie exists.

## Next.js gotchas

- The installed major is **Next 16**, not 15 as older docs say. `cookies()` and route `params` are **async** — `await` them.
- **`revalidateTag(tag, 'max')` does NOT hard-purge** — `'max'` means `expire: 31536000`, i.e. stale-while-revalidate, so the first visitor after a publish sees stale content. Use `revalidateTag(tag, { expire: 0 })`. A regression test covers this.
- The page route is an **optional** catch-all `app/[[...slug]]` (double brackets) so `/` resolves too.
- **`middleware.ts` is deprecated in Next 16 — it is now `proxy.ts`**, exporting `proxy()` (Node runtime by default; `export const runtime` throws there). `next build` only warns, so the old name silently keeps working.
- **In proxy, `cache`, `next.revalidate` and `next.tags` on `fetch` are documented no-ops.** Nothing fetched in proxy is in the Data Cache, so `revalidateTag` can never purge it and a module-scope map hydrated there is frozen for the process lifetime. Put the tag-cached read in a route handler and let proxy memoise that with a short TTL — see `proxy.ts` + `app/api/redirects/route.ts`.
- Odoo's storefront slug is `<seo_name-or-name>-<id>` (`ir.http._slug`), and `seo_name` is **empty** on most products, so the slug usually comes from the name. Never assume `seo_name` is populated.
- Port **3100** — 3000 is used by an unrelated project on this machine.
- **A `<Link>` in the root layout is in the viewport of every page, so Next prefetches its target on every page view** — and those RSC prefetches never settle, so `page.goto(..., { waitUntil: 'networkidle' })` hangs until the test times out. The layout links carry `prefetch={false}`; do not add a prefetching `<Link>` to global chrome, and prefer explicit locator assertions over `networkidle` in new specs.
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

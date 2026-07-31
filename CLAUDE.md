# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Replace Odoo 19's `website` module with a standalone **Next.js** app, keeping Odoo as the ERP-of-record. The custom addon `website_api` exposes a versioned REST API; Next.js owns all rendering.

Deployment: same server behind Nginx. **Routing standard — `/api/v1/*` → Odoo (`:8069`); ALL other `/api/*` → Next.js (`:3100`); everything else → Next.js.** Keeping Next-owned API routes outside `/api/v1/` avoids per-route carve-outs.

## Current state

**Slice 0 (foundation/walking skeleton) is COMPLETE and verified**: 44 Odoo tests + 6 Playwright e2e passing. Slices 1–5 are specced but not implemented.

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
  controllers/          pages.py, me.py
  models/website_block.py   website_api.block_page (model name differs from file name)
nextjs-app/             App Router; lib/odoo.ts, components/blocks/, app/[[...slug]], app/api/revalidate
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

## Next.js gotchas

- The installed major is **Next 16**, not 15 as older docs say. `cookies()` and route `params` are **async** — `await` them.
- **`revalidateTag(tag, 'max')` does NOT hard-purge** — `'max'` means `expire: 31536000`, i.e. stale-while-revalidate, so the first visitor after a publish sees stale content. Use `revalidateTag(tag, { expire: 0 })`. A regression test covers this.
- The page route is an **optional** catch-all `app/[[...slug]]` (double brackets) so `/` resolves too.
- **`middleware.ts` is deprecated in Next 16 — it is now `proxy.ts`**, exporting `proxy()` (Node runtime by default; `export const runtime` throws there). `next build` only warns, so the old name silently keeps working.
- **In proxy, `cache`, `next.revalidate` and `next.tags` on `fetch` are documented no-ops.** Nothing fetched in proxy is in the Data Cache, so `revalidateTag` can never purge it and a module-scope map hydrated there is frozen for the process lifetime. Put the tag-cached read in a route handler and let proxy memoise that with a short TTL — see `proxy.ts` + `app/api/redirects/route.ts`.
- Odoo's storefront slug is `<seo_name-or-name>-<id>` (`ir.http._slug`), and `seo_name` is **empty** on most products, so the slug usually comes from the name. Never assume `seo_name` is populated.
- Port **3100** — 3000 is used by an unrelated project on this machine.

## Python import chains

`__init__.py` files import submodules at load time, so only ever import modules that exist; adding an import for a not-yet-created file makes the whole addon unimportable. In `utils/`, `auth_guard` must be imported **last** (it imports `context` and `response`).

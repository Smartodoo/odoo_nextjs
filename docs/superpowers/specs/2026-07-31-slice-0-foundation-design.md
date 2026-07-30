# Slice 0 — Foundation / Walking Skeleton

**Date:** 2026-07-31
**Status:** Draft for review
**Project:** Odoo 19 headless — Next.js frontend + `website_api` Odoo addon
**Depends on:** nothing (first slice)
**Blocks:** all later slices (catalog, cart/quote, checkout+PSP, content/composer, portal)

## 1. Purpose

Prove the entire cross-boundary contract with the smallest possible vertical slice, **before any commerce logic exists**. When Slice 0 is done we have end-to-end, tested evidence that:

- Next.js can call the Odoo `website_api` addon over REST and render the result.
- Authentication works by forwarding Odoo's **native session cookie** (no custom JWT), and Odoo's record rules apply to the resolved user automatically.
- Every response — success or error — comes back in one consistent envelope with a correlation id.
- Website/company/pricelist context is established on every request via a single reusable helper.
- Content changes in Odoo propagate to the Next.js ISR cache via **post-commit** revalidation, with a time-based fallback.

Everything after this slice reuses these five primitives. Getting them right once is the point.

## 2. Scope

### In scope
- Repo hygiene + fixing two confirmed install/security bugs.
- Session-cookie auth guard (thin) + CSRF defense for mutations.
- Shared response envelope + ORM-exception→HTTP-status mapping.
- Website/company/pricelist context helper.
- One published-content model (`website_api.block_page`) with a draft-hiding record rule.
- Two endpoints: `GET /api/v1/pages/<slug>` and `GET /api/v1/me`.
- One Next.js route that renders a page via ISR, plus the `/api/revalidate` receiver.
- Odoo → Next.js post-commit revalidation via a shared `_register_revalidate` helper (dedup + TTL fallback).
- Nginx routing: `/api/v1/*` → Odoo, all other `/api/*` → Next.js BFF.
- `HttpCase` tests (Odoo) + one Next.js e2e.

### Explicitly out of scope (deferred to named slices)
- Any product/cart/checkout/payment logic — Slices 1–3.
- Login/logout endpoints and 2FA flows — added in the slice that first needs an authenticated write (cart/portal). Slice 0 only *reads* the session that Odoo already manages.
- Draft/preview editing UI, page versioning, SEO metadata fields, redirects store — Slices 1 & 4.
- The page-builder/composer UI and the fixed-block library — Slice 4.
- Production hardening (systemd, health checks, multi-instance Redis cache handler) — Slice 5.

### Open decision resolved here
- **API substrate:** raw Odoo `http.Controller` + `make_json_response` + a shared envelope. *Not* OCA `fastapi`/`base_rest`. Rationale: with session-cookie auth we don't need fastapi's DI/JWT story, and the minimal-dependency approach matches project preference. Revisit only if hand-written validation/OpenAPI becomes a real pain in later slices.

## 3. Architecture

```
Browser ──(same-origin, session_id cookie)──► Nginx
                                               ├── /api/v1/*     → Odoo :8069    (website_api REST controllers)
                                               ├── /api/* (other)→ Next.js :3000 (BFF: /api/revalidate, webhooks, health, draft)
                                               ├── /web/image/*  → Odoo :8069    (carve-out, unused in S0)
                                               ├── /payment/*    → Odoo :8069    (carve-out, unused in S0)
                                               └── everything    → Next.js :3000
Next.js (server) ──(forwards session_id)──► Odoo /api/v1/*
Odoo (post-commit) ──(shared-secret POST)──► Next.js /api/revalidate → revalidateTag
```

Same-origin behind Nginx is a hard invariant: it makes the session cookie first-party (SameSite works) and removes the need for permissive CORS.

## 4. Housekeeping (fixes real bugs)

Two bugs confirmed in the current scaffold; both are fixed as part of this slice.

1. **Manifest fails to install.** `__manifest__.py` currently depends on `['website', 'sale', 'event', 'blog']`. `blog` is not a real module (it is `website_blog`), and depending on base `sale`/`event` means the reusable storefront flows aren't available.
   - **Fix:** `depends = ['website_sale', 'website_event', 'website_blog']` (these pull in `sale`, `event`, `website`, `website_blog` transitively). Confirm with `odoo-bin -c odoo.conf -i website_api --stop-after-init`.

2. **Public read on the token table.** `security/ir.model.access.csv` grants `access_jwt_token_public` (empty group = everyone) read on `website_api.jwt_token`.
   - **Fix:** delete the `jwt_token` model (`models/jwt_token.py`), `utils/jwt.py`, and both `jwt_token` ACL rows. All dead under session-cookie auth.

Repo hygiene:
- `git init` at the workspace root.
- `.gitignore`: `odoo.conf`, `data_dir/`, `node_modules/`, `.next/`, `__pycache__/`, `*.pyc`, `.env*`, `.DS_Store`.
- Commit `odoo.conf.example` with placeholder secrets; keep the real `odoo.conf` out of git.

## 5. Data model — `website_api.block_page`

Replace the stub with a model that inherits Odoo's publish mixin so publish + multi-website scoping come from the framework.

```python
class BlockPage(models.Model):
    _name = 'website_api.block_page'
    _inherit = ['website.published.multi.mixin']   # gives website_id, is_published, website_published
    _description = 'Headless CMS Page'

    name = fields.Char(required=True)
    slug = fields.Char(required=True, index=True)
    content_json = fields.Json()   # published block array: [{type, props}, ...]
    # is_published / website_id / website_published come from the mixin
```

- **Uniqueness:** SQL constraint on `(website_id, slug)`.
- **Draft/publish split** (`draft_json` vs `published_json`) is intentionally deferred to Slice 4; Slice 0 serves `content_json` as the single published payload.
- A minimal backend form view (name, slug, website, is_published, content_json) so an admin can create a demo page to exercise the read + revalidation path. Optionally a demo data record.

### Security
- `ir.model.access.csv`: system = full CRUD; `group_website_api_editor` = read/write/create; public = read.
- **`ir.rule`** on `website_api.block_page` for public/portal: domain `[('website_published', '=', True)]`. Table-level ACL is not row-level, so this rule is what actually prevents draft leakage — the controller also filters, defense in depth.

## 6. Auth guard (thin, session-based)

Controllers use `auth='public'`. Verified against Odoo 19 source (`ir_http.py` `_auth_method_public`): when a valid session cookie is present, `request.env.user` is the logged-in user and record rules apply; only when there is no session does it fall back to `base.public_user`. So **no manual JWT/env rebinding is needed.**

The guard (`utils/auth_guard.py`) is a decorator providing:
- `@api_endpoint(auth='public')` — wraps the body with the exception→envelope mapping (§7) and sets request context (§8).
- `@require_user` — rejects the public user (`request.env.user.has_group('base.group_public')`, which is false for portal/`share` users); returns `401` via the envelope. Used later for portal/authenticated endpoints; not used by Slice 0's two endpoints (both tolerate anonymous).
- **CSRF for mutations:** for `POST/PUT/PATCH/DELETE`, require (a) a double-submit CSRF token (value in a non-httpOnly `csrf_token` cookie echoed in an `X-CSRF-Token` header) **and** (b) an `Origin`/`Referer` server-side allowlist check. The `csrf_token` cookie is **seeded by the guard on any safe `GET` when absent** (e.g. `/api/v1/me`), so the SPA always holds a token before its first mutation (Slice 2 is the first to exercise this). Slice 0 has no mutations, but the guard ships with this so later slices can't forget it. Any server-side replay/nonce state the guard or webhooks keep must live in a **shared store (DB/Redis), not per-process memory**, once Slice 5 sets `workers ≥ 2`.

Next.js side:
- Client-side `fetch` to `/api/*` carries the `session_id` cookie automatically (same-origin).
- Server Components / route handlers that call Odoo must **explicitly forward** the incoming request's `session_id` cookie on their fetch, or the call is anonymous.

## 7. Response envelope + exception mapping

`utils/response.py`, standardized on `type='http'` everywhere (never `type='json'`, which re-imposes a JSON-RPC envelope):

```jsonc
// success
{ "data": <payload>, "meta": { "request_id": "…" } }
// error
{ "error": { "code": "not_found", "message": "…", "details": {…} }, "meta": { "request_id": "…" } }
```

- Built via `request.make_json_response(body, status=…, headers=…)`.
- A single decorator wraps every controller body and maps ORM exceptions to status + machine code:
  | Exception | HTTP | code |
  |---|---|---|
  | `AccessError` | 403 | `forbidden` |
  | `MissingError` | 404 | `not_found` |
  | `ValidationError` / `UserError` | 422 | `unprocessable` |
  | `IntegrityError` | 409 | `conflict` |
  | anything else | 500 | `internal` (no traceback leaked) |
- `request_id`: read `X-Request-Id` from Nginx (generated there), echo in `meta` and every log line on the Odoo side.

## 8. Context helper

`utils/context.py`: resolve and apply, before any query, on every request:
- current website via `env['website'].get_current_website()` (host-based),
- `with_company(...)` for the website's company + `allowed_company_ids`,
- current pricelist (unused in Slice 0 but wired so catalog/cart slices inherit the pattern).

Establishing this in Slice 0 means publish/pricelist scoping never silently breaks later.

## 9. Endpoints (Slice 0)

### `GET /api/v1/pages/<slug>`
- Resolves website context, queries `block_page` with `slug=<slug>`; the public `ir.rule` + an explicit `website_published=True` domain filter hide drafts.
- 200 → `{ data: { slug, name, blocks: <content_json> }, meta }`.
- 404 → `not_found` envelope when no published page matches.

### `GET /api/v1/me`
- Returns `{ data: { authenticated: bool, partner: {id, name} | null }, meta }`.
- Proves session-forwarding + env-binding end-to-end (anonymous vs logged-in), with no write surface.

## 10. Rendering + revalidation (Next.js)

- **Route:** an App-Router catch-all (`app/[...slug]/page.tsx`) fetches `GET /api/v1/pages/<slug>` with `next: { tags: ['page:<slug>'] }`, renders 2–3 typed block components (e.g. `Hero`, `RichText`, `Columns`) — enough to prove the block→component render path. Unknown block types render nothing (forward-compatible).
- **ISR:** static with on-demand revalidation by tag; a coarse time-based `revalidate` (e.g. 3600s) as the self-healing fallback.
- **Receiver:** `app/api/revalidate/route.ts` — validates a shared secret (header), calls `revalidateTag('page:<slug>')`. Excluded from the auth/CSRF guard (it is secret-authenticated, server-to-server).

### Odoo → Next.js trigger
- Slice 0 ships **one shared helper**, `utils/revalidate.py::_register_revalidate(tags)`, used by every model that needs revalidation. It registers a **post-commit** callback (`self.env.cr.postcommit.add(...)`) that POSTs the deduped tag set to `/api/revalidate`. **All later slices (1/3/4) MUST call this helper — never inline their own `postcommit.add` lambda** — so Slice 5 can swap the transport for a durable outbox by changing this one function.
- On `block_page` `create`/`write`/`unlink`, call `_register_revalidate({f'page:{slug}'})`.
- **Never** call out from `write()` directly (pre-commit = read-after-write race + couples the ERP write to Next.js availability); the helper enforces post-commit.
- **Dedup** tags within a transaction so a bulk write emits one call, not N.
- The POST is fire-and-forget; failures are logged, not retried. Correctness is guaranteed by the time-based TTL fallback. (A durable outbox/`ir.cron` retry queue is a Slice 5 upgrade — it changes only `_register_revalidate`'s body.)

## 11. Nginx

```nginx
# Only the versioned REST API is Odoo. Every OTHER /api/* path is a Next.js BFF
# route (revalidate receiver, PSP webhooks, draft-mode, health) — no per-route
# carve-out needed. Longest-prefix match makes /api/v1/ win over /api/.
location /api/v1/     { proxy_pass http://127.0.0.1:8069; }   # website_api REST (Odoo)
location /api/        { proxy_pass http://127.0.0.1:3000; }   # all other /api/* → Next.js BFF
location /web/image/  { proxy_pass http://127.0.0.1:8069; }   # Odoo media (carve-out, unused in S0)
location /payment/    { proxy_pass http://127.0.0.1:8069; }   # Odoo native payment (carve-out, unused in S0)
location / {
    proxy_set_header X-Request-Id $request_id;                # correlation id origin
    proxy_pass http://127.0.0.1:3000;                          # Next.js
}
```

> **Routing standard (reconciliation):** `/api/v1/*` → Odoo; **all other `/api/*` → Next.js**. This is the project-wide rule so Next-owned BFF routes (`/api/revalidate`, `/api/webhooks/psp`, `/api/draft/enable`, `/api/health`) need no per-route carve-out. Odoo REST paths always carry the `/api/v1/` prefix.
- Odoo `odoo.conf`: `proxy_mode = True` and forward `X-Forwarded-*` so client IP/scheme and secure-cookie handling are correct. (Full prod hardening is Slice 5.)

## 12. Testing

**Odoo `HttpCase`** (`--test-enable --test-tags website_api`):
- `pages/<slug>` returns a published page; returns 404 for an unpublished/nonexistent slug.
- Draft page is invisible to the public user (record-rule enforced), visible to an editor.
- `/me` returns `authenticated:false` anonymously and the right partner when a session is present.
- Exception mapping: a forced `MissingError`/`AccessError` yields the 404/403 envelope, not an HTML page.

**Next.js e2e** (one test):
- A published page renders its blocks; publishing a change in Odoo (which fires post-commit revalidation) is reflected after `revalidateTag`.

## 13. Definition of done
- `-i website_api --stop-after-init` installs cleanly on the fixed manifest.
- Both endpoints return the standard envelope; drafts never reach the public.
- A Next.js page renders from Odoo content and updates on publish via post-commit revalidation.
- All `HttpCase` tests and the one e2e pass.
- Repo is under git with secrets excluded.

## 14. Risks carried forward (not solved here)
- CSRF, `require_user`, and context helpers ship in Slice 0 but are first *exercised* by later slices — they must be covered by tests when those slices add mutations/auth.
- Revalidation reliability is "best-effort POST + TTL fallback" here; a durable outbox is a Slice 5 item.
- Multi-instance Next.js would need a shared (Redis) cache handler before horizontal scaling — Slice 5.

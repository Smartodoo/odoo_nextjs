# Odoo → Next.js Website

Replace Odoo 19's `website` module with a standalone **Next.js** storefront, keeping **Odoo as the ERP-of-record**. A custom Odoo addon (`website_api`) exposes a versioned REST API; Next.js owns all rendering — catalog, cart, checkout, content pages, blog, events, and a canvas-first page composer.

> **Status:** Slices 0–5 complete and verified — **345 Odoo unit tests, 49 Playwright e2e, 0 failures.** Deploy artifacts under `deploy/` are reviewed but have not yet run on real infrastructure (see `deploy/RUNBOOK.md` §6).

---

## Architecture

```
Browser ──▶ Nginx ──┬─▶ /api/v1/*  ─────────────▶ Odoo 19 (:8069)   REST API (website_api addon)
                    └─▶ everything else ────────▶ Next.js (:3100)   rendering + Next-owned /api/*
```

**Routing standard:** `/api/v1/*` → Odoo; **all other** `/api/*` → Next.js; everything else → Next.js. Keeping Next-owned routes outside `/api/v1/` avoids per-route carve-outs.

### Locked architectural decisions

- **Auth = Odoo's native session cookie.** No JWT. With `auth='public'`, a valid session means `request.env.user` is already the real user and record rules apply.
- **Authorization is enforced by Odoo record rules, never re-derived in Next.js.** No blanket `sudo()` on business records (that is an IDOR). `sudo()` is for infrastructure reads only (e.g. `ir.config_parameter`).
- **Odoo is the pricing oracle.** Money (tax, pricelists, promotions) is never computed in TypeScript — always round-trip a real `sale.order`.
- **REST, `type='http'` only.** Never `type='json'`.
- **ISR revalidation fires post-commit** via a durable outbox drained by an `ir.cron`, never from inside `write()`.
- **Payment:** the charge amount comes from `sale.order.amount_total` (re-read at summary, tx creation, and settle — never the client). Card fields are provider-hosted (PCI SAQ-A). The signature-verified webhook is the **sole** authority to confirm an order. **PSP credentials live in Next.js only.**

See [`docs/architecture.md`](docs/architecture.md) for the one-page system diagram and the four load-bearing flows.

---

## Repository layout

```
odoo-addon/website_api/   The custom Odoo 19 addon — REST controllers, models, security,
                          the 13 typed content blocks, migrations, and seed data.
  controllers/            pages, catalog, cart, checkout, auth, composer, media, blog, events…
  utils/                  response envelope, auth/CSRF guard, revalidation outbox, throttle,
                          checkout projection, HMAC settle guard, block validation…
  models/                 block_page (draft/published split), psp_event, revalidation_outbox…
nextjs-app/               Next 16 App Router frontend + Playwright e2e suite.
  app/                    [[...slug]] pages, shop, cart, login, checkout, api/ (revalidate, psp)
  components/blocks/      renderers for the 13 typed blocks (twin of utils/blocks.py)
  lib/                    odoo client, cart, checkout, psp driver seam, theme, blocks (Zod)
deploy/                   Nginx/systemd/CI examples, OpenAPI spec, RUNBOOK (reviewed, unexecuted)
docs/                     architecture.md, design specs, superpowers specs/plans, walkthroughs
CLAUDE.md                 Deep engineering notes: Odoo 19 API gotchas, slice history, invariants
```

---

## Getting started

### Prerequisites

- **Odoo 19 Community** checkout (this repo develops against a pinned SHA; see `.github/workflows/ci.yml`).
- Python 3.12, PostgreSQL 16.
- Node.js 24, npm.

The Odoo server lives **outside this repo**. Its config includes this workspace's `odoo-addon/` on the addons path and targets a database (e.g. `odoo_nextjs`). Copy `odoo.conf.example` as a starting point.

### 1. Odoo (backend + REST API)

```bash
# From your Odoo checkout, with odoo-addon/ on the addons path:
python3 odoo-bin -c odoo.conf -u website_api --stop-after-init   # install/upgrade the addon
python3 odoo-bin -c odoo.conf                                    # run the dev server (:8069)
```

**Deploy prerequisites** (each is idempotent / one-time — full list in `deploy/RUNBOOK.md`):

- A **chart of accounts** must be loaded or no payment can post:
  `python3 odoo-addon/website_api/tools/load_chart_of_accounts.py`
- `website_api.preview_secret` (Odoo `ir.config_parameter`) must equal `PREVIEW_SECRET` (Next.js) or draft previews fail closed.
- `website_api.revalidate_url` / `revalidate_secret` must be set or the ISR outbox fills without draining (it waits by design).
- `REDIS_URL` must be set for `next build` and every `next start` when running more than one Next instance.

### 2. Next.js (frontend)

```bash
cd nextjs-app
cp .env.example .env.local     # then fill in the values (see below)
npm install
npm run dev                    # http://localhost:3100
```

Key env vars (see `nextjs-app/.env.example` for the full annotated list):

| Var | Purpose |
|-----|---------|
| `ODOO_API_BASE` | Base URL of the Odoo REST API (e.g. `http://127.0.0.1:8069`) |
| `REVALIDATE_SECRET` | Must equal Odoo's `website_api.revalidate_secret` |
| `PSP_DRIVER` | `fake` (offline, default) or `stripe` |
| `PSP_SHARED_SECRET` | Shared secret for the Next→Odoo settle call |
| `PREVIEW_SECRET` | Shared with Odoo `website_api.preview_secret`; signs draft-preview tokens |

> Port **3100**, not Next's default 3000 (which is routinely taken on the dev machine). Odoo's `website_api.revalidate_url` must point at 3100 too.

---

## Testing

Each slice's exit gate is **Playwright e2e + the Odoo unit suite passing, with any bugs fixed**, before the next slice starts.

**Odoo unit suite** (needs the server stopped — it contends for the DB):

```bash
python3 odoo-bin -c odoo.conf -u website_api \
  --test-enable --test-tags /website_api --stop-after-init
# single test: --test-tags /website_api:TestClass.test_method
```

**Frontend e2e** (Playwright manages its own Next server; Odoo must already be running):

```bash
cd nextjs-app && npm run test:e2e
```

---

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — system diagram + load-bearing flows.
- [`CLAUDE.md`](CLAUDE.md) — engineering notes, Odoo 19 API gotchas, and the slice-by-slice history. **Read this before changing anything** — it records hard-won invariants that look like bugs but are not.
- [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md) — deploy order, secret rotation, multi-worker sign-off, and the authoritative list of what has never run in production.
- [`deploy/openapi.yaml`](deploy/openapi.yaml) — the REST API contract.

---

## License

Proprietary — © Smartodoo. All rights reserved.

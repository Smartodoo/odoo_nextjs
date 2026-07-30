# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Goal: replace Odoo 19's `website` module with a standalone **Next.js 15** app, keeping Odoo as a pure backend ERP. A custom Odoo addon (`website_api`) exposes a versioned REST API under `/api/`; the Next.js app owns all rendering (drag-and-drop page builder, eCommerce, blog, events, portal).

Intended deployment: same server, Nginx routes `/api/*` → Odoo (`:8069`), everything else → Next.js (`:3000`). Static pages use ISR with Odoo-triggered revalidation.

## Current state — read before editing

This is **early Phase 1**. Only the addon exists, and it is a scaffold:

- `odoo-addon/website_api/` — directory tree, `__manifest__.py`, `__init__.py` import chains, and `security/` files are real.
- **Every `controllers/*.py`, `models/*.py`, and `utils/*.py` file is a one-line `# stub`.** The imports in the `__init__.py` files already reference these modules, so implementations must keep the expected module/symbol names or the addon will fail to load.
- There is **no `nextjs-app/`** and **no `docs/`** in this workspace yet (the design spec / phase plans referenced in older notes are not present here). This repo is not a git repository.

When implementing a stub, fill in the existing file — do not rename it.

## Repository layout

```
odoo-addon/website_api/
  __manifest__.py            depends on: website, sale, event, blog
  controllers/               REST endpoints (auth, pages, menus, blog, products, cart, events, forms, seo) — all stubs
  models/                    jwt_token.py, website_block.py — stubs
  utils/                     jwt.py, response.py, auth_guard.py — stubs (shared helpers)
  security/                  groups + ir.model.access.csv (real)
  tests/                     empty __init__ only
```

## Odoo environment

The Odoo 19 server lives **outside this workspace** at `/Users/hacenemeziani/Documents/github/odoo19`:

- Server binary: `server/odoo-bin`
- Config: `odoo.conf` — DB `odoo_nextjs` (Postgres user/pass `odoo_nextjs` / `odoo_nextjs_pass`), http port `8069`, `dev_mode = reload,xml`.
- `addons_path` in that config **already includes this workspace's `odoo-addon/`**, so the module is discoverable without symlinking.
- `import odoo` is not available from the global `python3`; run everything through `server/odoo-bin` (ensure its Python dependencies are on the interpreter you invoke it with).

### Commands (run from `/Users/hacenemeziani/Documents/github/odoo19`)

Install the module into the DB:
```bash
python3 server/odoo-bin -c odoo.conf -i website_api --stop-after-init
```

Apply code/data changes (upgrade the module) after edits:
```bash
python3 server/odoo-bin -c odoo.conf -u website_api --stop-after-init
```

Run the module's tests (Odoo runs tests tagged with the module name):
```bash
python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags website_api --stop-after-init
```

Run a single test class/method with the standard Odoo tag syntax (`/module:Class.method`):
```bash
python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestClass.test_method --stop-after-init
```

Start the dev server (auto-reloads Python and XML thanks to `dev_mode`):
```bash
python3 server/odoo-bin -c odoo.conf
```

## Architecture conventions

**REST, not JSON-RPC.** Controllers use `http.Controller` routes under `/api/` with `type='http'` (or `type='json'` where a JSON body is expected), `auth='public'`, and explicit CORS handling — the point of the addon is a clean, versioned REST surface for a separate frontend, not Odoo's default web endpoints.

**Auth is JWT (HS256, stdlib only — no PyJWT dependency).** Design: short-lived access token (~15 min) + refresh token (~7 days), delivered as httpOnly cookies. `utils/jwt.py` holds encode/verify; `utils/auth_guard.py` is the decorator/guard that protects routes; the `website_api.jwt_token` model persists/tracks tokens.

**Shared response shape.** `utils/response.py` is the single place that builds HTTP/JSON responses (success + error envelopes, status codes, CORS headers). Controllers should return through it rather than hand-rolling `Response` objects, so the API stays consistent.

**Models** (note: `_name` uses dotted `website_api.*`, which is what `security/ir.model.access.csv` grants against — the model name differs from the file name):
- `website_api.jwt_token` (`models/jwt_token.py`) — token records.
- `website_api.block_page` (`models/website_block.py`) — block/section data for the drag-and-drop page builder.

**Security.** `security/website_api_security.xml` defines the `website_api.group_website_api_editor` group. `ir.model.access.csv` gives: system admins full CRUD, the editor group read/write/create on `block_page`, and public read-only access to both models. Any new model needs a matching access line here.

# Slice 5 — Portal READ + Productionize

**Date:** 2026-07-31
**Status:** Draft for review
**Project:** Odoo 19 headless — Next.js frontend + `website_api` Odoo addon
**Depends on:** Slice 0 (envelope, auth guard, `@require_user`, context helper, post-commit revalidation, Nginx skeleton), Slice 1 (keyset pagination + filter grammar), Slice 2 (`sale.order` cart/quote), Slice 3 (`payment.transaction`/`account.move` from checkout). Reads records the earlier slices create.
**Blocks:** nothing (final slice; this is the go-live gate).

## 1. Purpose

When this slice is done a logged-in customer can view their own order history, quotations, and invoices (including PDF downloads) through the Next.js frontend, with authorization enforced **entirely by Odoo record rules** — never re-derived in TypeScript — and the whole system is production-hardened: multi-worker Odoo behind a locked-down `odoo.conf`, systemd-managed processes with memory limits and health checks, a **durable** revalidation outbox drained by `ir.cron` (replacing Slice 0's fire-and-forget POST), a shared Redis ISR cache that makes Next.js horizontally scalable, end-to-end `X-Request-Id` observability, a scripted expand/contract deploy choreography across the `/api/v1` compatibility boundary, and CI that validates both runtimes against a single published OpenAPI contract so they cannot silently drift.

## 2. Scope

### In scope
- Portal READ endpoints (all `@require_user`): sales-order history, quotations, invoices/credit-notes, and invoice/order **PDF** download — each returning only the authenticated partner's documents.
- Authorization proven to come from Odoo's portal `ir.rule`s (cited §4), with cross-partner **denial** tests.
- `odoo.conf` productionization: `workers ≥ 2`, `proxy_mode = True`, `list_db = False`, drop `dev_mode`, memory limits; Nginx block of `/web/database/*`; secrets via env + a rotation procedure for the three shared secrets.
- Process/ops: systemd units (Odoo + Next.js) with auto-restart, log rotation, memory caps; health endpoints + Nginx upstream checks; host-separation guidance; the workspace-path quoting hazard.
- Durable revalidation **outbox** table drained by `ir.cron` (coalesce/dedup, idempotent, retried), TTL as backstop.
- Shared **Redis `cacheHandler`** for Next.js as the prerequisite for horizontal scaling and cross-deploy ISR persistence.
- Observability: structured logging keyed on `X-Request-Id` on both runtimes; confirm no traceback leaks (reusing Slice 0's centralized mapping).
- Deploy choreography (expand/contract, scripted order, `-u` upgrade downtime handling) and CI + OpenAPI contract with generated TS types validated in CI.

### Out of scope (deferred / not applicable)
- Any portal **writes** (reorder, cancel, pay-an-open-invoice, profile edit). Portal is read-only here; a "pay open invoice" flow would reuse Slice 3's PSP path and is a post-1.0 item.
- Ticketing/tasks/subscriptions portal surfaces (`project`, `helpdesk`, `sale_subscription`) — not in the ERP scope.
- New commerce logic — owned by Slices 1–3; new content types — Slice 4.
- Kubernetes/orchestrator specifics. This slice targets systemd on 1–2 hosts + optional Redis; the Redis `cacheHandler` makes k8s a later lift-and-shift, not a rewrite.

### Open decisions resolved here
- **Revalidation durability:** a **custom `website_api.revalidation_outbox` table drained by `ir.cron`**, not OCA `queue_job`. Rationale: one small table + one cron is a far smaller operational surface than adding a job runner, and it is enough for CMS-scale revalidation volume. `queue_job` remains a drop-in upgrade if fan-out grows (interface is "enqueue (model,res_id,tag)").
- **Horizontal scale prerequisite:** a shared Redis `cacheHandler` is **mandatory before running >1 Next.js instance**. The default filesystem ISR cache is per-process, so a single revalidate webhook only invalidates the one instance it lands on — stale reads on every other instance. Until Redis is wired, Next.js runs **single-instance** (scale Odoo workers, not Next processes).
- **Upgrade downtime:** default is a **standby Odoo instance + Nginx upstream cutover after health checks** for zero-downtime `-u`; a short maintenance window (503 page) is the documented fallback for the first release.
- **Host topology:** Odoo and Next.js **should run on separate hosts** in production to remove the shared-fate SPOF (a `next build` cannot starve Odoo of RAM). Same-host with cgroup memory caps is the acceptable MVP.

## 3. Architecture

Portal reads are the same session-cookie-forwarding pattern as Slice 0, with `@require_user` instead of `auth='public'`. The productionization work sits *underneath* every slice — it changes deployment, not the API contract.

```
Browser ──(session_id cookie, same-origin)──► Nginx  ($request_id minted here)
   │                                            ├── /web/database/*  → 403 (blocked)
   │                                            ├── /api/*           → Odoo :8069  (X-Request-Id, X-Forwarded-*)
   │                                            ├── /web/health      → Odoo :8069  (upstream check)
   │                                            ├── /web/image|report,/payment/* → Odoo :8069
   │                                            └── everything else  → Next :3000  (incl. /api/health, /api/revalidate)
   │
Next.js (server island) ──(forwards session_id + X-Request-Id)──► Odoo /api/v1/portal/*
   │                                                                  │  env.user = portal user
   │                                                                  ▼  record rules filter to own docs
Odoo write (any model with ISR-visible content)
   └─► post-commit hook enqueues row in website_api.revalidation_outbox
              ▲                                   │
   ir.cron (every ~30–60s) ──drains, coalesces, POSTs /api/revalidate──► Next revalidateTag ──► Redis cacheHandler
                                                                                                    (shared across N Next instances)
```

Reused Slice 0 primitives, unchanged: the `{data,meta}`/`{error,meta}` envelope, the ORM-exception→HTTP decorator, `@require_user`, `utils/context.py`, the `X-Request-Id` echo, and the `revalidateTag` receiver. This slice makes the receiver's *producer* durable and the receiver's *consumer* (ISR cache) shared.

## 4. Data model

### Odoo models read (never written) by portal endpoints

| Model | Read as | Rows returned | Authorizing `ir.rule` (verified) |
|---|---|---|---|
| `sale.order` | `env.user` (portal) | own confirmed orders (`state='sale'`) / quotations (`state in ('draft','sent')`) | `sale.sale_order_rule_portal` — `addons/sale/security/ir_rules.xml:24` |
| `sale.order.line` | `env.user` | lines of own orders | `sale.sale_order_line_rule_portal` — `addons/sale/security/ir_rules.xml:35` |
| `account.move` | `env.user` | own posted customer invoices/refunds | `account.account_invoice_rule_portal` — `addons/account/security/account_security.xml:247` |
| `account.move.line` | `env.user` | lines of own invoices | `account.account_invoice_line_rule_portal` — `addons/account/security/account_security.xml:254` |

The two load-bearing domains, verified verbatim:

- **Orders/quotations** (`ir_rules.xml:27`): `[('partner_id','child_of',[user.commercial_partner_id.id])]`, group `base.group_portal`, `perm_read=True`, `perm_create=False`. `child_of` the *commercial* partner is why a company's portal contacts see the company's documents — this is the intended tenancy, not a bug; don't "tighten" it in Next.js.
- **Invoices** (`account_security.xml:250`): `[('state','not in',('cancel','draft')), ('move_type','in',('out_invoice','out_refund','in_invoice','in_refund')), ('partner_id','child_of',[user.commercial_partner_id.id])]`. Draft/cancelled invoices are **invisible to portal by rule** — the endpoint need not (and must not rely on) filtering for that itself; the rule is the boundary.

These rules apply because `@require_user` runs under `auth='public'` and the session cookie makes `request.env.user` the real portal user (`ir_http.py:269` `_auth_method_public`); `_auth_method_user` (`ir_http.py:259`) is the same predicate `@require_user` mirrors — it rejects `base.public_user`. **No `sudo()` anywhere in the read path.** The moment a query is `sudo()`-ed, record rules are bypassed and tenancy is lost — this is the single most important invariant of the slice.

Field selection (whitelist, oracle-authoritative amounts read straight from stored fields — no TS math, per the pricing lock):
- `sale.order`: `id, name, state, date_order, amount_untaxed, amount_tax, amount_total, currency_id.name, order_line{product_id.display_name, product_uom_qty, price_unit, price_subtotal, price_total}`. Amount fields verified: `amount_tax`/`amount_total` `sale_order.py:232-233`; states `sale_order.py:27-30`.
- `account.move`: `id, name, state, payment_state, invoice_date, invoice_date_due, amount_total, amount_residual, currency_id.name`. Verified: `amount_total` `account_move.py:545`, `amount_residual` `:550`, `invoice_date` `:366`, `payment_state` `:591` with selection `not_paid/in_payment/paid/partial/reversed` (`:48-52`).

### New `website_api` model: durable revalidation outbox

```python
class RevalidationOutbox(models.Model):
    _name = 'website_api.revalidation_outbox'
    _description = 'Durable ISR revalidation queue'
    _order = 'id'

    tag        = fields.Char(required=True, index=True)   # e.g. 'page:about', 'product:42'
    model_name = fields.Char(index=True)                  # source model (for coalescing/debug)
    res_id     = fields.Integer(index=True)
    state      = fields.Selection([('pending','Pending'),('done','Done'),('failed','Failed')],
                                  default='pending', index=True, required=True)
    attempts   = fields.Integer(default=0)
    last_error = fields.Text()
    create_date_idx = None  # rely on framework create_date
```
- **Unique partial constraint** on `tag WHERE state='pending'` (Postgres partial unique index via `_sql_constraints` / `init`) so re-enqueuing an already-pending tag is a no-op coalesce, not a duplicate.
- **ACL:** system RW only; `group_website_api_editor` no access; **public/portal: none**. This table is internal plumbing — it must never be reachable from `/api/v1`.
- No `ir.rule` needed (no non-system group has table access).

## 5. Endpoints

All under `@require_user` (returns `401 unauthorized` envelope for the public user) and wrapped by the Slice 0 exception decorator. Pagination reuses Slice 1's **keyset** pattern (`?limit=&cursor=`), never OFFSET. `type='http'`, `make_json_response`.

For **detail** endpoints, a non-owned id is normalized to **`404 not_found`** rather than `403`: browsing another partner's id under record rules raises `MissingError`/`AccessError`, and returning 404 (not 403) avoids confirming the document exists → defeats id enumeration. **List** endpoints need no special handling — record rules simply omit non-owned rows.

### `GET /api/v1/portal/orders`
- Auth: `require_user`. Query: `?limit&cursor&state=confirmed` (default confirmed = `state='sale'`).
- Wraps `request.env['sale.order'].search([('state','=','sale')], order='date_order desc, id desc', limit=…)` — the portal rule (`ir_rules.xml:24`) is ANDed automatically; **no `partner_id` clause is written by us**.
- 200 → `{ data: { items:[{id,name,state,date_order,amount_total,currency}], next_cursor }, meta }`.

### `GET /api/v1/portal/orders/<int:id>`
- `env['sale.order'].browse(id)` then `.read(whitelist)`; record rule raises on non-owned → **404**.
- 200 → full order + `order_line` (whitelisted). All money is Odoo's, echoed as strings/decimals as returned.

### `GET /api/v1/portal/quotations`
- Same as orders with `state in ('draft','sent')`. Separate endpoint (not a query flag on orders) so the frontend can cache/label them distinctly.

### `GET /api/v1/portal/invoices` and `GET /api/v1/portal/invoices/<int:id>`
- Wraps `env['account.move'].search([('move_type','in',('out_invoice','out_refund'))], order='invoice_date desc, id desc', limit=…)`. Draft/cancel exclusion + partner scoping come from `account_invoice_rule_portal` (`account_security.xml:247`) — **not** from our domain.
- Detail 200 → `{id,name,payment_state,invoice_date,invoice_date_due,amount_total,amount_residual,currency, lines[…]}`; non-owned/draft → **404**.

### `GET /api/v1/portal/invoices/<int:id>/pdf`  and  `GET /api/v1/portal/orders/<int:id>/pdf`
- **Access-check-then-sudo-render**, mirroring Odoo's own portal `_show_report` (`addons/portal/controllers/portal.py:1010`):
  1. `rec = env['account.move'].browse(id)` and force a rule-checked read (e.g. `rec.check_access('read')` / trigger a field read) **as the portal user** → raises on non-owned (→ 404).
  2. Only then render sudo: `pdf, _ = env['ir.actions.report'].sudo()._render_qweb_pdf('account.report_invoice_with_payments', rec.ids)[0]`.
  - `sudo()` on the render is **required** because the invoice report action is group-gated to `account.group_account_invoice`/`group_account_readonly` (`account_report.xml:17`), which portal users lack — but it is only reached *after* the record-rule check has authorized this exact record. `_render_qweb_pdf(report_ref, res_ids=None, data=None)` verified at `ir_actions_report.py:1023`.
  - Order PDF uses report `sale.report_saleorder` (`addons/sale/report/ir_actions_report.xml:8`).
- Response: `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="…"`, `Cache-Control: private, no-store` (contains personal data — never cached by Nginx or the CDN).

### `GET /api/health` (Next.js) — `app/api/health/route.ts`
- Returns `{status:'ok', commit:<git sha>, ts}`; `no-store`. Nginx upstream check for the Next pool. It does **not** call Odoo (a Next-liveness probe must not fail because Odoo is down; shared-fate is exactly what health checks exist to distinguish).
- Odoo liveness reuses the built-in **`GET /web/health`** (`addons/web/controllers/home.py:178`, `auth='none'`, `save_session=False`, `Cache-Control: no-store`, `?db_server_status=1` optionally probes PG).

## 6. Frontend / rendering

**Every portal surface is a client island / dynamic server fetch — none of it is ISR.** It is per-customer, authenticated data; baking it into a static cache would cross customers. This is the same "personalized ⇒ never ISR" rule from the locked decision, applied to history pages.

| Surface | Mode | Why |
|---|---|---|
| `/account/orders`, `/account/invoices`, `/account/quotations` (lists + detail) | **Server Component with `cache: 'no-store'`, forwarding `session_id`** (or client island fetching `/api/v1/portal/*`) | Per-partner; authorization lives in Odoo; must never be statically cached. Response carries `Cache-Control: private, no-store`. |
| PDF download link | Direct browser GET to `/api/v1/portal/invoices/<id>/pdf` | Streamed from Odoo; not cached. |

- **No `revalidateTag` for portal data** — there is nothing shared to invalidate. Revalidation tags in this slice are only for the *public* ISR surfaces (pages/products/blog) that Slices 0/1/4 own; Slice 5 just makes their delivery durable and multi-instance-correct.
- **Nginx cache correctness (hard invariant):** any response bearing the `session_id` cookie or `Cache-Control: private` is `proxy_no_cache`/`proxy_cache_bypass`. Portal responses always carry both — a misconfigured cache here is a cross-customer data leak, so it is an explicit test (§8).
- The frontend renders totals/taxes/`payment_state` **exactly as returned**; no client-side recomputation, formatting-only (currency symbol from `currency_id.name`).

## 7. Security

- **Authorization = Odoo, not Next.js.** The portal endpoints write **no** partner/tenant clause. Correct-partner scoping is 100% the four `ir.rule`s in §4. Next.js must never receive a `partner_id` from the client and use it in a query — the only identity that matters is the session cookie it forwards. Any code path that `sudo()`s a portal *read* is a tenancy-break bug and is banned by review + test.
- **Anti-enumeration:** detail/PDF endpoints collapse `AccessError`/`MissingError` to `404` (existence not disclosed). List endpoints leak nothing (omission).
- **PDF path:** sudo is confined to the *render* step, gated behind a rule-checked read of the specific record (the exact `_show_report` shape Odoo ships). Never render a report from a client-supplied id without the preceding as-user access check.
- **CSRF:** portal endpoints are all GET (safe, no CSRF token required). If a portal write is ever added it MUST go through Slice 0's double-submit + Origin/Referer guard.
- **Multi-worker cache invariant (the `workers ≥ 2` footgun):** Slice 0's CSRF is **double-submit cookie** = stateless, so it is safe across workers. But any *stateful* in-memory structure from earlier slices — a rate-limit counter, a webhook-nonce set, a replay cache — is **per-worker** once `workers ≥ 2` and silently stops working. Audit for these before flipping workers; move each to a shared store: PSP webhook idempotency is already DB-backed (`payment.transaction` unique on the PSP intent id, Slice 3) so it is correct; rate limiting, if present, moves to Redis or an `ir.config_parameter`/DB counter. This is called out as a release-gating checklist item.
- **`list_db=False` + block `/web/database/*`** removes the DB-manager attack surface; `dev_mode` dropped (dev_mode disables template caching and exposes reload behavior).
- **Secrets** live in the systemd unit's `EnvironmentFile=` (mode 0600), never in git (Slice 0's `.gitignore` already excludes `.env*`/`odoo.conf`). Three shared secrets exist and get a documented **rotation procedure**:
  1. **Revalidate secret** (Odoo→Next `/api/revalidate`): support **two** valid values at once — Next accepts `REVALIDATE_SECRET` *or* `REVALIDATE_SECRET_PREV`; rotate = set new as primary, keep old as prev for one deploy, then drop prev. Zero-downtime.
  2. **PSP webhook secret:** rotate in the PSP dashboard; the webhook route (Slice 3) verifies against current + previous during the overlap window; unchanged endpoints.
  3. **Odoo↔Next server-to-server key** (if used for privileged internal calls): same dual-value overlap rotation.
  Rotation is a scripted, logged runbook; all three are independent so one can rotate without touching the others.

## 8. Testing

**Odoo `HttpCase`** (`--test-tags website_api`), with fixtures: partner A (portal user), partner B (portal user), an order + invoice for each.
- **Positive:** A's `GET /portal/orders` returns A's order; `/portal/invoices` returns A's posted invoice; PDF endpoint returns `application/pdf`.
- **Cross-partner DENIAL (the core tests):**
  - A `GET /portal/orders/<B_order_id>` → **404** (record rule; existence hidden).
  - A `GET /portal/invoices/<B_invoice_id>` → **404**.
  - A `GET /portal/invoices/<B_invoice_id>/pdf` → **404** (proves the pre-render access check fires *before* the sudo render — a regression here would leak B's PDF).
  - A's `/portal/orders` list **does not contain** any of B's ids.
- **Draft invisibility:** a `draft` invoice for A is absent from A's list and 404 on detail (rule `account_security.xml:247`).
- **Public denial:** no session cookie → every `/portal/*` → **401 unauthorized** (`@require_user`).
- **No-sudo guard:** a test asserting the list endpoint returns 0 rows when the record rule would exclude everything (i.e., proving we didn't accidentally `sudo()`).
- **Outbox:** enqueue same tag twice in one transaction → one `pending` row (coalesce); cron drain marks `done`; a POST failure increments `attempts`/sets `failed` and is retried (not lost); TTL still refreshes if the outbox is down.
- **Health:** `/web/health` returns `{status:'pass'}`.

**Next.js e2e (Playwright, via docker-compose Odoo+PG+Next):**
- Logged-in user sees their orders/invoices; a second user in a second browser context sees a **disjoint** set (no bleed).
- Portal response carries `Cache-Control: private, no-store` and is **not** served from Nginx cache on a second request (assert via response headers / cache-status).
- PDF link downloads a PDF for own invoice; direct-URL to a foreign invoice id → 404.
- `/api/health` returns ok while Odoo is stopped (liveness independent of Odoo).

**CI (path-filtered):**
- On `odoo-addon/**` change: Odoo lint + the `HttpCase` suite against a Postgres service container.
- On frontend change: Next lint + unit + type-check.
- On either: **contract validation** — assert live addon responses match the published JSON-Schema (below); assert the generated TS types compile against the frontend. A drift fails CI.
- Full docker-compose (Odoo+PG+Next) spun up for the Playwright e2e.

## 9. Definition of done

- All portal endpoints live, `@require_user`, returning **only** the caller's documents, with authorization proven to come from the cited `ir.rule`s and **zero** `partner_id` filtering in our code and **zero** `sudo()` in read paths.
- Every cross-partner denial test (list omission, detail 404, PDF 404, public 401) passes.
- `odoo.conf` productionized: `workers ≥ 2`, `proxy_mode=True`, `list_db=False`, `dev_mode` removed, memory limits set (verified current dev values were `proxy_mode=False`/`list_db=True`/`workers=0`/`dev_mode=reload,xml` at `odoo.conf:12,20,21,29` — all flipped); Nginx returns 403 for `/web/database/*`; the multi-worker cache audit is signed off.
- systemd units for Odoo and Next.js: auto-restart (`Restart=always`), journald log rotation, `MemoryMax=` caps so `next build` cannot OOM Odoo; both health endpoints wired as Nginx upstream checks; separate-host topology documented (and used, or cgroup caps in place if co-hosted).
- Revalidation is durable: post-commit enqueues into `website_api.revalidation_outbox`; `ir.cron` drains/coalesces/retries idempotently; TTL backstop retained; the Slice 0 fire-and-forget POST is removed.
- Redis `cacheHandler` configured; a revalidate against one Next instance is observed on **all** instances; ISR cache survives a redeploy. (If not deploying Redis yet, Next runs single-instance and this is explicitly recorded.)
- `X-Request-Id` minted at Nginx, forwarded to both runtimes, present in structured logs on each side and in every error envelope; a forced 500 leaks no traceback (Slice 0 mapping confirmed under `workers ≥ 2`).
- OpenAPI/JSON-Schema for `/api/v1` published as the single source of truth; TS types generated from it; CI validates both runtimes against it.
- Deploy runbook exists and has been rehearsed once: expand/contract order, scripted step sequence, `-u` upgrade via standby + Nginx cutover after `/web/health` passes (or documented maintenance-window fallback).
- Secret-rotation runbook exists for all three shared secrets, each with dual-value overlap.

**Path quoting hazard (must be resolved before writing units/scripts):** the workspace path `…/github/R & D/odoo_nextjs` contains a **space** and an **`&`**. systemd `ExecStart` does not run a shell (so `&` won't background), but unquoted spaces still split arguments and `WorkingDirectory`/`ExecStart` paths must be quoted; Docker `-v` bind mounts and any `bash` backup/deploy script will mis-parse both characters. **Resolution:** deploy from a clean path with no spaces/specials (e.g. addon at `/srv/website_api`, frontend at `/srv/odoo_nextjs_web`) rather than relying on quoting; if the source path must be kept, every unit/mount/script quotes it and is tested. Flagged as a release blocker for the ops files, not left implicit.

## 10. Risks carried forward

- **Redis `cacheHandler` is a hard gate on horizontal Next scaling.** Adding a second Next instance *without* it silently serves stale portal-adjacent public pages after a revalidate. The DoD records single-vs-multi instance explicitly so no one scales past 1 by accident.
- **`commercial_partner_id` + `child_of` tenancy is broader than "one user".** All contacts under a commercial partner see its documents. Correct for B2B, but confirm it matches the business's expectation before go-live; narrowing it is a *rule* change (Odoo), never a Next.js filter.
- **`sudo()` creep in the PDF path.** The render must stay sudo but the access check must stay as-user and stay *first*. Any refactor that reorders or widens sudo re-opens cross-partner PDF leakage — kept honest only by the §8 PDF denial test; keep that test.
- **Upgrade window.** Standby + cutover is speced but adds a second Odoo instance's operational cost; the first release may ship with the maintenance-window fallback. Long-migration `-u` runs (schema changes) can exceed a "short" window — measure on a prod-sized DB copy before committing to a window length.
- **Outbox growth / poison rows.** A permanently-failing tag (Next endpoint gone) must cap attempts and stop retrying (→ `failed`, alert) rather than spin the cron forever; the TTL still self-heals the actual cache. Needs a small retention/vacuum cron for `done` rows.
- **Health-check semantics.** `/api/health` intentionally does not probe Odoo; a "both up but can't talk" partial failure won't show in liveness — it must be caught by synthetic e2e monitoring, noted as a post-1.0 observability add.


---

## Reconciliation resolutions (2026-07-31, applied post cross-slice review)

These decisions are **authoritative** and override any contradictory statement earlier in this document.

1. **Dependency reference fix:** the checkout produces `payment.transaction` / `account.payment` (Slice 3), **not** `account.move`. Correct the "Depends on" line accordingly.
2. **Invoice producer:** `account.move` records read by `/api/v1/portal/invoices` are produced by standard Odoo back-office invoicing (documented in Slice 3), not by the headless checkout. The portal endpoint only *reads* posted customer invoices, scoped by Odoo record rules.
3. **Nginx is already standardized:** adopt the project rule "`/api/v1/*` → Odoo, all other `/api/*` → Next" (defined in Slice 0). No per-route carve-out enumeration is needed; optionally block `/api/v1/internal/*` from external origins as defense-in-depth.
4. **Durable revalidation = one swap:** making revalidation durable means changing only the body of Slice 0's `_register_revalidate(tags)` helper (to an outbox table drained by `ir.cron` / `queue_job`). Slices 1/3/4 already call the helper, so no call-site changes are needed.
5. **Multi-worker state:** when setting `workers ≥ 2`, move any in-memory rate-limit / CSRF-replay / PSP-nonce state to a shared DB/Redis store (ties to Slice 3 resolution #4).

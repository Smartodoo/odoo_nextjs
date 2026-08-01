# Deploy and operations runbook

For the Odoo 19 + Next.js storefront. Read the last section first — it is the
honest list of what has never been executed.

## 1. Prerequisites — both blocking, plus two from Slice 5b

1. **A chart of accounts must be loaded** or no payment can post. Run
   `odoo-addon/website_api/tools/load_chart_of_accounts.py` once per database
   (idempotent). Odoo's own auto-load silently never arms when several modules
   install in one `-i` batch, which is how a database ends up with `account`
   installed and zero `account_account` rows.
2. **`website_api.preview_secret` (Odoo) must equal `PREVIEW_SECRET` (Next)**
   or draft previews fail closed with 503.
3. **`website_api.revalidate_url` and `website_api.revalidate_secret` must be
   set** or the outbox fills without draining. This is safe by design — the
   cron logs "revalidation not configured; N tags waiting" and does NOT burn
   retry attempts — but every public page is stale-until-TTL until they are.
4. **`REDIS_URL` must be set for `next build` AND every `next start`** when
   more than one Next instance runs. Unset, the config silently falls back to
   the per-process ISR cache and a revalidate purges only the instance it
   lands on — the exact multi-instance staleness the cache handler removes.
   The build must see it too: the prerendered entries have to land in Redis,
   not in `.next/cache`.

## 2. Expand/contract deploy order

Additive Odoo changes ship first (`-u website_api`), then the Next build;
removals only after every consumer has shipped. `/api/v1` is the
compatibility boundary — a shape change is a NEW field, never a repurposed
one. `deploy/openapi.yaml` + `npm run check:contract` (against the upgraded
Odoo, before cutting Next over) is the drift check.

## 3. Zero-downtime `-u`

1. Start a standby Odoo on the upgraded code, same database.
2. Run `-u website_api --stop-after-init` from the standby host.
3. Health-check `/web/health`, then run `npm run check:contract` against it.
4. Cut the Nginx upstream over; retire the old process.

**Fallback for the first release: a maintenance window with a 503 page.**
Measure the migration on a production-sized database copy before committing
to a window length — a long `-u` can exceed any "short" window.

## 4. Secret rotation — three independent secrets

Each rotates alone; none requires touching the others.

| Secret | Where it lives | Overlap mechanism |
|---|---|---|
| Revalidate | `website_api.revalidate_secret` (Odoo) + `REVALIDATE_SECRET` (Next) | `REVALIDATE_SECRET_PREV` — the route accepts both during the window (`app/api/revalidate/route.ts`) |
| PSP webhook | PSP dashboard + `PSP_WEBHOOK_SECRET` (Next only — Odoo holds no PSP secrets) | The PSP signs with the new key after dashboard rotation; providers publish their own overlap behaviour — follow it |
| Odoo↔Next settle HMAC | `website_api.psp_shared_secret` (Odoo) + `PSP_SHARED_SECRET` (Next) | None in code: rotate during a quiet window. `hmac_guard.py` fails closed on an unset secret, so a mismatch rejects settles until both sides agree — the PSP retries cover the gap |

Revalidate rotation procedure:
1. Generate the new value. Set `REVALIDATE_SECRET=new`,
   `REVALIDATE_SECRET_PREV=old` in Next's env; restart Next.
2. Set `website_api.revalidate_secret = new` in Odoo.
3. After one cron interval (a successful drain proves the new value works),
   remove `REVALIDATE_SECRET_PREV`; restart Next.

## 5. Multi-worker sign-off (Slice 5b Task 8 — executed 2026-08-01)

- **Inspection:** `grep` over the addon for module-level mutable bindings,
  `threading.Lock`, `lru_cache` and `global` — zero matches. The known former
  offender (`utils/throttle.py`'s dict) is a table since 5b; PSP webhook
  dedup, HMAC nonces and CSRF were already DB-backed or stateless.
- **Cross-process throttle probe** (`deploy/scripts/throttle-probe.sh`): six
  wrong-password attempts spread round-robin across TWO Odoo processes on one
  database answered `401 401 401 401 401 403`, the 403 carrying
  `login_throttled`, with `failures = 5` in `website_api_login_attempt`. The
  old per-process dict could never produce that shape — five attempts split
  two ways never reach the cap anywhere.
- **Why the first measurement used two processes, not `workers = 2`:** Odoo's
  prefork does not serve requests on the macOS dev machine. Two independent
  processes sharing one database prove the same property by a strictly harder
  test. **Superseded the same day:** the compose shakedown (below) booted real
  prefork on Linux and repeated the probe across its two `WorkerHTTP`
  children — `401 ×4 then 403 login_throttled` (one failure pre-burned),
  `failures = 5` in the shared table.
- **Full e2e suite:** 47/47, three consecutive runs. The gate's repeated runs
  also flushed out two real concurrency bugs, both fixed and regression-
  tested: the settle boundary swallowing Postgres retry exceptions
  (`controllers/psp_internal.py`) and the CSRF cookie seed race
  (`lib/api.ts`).

## 5b. Compose shakedown (executed 2026-08-01, `deploy/shakedown/`)

A Linux stack shaped like production — Postgres, Redis, prefork Odoo
(`workers = 2`, `proxy_mode`), a built Next.js, the real
`deploy/nginx.conf.example` (hostname-substituted only) in front. Observed:

- `nginx -t` PASSES; every routing rule behaved live: `/`→Next, `/api/v1/*`→
  Odoo, `/api/health`→Next 200, `/web/health`→Odoo 200,
  `/web/database/manager`→403, `/api/v1/internal/`→403 for a non-loopback
  caller (defence-in-depth observed, not assumed).
- **The `(?!_next)` exclusion is now asserted live** (a gap carried since
  Slice 4): a `/_next/static/*` chunk served by Next with the right MIME;
  `/website_blog/static/...` proxied to Odoo.
- `limit_req` on `/api/v1/auth/`: 12 rapid POSTs → 6 through, 6× 429.
- **Prefork serves**: two `WorkerHTTP` alive, health 200, throttle shared
  across them.
- **The outbox delivered through the real cron**: rename → pending rows →
  cron POST → purge → new name through nginx in ~15 s, zero test scaffolding.
- **Request-id correlation end-to-end**: an Odoo business log line carried
  the nginx-minted id. Note werkzeug ACCESS lines always show `-` — they are
  emitted after the request unbinds; correlate on in-dispatch lines.
- **Finding: `log_format` is not an Odoo 19 option.** It is stored unparsed
  and ignored. The prod config now ships `log_config = /etc/odoo/
  log_config.json` (dictConfig; formatter `defaults` keep pre-addon lines
  alive). The original instruction would have shipped silently.
- **Finding: the throttle probe's hardcoded Origin made it vacuous** against
  any database whose allowlist differs — six attempts read as throttled while
  the counter stayed at zero. `ORIGIN=` is a parameter now.

## 6. What is NOT verified — read before first deploy

Updated after the compose shakedown (§5b). Now verified: `nginx -t` plus live
routing behaviour of every location block; `systemd-analyze verify` on both
units (in a container, with host binaries stubbed); `actionlint` clean on the
CI workflow; a real Linux `workers = 2` boot with the throttle, the outbox
cron, and request-id correlation all observed through the stack.

Still NOT verified:

- **CI has never executed on a real runner** — actionlint proves syntax, not
  behaviour. Pin the Odoo checkout to a SHA during the shakedown PR.
- **The systemd units have never supervised a real boot** — `verify` is
  static; restart behaviour, `MemoryMax` pressure and `ProtectSystem=strict`
  interactions are unobserved.
- **TLS, real DNS and a WAN client** — the shakedown speaks plain HTTP on
  localhost.
- **A production-sized `-u` migration window** — measure on a database copy
  before promising a window length.
- **`workers = 4` under real load** — the shakedown proves correctness at
  `workers = 2`, not capacity.

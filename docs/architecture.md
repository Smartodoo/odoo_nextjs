# Technical architecture — Next.js × Odoo

One origin, two runtimes: Odoo 19 CE is the ERP-of-record behind a versioned
REST API; Next.js 16 owns all rendering. Nginx splits the path space —
`/api/v1/*` (plus Odoo-served assets) to Odoo, everything else to Next.

Updated 2026-08-02, after the themes slice. The authoritative decision log is
[`superpowers/specs/2026-07-31-roadmap.md`](superpowers/specs/2026-07-31-roadmap.md);
operational detail lives in [`../deploy/RUNBOOK.md`](../deploy/RUNBOOK.md).

```
                                      ┌──────────────────────────┐
                                      │         BROWSER          │
                                      │  static HTML + islands   │
                                      │  (session cookie lives   │
                                      │   here, HttpOnly)        │
                                      └────────────┬─────────────┘
                                                   │ one origin
                                      ┌────────────▼─────────────┐
                                      │          NGINX           │
                                      │  mints X-Request-Id      │
                                      │  limit_req on /auth/     │
                                      │  never caches cookies    │
                                      └───┬──────────────────┬───┘
                 /api/v1/*  → Odoo        │                  │   everything else → Next
                 (+ /web/image, /web/health,                  │   (incl. all other /api/*:
                  /<addon>/static/*)      │                  │    revalidate, psp, health)
                                          │                  │
┌─────────────────────────────────────────▼──┐   ┌───────────▼──────────────────────────────┐
│                ODOO 19 CE :8069            │   │              NEXT.JS 16 :3100            │
│         custom addon: website_api          │   │                App Router                │
│                                            │   │                                          │
│  @api_endpoint guard                       │   │  ┌────────────────────────────────────┐  │
│   ├ session auth (native cookie)           │   │  │ ISR PAGES (cached, tagged)         │  │
│   ├ CSRF double-submit + Origin            │   │  │  / (13-block CMS)  /shop  /shop/[s]│  │
│   └ envelope {data,meta} / {error,meta}    │   │  │  /blog /events  — tags: page:x,    │  │
│                                            │   │  │  product:n, theme, sitemap …       │  │
│  REST controllers (/api/v1/*)              │◄──┼──┤  layout fetches /api/v1/theme      │  │
│   pages · catalog · cart · checkout        │   │  │  → CSS variables on <html>         │  │
│   auth · portal · blog · events            │   │  └────────────────────────────────────┘  │
│   composer · media · theme · seo           │   │  ┌────────────────────────────────────┐  │
│                                            │   │  │ DYNAMIC PAGES (no-store)           │  │
│  AUTHORIZATION = record rules              │◄──┼──┤  /cart /checkout /account/*        │  │
│  PRICING ORACLE = sale.order               │   │  │  /editor (+ Theme tab)             │  │
│  (money is never computed in TS)           │   │  └────────────────────────────────────┘  │
│                                            │   │  ┌────────────────────────────────────┐  │
│  website_api.revalidation_outbox ──┐       │◄──┼──┤ CLIENT ISLANDS (same-origin fetch) │  │
│   rows written IN the business tx  │       │   │  │  price · stock · mini-cart ·       │  │
│  website_api.login_attempt         │       │   │  │  add-to-cart · register · account  │  │
│   (shared throttle, own cursor)    │       │   │  └────────────────────────────────────┘  │
│  website_api.theme (+16 presets)   │       │   │  ┌────────────────────────────────────┐  │
│                                    │       │   │  │ ROUTE HANDLERS (Next-owned /api)   │  │
│  ir.cron (every minute) ───────────┘       │   │  │  /api/revalidate ◄─────────────────┼──┼─┐
│   drain() → POST tags ─────────────────────┼───┼─►│  /api/psp/webhook ── settle ──────┐│  │ │
│   (X-Revalidate-Secret, retry cap)         │   │  │  /api/health (no Odoo dependency) ││  │ │
│                                            │   │  └───────────────────────────────────┼┘  │ │
│  /api/v1/internal/psp/settle ◄─────────────┼───┼──────────── HMAC-signed, loopback ───┘   │ │
│   THE ONLY PATH that confirms an order     │   │                                          │ │
└──────────────────┬─────────────────────────┘   └──────────┬───────────────────────────────┘ │
                   │                                        │                                 │
        ┌──────────▼──────────┐                  ┌──────────▼──────────┐          ┌───────────┴───┐
        │     POSTGRES        │                  │   REDIS (shared     │          │  PSP (Stripe/ │
        │  ERP data · outbox  │                  │   ISR cache — one   │          │  fake driver) │
        │  throttle · themes  │                  │   purge reaches     │          │  hosted card  │
        │  sessions           │                  │   every instance)   │          │  fields, signs│
        └─────────────────────┘                  └─────────────────────┘          │  the webhook  │
                                                                                  └───────────────┘

VALIDATOR TWINS (hand-kept pairs, strict-on-write / fail-closed-on-read):
  utils/blocks.py  ◄──►  lib/blocks.ts     (the 13 CMS blocks)
  utils/theme_tokens.py ◄──► lib/theme.ts  (the theme token document)
```

## The four flows worth tracing

1. **Read (cached).** Browser → Nginx → Next serves prerendered HTML from the
   tag-cached store (Redis when multi-instance). Odoo is not touched at all
   on a cache hit.
2. **Read (personal).** An island inside that cached page fetches `/api/v1/*`
   same-origin → Nginx → Odoo, carrying the session cookie, so record rules
   and the customer's pricelist apply. Personal data never enters the cache.
3. **Write → revalidate.** An Odoo edit commits an outbox row *in the same
   transaction* → the every-minute cron POSTs the tags to Next's
   `/api/revalidate` (shared secret, retry cap, poison-row parking) → tagged
   pages purge on every instance. Durable: a crash between commit and
   delivery loses nothing, at the price of up to a minute of purge latency.
4. **Payment.** Next's `/api/psp/create-intent` reads the amount from Odoo,
   the PSP hosts the card fields (PCI SAQ-A), and only the
   signature-verified webhook → HMAC-signed internal settle →
   `action_confirm` can confirm an order. PSP secrets live in Next only;
   Odoo holds the `payment.transaction` / `account.payment` ledger and no
   keys.

## Load-bearing invariants (the why behind the shape)

- **Auth is Odoo's native session cookie** — no JWT. A valid session means
  `request.env.user` is real and record rules apply without re-derivation.
- **Authorization is never re-derived in Next.js**; a sudo() in the addon is
  legitimate only for infrastructure reads (config parameters, the theme
  envelope), never business records.
- **Odoo is the pricing oracle** — TypeScript formats money, never computes
  it.
- **The routing rule is prefix-based, not per-route**: keeping Next-owned API
  routes outside `/api/v1/` means the Nginx split needs no carve-out per
  feature.
- **Everything public is ISR + tags; everything personal is an island or a
  dynamic page.** The revalidation outbox is what lets the ERP drive the
  cache without ever blocking, or being blocked by, the frontend.

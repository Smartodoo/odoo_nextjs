# Slice 4 — Content & Page Composer

**Date:** 2026-07-31
**Status:** Draft for review
**Depends on:** Slice 0 (envelope, exception mapping, `auth_guard`, `context.py`, `website_api.block_page` + `/pages/<slug>`, ISR + post-commit revalidation, Nginx skeleton). Slice 1 (catalog READ — the `ProductGrid`/`FeaturedProducts` composer blocks reuse Slice 1's PLP shell + price/stock client islands and filter grammar).
**Blocks:** Slice 5 (productionization consumes this slice's revalidation events via the durable outbox + `ir.cron`, and generates TS types for the new endpoints from the OpenAPI contract).

## 1. Purpose
When this slice is done, editorially-managed content is served by Next.js the same way catalog is: **blog** (`blog.blog`/`blog.post`) and **events** (`event.event`/`event.event.ticket`) render as ISR pages with Odoo record rules enforcing published-only visibility, and a **structured page composer** lets website editors assemble pages from a **fixed, curated library of ~12 typed React blocks** persisted on `website_api.block_page`. The composer gains a `draft_json`/`published_json` split with a signed-token **Draft Mode** preview, an explicit publish action that fires post-commit revalidation, and a **media library** that is nothing more than a query over `ir.attachment` served through Odoo's `/web/image`. Event **registration** for free tickets is included as a single authenticated, CSRF-guarded write whose source of truth is the Odoo `event.registration` record; paid registration is deferred to the cart/checkout oracle.

## 2. Scope

### In scope
- **Blog read**: list + detail over `blog.blog`/`blog.post`/`blog.tag`, published-only for anonymous via the existing Odoo record rule, ISR with `blog-post:<id>` / `blog-list` / `blog:<blog_id>` tags, post-commit revalidation.
- **Event read**: list + detail over `event.event`/`event.event.ticket`, ISR shell + **live seat/availability client island** (never baked into ISR).
- **Event registration (free tickets only)**: one authenticated, CSRF-guarded mutation → `event.registration`, seat-verified, field-whitelisted.
- **Page composer**: fixed library of 12 typed blocks with props schemas; flat ordered block list; `@dnd-kit` reorder; one props form per block; a single Tiptap RichText field per RichText/FAQ block (no per-element inline WYSIWYG).
- **`website_api.block_page` evolution**: `content_json` → `published_json` + new `draft_json`; publish action (copy `draft_json`→`published_json` + post-commit revalidate); editor endpoints (read/update draft, publish) behind `@require_user` + CSRF + editor group.
- **Draft Mode preview**: Next.js `draftMode()` reading `draft_json`, gated by a **signed per-editor token** (HMAC, expiring), `X-Robots-Tag: noindex`, excluded from sitemap, static-cache-bypassed.
- **Media**: upload → `ir.attachment`; serve via `/web/image/<id>?unique=<checksum>`; media library = query over `ir.attachment`. No parallel asset store.

### Out of scope (deferred)
- **Paid ticket registration / event product purchase** → deferred to **Slice 2 (cart)** + **Slice 3 (checkout/PSP)**: money for tickets must round-trip an Odoo `sale.order` (pricing-oracle locked decision), so it cannot live in this read/free-write slice.
- **Blog comments / `mail.thread` posting** (write to `website_message_ids`) → deferred; blog is read-only here.
- **Free-form Odoo website builder, per-element WYSIWYG, nested trees beyond one Columns level, custom CSS/`<style>`, theme editor, A/B testing, real version history** → **CUT permanently** (see §2 open decision). Draft/published is a two-state split, not a version log.
- **Newsletter list management UI / segmentation** → only a minimal subscribe island is in scope (the block); `mass_mailing` back office stays native.
- **Durable revalidation outbox, `ir.cron` retry, OpenAPI type generation** → **Slice 5**. This slice fires post-commit revalidation inline (best-effort + TTL fallback), same as Slice 0.

### Open decisions resolved here
- **D-4.1 Composer shape → FIXED, curated block library.** A free-form builder was flagged as the single biggest schedule risk. Resolution: a closed set of 12 typed blocks, each with a validated props schema, stored as an ordered flat list of `{id,type,props}`; unknown block types **fail closed** (render nothing). Editors reorder with `@dnd-kit` and edit one props form per block. This is a locked decision for the rest of the project.
- **D-4.2 Rich text → ONE field per block via Tiptap**, output sanitized to a strict allowlist. No inline/per-element WYSIWYG anywhere.
- **D-4.3 Event registration → include, but free tickets only, authenticated.** Paid tickets require the sale.order oracle → deferred. Justification in §5.
- **D-4.4 Media multi-resolution → on-the-fly `/web/image` resize from a single `ir.attachment`**, not five stored `image.mixin` variants, to preserve checksum-based filestore dedup and "no parallel asset store" (§4, §7).

## 3. Architecture

Everything reuses Slice 0 primitives: controllers are `type='http'`, wrapped by `@api_endpoint`/`@require_user` from `utils/auth_guard.py`, emit the `{data,meta:{request_id}}` / `{error,...}` envelope via `request.make_json_response`, and run every query **after** `utils/context.py` has applied the current website (`env['website'].get_current_website()`), company, and pricelist. Applying the website is load-bearing here: `website.published.multi.mixin.website_published` is computed/searched against `context['website_id']` (`addons/website/models/mixins.py:275`, `_search_website_published` at the same class), and the published-only record rules key off it.

```
                         Nginx (same-origin path split)
   /api/*  /web/image/*  /payment/*  ── Odoo:8069 ──┐        everything else ── Next:3000
                                                     │
  ┌──────────────── Odoo (ERP of record) ───────────┴───────────────────────────────┐
  │ website_api addon                                                                │
  │   controllers/blog.py    → blog.blog / blog.post / blog.tag        (READ, public)│
  │   controllers/events.py  → event.event / event.event.ticket        (READ, public)│
  │                          → event.registration                (WRITE, require_user)│
  │   controllers/pages.py   → website_api.block_page  published_json   (READ, public)│
  │   controllers/composer.py→ website_api.block_page  draft_json/publish(EDITOR)     │
  │   controllers/media.py   → ir.attachment                           (EDITOR)       │
  │   models/website_block.py→ block_page (+draft_json/+published_json, publish())     │
  │   post-commit hook: env.cr.postcommit.add(revalidate)  ─────────────────┐        │
  └─────────────────────────────────────────────────────────────────────────┼────────┘
                                                                             ▼
  ┌──────────────── Next.js 15 (App Router) ───────────────────────────────────────┐
  │ ISR:  /blog, /blog/[blog]/[slug], /events, /events/[slug], /p/[...slug]         │
  │       (published_json → block registry → <BlockRenderer/>)                       │
  │ Client islands (Cache-Control: private,no-store):                                │
  │       <EventSeats/>  <ProductPrice/> <StockBadge/> (Slice 1) <RegisterForm/>     │
  │ Draft Mode (draftMode(), no-store, X-Robots-Tag:noindex):                        │
  │       /api/draft/enable?token=<signed> → sets draft cookie → reads draft_json    │
  │ POST /api/revalidate  (tag)  ◄── Odoo post-commit fires here                     │
  └────────────────────────────────────────────────────────────────────────────────┘
```

Data-flow invariants carried from the decision log: (a) **authorization is Odoo's** — anonymous reads are governed by record rules, never by Next.js filtering; (b) **anything per-request or personalized is a client island** (event seats, per-customer product price/stock inside composer blocks) and is never baked into ISR; (c) **revalidation is fired from a POST-COMMIT hook**, deduped per transaction, with time-based TTL as the self-healing fallback; (d) **no money is computed in TS** — the composer's product blocks carry only ids/domain and delegate price to the Slice 1 island.

## 4. Data model

### 4.1 `website_api.block_page` (extend Slice 0)
Slice 0 shipped `content_json` (`fields.Json`, verified as a real field type at `server/odoo/orm/fields_misc.py:55`) on a model inheriting `website.published.multi.mixin`. Changes:

| field | type | notes |
|---|---|---|
| `draft_json` | `fields.Json` | working copy the composer writes; editor-visible only |
| `published_json` | `fields.Json` | live copy read by public `/pages/<slug>` |
| `content_json` | **removed after migration** | see migration below |
| `draft_updated_at` | `fields.Datetime` | set on every draft write; feeds preview cache-busting |
| `published_version` | `fields.Integer`, default 0 | bumped on publish; used as `?v=` on the ISR fetch key and in logs (not a version history) |

Both JSON fields hold the same shape:
```jsonc
{ "schema_version": 1,
  "blocks": [ { "id": "blk_a1", "type": "Hero", "props": { /* per-type */ } } ] }
```

**Migration (`content_json` → `published_json`).** A `pre_init`/`migrations/<ver>/post-migrate.py` script copies `content_json` into both `published_json` and `draft_json` for every existing row (`UPDATE website_api_block_page SET published_json = content_json, draft_json = content_json`), sets `published_version = 1` where `is_published`, then drops `content_json`. Rationale for seeding `draft_json` too: an editor opening a legacy page must not see an empty canvas. Idempotent (guarded by a column-exists check).

**`publish()` model method** (called by the publish endpoint, never by `write()` directly):
```python
def action_publish(self):
    self.ensure_one()
    self.write({
        'published_json': self.draft_json,
        'is_published': True,
        'published_version': self.published_version + 1,
    })
    self._register_revalidate(f"page:{self.slug}")   # post-commit, deduped
```
`_register_revalidate` uses `self.env.cr.postcommit.add(...)` (`server/odoo/sql_db.py:166`; `Callbacks.add` at `server/odoo/tools/misc.py:1147`) with a per-transaction dedup set so N writes in one transaction fire one call. Never call revalidation from inside `write()`.

**Security.** Slice 0's `ir.rule` already hides unpublished pages from `base.group_public`. Add write/publish gating at the ACL layer: `perm_write`/`perm_create` on `website_api.block_page` only for `website.group_website_restricted_editor` (`addons/website/security/website_security.xml:9`) and `website.group_website_designer` (:14). Public keeps read-only, and only sees `is_published=True` rows.

### 4.2 Odoo models READ (never written by this slice)
- **`blog.blog`** (`addons/website_blog/models/website_blog.py:14`) — inherits `website.seo.metadata`, `website.multi.mixin`, `website.cover_properties.mixin` (L16–24). Read: `name` (L32), `subtitle` (L33), `content` (Html, L35), `active`. Note: blog visibility is via `active`, not `is_published` — its record rule is "active only".
- **`blog.post`** (:162) — inherits `website.seo.metadata`, `website.published.multi.mixin`, `website.cover_properties.mixin` (:164). Read whitelist: `name` (title, :181), `subtitle` (:182), `author_id`/`author_name` (:183/:185), `blog_id` (:187), `tag_ids` (`blog.tag` m2m, :188), `content` (Html `sanitize=False`, :189), `teaser`, `published_date` (:197), `post_date` (stored compute, :198), `website_id` (:204), plus mixin `website_url`/`is_published`. `_order='id DESC'` (:167).
- **`blog.tag`** (:146) — `name` (:150), `category_id`, `color`, `post_ids`.
- **`event.event`** base (`addons/event/models/event_event.py:32`) — `name` (L72), `description` (Html, L74), `organizer_id` (L84), `event_type_id` (L88), `tag_ids` (L94), `date_tz` (L157), `date_begin` (L161), `date_end` (L163), `address_id` (L168), `country_id` (L178), `event_ticket_ids` (L137), seat computes `seats_available`/`seats_limited`/`seats_max`/`seats_taken` (L110–126). `_order='date_begin, id'` (L35).
- **`event.event`** website extension (`addons/website_event/models/event_event.py:20`) — adds `website.seo.metadata`, `website.published.multi.mixin`, `website.cover_properties.mixin` (:21–27), `subtitle` (:40), tracked `website_published` (:52).
- **`event.event.ticket`** (`addons/event/models/event_ticket.py:13`, inherits `event.type.ticket`) — `event_id` (:27), `name`/`description`/`seats_max` (from `event_type_ticket.py:11/14/22`), `start_sale_datetime`/`end_sale_datetime` (:32/:33), `is_launched` (:34), `is_expired` (:35), `sale_available` (compute_sudo, :36), `seats_available` (:42), `is_sold_out` (:47), `limit_max_per_order` (:45). **`price`/`product_id` are NOT in core `event`** — they are added by `event_sale`/`event_product` (`event_sale/models/event_ticket.py`). **ASSUMPTION (verify in implementation):** `price` is exposed only when `event_sale` is installed; the read endpoint emits `price: null` when the field is absent, and paid tickets route to the deferred checkout flow.
- **`image.mixin`** (`server/odoo/addons/base/models/image_mixin.py`) — `image_1920`/`1024`/`512`/`256`/`128`. Referenced as the resize precedent; not subclassed (see §4.3, D-4.4).

### 4.3 Odoo models WRITTEN
- **`event.registration`** (`addons/event/models/event_registration.py:14`) — created (sudo, justified in §5) with the **exact native whitelist** `_get_website_registration_allowed_fields()` = `{name, phone, email, company_name, event_id, partner_id, event_slot_id, event_ticket_id}` (`addons/website_event/models/event_registration.py:11–12`). `state` selection is `draft/open/done/cancel`, default `open` (:69). We create with default state (`open`) for free tickets.
- **`ir.attachment`** (`server/odoo/addons/base/models/ir_attachment.py:62`) — media uploads. Fields set/read: `name` (L433), `raw` (L451) / `datas` (L452), `res_model` (L436) = `'website_api.media'` (a tag string, not a real model — used purely as the library-query key), `res_field` (L437, left null), `res_id` (L438, 0), `type` (L441) = `'binary'`, `public` (L445) = `True`, plus computed `checksum` (SHA1, L456) and `mimetype` (L457). `_check_contents` (L394) is Odoo's own mimetype-safety gate and runs on create. Filestore **dedup** is automatic: identical bytes → identical `checksum` → shared `store_fname`. **No `website_api.media` ORM model is created** — the "media library" is a domain search over `ir.attachment`, and multi-resolution comes from `/web/image`'s dynamic `width×height` resize (D-4.4), so we never duplicate an image into five stored variants.

## 5. Endpoints

All paths are under `/api/v1/`, `type='http'`, wrapped by the Slice 0 decorators, returning the shared envelope. `X-Request-Id` is injected by Nginx and echoed in `meta`.

### 5.1 Blog (public, cacheable)

**`GET /api/v1/blog/posts`** — auth `@api_endpoint(auth='public')`.
- Query: `blog` (slug or id, optional), `tag` (id, optional), `limit` (≤50, default 12), `cursor` (keyset — reuse Slice 1's opaque `id`-based cursor grammar; `blog.post._order='id DESC'`).
- Wraps: `request.env['blog.post'].search_read(...)` with a **field whitelist** (§4.2) and `post_date <= now` filter to hide scheduled-but-future posts (mirrors native `_search_get_detail`, `addons/website_blog/models/website_blog.py`, which adds `("post_date","<=",now)` for non-designers). **No sudo, no explicit `website_published` filter** — the record rule `website_blog_post_public` (`addons/website_blog/security/website_blog_security.xml`, `domain_force=[('website_published','=',True)]` for public+portal) enforces published-only. **N+1 avoidance:** single `search_read`; `tag_ids`/`author_name` fetched in the same call (`author_name` is a stored related, `blog.post:185`); never loop `.read()` per record.
- Success: `{ data: { items:[{id, slug, name, subtitle, teaser, author_name, post_date, tags:[{id,name}], cover_image:{attachment_ref, url}}], next_cursor }, meta:{request_id} }`.
- Errors: mapped by Slice 0 decorator (422 on a malformed cursor/filter).

**`GET /api/v1/blog/posts/<int:blog_id>/<slug>`** (or `/api/v1/blog/posts/<slug>` resolving via `ir.http._unslug`, `addons/base/models/ir_http.py:192`) — auth public.
- Wraps: `browse` + record-rule read of one `blog.post`. A missing/unpublished id raises `MissingError` → 404 (Slice 0 mapping) — i.e. an unpublished post is indistinguishable from a non-existent one to the public (no draft leakage).
- Success adds `content` (sanitized HTML), SEO fields from `website.seo.metadata` (`website_meta_title`/`_description`/`_og_img`), and `blog:{id,name}`.

### 5.2 Events (public read + one authenticated write)

**`GET /api/v1/events`** — auth public. Wraps `event.event.search_read`; record rule `event_event_public` (`addons/website_event/security/event_security.xml:4`) enforces `website_published=True`. Default domain adds `date_end >= now` (upcoming) unless `?past=1`. Field whitelist per §4.2. **Seat fields are NOT returned here** (they are live) — the list shows only static shell data. Keyset paginated by `date_begin,id`.

**`GET /api/v1/events/<slug>`** — auth public. One event via record-rule read (404 on unpublished). Returns shell + `tickets:[{id, name, description, price|null, start_sale_datetime, end_sale_datetime}]` from `event.event.ticket` (record rule `ir_rule_event_event_ticket_public` at `event_security.xml:26` scopes tickets to published events). **`seats_available`/`sale_available`/`is_sold_out` are deliberately omitted** — see the live island below.

**`GET /api/v1/events/<slug>/availability`** — auth public, **island endpoint**, response `Cache-Control: private, no-store`. Returns live `{event:{seats_available, seats_limited}, tickets:[{id, sale_available, seats_available, is_sold_out}]}` read fresh each request. This is the seat data intentionally kept out of ISR.

**`POST /api/v1/events/<int:event_id>/register`** — auth **`@require_user`** + **CSRF** (double-submit `X-CSRF-Token` + Origin/Referer allowlist, Slice 0). **Free tickets only.**
- Request: `{ ticket_id:int, answers?:{...} }`. `name`/`email`/`phone` are **not** taken from the client — they are derived server-side from `request.env.user.partner_id` (the whole point of `@require_user`), preventing a logged-in user from registering arbitrary identities.
- Logic (order matters):
  1. Non-sudo record-rule **read** of `event.event(event_id)` and `event.event.ticket(ticket_id)` → 404 if the event is unpublished or the ticket isn't on it (record rules do this for free).
  2. **Reject paid tickets**: if the ticket exposes a non-null `price > 0` → `422 unprocessable` with `code="paid_registration_unsupported"` and a `details.checkout_hint` pointing at the deferred Slice 3 flow. (Money must round-trip a `sale.order`; not in this slice.)
  3. **Seat check**: `event.sudo()._verify_seats_availability([(slot_or_False, ticket, 1)])` (`addons/event/models/event_event.py:713`) — raises `ValidationError` → mapped to 422 by Slice 0.
  4. **Create**: `request.env['event.registration'].sudo().create(vals)` where `vals` is built **only** from `_get_website_registration_allowed_fields()` keys (`website_event/.../event_registration.py:11`), with `partner_id`, `name`, `email`, `phone` taken from the session partner. This mirrors the native controller, which itself creates via `sudo()` (`website_event/controllers/main.py:441`) because base ACL grants **no create** on `event.registration` to public/portal (`addons/event/security/ir.model.access.csv:12`, group-less `0,0,0,0`).
- **Justification for `sudo()`** (deviation from "authorization = Odoo"): there is deliberately no self-service create ACL on `event.registration`; Odoo's own website flow uses sudo. We reproduce its exact safety envelope — field whitelist, published-event read gate under the user's own rights, seat verification, and identity pinned to the authenticated partner — so sudo widens *nothing* the native site doesn't already allow. This is documented as the single sanctioned sudo in the slice.
- **Idempotency**: dedup on `(event_id, ticket_id, partner_id)` for `state != 'cancel'` — a repeated submit returns the existing registration (200) rather than creating a duplicate.
- Success: `{ data:{ registration_id, state }, meta:{request_id} }`. On success, fire post-commit `revalidateTag('event:<id>')` so the availability island's neighbours refresh.

### 5.3 Composed pages

**`GET /api/v1/pages/<slug>`** (Slice 0 endpoint, **modified**) — auth public. Now reads **`published_json`** (was `content_json`). Record rule still hides unpublished pages (404). Adds `published_version` to `meta` for cache-key correctness. Server-side, before returning, it validates `published_json` against the block whitelist and drops unknown block types (defense in depth; the editor endpoint already validates on write).

**`GET /api/v1/pages/<slug>/draft`** — auth **`@require_user`** + editor group. Returns `draft_json` + `draft_updated_at`. Consumed only by Draft Mode SSR (never cached).

**`PUT /api/v1/pages/<slug>/draft`** — auth **`@require_user`** + editor group + **CSRF**. Body: the full `{schema_version, blocks:[...]}`. Server **validates**: (a) each `block.type` ∈ the fixed registry; (b) props validate against that type's schema (Python-side pydantic/`_validate_props`); (c) every html-bearing prop (`RichText.html`, `FAQ.items[].a`) is run through `html_sanitize` (`server/odoo/tools/mail.py:410`, strict allowlist — `sanitize_tags=True`, `sanitize_form=True`, no `<style>`/`<script>`) **before** persisting; (d) referenced `attachmentId`s exist and are `res_model='website_api.media'`; (e) `Columns` children contain no `Columns` (one-level enforcement). Writes `draft_json` + `draft_updated_at`. **No revalidation** (drafts never touch public cache).

**`POST /api/v1/pages/<slug>/publish`** — auth **`@require_user`** + editor group + **CSRF**. Calls `block_page.action_publish()` (§4.1): copies `draft_json`→`published_json`, bumps `published_version`, sets `is_published`, and registers the post-commit `revalidateTag('page:<slug>')`. Returns `{data:{published_version}, meta}`.

**`POST /api/v1/pages/<slug>/preview-token`** — auth **`@require_user`** + editor group. Mints a **signed, expiring** preview token (§7) scoped to `(slug, uid, exp≈15min)` and returns the Next.js draft-enable URL. Not a static shared secret.

### 5.4 Media

**`POST /api/v1/media`** — auth **`@require_user`** + editor group + **CSRF**. Multipart upload. Creates `ir.attachment` with `type='binary'`, `raw=<bytes>`, `res_model='website_api.media'`, `public=True`, `name=<filename>`. `_check_contents` (`ir_attachment.py:394`) rejects disallowed mimetypes; we additionally allowlist `image/png|jpeg|webp|gif|svg+xml` (SVG sanitized or rejected — see §7) and cap size. Returns `{data:{id, checksum, mimetype, url:"/web/image/<id>?unique=<checksum>", variants:{w256,w512,w1024,w1920}}, meta}`. Dedup is automatic at the filestore layer (checksum).

**`GET /api/v1/media`** — auth **`@require_user`** + editor group. Library listing: `search_read` on `ir.attachment` with `domain=[('res_model','=','website_api.media')]`, keyset-paginated, returns `{id, name, mimetype, checksum, url, res_id}`. This is the entire "media library" — no parallel store.

**`DELETE /api/v1/media/<int:id>`** — auth editor + CSRF. Unlinks the attachment **only if unreferenced** by any `draft_json`/`published_json` (a `blocks[].props` scan); otherwise `409 conflict`. (Odoo prohibits hard-delete for the assistant persona, but this is an app-level editor action on the user's own content store, executed by the server on the user's authenticated request — surfaced in the editor UI, not auto-run.)

**Serving** is **not** a `website_api` endpoint: images are fetched by the browser directly from `/web/image/<id>-<checksum>/<w>x<h>` or `/web/image/<id>?unique=<checksum>` (`addons/web/controllers/binary.py:174–210`), which Nginx routes to Odoo (`/web/image/*` split). When `unique` is present the response is `immutable` + `max_age=STATIC_CACHE_LONG` (binary.py:205–207) — safe because a content change yields a new checksum → new URL. `content_image` resolves the record through `ir.binary._find_record`, which enforces ACL/`access_token`, so **authorization stays in Odoo** even for bytes.

## 6. Frontend / rendering

| Surface | Strategy | Why |
|---|---|---|
| `/blog`, `/blog/[blog]/[slug]` | **ISR** | anonymous, identical for all visitors, published-only; `revalidateTag('blog-list')`, `revalidateTag('blog-post:<id>')`, `revalidateTag('blog:<blog_id>')` |
| `/events`, `/events/[slug]` **shell** | **ISR** | static event facts (name, date, venue, description) are cacheable |
| Event **seats/availability** | **Client island** (`<EventSeats/>`, `fetch` → `/events/<slug>/availability`, `no-store`) | seats change continuously; live inventory is the canonical "never bake into ISR" case in the decision log |
| Event **register form** | **Client island** (`<RegisterForm/>`) | it's a mutation carrying the session cookie + CSRF token; Nginx must never cache a cookie-bearing response |
| `/p/[...slug]` composed page (published) | **ISR**, `published_json` → `<BlockRenderer/>` | anonymous, cacheable; `revalidateTag('page:<slug>')` fired on publish |
| `ProductGrid`/`FeaturedProducts` inside a page | **ISR structure + Slice 1 client price/stock islands** | the block bakes only product ids/domain (public list metadata); **per-customer price, live stock are islands** — no money in TS |
| Preview `/p/[...slug]` under Draft Mode | **Dynamic SSR**, `draft_json`, `no-store`, `X-Robots-Tag: noindex` | `draftMode()` forces uncached render so drafts are never persisted publicly |

**Block registry.** A single `blockRegistry: Record<BlockType, React.FC<Props>>` maps `type` → component. `<BlockRenderer blocks={...}/>` iterates the flat list; an unrecognized `type` renders `null` (**fail closed**), so a rogue/legacy block can never inject markup. The same 12 Zod schemas that Odoo validates against (Slice 5 will generate them from the OpenAPI contract; until then they are hand-kept in sync) validate props at render; invalid props → skip the block, log once.

**Revalidation contract.** Odoo's post-commit hook `POST`s `{tag}` to Next's `/api/revalidate` (Slice 0 route, shared secret header). Tags: `blog-post:<id>` + `blog-list` on `blog.post` create/write/unpublish; `event:<id>` + `event-list` on `event.event` write/publish; `page:<slug>` on page publish. Every tag also has a **time-based TTL** (`revalidate = N` seconds) as the self-healing fallback if a webhook is missed. **Dedup:** the post-commit callback collects tags in a per-transaction set, so editing 30 blocks + publishing once emits exactly one `page:<slug>`.

**Cache correctness.** Any response carrying the Odoo session cookie (register island, draft endpoints, media library) sets `Cache-Control: private, no-store`; Nginx is configured (Slice 0) to never cache cookie-bearing responses. ISR fetches use `next: { tags: [...] }` and are anonymous (no cookie forwarded), so a logged-in editor's browser never pollutes the shared ISR cache.

## 7. Security

- **Record-rule enforcement, not app filtering.** Public blog/event/page reads never pass a `website_published`/`active` domain of our own and never use `sudo()`; visibility is entirely `website_blog_post_public`, `website_blog_public`, `event_event_public`, `ir_rule_event_event_ticket_public`. An unpublished record is a `MissingError`→404, so existence itself doesn't leak. `context.py` must set `website_id` before every read or the multi-website `website_published` compute is wrong.
- **CSRF on every mutation.** Register, draft PUT, publish, preview-token, media upload/delete all require the Slice 0 double-submit `X-CSRF-Token` + server-side Origin/Referer allowlist. The webhook carve-out from the payment slice does **not** apply here — none of these are signature-authenticated.
- **Editor authorization is Odoo's ACL/group, not a Next.js check.** Draft/publish/media endpoints require `@require_user` **and** `has_group('website.group_website_restricted_editor')`; a logged-in but non-editor user (portal customer) gets `403 forbidden`. The Next.js editor UI merely reflects this — it is not the gate.
- **The one sanctioned `sudo()`** is registration create (§5.2), fenced by: identity pinned to the session partner, native field whitelist, published-event read under the user's own rights, seat verification, and idempotent dedup. No other endpoint uses sudo.
- **Draft/preview leakage.** Preview is gated by a **signed per-editor token** — HMAC(server_secret, `slug|uid|exp`), expiry ≈15 min, **not** a static shared secret. `/api/draft/enable` verifies the signature+expiry, confirms the uid still holds the editor group (calls Odoo), then sets the `draftMode()` cookie; the draft page sends `X-Robots-Tag: noindex`, is excluded from `sitemap.xml` and `robots`, and is `no-store` so no draft HTML is ever persisted in the CDN/ISR cache. `draft_json` is only ever served by the `@require_user`+editor `GET .../draft` endpoint.
- **Rich-text / HTML injection.** RichText and FAQ answers are sanitized server-side with `html_sanitize` (`server/odoo/tools/mail.py:410`) on write (allowlist tags, strip `<script>`/`<style>`/`<form>`/event-handler attrs) **and** rendered through the same allowlist client-side. Block props are schema-validated on write and on render; unknown block types fail closed.
- **Media ACL / SVG.** Uploaded media is `public=True` (website images are meant to be public) so `/web/image` serves anonymously; the *library listing* is editor-gated. `_check_contents` (`ir_attachment.py:394`) plus our mimetype allowlist bound what can be stored. **SVG** is a stored-XSS vector — either reject `image/svg+xml` or sanitize it (strip scripts/`<foreignObject>`) before create; default to reject in v1. Bytes served by `/web/image` still pass through `ir.binary._find_record`, so a non-public attachment cannot be scraped by id alone.
- **No money in TS, no client-set amounts.** Paid ticket registration is rejected at the endpoint (§5.2 step 2), preserving the invariant that any charge originates from an Odoo `sale.order`. Composer product blocks carry ids/domain only; all price/tax comes from the Slice 1/2 oracle islands.

## 8. Testing

**HttpCase (Odoo, Postgres + real HTTP):**
- **Blog visibility (denial):** public `GET /blog/posts` returns only `website_published=True`, `post_date<=now` posts; an unpublished post 404s on detail; a future-dated published post is absent from the list.
- **Blog N+1 guard:** assert the list endpoint issues a bounded number of queries for 50 posts (query-count assertion), proving no per-record `read`.
- **Event visibility (denial):** unpublished event 404s; its tickets are not returned; availability endpoint 404s for it.
- **Availability freshness:** availability endpoint response carries `Cache-Control: private, no-store` and reflects a seat change without a redeploy.
- **Registration happy path:** authenticated user registers for a free ticket → `event.registration` row with `partner_id = session partner`, `state='open'`.
- **Registration denials:** (a) anonymous → 401; (b) valid session but **paid** ticket → 422 `paid_registration_unsupported`; (c) sold-out ticket → 422 (from `_verify_seats_availability`); (d) **cross-identity** — user submits `name/email` for someone else → ignored, registration bound to their own partner; (e) ticket_id not on event_id → 404; (f) missing/invalid CSRF token → 403; (g) duplicate submit → same registration id, no second row (idempotency).
- **Composer authz (denial):** portal (non-editor) user → 403 on draft PUT / publish / media upload; anonymous → 401.
- **Publish flow:** `draft_json` edit does **not** change `/pages/<slug>` output; `publish` copies draft→published, bumps `published_version`, and the post-commit hook enqueues exactly one `page:<slug>` (assert dedup across a 30-block edit + single publish).
- **Sanitization:** a RichText prop containing `<script>`/`onclick`/`<style>` is stored sanitized; a block with an unknown `type` is dropped by the read validator.
- **Media:** upload dedup — two identical uploads share one `store_fname`/`checksum`; `/web/image/<id>?unique=<checksum>` returns `immutable`+long max-age; a non-public attachment is not served to anonymous; delete of a referenced attachment → 409.
- **Migration:** on a DB with legacy `content_json`, post-migrate seeds `published_json` **and** `draft_json`, sets `published_version`, drops `content_json`; re-run is a no-op.

**Next.js e2e (Playwright):**
- Blog/event/composed pages render from ISR; tag revalidation flips content after an Odoo publish (drive via the revalidate route).
- Event seats render from the island (mock `/availability`), not from static HTML (assert the number is absent from the initial ISR document).
- Composer: `@dnd-kit` reorder persists to `draft_json`; each block type renders; unknown type renders nothing.
- **Draft Mode:** with a valid signed token, preview shows `draft_json` and the response has `X-Robots-Tag: noindex`; an **expired/tampered** token → `draftMode()` not enabled, public `published_json` shown, no draft content leaks; the draft URL is absent from `sitemap.xml`.
- Product block inside a composed page shows a price/stock loading island and never a TS-computed number.

## 9. Definition of done
- Blog + event list/detail served by Next.js as ISR, published-only enforced by Odoo record rules, with working tag + TTL revalidation.
- Event seat/availability is a live `no-store` island; nothing seat-related is baked into ISR.
- Free-ticket registration works end-to-end as an authenticated, CSRF-guarded, seat-verified, idempotent write; paid tickets are cleanly rejected with a checkout hint; all denial tests green.
- `website_api.block_page` migrated to `draft_json`/`published_json`; publish copies draft→published and fires deduped post-commit revalidation; `content_json` removed.
- The 12 typed blocks are implemented in the Next.js registry with Zod validation and fail-closed rendering; the editor is a flat `@dnd-kit` list with one props form per block and a single Tiptap field for RichText; all CUT features absent.
- Draft Mode preview works via signed, expiring per-editor tokens, `noindex`, sitemap-excluded, static-cache-bypassed; no draft content is reachable without a valid token + live editor-group check.
- Media upload/list/delete operate purely over `ir.attachment`; images serve via `/web/image?unique=<checksum>` through Nginx; dedup and ACL verified; no parallel asset store.
- HttpCase + Playwright suites (incl. every denial test in §8) pass in CI.

## 10. Risks carried forward
- **`event.event.ticket.price` module dependency.** Price/`product_id` live in `event_sale`/`event_product`, not core `event` (ASSUMPTION §4.2). If `event_sale` isn't installed, the "is this a paid ticket?" gate must default safely; Slice 3 must reconcile paid registration with the sale.order oracle. Verify installed modules at implementation.
- **Block-schema drift.** Until Slice 5 generates TS/Zod schemas from the OpenAPI contract, Odoo's Python validators and Next's Zod schemas are hand-kept in sync; a mismatch silently drops blocks. Slice 5 must make the schema single-source.
- **Revalidation is best-effort here** (inline post-commit + TTL). A dropped call leaves stale blog/event/page content until the TTL heals it; the **durable outbox + `ir.cron` retry** is Slice 5. Keep TTLs conservative.
- **SVG media.** Rejecting SVG is the safe v1 default; if editors need SVG later, a hardened sanitizer (or rasterization) is required before allowing it.
- **Preview token secret handling.** The HMAC secret is shared between Odoo (mint) and Next (verify); rotation and storage (env, not code) must be nailed down in Slice 5 productionization, and token expiry kept short.
- **`html_sanitize` allowlist tuning.** Over-strict settings can mangle legitimate editor markup (embeds, tables); the allowlist needs a review pass with real content before launch.


---

## Reconciliation resolutions (2026-07-31, applied post cross-slice review)

These decisions are **authoritative** and override any contradictory statement earlier in this document.

1. **Attach the slug-redirect mixin to blog + events:** `_inherit` Slice 1's `website_api.slug_redirect.mixin` on `blog.post` and `event.event` so slug edits emit 301s (closes the redirect gap and honors Slice 1's forward-reference).
2. **Extend the sitemap:** add blog-post, event, and composed-page URLs to the sitemap source that Slice 1's `generateSitemaps()` consumes (Slice 1 owns catalog-only enumeration today).
3. **block_page fields:** add `website.seo.metadata` to `block_page`, and confirm its canonical slug field is the Slice-0 `slug` (the slug-redirect mixin keys `block_page` on `slug`, not `seo_name`). Verify the mixin still fires after the `content_json → draft_json/published_json` migration (publish does not change the slug, so it is forward-compatible).
4. **No `revalidateTag('event:<id>')` on registration:** live seats are island-only (no-store), never in the ISR shell, so revalidating the shell is a no-op for seat data. Drop it — unless a coarse sold-out badge is deliberately baked into the shell, in which case state that as the reason.
5. **Use the shared helper:** publish and content revalidation call Slice 0's `_register_revalidate(tags)` — do not inline `postcommit.add` lambdas (lets Slice 5 swap the transport in one place).

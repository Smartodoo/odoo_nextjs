# Slice 4 — Content & Page Composer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Blog + events served as ISR with record-rule visibility, free-ticket registration, a draft/publish page composer with 13 typed blocks, signed-token Draft Mode preview, an `ir.attachment` media library, and an odoo.com-style seeded homepage.

**Architecture:** Everything reuses Slice 0 primitives (`@api_endpoint`, envelope, `apply_request_context`, `_register_revalidate`). Odoo owns validation/sanitization/authorization; Next.js owns rendering. Published content is ISR with tag revalidation; anything per-request (seats, registration, drafts, editor) is `no-store`.

**Tech Stack:** Odoo 19 CE (`3dd41395e2e`), Next 16.2.12 / React 19, Tailwind 4, new deps: `zod`, `@dnd-kit/core` + `@dnd-kit/sortable` + `@dnd-kit/utilities`, `@tiptap/react` + `@tiptap/starter-kit`.

**PRE-DONE (do not redo):** all six npm deps above are ALREADY installed in `nextjs-app/package.json`, and the media-upload e2e fixture already exists at `nextjs-app/e2e/fixtures/pixel.png` (real 1×1 RGBA PNG). Skip the `npm install` steps in Tasks 9/12/13 and the "add a png fixture" note in Task 14.

**Spec:** `docs/superpowers/specs/2026-07-31-slice-4-content-composer-design.md` (its Reconciliation resolutions are authoritative).

---

## Verified facts this plan is built on (do NOT re-derive; file:line checked against HEAD `3dd41395e2e`)

**Odoo source** (`/Users/hacenemeziani/Documents/github/odoo19/server`):
- `blog.post` at `addons/website_blog/models/website_blog.py:161`: `_order='id DESC'`; `author_name` is a **stored related** (`:185`); `content` is `Html(sanitize=False)` (`:189`); `post_date` stored compute (`:198`); `website_id` related-stored (`:204`). Record rule `website_blog_post_public`: `[('website_published','=',True)]` for public+portal. **The `post_date <= now` filter is controller-side in native Odoo, NOT in the rule** — our endpoint must add it.
- Cover images live in `cover_properties` (`fields.Text` holding a JSON string) from `website.cover_properties.mixin` (`addons/website/models/mixins.py:111`); key `background-image` holds e.g. `url('/web/image/...')`.
- `event.event` at `addons/event/models/event_event.py:33`: `_order='date_begin, id'`; `tag_ids` → model **`event.tag`**; `subtitle` added by website_event (`addons/website_event/models/event_event.py:40`); seats fields are non-stored computes. **Odoo 19 has event slots**: `is_multi_slots` (`:132`), `event_slot_ids` (`:136`); constraint `_check_event_slot` (`addons/event/models/event_registration.py:200`) raises ValidationError if multi-slot and no `event_slot_id`.
- `event.event.ticket` (`addons/event/models/event_ticket.py:13`) inherits `event.type.ticket`; `sale_available` is `compute_sudo=True`; `is_sold_out`, `is_expired`, `is_launched`, `start/end_sale_datetime`, `limit_max_per_order` all exist. **`price`/`product_id` come from `event_product`** (`addons/event_product/models/event_type_ticket.py:20,24`) which IS installed in our DB — `event_sale` is NOT needed and must not be added.
- `event.registration`: `state` default `'open'`; ACL row `access_event_registration,...,,0,0,0,0` = **nobody** can create by plain ACL; native website controller creates with `sudo()` (`addons/website_event/controllers/main.py:442`). `_get_website_registration_allowed_fields()` (`addons/website_event/models/event_registration.py:11`) returns `{'name','phone','email','company_name','event_id','partner_id','event_slot_id','event_ticket_id'}`. Registration create triggers `_update_mail_schedulers()` and the seats constraint `_check_seats_availability` (`event_registration.py:98-107`) which calls `_verify_seats_availability` with `(slot, ticket, 0)` tuples **after** insert — so creating and letting the constraint raise is race-safe; no pre-check needed.
- Record rules: `event_event_public` `[('website_published','=',True)]`; `ir_rule_event_event_ticket_public` `[('event_id.website_published','=',True)]`; `ir_rule_event_slot_public` likewise (`addons/website_event/security/event_security.xml`).
- `html_sanitize` at `odoo/tools/mail.py:416`: `html_sanitize(src, silent=True, sanitize_tags=True, sanitize_attributes=False, sanitize_style=False, sanitize_form=True, sanitize_conditional_comments=True, strip_style=False, strip_classes=False, output_method="html")`.
- `ir.attachment` (`odoo/addons/base/models/ir_attachment.py`): `_check_contents` (`:418`) rewrites xml-ish mimetypes (**including SVG**) to `text/plain` for non-designers. `/web/image/<int:id>-<string:unique>` route variant exists (`addons/web/controllers/binary.py:179-182`); `unique` ⇒ `immutable` + `STATIC_CACHE_LONG` (`:211-213`). `ir.binary._find_record` enforces read access (`ir_binary.py:54`).
- Slug helpers: effective `_slug`/`_unslug` in `addons/http_routing/models/ir_http.py:55/:69` (returns `(name, id)`); website's `_slug` override adds `seo_name` support.
- `website.group_website_restricted_editor` / `group_website_designer` exist; designer implies restricted_editor.
- `mailing.subscription` + `mailing.contact` + default public list xmlid **`mass_mailing.mailing_list_data`** ("Newsletter"); native subscribe helper at `addons/website_mass_mailing/controllers/main.py:53-75` creates the subscription with `sudo()`. `website_mass_mailing` license LGPL-3.
- Demo DB `odoo_nextjs`: 7 published blog posts (blogs "Travel", "Astronomy"), 7 published events (6 upcoming; `event.event_6` deliberately unpublished), 10 tickets (5 free / 5 paid), **zero `website_api_block_page` rows**.

**website_api addon** (current state):
- Manifest depends **already includes** `website_blog`, `website_event` (`__manifest__.py:14-28`); version `19.0.1.0.0`; data: security xml, ACL csv, block_page views, payment_provider.xml.
- `website_api.block_page`: `name`, `slug` (unique per website via `models.Constraint`), `content_json` (`fields.Json`, remember: falsy reads back as `False`); `_revalidate_tags` = `page:<slug>`; create/write/unlink all fire `_register_revalidate` (write unions old+new tags).
- Editor group **already exists**: `website_api.group_website_api_editor` (`security/website_api_security.xml:6-10`) with ACL read/write/create (no unlink) on block_page; record rule `block_page_public_published_only` for public+portal.
- Slug-redirect mixin `website_api.slug_redirect.mixin` (`models/redirect.py:55`): triggers on `_slug_trigger_fields()` (default `('seo_name','name')`), needs `_public_url()`; **currently hard-codes revalidate tags `{'redirects', f'product:{record.id}'}` (`:102`)** — must be generalized before attaching to new models. Only `product.template` inherits it today.
- `_register_revalidate(env, tags)` — tags is an **iterable of strings** (a bare string would explode per-character). Dedup via `env.cr.postcommit.data['website_api.revalidate_tags']`.
- `@api_endpoint(csrf=True)` order: context → CSRF (cookie `csrf_token` + header `X-CSRF-Token` + origin allowlist `website_api.allowed_origins`) → handler → `cr.flush()` → seed cookie → envelope on exception. `require_user` raises `ApiError(401)` for public users.
- `ERROR_MAP` order is load-bearing: AccessDenied→401, AccessError→403, MissingError→404, ValidationError→422, UserError→422, IntegrityError/ConcurrencyError→409. Only ValidationError/UserError messages are echoed.
- `utils/query.py`: `parse_pagination` (limit clamp [1,60] default 24, int cursor), `build_domain` with FILTERS whitelist, 422 `invalid_filter` on unknown params.
- Catalog serializer `utils/catalog.py:_image_url` pattern: `/web/image/<model>/<id>/<field>?unique=<write_date ts>`.
- Tests: 195 `def test_`, all `@tagged('post_install', '-at_install')`. Two bases: `CheckoutCommon` (`tests/common.py:30`) and `AuthCase` (`tests/test_auth.py:14`, has portal/internal fixture users, CSRF seeding via GET `/api/v1/me`, `post()` helper with `Origin: http://localhost:3100`).
- `controllers/seo.py` sitemap enumerates **product.template only** — must be extended.
- **Slice 2's login endpoint (`controllers/auth.py`) rejects internal users.** Editors are internal users → Task 3 adds a carve-out: internal users holding the editor group may log in; all other internal users stay blocked (keep the existing denial test green by using a non-editor internal user).
- `tools/load_chart_of_accounts.py` pattern: script fed to `odoo-bin shell --no-http` via stdin, uses implicit `env`, ends with `env.cr.commit()`.

**Next.js app** (current state):
- Registry (`components/blocks/index.tsx`): `Record<string, ComponentType>` with types `hero`, `rich_text`, `columns`; unknown type → `null`. `Block = { type: string; props?: Record<string, unknown> }`.
- `odooFetch<T>(path, {tags?, revalidate?, forwardSession?})` unwraps the envelope, throws `OdooApiError(status, code, message)`; `forwardSession: true` forwards the `session_id` cookie and forces `no-store`.
- CSRF client pattern (`lib/cart.ts:58-79`): cookie `csrf_token` → header `X-CSRF-Token`, `credentials:'same-origin'`, `primeCsrf()` via GET `/api/v1/me`.
- `app/api/revalidate/route.ts`: header `X-Revalidate-Secret`, body `{tags:[...]}`, calls `revalidateTag(tag, { expire: 0 })`.
- `app/sitemap.ts` consumes `GET /api/v1/seo/sitemap` with `next: { tags: ['sitemap'], revalidate: 3600 }` — so firing a `sitemap` tag from Odoo purges it.
- `draftMode()` is **async** (`Promise<DraftMode>`, methods `isEnabled`/`enable()`/`disable()`); `cookies()` async.
- Catch-all `app/[[...slug]]/page.tsx`: `slug?.join('/') ?? 'home'` → `/api/v1/pages/<path>`, tags `['page:<path>']`, `revalidate = 3600`, 404 via `OdooApiError.status === 404`.
- Islands: ready-gate (`disabled={!ready || busy}` + `useEffect(() => setReady(true), [])`) and CartProvider version-guard are the established patterns — copy them in new islands.
- e2e: `workers: 1`, serial; helpers in `e2e/odoo.ts` (`callKw`, `createPage/writePage/deletePagesBySlug` — **these write `content_json` and must be migrated**, `createPortalUser`, `getConfigParam/setConfigParam`, `resolveXmlId`); specs `cart/catalog/checkout/cms-page` = 32 tests. Playwright webServer needs port 3100 free (stop the preview server first).
- Proxy matcher excludes `/api` — new `/blog`, `/events` pages get redirect handling for free; `/api/draft/*` needs no proxy change.
- `zod`, `@dnd-kit/*`, `@tiptap/*` are **not installed** yet.

## Plan-level decisions (deltas vs the spec body, all consistent with its Reconciliation section)

1. **13 typed blocks, not 12** (spec says "~12"): `hero`, `rich_text`, `columns`, `image_text`, `feature_grid`, `logo_strip`, `stats`, `testimonials`, `pricing_table`, `faq`, `cta`, `product_grid`, `newsletter`. Closed set, snake_case (matches existing registry). The set is the odoo.com-style vocabulary the user asked for.
2. **Editor group = `website_api.group_website_api_editor`** (already exists with ACLs), not website's groups. `base.group_system` also passes the guard. `website.group_website_designer` gets it via `implied_ids` so backoffice designers are editors automatically.
3. **Composed pages stay on the existing root catch-all** (`/[[...slug]]`, `home` ⇒ `/`) — no `/p/` prefix. Slice 0 shipped it this way; the homepage must be a composed page at `/`.
4. **Blog detail URL is flat**: `/blog/<name-or-seo_name>-<id>` (unslug by trailing id). No `/blog/[blog]/[slug]` nesting; the blog name renders on the page.
5. **`published_version` returns inside `data`** (envelope `success()` has no meta parameter).
6. **Free-ticket seat check relies on Odoo's own post-insert constraint** (`_check_seats_availability`) instead of a pre-check — race-safe, ValidationError → 422 with a safe echoed message.
7. **Registration does NOT fire `event:<id>` revalidation** (Reconciliation #4: seats are island-only).
8. **`sitemap` tag added to every content revalidation hook** (pages publish, blog/event lifecycle) so `app/sitemap.ts` purges alongside.
9. **New manifest dependency: `website_mass_mailing` only** (newsletter block). `event_sale` is NOT added.
10. **SVG uploads rejected** (spec v1 default).
11. **Draft preview noindex** is delivered via page `metadata.robots` (Next pages cannot set response headers; a `<meta name="robots" content="noindex">` has the same crawler semantics as `X-Robots-Tag`).
12. **Editor reorder ships both @dnd-kit drag AND up/down buttons** — buttons make reorder e2e-testable and accessible.
13. **Rich HTML is sanitized once, server-side, on write AND re-sanitized on read of blog/event bodies** (Odoo stores blog `content` with `sanitize=False`). React renders it via `dangerouslySetInnerHTML` from the sanitized API only.
14. **Editor login carve-out**: `/api/v1/auth/login` allows internal users iff they hold the editor group; other internal users remain rejected.

## File map

```
odoo-addon/website_api/
  __manifest__.py                     MODIFY: version 19.0.2.0.0, + website_mass_mailing, + data/pages.xml
  migrations/19.0.2.0.0/post-migrate.py  NEW: content_json → draft/published copy + drop
  models/website_block.py             MODIFY: draft/published split, publish, seo+slug mixins, seeding
  models/redirect.py                  MODIFY: generalize revalidate tags hook
  models/product_template.py          MODIFY: override the new tags hook
  models/blog_post.py                 NEW: slug-redirect + revalidation hooks on blog.post
  models/event_event.py               NEW: slug-redirect + revalidation hooks on event.event
  models/__init__.py                  MODIFY: import new files
  utils/blocks.py                     NEW: block schema registry + validation + sanitize
  utils/auth_guard.py                 MODIFY: add require_editor
  utils/query.py                      (reused as-is)
  controllers/pages.py                MODIFY: published_json + seo + validation
  controllers/composer.py             NEW: draft GET/PUT, publish, preview-token
  controllers/media.py                NEW: upload/list/delete
  controllers/blog.py                 NEW: list/detail
  controllers/events.py               NEW: list/detail/availability/register
  controllers/newsletter.py           NEW: subscribe
  controllers/auth.py                 MODIFY: editor login carve-out
  controllers/seo.py                  MODIFY: sitemap extension
  controllers/__init__.py             MODIFY: import new files
  security/website_api_security.xml   MODIFY: designer implies editor
  views/block_page_views.xml          MODIFY: new fields + publish button
  data/pages.xml                      NEW: <function> seeding the homepage
  tests/test_blocks.py                NEW   tests/test_composer.py NEW
  tests/test_media.py                 NEW   tests/test_blog.py     NEW
  tests/test_events.py                NEW   tests/test_newsletter.py NEW
  tests/test_content_common.py        NEW: ContentCase base
  tests/test_pages.py                 MODIFY   tests/test_auth.py MODIFY (editor login)
  tests/__init__.py                   MODIFY

nextjs-app/
  package.json                        MODIFY: zod, @dnd-kit/*, @tiptap/*
  lib/blocks.ts                       NEW: zod schemas + types (mirror utils/blocks.py)
  lib/composer.ts                     NEW: editor API client (CSRF pattern)
  lib/content.ts                      NEW: blog/event fetch helpers + types
  components/blocks/*.tsx             13 components (3 rewritten, 10 new) + index.tsx registry
  components/NewsletterIsland.tsx     NEW
  components/EventSeatsIsland.tsx     NEW
  components/RegisterIsland.tsx       NEW
  components/SiteFooter.tsx           NEW
  components/editor/*                 NEW: EditorShell, BlockPalette, BlockPropsForm, TiptapField, MediaLibrary
  app/[[...slug]]/page.tsx            MODIFY: draft mode + metadata + wide layout
  app/blog/page.tsx  app/blog/[slug]/page.tsx        NEW
  app/events/page.tsx  app/events/[slug]/page.tsx    NEW
  app/editor/page.tsx  app/editor/[slug]/page.tsx    NEW
  app/api/draft/enable/route.ts  app/api/draft/disable/route.ts  NEW
  app/layout.tsx                      MODIFY: nav links + footer
  app/robots.ts                       MODIFY: disallow /editor
  .env.example                        MODIFY: PREVIEW_SECRET
  e2e/odoo.ts                         MODIFY: draft/publish helpers, editor user
  e2e/cms-page.spec.ts                MODIFY   e2e/blog.spec.ts NEW
  e2e/events.spec.ts                  NEW      e2e/composer.spec.ts NEW
```

## Environment commands (identical for every task)

Odoo unit suite (server must be STOPPED first: `lsof -ti :8069 | xargs kill`):
```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
Single test: `--test-tags /website_api:TestClass.test_method`. Dev server: `cd /Users/hacenemeziani/Documents/github/odoo19 && nohup python3 server/odoo-bin -c odoo-ce.conf > /tmp/odoo-dev.log 2>&1 &`.
e2e (Odoo must be RUNNING; port 3100 must be free): `cd nextjs-app && npm run test:e2e`.
**The config file is `odoo-ce.conf`** (community profile), NOT `odoo.conf`.

---

### Task 1: Model evolution — draft/published split, publish action, mixins, migration

**Files:**
- Modify: `odoo-addon/website_api/models/website_block.py`
- Modify: `odoo-addon/website_api/models/redirect.py`
- Modify: `odoo-addon/website_api/models/product_template.py`
- Modify: `odoo-addon/website_api/__manifest__.py` (version only, in this task)
- Create: `odoo-addon/website_api/migrations/19.0.2.0.0/post-migrate.py`
- Modify: `odoo-addon/website_api/views/block_page_views.xml`
- Modify: `odoo-addon/website_api/security/website_api_security.xml`
- Create: `odoo-addon/website_api/tests/test_content_common.py`
- Modify: `odoo-addon/website_api/tests/test_pages.py` (only where content_json is referenced)
- Modify: `odoo-addon/website_api/tests/__init__.py`

The pre-existing tests in `test_pages.py` (and e2e later) create pages with `content_json`; grep the whole addon for `content_json` and update every reference to the new fields as part of this task.

- [ ] **Step 1: Write the failing tests**

Create `odoo-addon/website_api/tests/test_content_common.py` — the shared base for all Slice 4 suites plus the model tests:

```python
"""Shared fixtures for the Slice 4 content suites + block_page model tests.

ContentCase gives every content test:
  - an editor user (INTERNAL + website_api.group_website_api_editor),
  - a portal user (non-editor, for 403 denials),
  - CSRF helpers identical in spirit to AuthCase.post() but with
    method support (PUT/DELETE) and file upload.
"""
from unittest.mock import patch

from odoo.tests import HttpCase, tagged

from odoo.addons.website_api.utils import revalidate


class ContentCase(HttpCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.website = cls.env['website'].get_current_website()
        cls.editor_user = cls.env['res.users'].create({
            'name': 'Content Editor',
            'login': 'editor@example.com',
            'email': 'editor@example.com',
            'password': 'editor123456',
            'group_ids': [
                (4, cls.env.ref('base.group_user').id),
                (4, cls.env.ref('website_api.group_website_api_editor').id),
            ],
        })
        cls.portal_user = cls.env['res.users'].create({
            'name': 'Content Portal',
            'login': 'content-portal@example.com',
            'email': 'content-portal@example.com',
            'password': 'portal123456',
            'group_ids': [(4, cls.env.ref('base.group_portal').id)],
        })

    def setUp(self):
        super().setUp()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', 'http://localhost:3100')
        # Seed the CSRF cookie the way the browser does: one safe GET.
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')
        self.assertTrue(self.token, 'CSRF cookie must be seeded before mutations')

    # -- request helpers -------------------------------------------------
    def login(self, login, password):
        self.authenticate(login, password)
        # authenticate() swaps the session cookie; re-seed CSRF for it.
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')

    def api_json(self, path, payload=None, method='POST'):
        return self.url_open(
            path,
            data=None if payload is None else __import__('json').dumps(payload),
            headers={
                'Content-Type': 'application/json',
                'X-CSRF-Token': self.token or '',
                'Origin': 'http://localhost:3100',
            },
            method=method,
        )

    def make_page(self, slug, blocks=None, published=True, **extra):
        content = {'schema_version': 1, 'blocks': blocks or []}
        vals = {
            'name': slug.title(),
            'slug': slug,
            'draft_json': content,
            'published_json': content if published else False,
            'is_published': published,
            'published_version': 1 if published else 0,
            'website_id': self.website.id,
        }
        vals.update(extra)
        return self.env['website_api.block_page'].create(vals)


@tagged('post_install', '-at_install')
class TestBlockPageModel(ContentCase):
    def test_action_publish_copies_draft_and_bumps_version(self):
        page = self.make_page('pub-flow', published=False)
        page.draft_json = {'schema_version': 1, 'blocks': [
            {'id': 'b1', 'type': 'hero', 'props': {'title': 'Hi'}}]}
        page.action_publish()
        self.assertTrue(page.is_published)
        self.assertEqual(page.published_version, 1)
        self.assertEqual(page.published_json['blocks'][0]['props']['title'], 'Hi')
        page.draft_json = {'schema_version': 1, 'blocks': []}
        page.action_publish()
        self.assertEqual(page.published_version, 2)
        self.assertEqual(page.published_json['blocks'], [])

    def test_draft_write_does_not_register_revalidation(self):
        page = self.make_page('draft-quiet')
        with patch.object(revalidate, '_register_revalidate') as mocked:
            page.write({'draft_json': {'schema_version': 1, 'blocks': []},
                        'draft_updated_at': False})
            mocked.assert_not_called()

    def test_publish_registers_page_and_sitemap_tags_once(self):
        page = self.make_page('tagged-page', published=False)
        with patch.object(revalidate, '_register_revalidate') as mocked:
            page.action_publish()
        tags = set().union(*(set(c.args[1]) for c in mocked.call_args_list))
        self.assertIn('page:tagged-page', tags)
        self.assertIn('sitemap', tags)

    def test_slug_rename_creates_redirect(self):
        page = self.make_page('old-slug')
        page.write({'slug': 'new-slug'})
        redirect = self.env['website_api.redirect'].search(
            [('from_path', '=', '/old-slug')])
        self.assertEqual(redirect.to_path, '/new-slug')

    def test_home_public_url_is_root(self):
        page = self.make_page('home')
        self.assertEqual(page._public_url(), '/')

    def test_seo_metadata_fields_exist(self):
        page = self.make_page('seo-page')
        # website.seo.metadata contributes these; reading must not raise.
        self.assertFalse(page.website_meta_title)
        self.assertFalse(page.website_meta_description)

    def test_migration_copies_content_json(self):
        """Exercise the real migration script against a simulated legacy table."""
        import importlib.util
        from pathlib import Path
        cr = self.env.cr
        cr.execute("ALTER TABLE website_api_block_page ADD COLUMN content_json jsonb")
        page = self.make_page('legacy', published=True)
        legacy = [{'id': 'l1', 'type': 'hero', 'props': {'title': 'Legacy'}}]
        cr.execute(
            "UPDATE website_api_block_page SET content_json = %s,"
            " draft_json = NULL, published_json = NULL, published_version = 0"
            " WHERE id = %s", (__import__('json').dumps(legacy), page.id))
        script = Path(__file__).parent.parent / 'migrations' / '19.0.2.0.0' / 'post-migrate.py'
        spec = importlib.util.spec_from_file_location('wa_migrate', script)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.migrate(cr, '19.0.1.0.0')
        page.invalidate_recordset()
        self.assertEqual(page.published_json, legacy)
        self.assertEqual(page.draft_json, legacy)
        self.assertEqual(page.published_version, 1)
        cr.execute("SELECT column_name FROM information_schema.columns"
                   " WHERE table_name='website_api_block_page' AND column_name='content_json'")
        self.assertFalse(cr.fetchall(), 'migration must drop content_json')
        module.migrate(cr, '19.0.1.0.0')  # idempotent re-run must not raise
```

Add `from . import test_content_common` to `tests/__init__.py` (keep alphabetical position near the other content suites; `common` must stay first).

- [ ] **Step 2: Run the new tests, verify they fail**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestBlockPageModel --stop-after-init
```
Expected: failures/errors (unknown fields `draft_json`, no `action_publish`, no migration script).

- [ ] **Step 3: Generalize the slug-redirect mixin's revalidation tags**

In `odoo-addon/website_api/models/redirect.py`, inside the mixin, the write() currently ends with a hard-coded product tag (`_register_revalidate(self.env, {'redirects', f'product:{record.id}'})`). Replace that call with:

```python
                _register_revalidate(
                    self.env, {'redirects'} | record._slug_redirect_extra_tags())
```

and add to the mixin body:

```python
    def _slug_redirect_extra_tags(self):
        """Model-specific cache tags to purge alongside the redirect map.

        The mixin is generic; each inheriting model knows which rendered
        surfaces its old URL was baked into.
        """
        self.ensure_one()
        return set()
```

In `odoo-addon/website_api/models/product_template.py` add the override (products keep today's exact behaviour):

```python
    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'product:{self.id}'}
```

- [ ] **Step 4: Rewrite `models/website_block.py`**

Replace the field block and add the new methods (keep the existing docstring/comment style; the create/write/unlink revalidation overrides are REPLACED by the versions below — draft writes must stay silent):

```python
from odoo import api, fields, models

from ..utils.revalidate import _register_revalidate

# Writes to these fields change what an anonymous visitor can see; only they
# may trigger cache invalidation. draft_json/draft_updated_at deliberately
# excluded: editors save drafts constantly and none of it is public.
PUBLIC_FIELDS = frozenset({'published_json', 'is_published', 'slug', 'name',
                           'website_id'})


class WebsiteApiBlockPage(models.Model):
    _name = 'website_api.block_page'
    _description = 'Composable content page served by the Next.js frontend'
    _inherit = [
        'website.published.multi.mixin',
        'website.seo.metadata',
        'website_api.slug_redirect.mixin',
    ]

    name = fields.Char(required=True)
    slug = fields.Char(required=True, index=True)
    # fields.Json stores falsy values as SQL NULL and reads them back as
    # False, never [] or {} — every consumer must guard with `or {}`.
    draft_json = fields.Json(
        help="Working copy the composer edits; never served to the public.")
    published_json = fields.Json(
        help="Live copy served by GET /api/v1/pages/<slug>.")
    draft_updated_at = fields.Datetime(readonly=True)
    published_version = fields.Integer(default=0, readonly=True,
        help="Bumped on every publish; a cache-key, not a version history.")

    _slug_website_uniq = models.Constraint(
        'unique(slug, website_id)',
        'The slug must be unique per website.')

    # -- slug_redirect.mixin hooks --------------------------------------
    def _slug_trigger_fields(self):
        return ('slug',)

    def _public_url(self):
        self.ensure_one()
        # The Next.js catch-all maps '/' to the page whose slug is 'home'.
        return '/' if self.slug == 'home' else f'/{self.slug}'

    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'page:{self.slug}', 'sitemap'}

    # -- revalidation ----------------------------------------------------
    def _revalidate_tags(self):
        return {f'page:{page.slug}' for page in self if page.slug} | {'sitemap'}

    @api.model_create_multi
    def create(self, vals_list):
        pages = super().create(vals_list)
        published = pages.filtered('is_published')
        if published:
            _register_revalidate(self.env, published._revalidate_tags())
        return pages

    def write(self, vals):
        if not PUBLIC_FIELDS & vals.keys():
            return super().write(vals)  # draft-only write: no cache impact
        # A slug rename must purge the OLD tag too, or the stale page
        # lingers at its previous URL until the TTL expires.
        old_tags = self._revalidate_tags()
        result = super().write(vals)
        _register_revalidate(self.env, old_tags | self._revalidate_tags())
        return result

    def unlink(self):
        tags = self._revalidate_tags()
        result = super().unlink()
        _register_revalidate(self.env, tags)
        return result

    # -- publish ---------------------------------------------------------
    def action_publish(self):
        self.ensure_one()
        self.write({
            'published_json': self.draft_json,
            'is_published': True,
            'published_version': self.published_version + 1,
        })
        return True
```

(`write()` on `published_json`/`is_published` fires the revalidation, so `action_publish` needs no extra call — the tags land in the same post-commit dedup set.)

- [ ] **Step 5: Write the migration**

`odoo-addon/website_api/migrations/19.0.2.0.0/post-migrate.py`:

```python
"""content_json -> draft_json/published_json.

Runs after the ORM created the new columns. Seeds BOTH copies from the
legacy column (an editor opening a legacy page must not face an empty
canvas), marks published rows as version 1, then drops the legacy column.
Idempotent: guarded by a column-exists check.
"""


def migrate(cr, version):
    cr.execute(
        "SELECT 1 FROM information_schema.columns"
        " WHERE table_name = 'website_api_block_page'"
        " AND column_name = 'content_json'")
    if not cr.fetchone():
        return
    cr.execute("""
        UPDATE website_api_block_page
           SET published_json = COALESCE(published_json, content_json),
               draft_json = COALESCE(draft_json, content_json)
         WHERE content_json IS NOT NULL
    """)
    cr.execute("""
        UPDATE website_api_block_page
           SET published_version = 1
         WHERE is_published AND published_version = 0
    """)
    cr.execute("ALTER TABLE website_api_block_page DROP COLUMN content_json")
```

Bump `__manifest__.py` `'version'` to `'19.0.2.0.0'` (migrations only run when the version increases).

Note: legacy `content_json` was a bare LIST of blocks; the new canonical shape is `{'schema_version': 1, 'blocks': [...]}`. The read path (Task 3) accepts both (`_blocks_of()` helper) so migrated rows keep rendering; the composer PUT only ever writes the dict shape.

- [ ] **Step 6: security + views**

`security/website_api_security.xml` — inside the existing file, extend the designer group so backoffice designers are automatically API editors (append after the editor group definition):

```xml
    <record id="website.group_website_designer" model="res.groups">
        <field name="implied_ids" eval="[(4, ref('website_api.group_website_api_editor'))]"/>
    </record>
```

`views/block_page_views.xml` — in the form view replace the `content_json` field with:

```xml
    <header>
        <button name="action_publish" type="object" string="Publish"
                class="btn-primary"/>
    </header>
```
(as the first child of `<form>`), and in the sheet:
```xml
    <field name="draft_json" widget="json"/>
    <field name="published_json" widget="json" readonly="1"/>
    <field name="published_version" readonly="1"/>
    <field name="draft_updated_at" readonly="1"/>
```
If the list view shows `content_json`, drop it there too.

- [ ] **Step 7: Purge remaining `content_json` references in the addon**

```bash
grep -rn "content_json" "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/odoo-addon/website_api"
```
Update every hit (except the migration script): `controllers/pages.py` will be rewritten in Task 3 — for THIS task just switch its read to `page.published_json` and add the list/dict tolerance so the suite stays green:

```python
        content = page.published_json or {}
        blocks = content.get('blocks', []) if isinstance(content, dict) else (content or [])
        return success({'slug': page.slug, 'name': page.name, 'blocks': blocks})
```
`tests/test_pages.py` fixture pages: change `'content_json': [...]` to `'published_json': {'schema_version': 1, 'blocks': [...]}` (keep `is_published` flags as-is).

- [ ] **Step 8: Run the suite**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
Expected: all green (195 pre-existing + 7 new). The `-u` also runs the real migration against the live DB (no-op: zero rows).

- [ ] **Step 9: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon docs && git commit -m "feat(slice4): block_page draft/published split, publish action, slug-redirect + seo mixins, migration"
```
**COMMIT POLICY (overrides every `git commit` step below):** this IS a git repository (branch `slice-0-foundation`), but the user has not asked for commits, so implementers must NOT run git commands at all. Skip every commit step silently; the controller will handle versioning if and when the user asks.

---

### Task 2: Server-side block schema registry (`utils/blocks.py`)

**Files:**
- Create: `odoo-addon/website_api/utils/blocks.py`
- Modify: `odoo-addon/website_api/utils/__init__.py` (import it BEFORE `auth_guard` — auth_guard must stay last)
- Create: `odoo-addon/website_api/tests/test_blocks.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

This module is the single Python source of truth for the 13 block types. The Zod schemas in Task 9 mirror it field-for-field (hand-kept in sync until Slice 5 generates both from OpenAPI).

- [ ] **Step 1: Write the failing tests**

`odoo-addon/website_api/tests/test_blocks.py`:

```python
from odoo.exceptions import ValidationError
from odoo.tests import TransactionCase, tagged

from odoo.addons.website_api.utils.blocks import (
    validate_content, sanitize_published,
)


@tagged('post_install', '-at_install')
class TestBlockValidation(TransactionCase):

    def _content(self, *blocks):
        return {'schema_version': 1, 'blocks': list(blocks)}

    def test_valid_hero_passes_and_is_normalized(self):
        content = self._content({'id': 'b1', 'type': 'hero', 'props': {
            'title': 'Welcome', 'subtitle': 'Sub',
            'primary_cta': {'label': 'Shop', 'href': '/shop'}}})
        cleaned = validate_content(self.env, content)
        self.assertEqual(cleaned['blocks'][0]['props']['title'], 'Welcome')

    def test_unknown_block_type_is_rejected_on_write(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'x', 'type': 'marquee', 'props': {}}))

    def test_unknown_prop_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'x', 'type': 'hero',
                 'props': {'title': 'ok', 'onclick': 'evil()'}}))

    def test_script_is_stripped_from_rich_text(self):
        content = self._content({'id': 'r1', 'type': 'rich_text', 'props': {
            'html': '<p onclick="x()">Hello</p><script>evil()</script>'
                    '<style>body{}</style>'}})
        cleaned = validate_content(self.env, content)
        html = cleaned['blocks'][0]['props']['html']
        self.assertIn('Hello', html)
        self.assertNotIn('<script', html)
        self.assertNotIn('onclick', html)
        self.assertNotIn('<style', html)

    def test_faq_answers_are_sanitized(self):
        content = self._content({'id': 'f1', 'type': 'faq', 'props': {
            'items': [{'q': 'Q?', 'a': '<p>A</p><script>x</script>'}]}})
        cleaned = validate_content(self.env, content)
        self.assertNotIn('<script', cleaned['blocks'][0]['props']['items'][0]['a'])

    def test_columns_reject_nested_columns(self):
        # columns hold html strings, not child blocks; the schema simply has
        # no recursion point — assert the prop shape is enforced.
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'c1', 'type': 'columns',
                 'props': {'columns': [{'blocks': []}]}}))

    def test_external_image_url_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'i1', 'type': 'image_text', 'props': {
                    'title': 'T', 'html': '<p>x</p>', 'side': 'left',
                    'image': {'attachment_id': 1,
                              'url': 'https://evil.example/x.png',
                              'alt': 'x'}}}))

    def test_dangling_attachment_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'i1', 'type': 'image_text', 'props': {
                    'title': 'T', 'html': '<p>x</p>', 'side': 'left',
                    'image': {'attachment_id': 99999999,
                              'url': '/web/image/99999999', 'alt': 'x'}}}))

    def test_javascript_href_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'b1', 'type': 'cta', 'props': {
                    'title': 'Go',
                    'button': {'label': 'x', 'href': 'javascript:alert(1)'}}}))

    def test_duplicate_block_ids_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'dup', 'type': 'hero', 'props': {'title': 'a'}},
                {'id': 'dup', 'type': 'hero', 'props': {'title': 'b'}}))

    def test_block_count_cap(self):
        blocks = [{'id': f'b{i}', 'type': 'hero', 'props': {'title': 'x'}}
                  for i in range(61)]
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(*blocks))

    def test_sanitize_published_drops_unknown_types_silently(self):
        # Defence-in-depth on the READ path: legacy/rogue rows must render
        # without the unknown block, never 500.
        content = self._content(
            {'id': 'ok', 'type': 'hero', 'props': {'title': 'Keep'}},
            {'id': 'bad', 'type': 'marquee', 'props': {}})
        kept = sanitize_published(content)
        self.assertEqual([b['id'] for b in kept['blocks']], ['ok'])

    def test_sanitize_published_accepts_legacy_bare_list(self):
        kept = sanitize_published([
            {'id': 'ok', 'type': 'hero', 'props': {'title': 'Keep'}}])
        self.assertEqual(len(kept['blocks']), 1)
        self.assertEqual(kept['schema_version'], 1)
```

Add `from . import test_blocks` to `tests/__init__.py`.

- [ ] **Step 2: Run to verify failure** (module missing → ImportError):

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestBlockValidation --stop-after-init
```

- [ ] **Step 3: Implement `utils/blocks.py`**

```python
"""The closed, typed block library — the Python source of truth.

Locked decision D-4.1: a FIXED set of 13 block types with validated props,
stored as an ordered flat list {id, type, props}. Unknown types fail closed.
The Zod schemas in nextjs-app/lib/blocks.ts mirror this file field-for-field
(hand-kept in sync until Slice 5 generates both from one contract).

Two entry points:
  validate_content(env, content)  -- WRITE path (composer PUT). Strict:
      any violation raises ValidationError (=> 422). Sanitizes every
      html-bearing prop in place and returns the cleaned dict.
  sanitize_published(content)     -- READ path (public GET). Lenient:
      drops unknown/invalid blocks instead of failing, so one rogue row
      can never 500 a public page. No env needed: html was already
      sanitized on write.
"""
from odoo.exceptions import ValidationError
from odoo.tools.mail import html_sanitize

MAX_BLOCKS = 60
MAX_ID_LEN = 40

# Strictest useful profile: keep structural tags, strip every attribute we
# don't need, all inline style, all classes, forms and conditional comments.
_SANITIZE_KWARGS = dict(
    silent=True, sanitize_tags=True, sanitize_attributes=True,
    sanitize_style=True, sanitize_form=True, strip_style=True,
    strip_classes=True,
)


def _clean_html(value, max_len):
    if not isinstance(value, str):
        raise ValidationError("Rich text must be a string.")
    if len(value) > max_len:
        raise ValidationError("Rich text is too long.")
    return html_sanitize(value, **_SANITIZE_KWARGS) or ''


# -- primitive validators (each returns the cleaned value) ----------------

def _string(max_len, required=True):
    def check(env, value):
        if value in (None, ''):
            if required:
                raise ValidationError("A required text field is missing.")
            return ''
        if not isinstance(value, str):
            raise ValidationError("Expected a string.")
        if len(value) > max_len:
            raise ValidationError("Text too long (max %s chars)." % max_len)
        return value
    return check


def _html(max_len):
    def check(env, value):
        return _clean_html(value or '', max_len)
    return check


def _boolean(env, value):
    if value is None:
        return False
    if not isinstance(value, bool):
        raise ValidationError("Expected a boolean.")
    return value


def _int_range(lo, hi, default):
    def check(env, value):
        if value is None:
            return default
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValidationError("Expected an integer.")
        if not lo <= value <= hi:
            raise ValidationError("Integer out of range [%s, %s]." % (lo, hi))
        return value
    return check


def _enum(*choices):
    def check(env, value):
        if value is None:
            return choices[0]
        if value not in choices:
            raise ValidationError("Value must be one of %s." % (choices,))
        return value
    return check


def _href(env, value):
    ok = isinstance(value, str) and 0 < len(value) <= 500 and (
        value.startswith('/') or value.startswith('https://')
        or value.startswith('http://'))
    if not ok or value.startswith('//'):
        raise ValidationError(
            "Links must be site-relative ('/...') or http(s) URLs.")
    return value


def _object(shape, required=True):
    def check(env, value):
        if value in (None, {}, ''):
            if required:
                raise ValidationError("A required object is missing.")
            return None
        if not isinstance(value, dict):
            raise ValidationError("Expected an object.")
        unknown = set(value) - set(shape)
        if unknown:
            raise ValidationError("Unknown keys: %s" % sorted(unknown))
        return {key: validator(env, value.get(key))
                for key, validator in shape.items()}
    return check


def _array(item_validator, min_items, max_items):
    def check(env, value):
        if not isinstance(value, list):
            raise ValidationError("Expected a list.")
        if not min_items <= len(value) <= max_items:
            raise ValidationError(
                "List length must be within [%s, %s]." % (min_items, max_items))
        return [item_validator(env, item) for item in value]
    return check


def _image(env, value):
    """Media reference: id + a /web/image URL + alt text.

    The URL prefix pin means a page can never embed an external image
    (no mixed content, no exfil beacons); the attachment existence check
    keeps the editor's media library the only source.
    """
    checker = _object({
        'attachment_id': _int_range(1, 2**31 - 1, None),
        'url': _string(500),
        'alt': _string(200, required=False),
    }, required=False)
    cleaned = checker(env, value)
    if cleaned is None:
        return None
    if cleaned['attachment_id'] is None:
        raise ValidationError("Image needs an attachment_id.")
    if not cleaned['url'].startswith('/web/image/'):
        raise ValidationError("Images must be served from /web/image/.")
    if env is not None:
        exists = env['ir.attachment'].sudo().search_count(
            [('id', '=', cleaned['attachment_id']),
             ('res_model', '=', 'website_api.media')])
        if not exists:
            raise ValidationError("Image attachment does not exist.")
    return cleaned


_CTA = _object({'label': _string(80), 'href': _href}, required=False)
_CTA_REQUIRED = _object({'label': _string(80), 'href': _href})

REGISTRY = {
    'hero': _object({
        'title': _string(200),
        'subtitle': _string(500, required=False),
        'primary_cta': _CTA,
        'secondary_cta': _CTA,
        'image': _image,
        'align': _enum('center', 'left'),
    }),
    'rich_text': _object({'html': _html(50_000)}),
    'columns': _object({
        'columns': _array(_object({
            'heading': _string(120, required=False),
            'html': _html(10_000),
        }), 1, 4),
    }),
    'image_text': _object({
        'title': _string(200),
        'html': _html(10_000),
        'image': _image,
        'side': _enum('left', 'right'),
    }),
    'feature_grid': _object({
        'title': _string(200, required=False),
        'items': _array(_object({
            'icon': _string(8, required=False),  # an emoji, not markup
            'title': _string(120),
            'text': _string(500, required=False),
        }), 1, 12),
    }),
    'logo_strip': _object({
        'title': _string(200, required=False),
        'logos': _array(_object({
            'name': _string(80),
            'image': _image,
        }), 1, 12),
    }),
    'stats': _object({
        'items': _array(_object({
            'value': _string(40),
            'label': _string(120),
        }), 1, 8),
    }),
    'testimonials': _object({
        'items': _array(_object({
            'quote': _string(600),
            'author': _string(120),
            'role': _string(120, required=False),
        }), 1, 6),
    }),
    'pricing_table': _object({
        'title': _string(200, required=False),
        # price is marketing COPY (a string), never arithmetic: the
        # pricing oracle stays in Odoo, per the locked decision.
        'plans': _array(_object({
            'name': _string(80),
            'price': _string(40),
            'period': _string(40, required=False),
            'features': _array(_string(120), 0, 12),
            'cta': _CTA,
            'highlighted': _boolean,
        }), 1, 4),
    }),
    'faq': _object({
        'title': _string(200, required=False),
        'items': _array(_object({
            'q': _string(300),
            'a': _html(5_000),
        }), 1, 20),
    }),
    'cta': _object({
        'title': _string(200),
        'text': _string(500, required=False),
        'button': _CTA_REQUIRED,
    }),
    'product_grid': _object({
        'title': _string(200, required=False),
        'limit': _int_range(1, 12, 8),
        'category_id': _int_range(1, 2**31 - 1, None),
    }),
    'newsletter': _object({
        'title': _string(200, required=False),
        'text': _string(500, required=False),
    }),
}


def validate_content(env, content):
    """Strict write-path validation. Returns the cleaned content dict."""
    if not isinstance(content, dict):
        raise ValidationError("Content must be an object.")
    if content.get('schema_version') != 1:
        raise ValidationError("Unsupported schema_version.")
    blocks = content.get('blocks')
    if not isinstance(blocks, list):
        raise ValidationError("'blocks' must be a list.")
    if len(blocks) > MAX_BLOCKS:
        raise ValidationError("A page holds at most %s blocks." % MAX_BLOCKS)
    seen_ids, cleaned = set(), []
    for block in blocks:
        if not isinstance(block, dict):
            raise ValidationError("Each block must be an object.")
        block_id = block.get('id')
        if (not isinstance(block_id, str) or not block_id
                or len(block_id) > MAX_ID_LEN
                or not block_id.replace('-', '').replace('_', '').isalnum()):
            raise ValidationError("Invalid block id.")
        if block_id in seen_ids:
            raise ValidationError("Duplicate block id: %s" % block_id)
        seen_ids.add(block_id)
        block_type = block.get('type')
        if block_type not in REGISTRY:
            raise ValidationError("Unknown block type: %r" % block_type)
        extra = set(block) - {'id', 'type', 'props'}
        if extra:
            raise ValidationError("Unknown block keys: %s" % sorted(extra))
        props = REGISTRY[block_type](env, block.get('props') or {})
        cleaned.append({'id': block_id, 'type': block_type, 'props': props})
    return {'schema_version': 1, 'blocks': cleaned}


def sanitize_published(content):
    """Lenient read-path filter: keep only blocks whose type is known.

    Accepts the canonical dict shape AND the legacy bare-list shape
    (pre-migration content_json rows were plain lists).
    """
    if isinstance(content, list):
        blocks = content
    elif isinstance(content, dict):
        blocks = content.get('blocks') or []
    else:
        blocks = []
    kept = [
        {'id': block.get('id') or '', 'type': block['type'],
         'props': block.get('props') or {}}
        for block in blocks
        if isinstance(block, dict) and block.get('type') in REGISTRY
    ]
    return {'schema_version': 1, 'blocks': kept}
```

In `utils/__init__.py` add `from . import blocks` BEFORE the `auth_guard` import (auth_guard stays last).

- [ ] **Step 4: Run and pass**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestBlockValidation --stop-after-init
```

- [ ] **Step 5: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon && git commit -m "feat(slice4): typed block registry with strict write validation and lenient read filter"
```

---

### Task 3: Pages read rework + composer endpoints + editor guard + editor login carve-out

**Files:**
- Modify: `odoo-addon/website_api/utils/auth_guard.py` (add `require_editor`)
- Modify: `odoo-addon/website_api/controllers/pages.py`
- Create: `odoo-addon/website_api/controllers/composer.py`
- Modify: `odoo-addon/website_api/controllers/auth.py` (editor login carve-out)
- Modify: `odoo-addon/website_api/controllers/__init__.py`
- Create: `odoo-addon/website_api/tests/test_composer.py`
- Modify: `odoo-addon/website_api/tests/test_auth.py` (one new test; adjust nothing else)
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the failing tests**

`odoo-addon/website_api/tests/test_composer.py`:

```python
import json

from odoo.tests import tagged

from .test_content_common import ContentCase

HERO = {'id': 'h1', 'type': 'hero', 'props': {'title': 'Draft title'}}
CONTENT = {'schema_version': 1, 'blocks': [HERO]}


@tagged('post_install', '-at_install')
class TestComposerEndpoints(ContentCase):

    def _page(self, slug='composer-page', **kw):
        return self.make_page(slug, blocks=[
            {'id': 'p1', 'type': 'hero', 'props': {'title': 'Published title'}},
        ], **kw)

    # -- public read -----------------------------------------------------
    def test_public_read_serves_published_json_with_seo_and_version(self):
        page = self._page()
        page.write({'website_meta_title': 'Meta T',
                    'website_meta_description': 'Meta D'})
        response = self.url_open('/api/v1/pages/composer-page')
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertEqual(data['blocks'][0]['props']['title'], 'Published title')
        self.assertEqual(data['published_version'], 1)
        self.assertEqual(data['seo']['title'], 'Meta T')

    def test_public_read_drops_unknown_block_types(self):
        page = self._page('rogue-page')
        page.published_json = {'schema_version': 1, 'blocks': [
            {'id': 'ok', 'type': 'hero', 'props': {'title': 'Keep'}},
            {'id': 'bad', 'type': 'marquee', 'props': {}}]}
        data = self.url_open('/api/v1/pages/rogue-page').json()['data']
        self.assertEqual([b['id'] for b in data['blocks']], ['ok'])

    def test_draft_edit_does_not_change_public_output(self):
        self._page('stable-page')
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/pages/stable-page/draft',
                                 CONTENT, method='PUT')
        self.assertEqual(response.status_code, 200)
        self.logout()
        data = self.url_open('/api/v1/pages/stable-page').json()['data']
        self.assertEqual(data['blocks'][0]['props']['title'], 'Published title')

    # -- editor endpoints ------------------------------------------------
    def test_draft_get_requires_auth_then_editor(self):
        self._page('locked-page')
        response = self.url_open('/api/v1/pages/locked-page/draft')
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open('/api/v1/pages/locked-page/draft')
        self.assertEqual(response.status_code, 403)

    def test_draft_put_denials(self):
        self._page('deny-page')
        # anonymous
        response = self.api_json('/api/v1/pages/deny-page/draft', CONTENT, 'PUT')
        self.assertEqual(response.status_code, 401)
        # portal (authenticated, not an editor)
        self.login('content-portal@example.com', 'portal123456')
        response = self.api_json('/api/v1/pages/deny-page/draft', CONTENT, 'PUT')
        self.assertEqual(response.status_code, 403)
        # editor without CSRF header
        self.login('editor@example.com', 'editor123456')
        response = self.url_open(
            '/api/v1/pages/deny-page/draft', data=json.dumps(CONTENT),
            headers={'Content-Type': 'application/json',
                     'Origin': 'http://localhost:3100'},
            method='PUT')
        self.assertEqual(response.status_code, 403)

    def test_draft_put_validates_and_saves(self):
        page = self._page('edit-page')
        self.login('editor@example.com', 'editor123456')
        bad = {'schema_version': 1, 'blocks': [
            {'id': 'x', 'type': 'marquee', 'props': {}}]}
        response = self.api_json('/api/v1/pages/edit-page/draft', bad, 'PUT')
        self.assertEqual(response.status_code, 422)
        response = self.api_json('/api/v1/pages/edit-page/draft', CONTENT, 'PUT')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['draft_updated_at'])
        self.assertEqual(page.draft_json['blocks'][0]['props']['title'],
                         'Draft title')

    def test_publish_copies_draft_and_fires_one_tag_set(self):
        page = self._page('publish-page', published=False)
        self.login('editor@example.com', 'editor123456')
        self.api_json('/api/v1/pages/publish-page/draft', CONTENT, 'PUT')
        response = self.api_json('/api/v1/pages/publish-page/publish', {})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['data']['published_version'], 1)
        self.assertTrue(page.is_published)
        self.assertEqual(page.published_json['blocks'][0]['props']['title'],
                         'Draft title')
        self.logout()
        data = self.url_open('/api/v1/pages/publish-page').json()['data']
        self.assertEqual(data['blocks'][0]['props']['title'], 'Draft title')

    def test_unknown_slug_404s_the_same_for_all_editor_routes(self):
        self.login('editor@example.com', 'editor123456')
        for path, method, payload in (
                ('/api/v1/pages/ghost/draft', 'GET', None),
                ('/api/v1/pages/ghost/draft', 'PUT', CONTENT),
                ('/api/v1/pages/ghost/publish', 'POST', {}),
                ('/api/v1/pages/ghost/preview-token', 'POST', {})):
            if method == 'GET':
                response = self.url_open(path)
            else:
                response = self.api_json(path, payload, method)
            self.assertEqual(response.status_code, 404, path)

    # -- preview tokens --------------------------------------------------
    def test_preview_token_minted_and_shaped(self):
        self._page('token-page')
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.preview_secret', 'preview-secret-for-tests')
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/pages/token-page/preview-token', {})
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertIn('token', data)
        self.assertEqual(data['slug'], 'token-page')
        payload, _, signature = data['token'].partition('.')
        self.assertTrue(payload and signature)

    def test_preview_token_fails_closed_without_secret(self):
        self._page('closed-page')
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.preview_secret', '')
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/pages/closed-page/preview-token', {})
        self.assertEqual(response.status_code, 503)

    def logout(self):
        self.authenticate(None, None)
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')
```

In `tests/test_auth.py` add ONE test to the existing class (do not restructure anything):

```python
    def test_editor_internal_user_may_log_in(self):
        editor = self.env['res.users'].create({
            'name': 'Login Editor', 'login': 'login-editor@example.com',
            'email': 'login-editor@example.com', 'password': 'editor123456',
            'group_ids': [
                (4, self.env.ref('base.group_user').id),
                (4, self.env.ref('website_api.group_website_api_editor').id),
            ],
        })
        response = self.post('/api/v1/auth/login', {
            'login': 'login-editor@example.com', 'password': 'editor123456'})
        self.assertEqual(response.status_code, 200)
```
The existing internal-user denial test MUST stay untouched and green (its fixture user has no editor group).

Add `from . import test_composer` to `tests/__init__.py`.

- [ ] **Step 2: Run to verify failure**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestComposerEndpoints --stop-after-init
```

- [ ] **Step 3: Add `require_editor` to `utils/auth_guard.py`**

Append next to `require_user` (same style):

```python
EDITOR_GROUP = 'website_api.group_website_api_editor'


def require_editor(func):
    """401 for anonymous, 403 for any authenticated non-editor.

    The editor group is THE authorization gate for composer/media routes;
    the Next.js editor UI merely reflects it. base.group_system passes so
    the admin can always operate the composer.
    """
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        user = request.env.user
        if user._is_public():
            raise ApiError(401, 'unauthorized', 'Authentication required')
        if not (user.has_group(EDITOR_GROUP)
                or user.has_group('base.group_system')):
            raise ApiError(403, 'forbidden', 'Editor access required')
        return func(*args, **kwargs)
    return wrapper
```
(Match the existing import/functools usage in the file; `ApiError` is already imported there.)

- [ ] **Step 4: Rewrite `controllers/pages.py` public GET**

```python
from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.blocks import sanitize_published
from ..utils.response import ApiError, success


class PagesController(http.Controller):

    @http.route('/api/v1/pages/<string:slug>', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def get_page(self, slug, **kwargs):
        # website_published in the domain is defence in depth; the record
        # rule for public/portal is the primary control.
        page = request.env['website_api.block_page'].search([
            ('slug', '=', slug), ('website_published', '=', True)], limit=1)
        if not page:
            raise ApiError(404, 'not_found', 'Page not found')
        content = sanitize_published(page.published_json)
        return success({
            'slug': page.slug,
            'name': page.name,
            'published_version': page.published_version,
            'seo': {
                'title': page.website_meta_title or page.name,
                'description': page.website_meta_description or '',
                'og_image': page.website_meta_og_img or '',
            },
            'blocks': content['blocks'],
        })
```

- [ ] **Step 5: Create `controllers/composer.py`**

```python
import base64
import hmac
import json
import time
from hashlib import sha256

from odoo import fields, http
from odoo.http import request

from ..utils.auth_guard import api_endpoint, require_editor
from ..utils.blocks import validate_content
from ..utils.body import json_body
from ..utils.response import ApiError, success

TOKEN_TTL_SECONDS = 15 * 60


def _editor_page(slug):
    """Resolve a page for an editor; same 404 for missing and for rows the
    editor cannot read, so slugs don't leak."""
    page = request.env['website_api.block_page'].search(
        [('slug', '=', slug)], limit=1)
    if not page:
        raise ApiError(404, 'not_found', 'Page not found')
    return page


class ComposerController(http.Controller):

    @http.route('/api/v1/pages/<string:slug>/draft', type='http',
                auth='public', methods=['GET'], csrf=False)
    @api_endpoint()
    @require_editor
    def get_draft(self, slug, **kwargs):
        page = _editor_page(slug)
        content = page.draft_json or {'schema_version': 1, 'blocks': []}
        if isinstance(content, list):  # legacy bare-list shape
            content = {'schema_version': 1, 'blocks': content}
        return success({
            'slug': page.slug,
            'name': page.name,
            'draft': content,
            'draft_updated_at': fields.Datetime.to_string(page.draft_updated_at)
                if page.draft_updated_at else None,
            'published_version': page.published_version,
            'is_published': page.is_published,
        }, headers=[('Cache-Control', 'private, no-store')])

    @http.route('/api/v1/pages/<string:slug>/draft', type='http',
                auth='public', methods=['PUT'], csrf=False)
    @api_endpoint()
    @require_editor
    def put_draft(self, slug, **kwargs):
        page = _editor_page(slug)
        cleaned = validate_content(request.env, json_body())
        page.write({'draft_json': cleaned,
                    'draft_updated_at': fields.Datetime.now()})
        return success({
            'slug': page.slug,
            'draft_updated_at': fields.Datetime.to_string(page.draft_updated_at),
        }, headers=[('Cache-Control', 'private, no-store')])

    @http.route('/api/v1/pages/<string:slug>/publish', type='http',
                auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def publish(self, slug, **kwargs):
        page = _editor_page(slug)
        # Re-validate at the publish boundary too: the draft was validated
        # on write, but publish is the moment content goes public.
        page.write({'draft_json': validate_content(
            request.env, page.draft_json or {'schema_version': 1, 'blocks': []})})
        page.action_publish()
        return success({'slug': page.slug,
                        'published_version': page.published_version},
                       headers=[('Cache-Control', 'private, no-store')])

    @http.route('/api/v1/pages/<string:slug>/preview-token', type='http',
                auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def preview_token(self, slug, **kwargs):
        page = _editor_page(slug)
        secret = request.env['ir.config_parameter'].sudo().get_param(
            'website_api.preview_secret')
        if not secret:
            # FAIL CLOSED, mirroring utils/hmac_guard.py: an unset secret
            # must never silently disable the gate.
            raise ApiError(503, 'preview_unconfigured',
                           'website_api.preview_secret is not set')
        expires = int(time.time()) + TOKEN_TTL_SECONDS
        payload = base64.urlsafe_b64encode(json.dumps({
            'slug': page.slug,
            'uid': request.env.user.id,
            'exp': expires,
        }).encode()).decode().rstrip('=')
        signature = hmac.new(secret.encode(), payload.encode(), sha256).hexdigest()
        return success({
            'slug': page.slug,
            'token': f'{payload}.{signature}',
            'expires_at': expires,
        }, headers=[('Cache-Control', 'private, no-store')])
```

NOTE — no `save_session=False` on any composer route: they are session-bound. Register `composer` in `controllers/__init__.py` (order does not matter there beyond existing conventions; append after `pages`).

- [ ] **Step 6: Editor login carve-out in `controllers/auth.py`**

VERIFIED shape of the current code: the helper is `_reject_internal_user(uid)` at `controllers/auth.py:48`; it calls `user._is_internal()` (`:57`) and raises `ApiError(403, 'internal_login_forbidden', ...)` (`:59`). It is called twice — `:115` (post-authenticate) and `:160` (post-MFA, "defence in depth"). Put the carve-out INSIDE the helper so both call sites inherit it:

```python
    if user._is_internal() and not (
            user.has_group('website_api.group_website_api_editor')
            or user.has_group('base.group_system')):
        raise ApiError(403, 'internal_login_forbidden', ...)
```
Keep the existing error code `internal_login_forbidden` and the existing message verbatim — an existing unit test and `cart.spec.ts` assert the non-editor internal user is still rejected. Extend the helper's docstring with one line saying why editors are the sanctioned exception (they need the session cookie for the composer endpoints).

- [ ] **Step 7: Run the suite** (composer class first, then full):

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
Expected: everything green.

- [ ] **Step 8: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon && git commit -m "feat(slice4): composer draft/publish/preview endpoints, require_editor, editor login carve-out"
```

---

### Task 4: Media endpoints over `ir.attachment`

**Files:**
- Create: `odoo-addon/website_api/controllers/media.py`
- Modify: `odoo-addon/website_api/controllers/__init__.py`
- Create: `odoo-addon/website_api/tests/test_media.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the failing tests**

`odoo-addon/website_api/tests/test_media.py`:

```python
import io

from odoo.tests import tagged

from .test_content_common import ContentCase

# 1x1 PNG (67 bytes) — a real, valid image for mimetype guessing.
PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d494844520000000100000001080600000'
    '01f15c4890000000d49444154789c626001000000ffff030000060005'
    '57bfabd40000000049454e44ae426082')


class MediaCase(ContentCase):
    def upload(self, name='pic.png', payload=PNG, mimetype='image/png'):
        return self.opener.post(
            self.base_url() + '/api/v1/media',
            files={'file': (name, io.BytesIO(payload), mimetype)},
            headers={'X-CSRF-Token': self.token or '',
                     'Origin': 'http://localhost:3100'},
            timeout=30)


@tagged('post_install', '-at_install')
class TestMediaEndpoints(MediaCase):

    def test_upload_requires_editor(self):
        response = self.upload()
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.upload()
        self.assertEqual(response.status_code, 403)

    def test_upload_and_shape(self):
        self.login('editor@example.com', 'editor123456')
        response = self.upload()
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertTrue(data['id'])
        self.assertEqual(data['mimetype'], 'image/png')
        self.assertTrue(data['url'].startswith('/web/image/'))
        self.assertIn(data['checksum'][:8], data['url'])
        attachment = self.env['ir.attachment'].browse(data['id'])
        self.assertEqual(attachment.res_model, 'website_api.media')
        self.assertTrue(attachment.public)

    def test_upload_dedup_shares_filestore(self):
        self.login('editor@example.com', 'editor123456')
        first = self.upload().json()['data']
        second = self.upload(name='again.png').json()['data']
        a1 = self.env['ir.attachment'].browse(first['id'])
        a2 = self.env['ir.attachment'].browse(second['id'])
        self.assertNotEqual(a1.id, a2.id)
        self.assertEqual(a1.checksum, a2.checksum)
        self.assertEqual(a1.store_fname, a2.store_fname)

    def test_svg_and_nonimage_rejected(self):
        self.login('editor@example.com', 'editor123456')
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'
        response = self.upload(name='x.svg', payload=svg,
                               mimetype='image/svg+xml')
        self.assertEqual(response.status_code, 422)
        response = self.upload(name='x.pdf', payload=b'%PDF-1.4 fake',
                               mimetype='application/pdf')
        self.assertEqual(response.status_code, 422)

    def test_oversize_rejected(self):
        self.login('editor@example.com', 'editor123456')
        big = PNG + b'\0' * (5 * 1024 * 1024)
        response = self.upload(payload=big)
        self.assertEqual(response.status_code, 422)

    def test_public_bytes_serve_anonymously_and_immutably(self):
        self.login('editor@example.com', 'editor123456')
        data = self.upload().json()['data']
        self.logout()
        response = self.url_open(data['url'])
        self.assertEqual(response.status_code, 200)
        self.assertIn('immutable', response.headers.get('Cache-Control', ''))

    def test_private_attachment_not_served_anonymously(self):
        secret = self.env['ir.attachment'].create({
            'name': 'secret.png', 'raw': PNG, 'public': False,
            'res_model': 'website_api.media', 'res_id': 0})
        self.logout()
        response = self.url_open(f'/web/image/{secret.id}')
        # Odoo answers a placeholder/404, never the private bytes.
        self.assertNotEqual(response.content[:8], PNG[:8])

    def test_list_requires_editor_and_paginates(self):
        self.login('editor@example.com', 'editor123456')
        for index in range(3):
            self.upload(name=f'pic-{index}.png',
                        payload=PNG + bytes([index]))
        response = self.url_open('/api/v1/media?limit=2')
        self.assertEqual(response.status_code, 200)
        body = response.json()['data']
        self.assertEqual(len(body['items']), 2)
        self.assertTrue(body['next_cursor'])
        self.logout()
        self.assertEqual(self.url_open('/api/v1/media').status_code, 401)

    def test_delete_referenced_conflicts_unreferenced_succeeds(self):
        self.login('editor@example.com', 'editor123456')
        used = self.upload(name='used.png').json()['data']
        free = self.upload(name='free.png', payload=PNG + b'x').json()['data']
        self.make_page('media-page', blocks=[{
            'id': 'i1', 'type': 'image_text', 'props': {
                'title': 'T', 'html': '<p>x</p>', 'side': 'left',
                'image': {'attachment_id': used['id'], 'url': used['url'],
                          'alt': 'x'}}}])
        response = self.api_json(f"/api/v1/media/{used['id']}", None, 'DELETE')
        self.assertEqual(response.status_code, 409)
        response = self.api_json(f"/api/v1/media/{free['id']}", None, 'DELETE')
        self.assertEqual(response.status_code, 200)
        self.assertFalse(self.env['ir.attachment'].browse(free['id']).exists())

    def logout(self):
        self.authenticate(None, None)
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')
```

Add the import to `tests/__init__.py`. NOTE for the implementer: `self.opener` is a `requests.Session`; multipart goes through `self.opener.post(..., files=...)` directly because `url_open` has no files parameter. `make_page` validates against the attachment created in the same transaction — HttpCase route handlers run in a separate transaction/cursor from the test env; both cursors see committed... they do NOT. HttpCase in Odoo 19 shares one registry but routes open their own cursor; `self.env.cr` is the test cursor. **Uploads happen over HTTP (route cursor, committed by the route), so the test env must `invalidate` and can browse them; records created via `self.env` are visible to routes because HttpCase runs with a single shared cursor patched in (`odoo.tests.HttpCase` uses `cls.env.cr` for the HTTP side in 19)** — this is the same pattern every existing endpoint test in the addon already relies on (see `test_pages.py` creating pages via `self.env` and reading them over HTTP). Follow the established pattern; if an assertion sees stale data, add `self.env.invalidate_all()` after HTTP calls exactly as the existing suites do.

- [ ] **Step 2: Run to verify failure** (`--test-tags /website_api:TestMediaEndpoints`).

- [ ] **Step 3: Implement `controllers/media.py`**

```python
import json

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint, require_editor
from ..utils.query import parse_pagination
from ..utils.response import ApiError, success

# SVG deliberately absent: it is a stored-XSS vector (spec §7). Revisit
# only with a hardened sanitizer.
ALLOWED_MIMETYPES = {'image/png', 'image/jpeg', 'image/webp', 'image/gif'}
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MEDIA_MODEL_TAG = 'website_api.media'  # a library key, not a real model
NO_STORE = [('Cache-Control', 'private, no-store')]


def _serialize(attachment):
    return {
        'id': attachment.id,
        'name': attachment.name,
        'mimetype': attachment.mimetype,
        'checksum': attachment.checksum,
        # /web/image/<id>-<unique> answers immutable + long max-age; a
        # content change yields a new checksum, hence a new URL.
        'url': f'/web/image/{attachment.id}-{attachment.checksum}/{attachment.name}',
    }


class MediaController(http.Controller):

    @http.route('/api/v1/media', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def upload(self, **kwargs):
        upload = request.httprequest.files.get('file')
        if upload is None or not upload.filename:
            raise ApiError(422, 'invalid_field', "multipart 'file' is required")
        payload = upload.read()
        if len(payload) > MAX_UPLOAD_BYTES:
            raise ApiError(422, 'file_too_large',
                           'Uploads are capped at 5 MiB')
        attachment = request.env['ir.attachment'].create({
            'name': upload.filename,
            'raw': payload,
            'type': 'binary',
            'public': True,  # website imagery is meant to be public
            'res_model': MEDIA_MODEL_TAG,
            'res_id': 0,
        })
        # Trust Odoo's guessed mimetype (magic bytes via _check_contents),
        # not the client-declared one.
        if attachment.mimetype not in ALLOWED_MIMETYPES:
            raise ApiError(422, 'unsupported_media_type',
                           'Only PNG, JPEG, WebP and GIF are accepted')
        return success(_serialize(attachment), headers=NO_STORE)

    @http.route('/api/v1/media', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    @require_editor
    def library(self, **params):
        limit, cursor = parse_pagination(params)
        domain = [('res_model', '=', MEDIA_MODEL_TAG)]
        if cursor:
            domain.append(('id', '<', cursor))
        items = request.env['ir.attachment'].search(
            domain, order='id desc', limit=limit)
        return success({
            'items': [_serialize(attachment) for attachment in items],
            'next_cursor': items[-1].id if len(items) == limit else None,
        }, headers=NO_STORE)

    @http.route('/api/v1/media/<int:attachment_id>', type='http',
                auth='public', methods=['DELETE'], csrf=False)
    @api_endpoint()
    @require_editor
    def delete(self, attachment_id, **kwargs):
        attachment = request.env['ir.attachment'].search(
            [('id', '=', attachment_id),
             ('res_model', '=', MEDIA_MODEL_TAG)], limit=1)
        if not attachment:
            raise ApiError(404, 'not_found', 'Attachment not found')
        needle = f'"attachment_id": {attachment.id}'
        # Small-N scan over both JSON copies of every page; an app-level
        # referential check, not a DB constraint.
        pages = request.env['website_api.block_page'].sudo().search([])
        for page in pages:
            for content in (page.draft_json, page.published_json):
                if content and needle in json.dumps(content):
                    raise ApiError(409, 'attachment_in_use',
                                   f'Used by page "{page.slug}"')
        attachment.unlink()
        return success({'deleted': attachment_id}, headers=NO_STORE)
```
Wait — `json.dumps` emits `"attachment_id": N` with that exact spacing, so the needle matches; keep the two in sync (this is why `_serialize`/props always store the integer, never a string).

`parse_pagination(params)` returns `(limit, cursor)` — confirm the exact return contract in `utils/query.py` before use and adapt the unpacking if it differs.

- [ ] **Step 4: Run and pass, then commit**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon && git commit -m "feat(slice4): media library endpoints over ir.attachment with checksum URLs"
```

---

### Task 5: Blog read endpoints

**Files:**
- Create: `odoo-addon/website_api/controllers/blog.py`
- Create: `odoo-addon/website_api/models/blog_post.py`
- Modify: `odoo-addon/website_api/models/__init__.py`, `controllers/__init__.py`
- Create: `odoo-addon/website_api/tests/test_blog.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the failing tests**

`odoo-addon/website_api/tests/test_blog.py`:

```python
from datetime import timedelta

from odoo import fields
from odoo.tests import tagged

from .test_content_common import ContentCase


@tagged('post_install', '-at_install')
class TestBlogEndpoints(ContentCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.blog = cls.env['blog.blog'].create({'name': 'E2E Blog'})
        cls.published = cls.env['blog.post'].create({
            'name': 'E2E Published Post',
            'blog_id': cls.blog.id,
            'content': '<p>Body</p><script>evil()</script>',
            'is_published': True,
            'published_date': fields.Datetime.now() - timedelta(days=1),
            'website_meta_title': 'Post Meta',
        })
        cls.draft = cls.env['blog.post'].create({
            'name': 'E2E Draft Post', 'blog_id': cls.blog.id,
            'content': '<p>Secret</p>', 'is_published': False})
        cls.future = cls.env['blog.post'].create({
            'name': 'E2E Future Post', 'blog_id': cls.blog.id,
            'content': '<p>Later</p>', 'is_published': True,
            'published_date': fields.Datetime.now() + timedelta(days=7)})

    def _slug(self, post):
        return self.env['ir.http']._slug(post)

    def test_list_shows_only_published_past_posts(self):
        data = self.url_open(
            '/api/v1/blog/posts?limit=50').json()['data']
        names = {item['name'] for item in data['items']}
        self.assertIn('E2E Published Post', names)
        self.assertNotIn('E2E Draft Post', names)
        self.assertNotIn('E2E Future Post', names)
        item = next(i for i in data['items']
                    if i['name'] == 'E2E Published Post')
        self.assertEqual(item['id'], self.published.id)
        self.assertTrue(item['slug'])
        self.assertIn('blog', item)

    def test_list_filters_by_blog_and_paginates_desc(self):
        other = self.env['blog.blog'].create({'name': 'E2E Other Blog'})
        self.env['blog.post'].create({
            'name': 'E2E Other Post', 'blog_id': other.id,
            'content': '<p>x</p>', 'is_published': True,
            'published_date': fields.Datetime.now() - timedelta(days=1)})
        data = self.url_open(
            f'/api/v1/blog/posts?blog={other.id}').json()['data']
        self.assertEqual([i['name'] for i in data['items']],
                         ['E2E Other Post'])
        # keyset: ids strictly descending across the whole default list
        data = self.url_open('/api/v1/blog/posts?limit=2').json()['data']
        ids = [item['id'] for item in data['items']]
        self.assertEqual(ids, sorted(ids, reverse=True))
        if data['next_cursor']:
            more = self.url_open(
                f"/api/v1/blog/posts?limit=2&cursor={data['next_cursor']}"
            ).json()['data']
            self.assertTrue(all(i['id'] < min(ids) for i in more['items']))

    def test_detail_serves_sanitized_content_and_seo(self):
        response = self.url_open(f'/api/v1/blog/posts/{self._slug(self.published)}')
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertIn('Body', data['content'])
        self.assertNotIn('<script', data['content'])
        self.assertEqual(data['seo']['title'], 'Post Meta')
        self.assertEqual(data['blog']['name'], 'E2E Blog')

    def test_unpublished_and_future_detail_404_identically(self):
        for post in (self.draft, self.future):
            response = self.url_open(f'/api/v1/blog/posts/{self._slug(post)}')
            self.assertEqual(response.status_code, 404)
            self.assertNotIn('Secret', response.text)

    def test_unknown_and_malformed_slug_404_or_422(self):
        self.assertEqual(
            self.url_open('/api/v1/blog/posts/nope-99999999').status_code, 404)

    def test_list_query_count_is_bounded(self):
        for index in range(20):
            self.env['blog.post'].create({
                'name': f'E2E Bulk {index}', 'blog_id': self.blog.id,
                'content': '<p>x</p>', 'is_published': True,
                'published_date': fields.Datetime.now() - timedelta(days=1)})
        self.env.flush_all()
        with self.assertQueryCount(__system__=40):
            self.url_open('/api/v1/blog/posts?limit=50')

    def test_slug_rename_creates_redirect(self):
        post = self.env['blog.post'].create({
            'name': 'E2E Rename Me', 'blog_id': self.blog.id,
            'content': '<p>x</p>', 'is_published': True,
            'published_date': fields.Datetime.now() - timedelta(days=1)})
        old_path = f'/blog/{self._slug(post)}'
        post.write({'name': 'E2E Renamed'})
        redirect = self.env['website_api.redirect'].search(
            [('from_path', '=', old_path)])
        self.assertTrue(redirect)
        self.assertEqual(redirect.to_path, f'/blog/{self._slug(post)}')
```

Add the import to `tests/__init__.py`. The query-count budget (40) is a ceiling proving no per-record N+1 over 20+ posts; tighten to the observed count + small headroom once measured (`assertQueryCount` logs the actual count on failure).

- [ ] **Step 2: Run to verify failure** (`--test-tags /website_api:TestBlogEndpoints`).

- [ ] **Step 3: Create `models/blog_post.py`** (slug-redirect mixin + lifecycle revalidation):

```python
from odoo import models

from ..utils.revalidate import _register_revalidate


class BlogPost(models.Model):
    _name = 'blog.post'
    _inherit = ['blog.post', 'website_api.slug_redirect.mixin']

    # -- slug_redirect.mixin hooks --------------------------------------
    def _slug_trigger_fields(self):
        # website's _slug prefers seo_name and falls back to name.
        return ('seo_name', 'name')

    def _public_url(self):
        self.ensure_one()
        return f"/blog/{self.env['ir.http']._slug(self)}"

    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'blog-post:{self.id}', 'blog-list', 'sitemap'}

    # -- lifecycle revalidation -----------------------------------------
    def _blog_revalidate_tags(self):
        tags = {'blog-list', 'sitemap'}
        for post in self:
            tags.add(f'blog-post:{post.id}')
            if post.blog_id:
                tags.add(f'blog:{post.blog_id.id}')
        return tags

    def create(self, vals_list):
        posts = super().create(vals_list)
        published = posts.filtered('is_published')
        if published:
            _register_revalidate(self.env, published._blog_revalidate_tags())
        return posts

    def write(self, vals):
        # Capture BEFORE: unpublishing must purge the page that showed it.
        tags = self._blog_revalidate_tags()
        result = super().write(vals)
        _register_revalidate(self.env, tags | self._blog_revalidate_tags())
        return result

    def unlink(self):
        tags = self._blog_revalidate_tags()
        result = super().unlink()
        _register_revalidate(self.env, tags)
        return result
```
(`create` here can stay non-decorated: `blog.post.create` upstream is `@api.model_create_multi`, and an undecorated `create(self, vals_list)` override participates in the multi protocol in Odoo 19 — match how `models/product_template.py` already overrides create/write, and copy its decorator usage exactly.)

- [ ] **Step 4: Create `controllers/blog.py`**

```python
from odoo import fields, http
from odoo.http import request
from odoo.tools.mail import html_sanitize

from ..utils.auth_guard import api_endpoint
from ..utils.query import parse_pagination
from ..utils.response import ApiError, success

LIST_FIELDS = ['id', 'name', 'subtitle', 'teaser', 'author_name',
               'post_date', 'blog_id', 'tag_ids', 'cover_properties']

# Blog HTML is authored in the Odoo backoffice (content is Html with
# sanitize=False upstream) — sanitize on the way OUT so the API never
# ships a script even if the backoffice let one in.
SANITIZE = dict(silent=True, sanitize_tags=True, sanitize_attributes=True,
                sanitize_style=True, sanitize_form=True, strip_style=False,
                strip_classes=False)


def _cover_url(cover_properties):
    """cover_properties is a TEXT field holding JSON; the image lives in
    the 'background-image' key as url('/web/image/...')."""
    import json as json_module
    try:
        value = json_module.loads(cover_properties or '{}')
    except ValueError:
        return ''
    background = value.get('background-image') or ''
    if background.startswith("url('") and background.endswith("')"):
        url = background[5:-2]
        return url if url.startswith('/web/image/') else ''
    return ''


def _serialize_list(posts, tags_by_id):
    items = []
    for post in posts:
        items.append({
            'id': post['id'],
            'name': post['name'],
            'slug': request.env['ir.http']._slug(
                request.env['blog.post'].browse(post['id'])),
            'subtitle': post['subtitle'] or '',
            'teaser': post['teaser'] or '',
            'author_name': post['author_name'] or '',
            'post_date': fields.Datetime.to_string(post['post_date'])
                if post['post_date'] else None,
            'blog': {'id': post['blog_id'][0], 'name': post['blog_id'][1]}
                if post['blog_id'] else None,
            'tags': [tags_by_id[tag_id] for tag_id in post['tag_ids']
                     if tag_id in tags_by_id],
            'cover_image': _cover_url(post['cover_properties']),
        })
    return items


class BlogController(http.Controller):

    @http.route('/api/v1/blog/posts', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_posts(self, **params):
        limit, cursor = parse_pagination(params)
        # Record rule enforces website_published for public/portal; we add
        # only the scheduling filter Odoo keeps controller-side upstream.
        domain = [('post_date', '<=', fields.Datetime.now())]
        blog = params.get('blog')
        if blog:
            try:
                domain.append(('blog_id', '=', int(blog)))
            except ValueError:
                raise ApiError(422, 'invalid_filter', "'blog' must be an id")
        tag = params.get('tag')
        if tag:
            try:
                domain.append(('tag_ids', 'in', [int(tag)]))
            except ValueError:
                raise ApiError(422, 'invalid_filter', "'tag' must be an id")
        if cursor:
            domain.append(('id', '<', cursor))  # _order is 'id DESC'
        posts = request.env['blog.post'].search_read(
            domain, LIST_FIELDS, limit=limit, order='id desc')
        tag_ids = {tag_id for post in posts for tag_id in post['tag_ids']}
        tags_by_id = {
            tag['id']: {'id': tag['id'], 'name': tag['name']}
            for tag in request.env['blog.tag'].search_read(
                [('id', 'in', list(tag_ids))], ['name'])
        } if tag_ids else {}
        return success({
            'items': _serialize_list(posts, tags_by_id),
            'next_cursor': posts[-1]['id'] if len(posts) == limit else None,
        })

    @http.route('/api/v1/blog/posts/<string:slug>', type='http',
                auth='public', methods=['GET'], csrf=False,
                save_session=False)
    @api_endpoint()
    def post_detail(self, slug, **kwargs):
        _, post_id = request.env['ir.http']._unslug(slug)
        if not post_id:
            raise ApiError(404, 'not_found', 'Post not found')
        post = request.env['blog.post'].search([
            ('id', '=', post_id),
            ('post_date', '<=', fields.Datetime.now()),
        ], limit=1)
        # search (not browse) so the record rule turns unpublished into
        # absent — indistinguishable from a wrong id.
        if not post:
            raise ApiError(404, 'not_found', 'Post not found')
        return success({
            'id': post.id,
            'name': post.name,
            'slug': request.env['ir.http']._slug(post),
            'subtitle': post.subtitle or '',
            'author_name': post.author_name or '',
            'post_date': fields.Datetime.to_string(post.post_date)
                if post.post_date else None,
            'content': html_sanitize(post.content or '', **SANITIZE) or '',
            'blog': {'id': post.blog_id.id, 'name': post.blog_id.name},
            'tags': [{'id': tag.id, 'name': tag.name}
                     for tag in post.tag_ids],
            'cover_image': _cover_url(post.cover_properties),
            'seo': {
                'title': post.website_meta_title or post.name,
                'description': post.website_meta_description or '',
                'og_image': post.website_meta_og_img or '',
            },
        })
```
The `_serialize_list` slug needs the record for website's seo_name-aware `_slug`; `browse` in a loop is prefetch-batched by the ORM (ids were just read), so it does NOT reintroduce N+1 — the query-count test proves it. If it doesn't, batch-browse all ids before the loop.

Register imports (`models/__init__.py`: add `blog_post`; `controllers/__init__.py`: add `blog`).

- [ ] **Step 5: Run and pass; full suite; commit**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon && git commit -m "feat(slice4): blog read API with record-rule visibility, sanitized output, keyset pagination"
```

---

### Task 6: Events read + availability island + free-ticket registration

**Files:**
- Create: `odoo-addon/website_api/controllers/events.py`
- Create: `odoo-addon/website_api/models/event_event.py`
- Modify: `odoo-addon/website_api/models/__init__.py`, `controllers/__init__.py`
- Create: `odoo-addon/website_api/tests/test_events.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the failing tests**

`odoo-addon/website_api/tests/test_events.py`:

```python
from datetime import timedelta

from odoo import fields
from odoo.tests import tagged

from .test_content_common import ContentCase


@tagged('post_install', '-at_install')
class TestEventEndpoints(ContentCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        now = fields.Datetime.now()
        cls.event = cls.env['event.event'].create({
            'name': 'E2E Conference',
            'date_begin': now + timedelta(days=10),
            'date_end': now + timedelta(days=11),
            'website_published': True,
            'seats_limited': True,
            'seats_max': 2,
        })
        cls.free_ticket = cls.env['event.event.ticket'].create({
            'name': 'E2E Free', 'event_id': cls.event.id, 'price': 0})
        cls.paid_ticket = cls.env['event.event.ticket'].create({
            'name': 'E2E Paid', 'event_id': cls.event.id, 'price': 25.0})
        cls.hidden = cls.env['event.event'].create({
            'name': 'E2E Hidden Event',
            'date_begin': now + timedelta(days=5),
            'date_end': now + timedelta(days=6),
            'website_published': False,
        })
        cls.past = cls.env['event.event'].create({
            'name': 'E2E Past Event',
            'date_begin': now - timedelta(days=6),
            'date_end': now - timedelta(days=5),
            'website_published': True,
        })

    def _slug(self, event):
        return self.env['ir.http']._slug(event)

    # -- read ------------------------------------------------------------
    def test_list_upcoming_published_only(self):
        data = self.url_open('/api/v1/events?limit=50').json()['data']
        names = {item['name'] for item in data['items']}
        self.assertIn('E2E Conference', names)
        self.assertNotIn('E2E Hidden Event', names)
        self.assertNotIn('E2E Past Event', names)
        item = next(i for i in data['items'] if i['name'] == 'E2E Conference')
        self.assertNotIn('seats_available', item)  # live data is island-only

    def test_list_past_flag(self):
        data = self.url_open('/api/v1/events?past=1&limit=50').json()['data']
        self.assertIn('E2E Past Event',
                      {item['name'] for item in data['items']})

    def test_detail_serves_tickets_without_seats(self):
        data = self.url_open(
            f'/api/v1/events/{self._slug(self.event)}').json()['data']
        self.assertEqual(data['name'], 'E2E Conference')
        names = {ticket['name']: ticket for ticket in data['tickets']}
        self.assertEqual(set(names), {'E2E Free', 'E2E Paid'})
        self.assertEqual(names['E2E Paid']['price'], 25.0)
        self.assertNotIn('seats_available', names['E2E Free'])

    def test_unpublished_detail_and_availability_404(self):
        slug = self._slug(self.hidden)
        self.assertEqual(
            self.url_open(f'/api/v1/events/{slug}').status_code, 404)
        self.assertEqual(
            self.url_open(f'/api/v1/events/{slug}/availability').status_code,
            404)

    def test_availability_is_live_and_no_store(self):
        slug = self._slug(self.event)
        response = self.url_open(f'/api/v1/events/{slug}/availability')
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))
        data = response.json()['data']
        self.assertEqual(data['event']['seats_available'], 2)
        ticket = next(t for t in data['tickets']
                      if t['id'] == self.free_ticket.id)
        self.assertIn('sale_available', ticket)
        self.assertIn('is_sold_out', ticket)
        # A seat change is visible immediately (no redeploy, no cache):
        self.event.write({'seats_max': 5})
        data = self.url_open(
            f'/api/v1/events/{slug}/availability').json()['data']
        self.assertEqual(data['event']['seats_available'], 5)

    # -- registration ----------------------------------------------------
    def _register(self, ticket, event=None):
        event = event or self.event
        return self.api_json(
            f'/api/v1/events/{event.id}/register',
            {'ticket_id': ticket.id})

    def test_register_requires_auth_and_csrf(self):
        self.assertEqual(self._register(self.free_ticket).status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open(
            f'/api/v1/events/{self.event.id}/register',
            data='{"ticket_id": %d}' % self.free_ticket.id,
            headers={'Content-Type': 'application/json',
                     'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)  # no CSRF header

    def test_register_free_ticket_binds_session_partner(self):
        self.login('content-portal@example.com', 'portal123456')
        response = self._register(self.free_ticket)
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        registration = self.env['event.registration'].browse(
            data['registration_id'])
        self.assertEqual(registration.partner_id,
                         self.portal_user.partner_id)
        self.assertEqual(registration.state, 'open')
        self.assertEqual(registration.event_ticket_id, self.free_ticket)

    def test_register_ignores_client_identity_fields(self):
        self.login('content-portal@example.com', 'portal123456')
        response = self.api_json(
            f'/api/v1/events/{self.event.id}/register',
            {'ticket_id': self.free_ticket.id,
             'name': 'Impostor', 'email': 'victim@example.com',
             'partner_id': 1})
        self.assertEqual(response.status_code, 200)
        registration = self.env['event.registration'].browse(
            response.json()['data']['registration_id'])
        self.assertEqual(registration.partner_id,
                         self.portal_user.partner_id)
        self.assertNotEqual(registration.email, 'victim@example.com')

    def test_register_is_idempotent(self):
        self.login('content-portal@example.com', 'portal123456')
        first = self._register(self.free_ticket).json()['data']
        second = self._register(self.free_ticket).json()['data']
        self.assertEqual(first['registration_id'], second['registration_id'])
        count = self.env['event.registration'].search_count([
            ('event_id', '=', self.event.id),
            ('partner_id', '=', self.portal_user.partner_id.id),
            ('state', '!=', 'cancel')])
        self.assertEqual(count, 1)

    def test_register_paid_ticket_rejected_with_hint(self):
        self.login('content-portal@example.com', 'portal123456')
        response = self._register(self.paid_ticket)
        self.assertEqual(response.status_code, 422)
        body = response.json()['error']
        self.assertEqual(body['code'], 'paid_registration_unsupported')

    def test_register_foreign_ticket_404(self):
        other = self.env['event.event'].create({
            'name': 'E2E Other', 'website_published': True,
            'date_begin': fields.Datetime.now() + timedelta(days=3),
            'date_end': fields.Datetime.now() + timedelta(days=4)})
        foreign = self.env['event.event.ticket'].create({
            'name': 'E2E Foreign', 'event_id': other.id, 'price': 0})
        self.login('content-portal@example.com', 'portal123456')
        self.assertEqual(self._register(foreign).status_code, 404)

    def test_register_unpublished_event_404(self):
        ticket = self.env['event.event.ticket'].sudo().create({
            'name': 'E2E Hidden Ticket', 'event_id': self.hidden.id,
            'price': 0})
        self.login('content-portal@example.com', 'portal123456')
        self.assertEqual(
            self._register(ticket, event=self.hidden).status_code, 404)

    def test_register_sold_out_422(self):
        self.event.write({'seats_max': 1})
        stranger = self.env['res.partner'].create(
            {'name': 'E2E Seat Taker', 'email': 'taker@example.com'})
        self.env['event.registration'].sudo().create({
            'event_id': self.event.id,
            'event_ticket_id': self.free_ticket.id,
            'partner_id': stranger.id})
        self.login('content-portal@example.com', 'portal123456')
        response = self._register(self.free_ticket)
        self.assertEqual(response.status_code, 422)
```

Add the import to `tests/__init__.py`.

- [ ] **Step 2: Run to verify failure** (`--test-tags /website_api:TestEventEndpoints`).

- [ ] **Step 3: Create `models/event_event.py`** (mirror of blog_post.py):

```python
from odoo import models

from ..utils.revalidate import _register_revalidate


class EventEvent(models.Model):
    _name = 'event.event'
    _inherit = ['event.event', 'website_api.slug_redirect.mixin']

    def _slug_trigger_fields(self):
        return ('seo_name', 'name')

    def _public_url(self):
        self.ensure_one()
        return f"/events/{self.env['ir.http']._slug(self)}"

    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'event:{self.id}', 'event-list', 'sitemap'}

    def _event_revalidate_tags(self):
        return {'event-list', 'sitemap'} | {
            f'event:{event.id}' for event in self}

    def create(self, vals_list):
        events = super().create(vals_list)
        published = events.filtered('website_published')
        if published:
            _register_revalidate(self.env, published._event_revalidate_tags())
        return events

    def write(self, vals):
        tags = self._event_revalidate_tags()
        result = super().write(vals)
        _register_revalidate(self.env, tags | self._event_revalidate_tags())
        return result

    def unlink(self):
        tags = self._event_revalidate_tags()
        result = super().unlink()
        _register_revalidate(self.env, tags)
        return result
```
Same decorator caveat as Task 5: mirror `product_template.py`'s exact create/write override style. **Watch out:** `event.event.write` fires from many internal flows (seat computes do not write, but stage changes etc. do) — the union-of-tags approach stays correct because revalidation is deduped post-commit and events change rarely; do NOT try to filter by field here (seats are not stored fields, so no write storm exists).

- [ ] **Step 4: Create `controllers/events.py`**

```python
from odoo import fields, http
from odoo.http import request
from odoo.tools.mail import html_sanitize

from ..utils.auth_guard import api_endpoint, require_user
from ..utils.body import json_body, require_int
from ..utils.query import parse_pagination
from ..utils.response import ApiError, success

NO_STORE = [('Cache-Control', 'private, no-store')]
SANITIZE = dict(silent=True, sanitize_tags=True, sanitize_attributes=True,
                sanitize_style=True, sanitize_form=True)


def _event_shell(event):
    return {
        'id': event.id,
        'name': event.name,
        'slug': request.env['ir.http']._slug(event),
        'subtitle': event.subtitle or '',
        'date_begin': fields.Datetime.to_string(event.date_begin),
        'date_end': fields.Datetime.to_string(event.date_end),
        'date_tz': event.date_tz or 'UTC',
        'address': event.address_id.contact_address_complete or ''
            if event.address_id else '',
        'country': event.country_id.name or '' if event.country_id else '',
        'organizer': event.organizer_id.name or ''
            if event.organizer_id else '',
        'tags': [{'id': tag.id, 'name': tag.name} for tag in event.tag_ids],
        'is_multi_slots': event.is_multi_slots,
    }


def _published_event(slug_or_id):
    """Record-rule read: unpublished == absent == 404."""
    if isinstance(slug_or_id, int):
        event_id = slug_or_id
    else:
        _, event_id = request.env['ir.http']._unslug(slug_or_id)
    if not event_id:
        raise ApiError(404, 'not_found', 'Event not found')
    event = request.env['event.event'].search(
        [('id', '=', event_id)], limit=1)
    if not event:
        raise ApiError(404, 'not_found', 'Event not found')
    return event


class EventsController(http.Controller):

    @http.route('/api/v1/events', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_events(self, **params):
        limit, cursor = parse_pagination(params)
        now = fields.Datetime.now()
        domain = ([('date_end', '<', now)] if params.get('past')
                  else [('date_end', '>=', now)])
        if cursor:
            domain.append(('id', '>', cursor))
        # Order by id (monotonic) so the integer keyset cursor is correct;
        # the FRONT-END sorts the (small) page by date for display. The
        # native date_begin order would need a composite cursor for no
        # user-visible gain at this catalogue size.
        events = request.env['event.event'].search(
            domain, order='id asc', limit=limit)
        return success({
            'items': [_event_shell(event) for event in events],
            'next_cursor': events[-1].id if len(events) == limit else None,
        })

    @http.route('/api/v1/events/<string:slug>', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def event_detail(self, slug, **kwargs):
        event = _published_event(slug)
        shell = _event_shell(event)
        shell['description'] = html_sanitize(
            event.description or '', **SANITIZE) or ''
        shell['tickets'] = [{
            'id': ticket.id,
            'name': ticket.name,
            'description': ticket.description or '',
            # price exists via event_product (installed dependency chain);
            # guard anyway so a leaner deploy degrades to "free".
            'price': ticket.price if 'price' in ticket._fields else None,
            'start_sale_datetime': fields.Datetime.to_string(
                ticket.start_sale_datetime)
                if ticket.start_sale_datetime else None,
            'end_sale_datetime': fields.Datetime.to_string(
                ticket.end_sale_datetime)
                if ticket.end_sale_datetime else None,
        } for ticket in event.event_ticket_ids]
        return success(shell)

    @http.route('/api/v1/events/<string:slug>/availability', type='http',
                auth='public', methods=['GET'], csrf=False,
                save_session=False)
    @api_endpoint()
    def availability(self, slug, **kwargs):
        event = _published_event(slug)
        return success({
            'event': {
                'seats_limited': event.seats_limited,
                'seats_available': event.seats_available,
            },
            'tickets': [{
                'id': ticket.id,
                'sale_available': ticket.sale_available,
                'seats_available': ticket.seats_available,
                'is_sold_out': ticket.is_sold_out,
            } for ticket in event.event_ticket_ids],
        }, headers=NO_STORE)

    @http.route('/api/v1/events/<int:event_id>/register', type='http',
                auth='public', methods=['POST'], csrf=True)
    @api_endpoint()
    @require_user
    def register(self, event_id, **kwargs):
        body = json_body()
        event = _published_event(event_id)
        ticket_id = require_int(body, 'ticket_id')
        ticket = request.env['event.event.ticket'].search(
            [('id', '=', ticket_id), ('event_id', '=', event.id)], limit=1)
        if not ticket:
            raise ApiError(404, 'not_found', 'Ticket not found')
        price = ticket.price if 'price' in ticket._fields else 0.0
        if price and price > 0:
            raise ApiError(
                422, 'paid_registration_unsupported',
                'Paid tickets go through checkout',
                details={'checkout_hint': '/shop'})
        slot = None
        if event.is_multi_slots:
            slot_id = require_int(body, 'slot_id', default=0)
            slot = request.env['event.slot'].search(
                [('id', '=', slot_id), ('event_id', '=', event.id)],
                limit=1)
            if not slot:
                raise ApiError(422, 'slot_required',
                               'This event requires choosing a slot')
        partner = request.env.user.partner_id
        registrations = request.env['event.registration'].sudo()
        # Idempotency: a repeated submit returns the existing registration.
        existing = registrations.search([
            ('event_id', '=', event.id),
            ('event_ticket_id', '=', ticket.id),
            ('partner_id', '=', partner.id),
            ('state', '!=', 'cancel'),
        ] + ([('event_slot_id', '=', slot.id)] if slot else []), limit=1)
        if existing:
            return success({'registration_id': existing.id,
                            'state': existing.state}, headers=NO_STORE)
        # THE one sanctioned sudo of this slice (spec §5.2): base ACL gives
        # nobody create on event.registration; Odoo's own website flow
        # creates with sudo too. The safety envelope: published-event read
        # under the user's own rights (above), native field whitelist,
        # identity pinned to the session partner, and Odoo's own seat
        # constraint (_check_seats_availability) raising ValidationError
        # post-insert => 422 + rollback, race-free.
        allowed = request.env['event.registration'].sudo(
            )._get_website_registration_allowed_fields()
        vals = {
            'event_id': event.id,
            'event_ticket_id': ticket.id,
            'partner_id': partner.id,
            'name': partner.name,
            'email': partner.email,
            'phone': partner.phone,
        }
        if slot:
            vals['event_slot_id'] = slot.id
        vals = {key: value for key, value in vals.items() if key in allowed}
        registration = registrations.create(vals)
        return success({'registration_id': registration.id,
                        'state': registration.state}, headers=NO_STORE)
```
Register the controller import. Reconciliation #4: registration fires NO revalidation (seats are island-only).

- [ ] **Step 5: Run and pass; full suite; commit**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon && git commit -m "feat(slice4): events read API, live availability island, free-ticket registration"
```

---

### Task 7: Newsletter subscribe + sitemap extension + manifest dependency

**Files:**
- Modify: `odoo-addon/website_api/__manifest__.py` (add `website_mass_mailing` to depends)
- Create: `odoo-addon/website_api/controllers/newsletter.py`
- Modify: `odoo-addon/website_api/controllers/seo.py`
- Modify: `odoo-addon/website_api/controllers/__init__.py`
- Create: `odoo-addon/website_api/tests/test_newsletter.py`
- Modify: `odoo-addon/website_api/tests/test_content_common.py` (nothing) / `tests/__init__.py` (import)
- Modify: existing `tests/` sitemap test if one asserts product-only items

- [ ] **Step 1: Manifest first** (the models must exist before tests import): add `'website_mass_mailing'` to `depends`. The next `-u website_api` will INSTALL mass_mailing + website_mass_mailing into the DB — expected, one-way.

- [ ] **Step 2: Write the failing tests**

`odoo-addon/website_api/tests/test_newsletter.py`:

```python
from odoo.tests import tagged

from .test_content_common import ContentCase


@tagged('post_install', '-at_install')
class TestNewsletter(ContentCase):

    def test_subscribe_creates_contact_and_subscription(self):
        response = self.api_json('/api/v1/newsletter/subscribe',
                                 {'email': 'reader@example.com'})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['subscribed'])
        contact = self.env['mailing.contact'].search(
            [('email', '=', 'reader@example.com')])
        self.assertEqual(len(contact), 1)
        self.assertTrue(contact.subscription_ids)

    def test_subscribe_is_idempotent(self):
        for _ in range(2):
            response = self.api_json('/api/v1/newsletter/subscribe',
                                     {'email': 'twice@example.com'})
            self.assertEqual(response.status_code, 200)
        self.assertEqual(self.env['mailing.contact'].search_count(
            [('email', '=', 'twice@example.com')]), 1)

    def test_subscribe_rejects_garbage_and_requires_csrf(self):
        response = self.api_json('/api/v1/newsletter/subscribe',
                                 {'email': 'not-an-email'})
        self.assertEqual(response.status_code, 422)
        response = self.url_open(
            '/api/v1/newsletter/subscribe',
            data='{"email": "x@example.com"}',
            headers={'Content-Type': 'application/json',
                     'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)


@tagged('post_install', '-at_install')
class TestSitemapExtension(ContentCase):

    def test_sitemap_includes_pages_blog_events(self):
        page = self.make_page('sitemap-page')
        blog = self.env['blog.blog'].create({'name': 'Sitemap Blog'})
        post = self.env['blog.post'].create({
            'name': 'Sitemap Post', 'blog_id': blog.id,
            'content': '<p>x</p>', 'is_published': True})
        from datetime import timedelta
        from odoo import fields as odoo_fields
        event = self.env['event.event'].create({
            'name': 'Sitemap Event', 'website_published': True,
            'date_begin': odoo_fields.Datetime.now() + timedelta(days=1),
            'date_end': odoo_fields.Datetime.now() + timedelta(days=2)})
        draft_page = self.make_page('sitemap-draft', published=False)
        paths = {item['path'] for item in
                 self.url_open('/api/v1/seo/sitemap').json()['data']['items']}
        self.assertIn('/sitemap-page', paths)
        self.assertIn(page._public_url(), paths)
        self.assertIn(post._public_url(), paths)
        self.assertIn(event._public_url(), paths)
        self.assertNotIn('/sitemap-draft', paths)
        home = self.make_page('home')
        paths = {item['path'] for item in
                 self.url_open('/api/v1/seo/sitemap').json()['data']['items']}
        self.assertIn('/', paths)
```
(If a `home` page already exists from Task 8's seed when this runs, `make_page('home')` violates the unique constraint — guard with a search-first in the test, or use `self.env['website_api.block_page'].search([('slug','=','home')]) or self.make_page('home')`.)

Add the import to `tests/__init__.py`.

- [ ] **Step 3: Implement `controllers/newsletter.py`**

```python
import re

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.body import json_body
from ..utils.response import ApiError, success

EMAIL_RE = re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')
NO_STORE = [('Cache-Control', 'private, no-store')]


class NewsletterController(http.Controller):

    @http.route('/api/v1/newsletter/subscribe', type='http', auth='public',
                methods=['POST'], csrf=True)
    @api_endpoint()
    def subscribe(self, **kwargs):
        email = (json_body().get('email') or '').strip().lower()
        if not EMAIL_RE.match(email):
            raise ApiError(422, 'invalid_field', 'A valid email is required')
        # The default public list shipped by mass_mailing.
        mailing_list = request.env.ref('mass_mailing.mailing_list_data',
                                       raise_if_not_found=False)
        if not mailing_list:
            raise ApiError(503, 'newsletter_unconfigured',
                           'No mailing list is configured')
        # sudo mirrors the native website_mass_mailing controller: public
        # users have no ACL on mailing.* and a subscribe writes exactly one
        # (contact, list) pair — nothing user-controlled beyond the email.
        contacts = request.env['mailing.contact'].sudo()
        contact = contacts.search([('email', '=', email)], limit=1)
        if not contact:
            contact = contacts.create({'name': email, 'email': email})
        subscriptions = request.env['mailing.subscription'].sudo()
        exists = subscriptions.search([
            ('contact_id', '=', contact.id),
            ('list_id', '=', mailing_list.id)], limit=1)
        if not exists:
            subscriptions.create({'contact_id': contact.id,
                                  'list_id': mailing_list.id})
        elif exists.opt_out:
            exists.opt_out = False
        return success({'subscribed': True}, headers=NO_STORE)
```
(`mailing.subscription.opt_out` — verify the field name on the model; if it differs (e.g. `opt_out_datetime`), adapt: re-subscribing must clear the opt-out.)

- [ ] **Step 4: Extend `controllers/seo.py` sitemap**

VERIFIED shape of the current handler (`controllers/seo.py:29-47`): it searches `product.template` on `[('website_published','=',True)]`, does one `products.read(SITEMAP_FIELDS, load=None)` prefetch pass, then builds `{'path': product._public_url(), 'lastmod': product.write_date.isoformat() if product.write_date else None}`. Its docstring promises every path comes from the same `_public_url()` the redirect mixin uses — so use `_public_url()` for the new models too (they all have it now: block_page from Task 1, blog.post from Task 5, event.event from Task 6). Refactor into a small local helper and append three branches:

```python
        def entry(record):
            return {
                'path': record._public_url(),
                'lastmod': record.write_date.isoformat()
                    if record.write_date else None,
            }

        items = [entry(product) for product in products]

        pages = request.env['website_api.block_page'].search(
            [('website_published', '=', True)])
        pages.read(['slug', 'write_date'], load=None)
        items += [entry(page) for page in pages]

        posts = request.env['blog.post'].search(
            [('post_date', '<=', fields.Datetime.now())])
        posts.read(['name', 'seo_name', 'write_date'], load=None)
        items += [entry(post) for post in posts]

        events = request.env['event.event'].search(
            [('date_end', '>=', fields.Datetime.now())])
        events.read(['name', 'seo_name', 'write_date'], load=None)
        items += [entry(event) for event in events]
```
Add `fields` to the `odoo` import line. Record rules already hide unpublished rows from the public request env — do not add published domains beyond the `website_published` one the products branch already carries.

- [ ] **Step 5: Install + run**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
The `-u` picks up the new dependency and installs `mass_mailing`/`website_mass_mailing` (with demo, since the DB is demo-enabled). Expected: all green.

- [ ] **Step 6: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon && git commit -m "feat(slice4): newsletter subscribe endpoint + sitemap covers pages/blog/events"
```

---

### Task 8: Seed the odoo.com-style homepage

**Files:**
- Modify: `odoo-addon/website_api/models/website_block.py` (add `_seed_default_pages`)
- Create: `odoo-addon/website_api/data/pages.xml`
- Modify: `odoo-addon/website_api/__manifest__.py` (add data file)
- Modify: `odoo-addon/website_api/tests/test_content_common.py` — no; add test to `tests/test_composer.py` instead

**Why a `<function>` and not records:** `post_init_hook` does not fire on `-u`, and a `noupdate` record with a big JSON eval is unmaintainable. An idempotent model method invoked from a `<function>` element OUTSIDE any noupdate block runs on install AND every upgrade — the established pattern in this addon (`data/payment_provider.xml:27`).

- [ ] **Step 1: Write the failing test** (append to `TestBlockPageModel` in `tests/test_content_common.py`):

```python
    def test_seed_default_pages_is_idempotent_and_valid(self):
        Page = self.env['website_api.block_page']
        Page.search([('slug', '=', 'home')]).unlink()
        Page._seed_default_pages()
        home = Page.search([('slug', '=', 'home')])
        self.assertEqual(len(home), 1)
        self.assertTrue(home.is_published)
        self.assertEqual(home.published_version, 1)
        types = [block['type'] for block in home.published_json['blocks']]
        for expected in ('hero', 'logo_strip', 'feature_grid', 'stats',
                         'image_text', 'testimonials', 'pricing_table',
                         'faq', 'cta', 'product_grid', 'newsletter'):
            self.assertIn(expected, types)
        # The seed must pass the strict write validator (no drift):
        from odoo.addons.website_api.utils.blocks import validate_content
        validate_content(self.env, home.published_json)
        marker = home.name
        Page._seed_default_pages()          # re-run: no dup, no overwrite
        self.assertEqual(Page.search_count([('slug', '=', 'home')]), 1)
        self.assertEqual(Page.search([('slug', '=', 'home')]).name, marker)
```

- [ ] **Step 2: Run to verify failure.**

- [ ] **Step 3: Implement `_seed_default_pages` on the model**

Append to `models/website_block.py`:

```python
    @api.model
    def _seed_default_pages(self):
        """Create the default homepage once per database.

        Invoked from data/pages.xml on install AND upgrade (post_init_hook
        does not fire on -u). Never overwrites: an existing 'home' page —
        edited or not — is left alone.
        """
        if self.sudo().search_count([('slug', '=', 'home')]):
            return
        from ..utils.blocks import validate_content
        content = validate_content(self.env, {
            'schema_version': 1,
            'blocks': _HOME_BLOCKS,
        })
        website = self.env['website'].get_current_website()
        self.sudo().create({
            'name': 'Home',
            'slug': 'home',
            'website_id': website.id,
            'draft_json': content,
            'published_json': content,
            'is_published': True,
            'published_version': 1,
            'website_meta_title': 'Your store, without limits',
            'website_meta_description':
                'A modern storefront powered by Odoo and Next.js — '
                'catalog, cart, checkout, content and events on one stack.',
        })
```

and at module level (below the class) the block composition — the odoo.com-style layout:

```python
_HOME_BLOCKS = [
    {'id': 'hero', 'type': 'hero', 'props': {
        'title': 'Your store, without limits',
        'subtitle': 'One platform for catalog, cart, checkout, content '
                    'and events — Odoo as the engine, a modern web '
                    'experience on top.',
        'primary_cta': {'label': 'Browse the shop', 'href': '/shop'},
        'secondary_cta': {'label': 'Read the blog', 'href': '/blog'},
        'align': 'center'}},
    {'id': 'logos', 'type': 'logo_strip', 'props': {
        'title': 'Trusted by teams that ship',
        'logos': [{'name': name} for name in
                  ('Acme', 'Globex', 'Initech', 'Umbrella', 'Stark',
                   'Wayne')]}},
    {'id': 'features', 'type': 'feature_grid', 'props': {
        'title': 'Everything a modern shop needs',
        'items': [
            {'icon': '🛒', 'title': 'Real carts, real prices',
             'text': 'Every price and tax comes from the ERP — the same '
                     'engine that runs invoicing and stock.'},
            {'icon': '⚡', 'title': 'Instant pages',
             'text': 'Statically rendered storefront with on-demand '
                     'refresh the second content changes.'},
            {'icon': '🔒', 'title': 'Secure checkout',
             'text': 'Card fields are provider-hosted; the order confirms '
                     'only on the signed webhook.'},
            {'icon': '📝', 'title': 'Composable content',
             'text': 'Marketing pages assembled from typed blocks — no '
                     'rogue markup, ever.'},
            {'icon': '📅', 'title': 'Events built in',
             'text': 'Publish an event, sell or give away tickets, track '
                     'attendance in the backoffice.'},
            {'icon': '📈', 'title': 'One source of truth',
             'text': 'Content, catalog, orders and customers live in one '
                     'database with real access rules.'}]}},
    {'id': 'stats', 'type': 'stats', 'props': {'items': [
        {'value': '195+', 'label': 'server-side tests'},
        {'value': '<100ms', 'label': 'cached page response'},
        {'value': '100%', 'label': 'prices from the ERP'},
        {'value': '0', 'label': 'secrets in the frontend'}]}},
    {'id': 'split-content', 'type': 'image_text', 'props': {
        'title': 'Write once, publish everywhere',
        'html': '<p>Draft in the composer, preview privately, publish '
                'with one click — the public page updates in seconds '
                'while drafts stay invisible to visitors and crawlers.'
                '</p>',
        'side': 'right'}},
    {'id': 'split-commerce', 'type': 'image_text', 'props': {
        'title': 'Commerce that trusts the ledger',
        'html': '<p>Carts, deliveries and payments round-trip the ERP on '
                'every step. The storefront never invents a number — it '
                'shows the one the accountant will see.</p>',
        'side': 'left'}},
    {'id': 'quotes', 'type': 'testimonials', 'props': {'items': [
        {'quote': 'We replaced three tools with one stack and stopped '
                  'reconciling spreadsheets.',
         'author': 'Amira K.', 'role': 'Operations lead'},
        {'quote': 'Content editors publish without touching code, and '
                  'nothing they do can break checkout.',
         'author': 'Jonas P.', 'role': 'Engineering manager'},
        {'quote': 'The shop feels instant. Our old theme never did.',
         'author': 'Leila B.', 'role': 'Store owner'}]}},
    {'id': 'pricing', 'type': 'pricing_table', 'props': {
        'title': 'Simple plans',
        'plans': [
            {'name': 'Starter', 'price': 'Free', 'period': 'forever',
             'features': ['Catalog & cart', 'Community support'],
             'cta': {'label': 'Start now', 'href': '/shop'}},
            {'name': 'Growth', 'price': '$49', 'period': 'per month',
             'features': ['Everything in Starter', 'Events & blog',
                          'Priority support'],
             'cta': {'label': 'Talk to us', 'href': '/shop'},
             'highlighted': True},
            {'name': 'Scale', 'price': 'Custom', 'period': 'annual',
             'features': ['Dedicated infrastructure', 'SLA', 'SSO'],
             'cta': {'label': 'Contact sales', 'href': '/shop'}}]}},
    {'id': 'faq', 'type': 'faq', 'props': {
        'title': 'Questions, answered',
        'items': [
            {'q': 'Where do prices come from?',
             'a': '<p>From the ERP, always. The frontend never computes '
                  'money.</p>'},
            {'q': 'Can editors break the site?',
             'a': '<p>No — pages are typed blocks with validated fields, '
                  'and drafts are invisible until published.</p>'},
            {'q': 'Is payment data stored here?',
             'a': '<p>Card fields are hosted by the payment provider; '
                  'this platform stores only the ledger.</p>'},
            {'q': 'Do events support paid tickets?',
             'a': '<p>Free tickets register instantly; paid tickets go '
                  'through the same checkout as products.</p>'}]}},
    {'id': 'products', 'type': 'product_grid', 'props': {
        'title': 'Fresh from the shop', 'limit': 8}},
    {'id': 'cta-final', 'type': 'cta', 'props': {
        'title': 'Ready to explore?',
        'text': 'Browse the catalog or read what we are building.',
        'button': {'label': 'Go to the shop', 'href': '/shop'}}},
    {'id': 'newsletter', 'type': 'newsletter', 'props': {
        'title': 'Stay in the loop',
        'text': 'Product news and articles, at most once a month.'}},
]
```

- [ ] **Step 4: Create `data/pages.xml`** and register it in the manifest `data` list (AFTER security files):

```xml
<?xml version="1.0" encoding="utf-8"?>
<odoo>
    <!-- Outside noupdate: must run on -u too (post_init_hook does not).
         The method is idempotent and never overwrites an edited page. -->
    <function model="website_api.block_page" name="_seed_default_pages"/>
</odoo>
```

- [ ] **Step 5: Run** (`-u` executes the seed against the dev DB — verify `psql -d odoo_nextjs -tAc "select slug, is_published from website_api_block_page"` shows `home|t`), then the full suite, then commit:

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A odoo-addon && git commit -m "feat(slice4): seed odoo.com-style composed homepage (idempotent)"
```

---

### Task 9: Next.js — Zod schemas, 13 block components, registry, page route rework

**Files:**
- Modify: `nextjs-app/package.json` (add `zod`)
- Create: `nextjs-app/lib/blocks.ts`
- Create/rewrite: `nextjs-app/components/blocks/{Hero,RichText,Columns,ImageText,FeatureGrid,LogoStrip,Stats,Testimonials,PricingTable,Faq,Cta,ProductGrid,Newsletter}.tsx`
- Rewrite: `nextjs-app/components/blocks/index.tsx`
- Create: `nextjs-app/components/NewsletterIsland.tsx`
- Modify: `nextjs-app/app/[[...slug]]/page.tsx`
- Modify: `nextjs-app/app/layout.tsx` + Create `nextjs-app/components/SiteFooter.tsx`

No unit-test runner exists in the Next app; the render contract is verified by the e2e suite (Task 14) and `npm run build` type-checking. Steps below therefore build instead of test-first.

- [ ] **Step 1: Install zod**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm install zod
```

- [ ] **Step 2: `lib/blocks.ts`** — the Zod mirror of `utils/blocks.py` (field-for-field; a comment at top of BOTH files names the other as its twin):

```ts
import { z } from 'zod';

/**
 * The closed, typed block library — Zod twin of
 * odoo-addon/website_api/utils/blocks.py. Hand-kept in sync until Slice 5
 * generates both from one contract. The server is the enforcement point;
 * this side exists so a rogue/legacy payload renders as nothing instead
 * of crashing an ISR page (fail closed).
 */
const href = z.string().min(1).max(500).regex(/^(\/(?!\/)|https?:\/\/)/);
const cta = z.object({ label: z.string().min(1).max(80), href });
const image = z.object({
  attachment_id: z.number().int().positive(),
  url: z.string().max(500).startsWith('/web/image/'),
  alt: z.string().max(200).default(''),
});

export const BLOCK_SCHEMAS = {
  hero: z.object({
    title: z.string().min(1).max(200),
    subtitle: z.string().max(500).default(''),
    primary_cta: cta.nullish(),
    secondary_cta: cta.nullish(),
    image: image.nullish(),
    align: z.enum(['center', 'left']).default('center'),
  }),
  rich_text: z.object({ html: z.string().max(50_000) }),
  columns: z.object({
    columns: z.array(z.object({
      heading: z.string().max(120).default(''),
      html: z.string().max(10_000),
    })).min(1).max(4),
  }),
  image_text: z.object({
    title: z.string().min(1).max(200),
    html: z.string().max(10_000),
    image: image.nullish(),
    side: z.enum(['left', 'right']).default('left'),
  }),
  feature_grid: z.object({
    title: z.string().max(200).default(''),
    items: z.array(z.object({
      icon: z.string().max(8).default(''),
      title: z.string().min(1).max(120),
      text: z.string().max(500).default(''),
    })).min(1).max(12),
  }),
  logo_strip: z.object({
    title: z.string().max(200).default(''),
    logos: z.array(z.object({
      name: z.string().min(1).max(80),
      image: image.nullish(),
    })).min(1).max(12),
  }),
  stats: z.object({
    items: z.array(z.object({
      value: z.string().min(1).max(40),
      label: z.string().min(1).max(120),
    })).min(1).max(8),
  }),
  testimonials: z.object({
    items: z.array(z.object({
      quote: z.string().min(1).max(600),
      author: z.string().min(1).max(120),
      role: z.string().max(120).default(''),
    })).min(1).max(6),
  }),
  pricing_table: z.object({
    title: z.string().max(200).default(''),
    // price is copy, not a number — the pricing oracle stays in Odoo.
    plans: z.array(z.object({
      name: z.string().min(1).max(80),
      price: z.string().min(1).max(40),
      period: z.string().max(40).default(''),
      features: z.array(z.string().max(120)).max(12).default([]),
      cta: cta.nullish(),
      highlighted: z.boolean().default(false),
    })).min(1).max(4),
  }),
  faq: z.object({
    title: z.string().max(200).default(''),
    items: z.array(z.object({
      q: z.string().min(1).max(300),
      a: z.string().max(5_000),
    })).min(1).max(20),
  }),
  cta: z.object({
    title: z.string().min(1).max(200),
    text: z.string().max(500).default(''),
    button: cta,
  }),
  product_grid: z.object({
    title: z.string().max(200).default(''),
    limit: z.number().int().min(1).max(12).default(8),
    category_id: z.number().int().positive().nullish(),
  }),
  newsletter: z.object({
    title: z.string().max(200).default(''),
    text: z.string().max(500).default(''),
  }),
} as const;

export type BlockType = keyof typeof BLOCK_SCHEMAS;
export type BlockProps<T extends BlockType> = z.infer<(typeof BLOCK_SCHEMAS)[T]>;
export type Block = { id?: string; type: string; props?: Record<string, unknown> };
export type PageContent = { schema_version: 1; blocks: Block[] };

export const BLOCK_TYPES = Object.keys(BLOCK_SCHEMAS) as BlockType[];

export function isBlockType(type: string): type is BlockType {
  return type in BLOCK_SCHEMAS;
}

/** Parse one block's props; null means "do not render this block". */
export function parseBlock(block: Block):
  | { type: BlockType; props: BlockProps<BlockType> }
  | null {
  if (!isBlockType(block.type)) return null;
  const result = BLOCK_SCHEMAS[block.type].safeParse(block.props ?? {});
  return result.success
    ? { type: block.type, props: result.data as BlockProps<BlockType> }
    : null;
}
```

- [ ] **Step 3: Block components.** All server components (no `'use client'`) EXCEPT Newsletter which renders the island. Shared conventions: each file exports the typed component consuming `BlockProps<'x'>`; section spacing `py-16 sm:py-24`; inner container `mx-auto max-w-7xl px-4 sm:px-6 lg:px-8`; dark-mode classes like the shop page; **server-sanitized HTML renders via `dangerouslySetInnerHTML`** wrapped in the shared `Prose` helper. Write the full 13 components:

`components/blocks/Prose.tsx` (shared helper, not a registry block):
```tsx
/**
 * Renders HTML that Odoo already sanitized on write (utils/blocks.py) —
 * the ONLY dangerouslySetInnerHTML sink for composer content. Never feed
 * this anything that didn't come from the pages/blog API.
 */
export default function Prose({ html, className = '' }: { html: string; className?: string }) {
  return (
    <div
      className={`prose-basic ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
```
Add to `app/globals.css` minimal typographic rules (no Tailwind plugin):
```css
.prose-basic p { margin: 0.75rem 0; line-height: 1.7; }
.prose-basic h2 { font-size: 1.5rem; font-weight: 600; margin: 1.5rem 0 0.5rem; }
.prose-basic h3 { font-size: 1.25rem; font-weight: 600; margin: 1.25rem 0 0.5rem; }
.prose-basic ul, .prose-basic ol { padding-left: 1.5rem; margin: 0.75rem 0; }
.prose-basic ul { list-style: disc; }
.prose-basic ol { list-style: decimal; }
.prose-basic a { text-decoration: underline; text-underline-offset: 4px; }
.prose-basic blockquote { border-left: 3px solid currentColor; opacity: 0.85; padding-left: 1rem; margin: 1rem 0; }
```

`Hero.tsx`:
```tsx
import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

export default function Hero(props: BlockProps<'hero'>) {
  const centered = props.align === 'center';
  return (
    <section className="border-b border-neutral-200 dark:border-neutral-800">
      <div className={`mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28 lg:px-8 ${centered ? 'text-center' : ''}`}>
        <h1 className="mx-auto max-w-3xl text-4xl font-semibold tracking-tight sm:text-6xl">
          {props.title}
        </h1>
        {props.subtitle && (
          <p className={`mt-6 max-w-2xl text-lg text-neutral-600 dark:text-neutral-400 ${centered ? 'mx-auto' : ''}`}>
            {props.subtitle}
          </p>
        )}
        {(props.primary_cta || props.secondary_cta) && (
          <div className={`mt-10 flex flex-wrap gap-4 ${centered ? 'justify-center' : ''}`}>
            {props.primary_cta && (
              <Link href={props.primary_cta.href} prefetch={false}
                className="rounded-full bg-neutral-900 px-6 py-3 text-sm font-medium text-white hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300">
                {props.primary_cta.label}
              </Link>
            )}
            {props.secondary_cta && (
              <Link href={props.secondary_cta.href} prefetch={false}
                className="rounded-full border border-neutral-300 px-6 py-3 text-sm font-medium hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-neutral-100">
                {props.secondary_cta.label}
              </Link>
            )}
          </div>
        )}
        {props.image && (
          <img src={props.image.url} alt={props.image.alt} loading="lazy"
            className="mx-auto mt-14 max-h-[480px] w-full max-w-5xl rounded-2xl object-cover" />
        )}
      </div>
    </section>
  );
}
```

`RichText.tsx`:
```tsx
import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

export default function RichText(props: BlockProps<'rich_text'>) {
  return (
    <section className="py-12 sm:py-16">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <Prose html={props.html} />
      </div>
    </section>
  );
}
```

`Columns.tsx`:
```tsx
import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

export default function Columns(props: BlockProps<'columns'>) {
  const count = Math.min(props.columns.length, 4);
  const cols = ['', 'sm:grid-cols-1', 'sm:grid-cols-2', 'sm:grid-cols-3', 'sm:grid-cols-4'][count];
  return (
    <section className="py-12 sm:py-16">
      <div className={`mx-auto grid max-w-7xl grid-cols-1 gap-10 px-4 sm:px-6 lg:px-8 ${cols}`}>
        {props.columns.map((column, index) => (
          <div key={index}>
            {column.heading && <h3 className="mb-3 text-lg font-semibold">{column.heading}</h3>}
            <Prose html={column.html} className="text-neutral-600 dark:text-neutral-400" />
          </div>
        ))}
      </div>
    </section>
  );
}
```

`ImageText.tsx`:
```tsx
import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

export default function ImageText(props: BlockProps<'image_text'>) {
  const flip = props.side === 'right';
  return (
    <section className="py-16 sm:py-24">
      <div className={`mx-auto flex max-w-7xl flex-col items-center gap-12 px-4 sm:px-6 lg:flex-row lg:px-8 ${flip ? 'lg:flex-row-reverse' : ''}`}>
        <div className="w-full lg:w-1/2">
          {props.image ? (
            <img src={props.image.url} alt={props.image.alt} loading="lazy"
              className="aspect-[4/3] w-full rounded-2xl object-cover" />
          ) : (
            <div aria-hidden className="aspect-[4/3] w-full rounded-2xl bg-gradient-to-br from-neutral-100 to-neutral-200 dark:from-neutral-900 dark:to-neutral-800" />
          )}
        </div>
        <div className="w-full lg:w-1/2">
          <h2 className="text-3xl font-semibold tracking-tight">{props.title}</h2>
          <Prose html={props.html} className="mt-4 text-neutral-600 dark:text-neutral-400" />
        </div>
      </div>
    </section>
  );
}
```

`FeatureGrid.tsx`:
```tsx
import type { BlockProps } from '@/lib/blocks';

export default function FeatureGrid(props: BlockProps<'feature_grid'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <h2 className="mb-12 text-center text-3xl font-semibold tracking-tight">{props.title}</h2>
        )}
        <div className="grid grid-cols-1 gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
          {props.items.map((item, index) => (
            <div key={index}>
              {item.icon && <div className="mb-3 text-2xl" aria-hidden>{item.icon}</div>}
              <h3 className="text-base font-semibold">{item.title}</h3>
              {item.text && <p className="mt-2 text-sm leading-6 text-neutral-600 dark:text-neutral-400">{item.text}</p>}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
```

`LogoStrip.tsx`:
```tsx
import type { BlockProps } from '@/lib/blocks';

export default function LogoStrip(props: BlockProps<'logo_strip'>) {
  return (
    <section className="border-b border-neutral-200 py-10 dark:border-neutral-800">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <p className="mb-6 text-center text-xs font-medium uppercase tracking-widest text-neutral-500">{props.title}</p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-x-12 gap-y-6 opacity-70">
          {props.logos.map((logo, index) => logo.image ? (
            <img key={index} src={logo.image.url} alt={logo.image.alt || logo.name}
              loading="lazy" className="h-8 w-auto grayscale" />
          ) : (
            <span key={index} className="text-lg font-semibold tracking-tight text-neutral-500">{logo.name}</span>
          ))}
        </div>
      </div>
    </section>
  );
}
```

`Stats.tsx`:
```tsx
import type { BlockProps } from '@/lib/blocks';

export default function Stats(props: BlockProps<'stats'>) {
  return (
    <section className="bg-neutral-950 py-16 text-white dark:bg-neutral-900 sm:py-20">
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-10 px-4 text-center sm:px-6 lg:grid-cols-4 lg:px-8">
        {props.items.map((item, index) => (
          <div key={index}>
            <div className="text-4xl font-semibold tracking-tight">{item.value}</div>
            <div className="mt-2 text-sm text-neutral-400">{item.label}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
```

`Testimonials.tsx`:
```tsx
import type { BlockProps } from '@/lib/blocks';

export default function Testimonials(props: BlockProps<'testimonials'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-8 px-4 sm:px-6 md:grid-cols-3 lg:px-8">
        {props.items.map((item, index) => (
          <figure key={index} className="rounded-2xl border border-neutral-200 p-6 dark:border-neutral-800">
            <blockquote className="text-sm leading-6">&ldquo;{item.quote}&rdquo;</blockquote>
            <figcaption className="mt-4 text-sm font-medium">
              {item.author}
              {item.role && <span className="block font-normal text-neutral-500">{item.role}</span>}
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
```

`PricingTable.tsx`:
```tsx
import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

export default function PricingTable(props: BlockProps<'pricing_table'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <h2 className="mb-12 text-center text-3xl font-semibold tracking-tight">{props.title}</h2>
        )}
        <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
          {props.plans.map((plan, index) => (
            <div key={index}
              className={`rounded-2xl border p-8 ${plan.highlighted
                ? 'border-neutral-900 shadow-lg dark:border-neutral-100'
                : 'border-neutral-200 dark:border-neutral-800'}`}>
              <h3 className="text-base font-semibold">{plan.name}</h3>
              <p className="mt-4 text-4xl font-semibold tracking-tight">{plan.price}</p>
              {plan.period && <p className="mt-1 text-sm text-neutral-500">{plan.period}</p>}
              <ul className="mt-6 space-y-2 text-sm text-neutral-600 dark:text-neutral-400">
                {plan.features.map((feature, featureIndex) => (
                  <li key={featureIndex} className="flex gap-2"><span aria-hidden>✓</span>{feature}</li>
                ))}
              </ul>
              {plan.cta && (
                <Link href={plan.cta.href} prefetch={false}
                  className={`mt-8 block rounded-full px-5 py-2.5 text-center text-sm font-medium ${plan.highlighted
                    ? 'bg-neutral-900 text-white hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900'
                    : 'border border-neutral-300 hover:border-neutral-900 dark:border-neutral-700 dark:hover:border-neutral-100'}`}>
                  {plan.cta.label}
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
```

`Faq.tsx`:
```tsx
import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

export default function Faq(props: BlockProps<'faq'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <h2 className="mb-10 text-center text-3xl font-semibold tracking-tight">{props.title}</h2>
        )}
        <dl className="divide-y divide-neutral-200 dark:divide-neutral-800">
          {props.items.map((item, index) => (
            <details key={index} className="group py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-medium">
                {item.q}
                <span aria-hidden className="ml-4 transition-transform group-open:rotate-45">+</span>
              </summary>
              <Prose html={item.a} className="mt-3 text-sm text-neutral-600 dark:text-neutral-400" />
            </details>
          ))}
        </dl>
      </div>
    </section>
  );
}
```

`Cta.tsx`:
```tsx
import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

export default function Cta(props: BlockProps<'cta'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-4xl rounded-3xl bg-neutral-950 px-6 py-16 text-center text-white dark:bg-neutral-900 sm:px-16">
        <h2 className="text-3xl font-semibold tracking-tight">{props.title}</h2>
        {props.text && <p className="mx-auto mt-4 max-w-xl text-neutral-300">{props.text}</p>}
        <Link href={props.button.href} prefetch={false}
          className="mt-8 inline-block rounded-full bg-white px-6 py-3 text-sm font-medium text-neutral-900 hover:bg-neutral-200">
          {props.button.label}
        </Link>
      </div>
    </section>
  );
}
```

`ProductGrid.tsx` — async server component reusing the catalog API (ISR-safe: anonymous list price only, per the Slice 1 decision the shop page already applies):
```tsx
import Link from 'next/link';
import { odooFetch } from '@/lib/odoo';
import type { BlockProps } from '@/lib/blocks';

type ProductListItem = {
  id: number; name: string; slug: string; list_price: number; image: string;
};

export default async function ProductGrid(props: BlockProps<'product_grid'>) {
  const params = new URLSearchParams({ limit: String(props.limit) });
  if (props.category_id) params.set('category_id', String(props.category_id));
  let items: ProductListItem[] = [];
  try {
    ({ items } = await odooFetch<{ items: ProductListItem[] }>(
      `/api/v1/catalog/products?${params}`,
      { tags: ['product-list'], revalidate: 3600 },
    ));
  } catch {
    return null; // an ERP hiccup must not 500 a composed page
  }
  if (items.length === 0) return null;
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <h2 className="mb-10 text-3xl font-semibold tracking-tight">{props.title}</h2>
        )}
        <ul className="grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((product) => (
            <li key={product.id} className="group">
              <Link href={`/shop/${product.slug}`} className="block">
                <div className="aspect-square overflow-hidden rounded-xl bg-neutral-100 dark:bg-neutral-900">
                  <img src={product.image} alt={product.name} loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
                </div>
                <h3 className="mt-3 text-sm font-medium group-hover:underline group-hover:underline-offset-4">{product.name}</h3>
                <p className="mt-1 text-sm text-neutral-500">{product.list_price.toFixed(2)}</p>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
```

`Newsletter.tsx` (server wrapper) + `components/NewsletterIsland.tsx` (client):
```tsx
import NewsletterIsland from '@/components/NewsletterIsland';
import type { BlockProps } from '@/lib/blocks';

export default function Newsletter(props: BlockProps<'newsletter'>) {
  return (
    <section className="border-t border-neutral-200 py-16 dark:border-neutral-800">
      <div className="mx-auto max-w-2xl px-4 text-center sm:px-6">
        <h2 className="text-2xl font-semibold tracking-tight">{props.title || 'Subscribe to our newsletter'}</h2>
        {props.text && <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">{props.text}</p>}
        <NewsletterIsland />
      </div>
    </section>
  );
}
```
```tsx
'use client';

import { FormEvent, useEffect, useState } from 'react';
import { primeCsrf } from '@/lib/cart';

/** Mutation island: same CSRF/session pattern as the cart calls. */
export default function NewsletterIsland() {
  const [ready, setReady] = useState(false); // pre-hydration clicks are lost
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'idle' | 'done' | 'error'>('idle');
  const [email, setEmail] = useState('');
  useEffect(() => setReady(true), []);

  async function subscribe(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setState('idle');
    try {
      await primeCsrf();
      const token = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/)?.[1] ?? '';
      const response = await fetch('/api/v1/newsletter/subscribe', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ email }),
      });
      setState(response.ok ? 'done' : 'error');
    } catch {
      setState('error');
    } finally {
      setBusy(false);
    }
  }

  if (state === 'done') {
    return <p className="mt-6 text-sm font-medium" data-testid="newsletter-done">Thanks — you are subscribed.</p>;
  }
  return (
    <form onSubmit={subscribe} className="mx-auto mt-6 flex max-w-md gap-2">
      <input type="email" required value={email} placeholder="you@example.com"
        onChange={(event) => setEmail(event.target.value)}
        data-testid="newsletter-email"
        className="w-full rounded-full border border-neutral-300 px-4 py-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-900" />
      <button type="submit" disabled={!ready || busy} data-testid="newsletter-submit"
        className="rounded-full bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900">
        Subscribe
      </button>
      {state === 'error' && <span role="alert" className="sr-only">Subscription failed</span>}
    </form>
  );
}
```
(`primeCsrf` is exported from `lib/cart.ts` — confirm and export it if it's module-private; if extracting, put the shared `csrfToken()` + `call()` helpers in a new `lib/api.ts` and re-export from cart.ts to avoid duplication. Prefer the extraction — Task 12's `lib/composer.ts` needs the same helper.)

- [ ] **Step 4: Rewrite `components/blocks/index.tsx`**

```tsx
import type { ComponentType } from 'react';
import { parseBlock, type Block, type BlockType } from '@/lib/blocks';
import Hero from './Hero';
import RichText from './RichText';
import Columns from './Columns';
import ImageText from './ImageText';
import FeatureGrid from './FeatureGrid';
import LogoStrip from './LogoStrip';
import Stats from './Stats';
import Testimonials from './Testimonials';
import PricingTable from './PricingTable';
import Faq from './Faq';
import Cta from './Cta';
import ProductGrid from './ProductGrid';
import Newsletter from './Newsletter';

export type { Block };

/**
 * The closed registry (locked decision D-4.1). An unknown type or props
 * that fail the Zod schema render NOTHING — a rogue or legacy block can
 * never inject markup or crash a page.
 */
const REGISTRY: Record<BlockType, ComponentType<never>> = {
  hero: Hero,
  rich_text: RichText,
  columns: Columns,
  image_text: ImageText,
  feature_grid: FeatureGrid,
  logo_strip: LogoStrip,
  stats: Stats,
  testimonials: Testimonials,
  pricing_table: PricingTable,
  faq: Faq,
  cta: Cta,
  product_grid: ProductGrid,
  newsletter: Newsletter,
};

export function renderBlock(block: Block, key: number | string) {
  const parsed = parseBlock(block);
  if (!parsed) return null;
  const Component = REGISTRY[parsed.type] as ComponentType<Record<string, unknown>>;
  return <Component key={key} {...(parsed.props as Record<string, unknown>)} />;
}
```

- [ ] **Step 5: Rework `app/[[...slug]]/page.tsx`** (metadata + full-bleed layout + Draft Mode read):

```tsx
import { draftMode } from 'next/headers';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import Link from 'next/link';
import { odooFetch, OdooApiError } from '@/lib/odoo';
import { renderBlock, type Block } from '@/components/blocks';

type PageData = {
  slug: string;
  name: string;
  published_version: number;
  seo: { title: string; description: string; og_image: string };
  blocks: Block[];
};
type DraftData = {
  slug: string;
  name: string;
  draft: { blocks: Block[] };
};

export const revalidate = 3600; // TTL fallback under tag revalidation

function pathFrom(slug?: string[]) {
  return slug?.join('/') ?? 'home';
}

async function fetchPage(path: string) {
  return odooFetch<PageData>(`/api/v1/pages/${encodeURIComponent(path)}`, {
    tags: [`page:${path}`],
    revalidate,
  });
}

type Props = { params: Promise<{ slug?: string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const { isEnabled } = await draftMode();
  try {
    const page = await fetchPage(pathFrom(slug));
    return {
      title: page.seo.title,
      description: page.seo.description,
      // Draft previews must never be indexed (spec §7).
      robots: isEnabled ? { index: false, follow: false } : undefined,
      openGraph: page.seo.og_image ? { images: [page.seo.og_image] } : undefined,
    };
  } catch {
    return {};
  }
}

export default async function ComposedPage({ params }: Props) {
  const { slug } = await params;
  const path = pathFrom(slug);
  const { isEnabled } = await draftMode();

  if (isEnabled) {
    // Draft render: session-bound, uncached, editor-only. odooFetch with
    // forwardSession forces no-store, so no draft HTML enters any cache.
    let draft: DraftData;
    try {
      draft = await odooFetch<DraftData>(
        `/api/v1/pages/${encodeURIComponent(path)}/draft`,
        { forwardSession: true },
      );
    } catch (error) {
      // Not an editor anymore / logged out / page gone: show nothing
      // private. 401/403/404 all end the preview the same way.
      if (error instanceof OdooApiError) notFound();
      throw error;
    }
    return (
      <main data-testid="draft-preview">
        <div className="sticky top-[49px] z-30 bg-amber-400 px-4 py-2 text-center text-sm font-medium text-amber-950">
          Draft preview — not public.{' '}
          <Link href="/api/draft/disable" prefetch={false} className="underline">Exit</Link>
        </div>
        {(draft.draft?.blocks ?? []).map((block, index) =>
          renderBlock(block, block.id ?? index))}
      </main>
    );
  }

  let page: PageData;
  try {
    page = await fetchPage(path);
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }
  return <main>{page.blocks.map((block, index) => renderBlock(block, block.id ?? index))}</main>;
}
```
(The old `max-w-4xl` wrapper is GONE on purpose: blocks own their width — heroes and stat bands bleed full-width, text blocks self-constrain.)

- [ ] **Step 6: Nav + footer.** In `app/layout.tsx` add two links next to the existing ones (same classes as "Sign in", `prefetch={false}`): `Shop → /shop`, `Blog → /blog`, `Events → /events` (keep `data-testid="nav-login"` untouched; add `data-testid="nav-blog"` and `data-testid="nav-events"`). Replace the body's Arial font rule in `globals.css` with `font-family: var(--font-geist-sans), system-ui, sans-serif;`. Add `<SiteFooter />` after `{children}` inside CartProvider:

`components/SiteFooter.tsx`:
```tsx
import Link from 'next/link';

const COLUMNS = [
  { heading: 'Store', links: [['Shop', '/shop'], ['Cart', '/cart']] },
  { heading: 'Discover', links: [['Blog', '/blog'], ['Events', '/events']] },
  { heading: 'Account', links: [['Sign in', '/login']] },
] as const;

export default function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-neutral-200 py-12 dark:border-neutral-800">
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-8 px-4 sm:grid-cols-4 sm:px-6 lg:px-8">
        <div>
          <p className="text-lg font-semibold tracking-tight">Shop</p>
          <p className="mt-2 text-sm text-neutral-500">Powered by Odoo + Next.js.</p>
        </div>
        {COLUMNS.map((column) => (
          <div key={column.heading}>
            <p className="text-sm font-semibold">{column.heading}</p>
            <ul className="mt-3 space-y-2">
              {column.links.map(([label, href]) => (
                <li key={href}>
                  <Link href={href} prefetch={false}
                    className="text-sm text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </footer>
  );
}
```
(`prefetch={false}` everywhere in global chrome — the layout-prefetch/networkidle gotcha.)

- [ ] **Step 7: Build**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run build
```
Expected: type-checks and builds clean. Then start Odoo + `npm run dev`, load `/` and eyeball the seeded homepage (hero → logos → features → stats → splits → quotes → pricing → faq → products → cta → newsletter).

- [ ] **Step 8: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A nextjs-app && git commit -m "feat(slice4): 13-block registry with Zod fail-closed rendering, homepage layout, footer"
```

---

### Task 10: Blog + events pages and islands

**Files:**
- Create: `nextjs-app/lib/content.ts`
- Create: `nextjs-app/app/blog/page.tsx`, `nextjs-app/app/blog/[slug]/page.tsx`
- Create: `nextjs-app/app/events/page.tsx`, `nextjs-app/app/events/[slug]/page.tsx`
- Create: `nextjs-app/components/EventSeatsIsland.tsx`, `nextjs-app/components/RegisterIsland.tsx`

- [ ] **Step 1: `lib/content.ts`** — types + fetchers:

```ts
import { odooFetch } from '@/lib/odoo';

export type BlogListItem = {
  id: number; name: string; slug: string; subtitle: string; teaser: string;
  author_name: string; post_date: string | null;
  blog: { id: number; name: string } | null;
  tags: { id: number; name: string }[];
  cover_image: string;
};
export type BlogPost = BlogListItem & {
  content: string;
  seo: { title: string; description: string; og_image: string };
};
export type EventListItem = {
  id: number; name: string; slug: string; subtitle: string;
  date_begin: string; date_end: string; date_tz: string;
  address: string; country: string; organizer: string;
  tags: { id: number; name: string }[]; is_multi_slots: boolean;
};
export type EventDetail = EventListItem & {
  description: string;
  tickets: {
    id: number; name: string; description: string; price: number | null;
    start_sale_datetime: string | null; end_sale_datetime: string | null;
  }[];
};

export const contentRevalidate = 3600;

export function listPosts() {
  return odooFetch<{ items: BlogListItem[] }>(
    '/api/v1/blog/posts?limit=24',
    { tags: ['blog-list'], revalidate: contentRevalidate });
}

export function idFromSlug(slug: string): number | null {
  const match = /-(\d+)$/.exec(slug);
  return match ? Number(match[1]) : null;
}

export function getPost(slug: string, id: number) {
  return odooFetch<BlogPost>(
    `/api/v1/blog/posts/${encodeURIComponent(slug)}`,
    { tags: [`blog-post:${id}`], revalidate: contentRevalidate });
}

export function listEvents() {
  return odooFetch<{ items: EventListItem[] }>(
    '/api/v1/events?limit=24',
    { tags: ['event-list'], revalidate: contentRevalidate });
}

export function getEvent(slug: string, id: number) {
  return odooFetch<EventDetail>(
    `/api/v1/events/${encodeURIComponent(slug)}`,
    { tags: [`event:${id}`], revalidate: contentRevalidate });
}
```

- [ ] **Step 2: Blog list page** `app/blog/page.tsx`:

```tsx
import Link from 'next/link';
import type { Metadata } from 'next';
import { listPosts } from '@/lib/content';

export const revalidate = 3600;
export const metadata: Metadata = { title: 'Blog' };

function formatDate(value: string | null) {
  if (!value) return '';
  return new Date(value.replace(' ', 'T') + 'Z').toLocaleDateString('en', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}

export default async function BlogIndex() {
  const { items } = await listPosts();
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <header className="mb-10 border-b border-neutral-200 pb-6 dark:border-neutral-800">
        <h1 className="text-3xl font-semibold tracking-tight">Blog</h1>
      </header>
      {items.length === 0 ? (
        <p className="py-24 text-center text-neutral-500">No posts yet.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="blog-grid">
          {items.map((post) => (
            <li key={post.id} className="group">
              <Link href={`/blog/${post.slug}`} className="block">
                <div className="aspect-[16/9] overflow-hidden rounded-xl bg-neutral-100 dark:bg-neutral-900">
                  {post.cover_image && (
                    <img src={post.cover_image} alt="" loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
                  )}
                </div>
                <div className="mt-4 flex items-center gap-3 text-xs text-neutral-500">
                  {post.blog && <span className="font-medium">{post.blog.name}</span>}
                  <time>{formatDate(post.post_date)}</time>
                </div>
                <h2 className="mt-2 text-lg font-semibold group-hover:underline group-hover:underline-offset-4">
                  {post.name}
                </h2>
                {post.teaser && (
                  <p className="mt-2 line-clamp-2 text-sm text-neutral-600 dark:text-neutral-400">{post.teaser}</p>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
```

- [ ] **Step 3: Blog detail** `app/blog/[slug]/page.tsx`:

```tsx
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { OdooApiError } from '@/lib/odoo';
import { getPost, idFromSlug } from '@/lib/content';
import Prose from '@/components/blocks/Prose';

export const revalidate = 3600;
type Props = { params: Promise<{ slug: string }> };

async function load(slug: string) {
  const id = idFromSlug(slug);
  if (!id) notFound();
  try {
    return await getPost(slug, id);
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const id = idFromSlug(slug);
  if (!id) return {};
  try {
    const post = await getPost(slug, id);
    return {
      title: post.seo.title,
      description: post.seo.description || post.teaser,
      openGraph: post.seo.og_image ? { images: [post.seo.og_image] } : undefined,
    };
  } catch {
    return {};
  }
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = await load(slug);
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6">
      <p className="text-sm text-neutral-500">
        {post.blog?.name}{post.author_name ? ` · ${post.author_name}` : ''}
      </p>
      <h1 className="mt-2 text-4xl font-semibold tracking-tight" data-testid="post-title">
        {post.name}
      </h1>
      {post.subtitle && <p className="mt-3 text-lg text-neutral-600 dark:text-neutral-400">{post.subtitle}</p>}
      {post.cover_image && (
        <img src={post.cover_image} alt="" className="mt-8 w-full rounded-2xl object-cover" />
      )}
      <Prose html={post.content} className="mt-10" />
      {post.tags.length > 0 && (
        <div className="mt-10 flex flex-wrap gap-2">
          {post.tags.map((tag) => (
            <span key={tag.id}
              className="rounded-full border border-neutral-200 px-3 py-1 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
              {tag.name}
            </span>
          ))}
        </div>
      )}
    </main>
  );
}
```

- [ ] **Step 4: Events list** `app/events/page.tsx` (same shell pattern as blog; card shows name, date range via `formatDate`, address/country line, tag chips; grid `sm:grid-cols-2 lg:grid-cols-3`; `data-testid="event-grid"`; link `/events/${event.slug}`; metadata title 'Events'; empty-state copy "No upcoming events."). Write it fully in the established style — no new patterns.

- [ ] **Step 5: Event detail** `app/events/[slug]/page.tsx`:

```tsx
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { OdooApiError } from '@/lib/odoo';
import { getEvent, idFromSlug } from '@/lib/content';
import Prose from '@/components/blocks/Prose';
import EventSeatsIsland from '@/components/EventSeatsIsland';
import RegisterIsland from '@/components/RegisterIsland';

export const revalidate = 3600;
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const id = idFromSlug(slug);
  if (!id) return {};
  try {
    const event = await getEvent(slug, id);
    return { title: event.name, description: event.subtitle };
  } catch {
    return {};
  }
}

export default async function EventPage({ params }: Props) {
  const { slug } = await params;
  const id = idFromSlug(slug);
  if (!id) notFound();
  let event;
  try {
    event = await getEvent(slug, id);
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-12 sm:px-6">
      <p className="text-sm text-neutral-500">
        {event.date_begin} → {event.date_end} ({event.date_tz})
      </p>
      <h1 className="mt-2 text-4xl font-semibold tracking-tight" data-testid="event-title">
        {event.name}
      </h1>
      {event.subtitle && <p className="mt-3 text-lg text-neutral-600 dark:text-neutral-400">{event.subtitle}</p>}
      {(event.address || event.organizer) && (
        <p className="mt-4 text-sm text-neutral-500">
          {event.address}{event.organizer ? ` · Organised by ${event.organizer}` : ''}
        </p>
      )}
      {/* Seats are LIVE data — island only, never in this ISR shell. */}
      <EventSeatsIsland slug={slug} />
      {event.description && <Prose html={event.description} className="mt-10" />}
      <section className="mt-12">
        <h2 className="text-xl font-semibold">Tickets</h2>
        <RegisterIsland eventId={event.id} slug={slug} tickets={event.tickets}
          isMultiSlots={event.is_multi_slots} />
      </section>
    </main>
  );
}
```

- [ ] **Step 6: `components/EventSeatsIsland.tsx`**:

```tsx
'use client';

import { useEffect, useState } from 'react';

type Availability = {
  event: { seats_limited: boolean; seats_available: number };
};

/** Live seats: fetched client-side, no-store — never baked into ISR. */
export default function EventSeatsIsland({ slug }: { slug: string }) {
  const [availability, setAvailability] = useState<Availability | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/events/${encodeURIComponent(slug)}/availability`,
      { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (!cancelled && body) setAvailability(body.data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [slug]);
  if (!availability?.event.seats_limited) return null;
  return (
    <p className="mt-4 inline-block rounded-full bg-neutral-100 px-3 py-1 text-sm dark:bg-neutral-900"
       data-testid="event-seats">
      {availability.event.seats_available} seats left
    </p>
  );
}
```

- [ ] **Step 7: `components/RegisterIsland.tsx`** — ticket list + register buttons. Behaviour: free tickets (`price` 0/null) get a "Register" button; paid tickets show the price and a "Via checkout" note (disabled). On click: `primeCsrf()`, POST `/api/v1/events/<id>/register` with the CSRF header; 401 → show "Sign in to register" link to `/login`; 200 → "You're registered ✓" (`data-testid="register-done"`); 422 → surface the enveloped message (`data-testid="register-error"`). Ready-gate every button (`disabled={!ready || busy}`), reuse the fetch/CSRF pattern from NewsletterIsland (via the shared `lib/api.ts` helper if Task 9 extracted one; else inline). Multi-slot events (`isMultiSlots`) render a "Register on the event page in Odoo" fallback note instead of buttons (slot pickers are out of scope; the API supports slot_id for later). Full implementation, ~90 lines, same styling vocabulary.

- [ ] **Step 8: Build + eyeball**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run build
```
Then with Odoo + dev server running check `/blog` (7 demo posts render with covers), a post detail, `/events` (6 upcoming demo events), an event detail (seats chip appears for seat-limited demo events).

- [ ] **Step 9: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A nextjs-app && git commit -m "feat(slice4): blog + events ISR pages with live-seats and register islands"
```

---

### Task 11: Draft Mode routes + preview secret

**Files:**
- Create: `nextjs-app/app/api/draft/enable/route.ts`
- Create: `nextjs-app/app/api/draft/disable/route.ts`
- Modify: `nextjs-app/.env.example`, `nextjs-app/.env.local` (add `PREVIEW_SECRET=dev-preview-secret`)
- Modify: `nextjs-app/app/robots.ts` (disallow `/editor`)

- [ ] **Step 1: `app/api/draft/enable/route.ts`**

```ts
import { createHmac, timingSafeEqual } from 'crypto';
import { draftMode } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { odooFetch, OdooApiError } from '@/lib/odoo';

/**
 * Preview gate (spec §7). Two independent checks, both required:
 *   1. A signed, expiring token minted by Odoo's editor-only
 *      /preview-token endpoint (HMAC over base64url({slug,uid,exp})).
 *   2. A LIVE editor check: the draft endpoint is called with the
 *      caller's own session cookie — if Odoo answers 401/403/404 the
 *      cookie's user is not (or no longer) an editor, and no draft
 *      cookie is set. Fails closed on an unset PREVIEW_SECRET.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.PREVIEW_SECRET;
  const token = request.nextUrl.searchParams.get('token') ?? '';
  if (!secret || !token.includes('.')) {
    return NextResponse.json({ error: 'invalid preview token' }, { status: 401 });
  }
  const [payload, signature] = token.split('.', 2);
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const given = Buffer.from(signature, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    return NextResponse.json({ error: 'invalid preview token' }, { status: 401 });
  }
  let claims: { slug?: string; exp?: number };
  try {
    const pad = '='.repeat((4 - (payload.length % 4)) % 4);
    claims = JSON.parse(Buffer.from(payload + pad, 'base64url').toString());
  } catch {
    return NextResponse.json({ error: 'invalid preview token' }, { status: 401 });
  }
  if (!claims.slug || !claims.exp || claims.exp * 1000 < Date.now()) {
    return NextResponse.json({ error: 'preview token expired' }, { status: 401 });
  }
  try {
    await odooFetch(`/api/v1/pages/${encodeURIComponent(claims.slug)}/draft`, {
      forwardSession: true,
    });
  } catch (error) {
    const status = error instanceof OdooApiError ? error.status : 502;
    return NextResponse.json({ error: 'editor session required' }, { status });
  }
  (await draftMode()).enable();
  const destination = claims.slug === 'home' ? '/' : `/${claims.slug}`;
  return NextResponse.redirect(new URL(destination, request.url));
}
```

- [ ] **Step 2: `app/api/draft/disable/route.ts`**

```ts
import { draftMode } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
  (await draftMode()).disable();
  return NextResponse.redirect(new URL('/', request.url));
}
```

- [ ] **Step 3: Env + robots.** Append to `.env.example`:
```
# Shared with Odoo's ir.config_parameter website_api.preview_secret —
# signs draft-preview tokens (15 min expiry).
PREVIEW_SECRET=dev-preview-secret
```
Set the same value in `.env.local`, and set the Odoo side once:
```bash
psql -d odoo_nextjs -c "INSERT INTO ir_config_parameter (key, value, create_date, write_date) VALUES ('website_api.preview_secret', 'dev-preview-secret', now(), now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
```
In `app/robots.ts` add `'/editor'` to the disallow list. (Draft previews render on public URLs but only with the bypass cookie — the URL itself stays in the sitemap only as its PUBLIC version, so no sitemap change is needed.)

- [ ] **Step 4: Build + commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run build
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A nextjs-app && git commit -m "feat(slice4): signed-token Draft Mode enable/disable with live editor re-check"
```

---

### Task 12: Editor — shell, load/save draft, add/remove/reorder blocks

**Files:**
- Modify: `nextjs-app/package.json` (add `@dnd-kit/core @dnd-kit/sortable @dnd-kit/utilities`)
- Create: `nextjs-app/lib/api.ts` (if not extracted in Task 9), `nextjs-app/lib/composer.ts`
- Create: `nextjs-app/app/editor/page.tsx`, `nextjs-app/app/editor/[slug]/page.tsx`
- Create: `nextjs-app/components/editor/EditorShell.tsx`, `nextjs-app/components/editor/BlockCard.tsx`, `nextjs-app/components/editor/BlockPalette.tsx`, `nextjs-app/components/editor/defaults.ts`

- [ ] **Step 1: Install deps**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm install @dnd-kit/core @dnd-kit/sortable @dnd-kit/utilities
```

- [ ] **Step 2: `lib/composer.ts`** — typed client for the editor endpoints, on the shared CSRF `call()` helper (from `lib/api.ts`; extract it from `lib/cart.ts` now if Task 9 didn't — cart.ts re-exports so nothing else changes):

```ts
'use client';

import { call } from '@/lib/api';
import type { PageContent } from '@/lib/blocks';

export type DraftPayload = {
  slug: string;
  name: string;
  draft: PageContent;
  draft_updated_at: string | null;
  published_version: number;
  is_published: boolean;
};
export type MediaItem = {
  id: number; name: string; mimetype: string; checksum: string; url: string;
};

export const getDraft = (slug: string) =>
  call<DraftPayload>(`/api/v1/pages/${encodeURIComponent(slug)}/draft`);

export const saveDraft = (slug: string, draft: PageContent) =>
  call<{ draft_updated_at: string }>(
    `/api/v1/pages/${encodeURIComponent(slug)}/draft`,
    { method: 'PUT', body: JSON.stringify(draft) });

export const publishPage = (slug: string) =>
  call<{ published_version: number }>(
    `/api/v1/pages/${encodeURIComponent(slug)}/publish`, { method: 'POST' });

export const mintPreviewToken = (slug: string) =>
  call<{ token: string; expires_at: number }>(
    `/api/v1/pages/${encodeURIComponent(slug)}/preview-token`,
    { method: 'POST' });

export const listMedia = () =>
  call<{ items: MediaItem[]; next_cursor: number | null }>('/api/v1/media');

export async function uploadMedia(file: File): Promise<MediaItem> {
  const body = new FormData();
  body.append('file', file);
  // FormData: browser sets the multipart boundary — no Content-Type here.
  return call<MediaItem>('/api/v1/media', { method: 'POST', body }, { json: false });
}
```
(`call()` must accept an option to skip the JSON Content-Type header for FormData — extend the shared helper accordingly; keep cart/checkout call sites unchanged.)

- [ ] **Step 3: `components/editor/defaults.ts`** — a starter-props factory per block type (what "Add block" inserts): for each of the 13 types provide minimal VALID props (e.g. hero `{title: 'New headline', align: 'center'}`, faq one placeholder item, product_grid `{limit: 8}` …). Derive ids as `` `blk_${crypto.randomUUID().slice(0, 8)}` ``.

- [ ] **Step 4: Editor list page** `app/editor/page.tsx` — a small client page: on mount `call('/api/v1/pages/…')`? No listing endpoint exists — keep it static: a form with a slug input ("Edit page by slug") navigating to `/editor/<slug>`, plus quick links to `home`. (A pages-listing endpoint is deliberately out of scope; the backoffice list view already exists in Odoo.)

- [ ] **Step 5: `app/editor/[slug]/page.tsx`** — thin server wrapper rendering the client shell:

```tsx
import EditorShell from '@/components/editor/EditorShell';

export const metadata = { title: 'Editor', robots: { index: false } };

export default async function EditorPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <EditorShell slug={slug} />;
}
```

- [ ] **Step 6: `components/editor/EditorShell.tsx`** — the core client component. Responsibilities (implement fully; ~200 lines):
  - State: `draft: PageContent | null`, `status: 'loading' | 'ready' | 'denied' | 'error'`, `dirty`, `busy`, `message`.
  - Mount: `getDraft(slug)` → ready; an `ApiCallError` with 401/403 → `denied` state rendering "Sign in with an editor account" + link to `/login` (`data-testid="editor-denied"`).
  - Block list: `DndContext` + `SortableContext` (vertical list strategy) around one `BlockCard` per block (`useSortable` by block id). Each card shows the type, a one-line summary (e.g. hero title), a drag handle, **Up/Down buttons** (`data-testid="block-up"/"block-down"` — the e2e reorder path), Edit (expands the props form, Task 13), Remove.
  - "Add block": `BlockPalette` — a grid of the 13 types (`data-testid="palette-<type>"`) inserting `defaults.ts` props at the end.
  - Toolbar (sticky): page name, dirty dot, **Save draft** (`data-testid="editor-save"`, calls `saveDraft`, disabled when `!dirty || busy`), **Publish** (`data-testid="editor-publish"`, saves first if dirty then `publishPage`, then shows "v<N> live"), **Preview** (`data-testid="editor-preview"`, `mintPreviewToken` then `window.open('/api/draft/enable?token=' + encodeURIComponent(token))`).
  - Every mutating button ready-gated (`disabled={!ready || …}`) per the established island pattern.
  - Validation errors from PUT (422) surface in a `role="alert"` box (`data-testid="editor-error"`) with the enveloped message.

- [ ] **Step 7: Build; manual smoke** (`/editor/home`: load, reorder with buttons, save, reload persists). Commit:

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A nextjs-app && git commit -m "feat(slice4): composer editor shell — draft load/save, add/remove/reorder blocks"
```

---

### Task 13: Editor — props forms, Tiptap rich text, media library, publish/preview polish

**Files:**
- Modify: `nextjs-app/package.json` (add `@tiptap/react @tiptap/starter-kit`)
- Create: `nextjs-app/components/editor/BlockPropsForm.tsx`, `nextjs-app/components/editor/fields.tsx`, `nextjs-app/components/editor/TiptapField.tsx`, `nextjs-app/components/editor/MediaLibrary.tsx`
- Modify: `nextjs-app/components/editor/EditorShell.tsx` / `BlockCard.tsx` (wire the form in)

- [ ] **Step 1: Install Tiptap**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm install @tiptap/react @tiptap/starter-kit
```

- [ ] **Step 2: `fields.tsx`** — small controlled inputs: `TextField`, `TextAreaField`, `SelectField`, `ToggleField`, `NumberField`, `LinkField` (label + href pair), `ImageField` (thumbnail + "Choose" opening MediaLibrary + "Clear"), `ListField` (generic add/remove/reorder of object items rendered via a per-item render prop). Plain Tailwind, no form library.

- [ ] **Step 3: `BlockPropsForm.tsx`** — one switch over the 13 types mapping every prop to a field (this is the "one props form per block" from the spec; D-4.2: html props use `TiptapField`, exactly one per RichText/Columns-column/ImageText/FAQ-answer). Editing produces a NEW props object passed up via `onChange` (immutably, so dirty-tracking in the shell stays trivial).

- [ ] **Step 4: `TiptapField.tsx`**:

```tsx
'use client';

import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

/**
 * D-4.2: ONE rich-text field per block, StarterKit only.
 *
 * VERIFIED: the installed StarterKit is v3.29.2, which BUNDLES Link and
 * Underline (v2 did not) — so editor rich text can contain anchors. That
 * is fine: the server sanitizer is the boundary, and it was probed
 * against real payloads — Odoo's html_sanitize rewrites
 * <a href="javascript:..."> to href="" and strips script/style/iframe/
 * form/on* handlers. Do NOT add extensions beyond StarterKit; anything
 * the sanitizer strips on write would silently vanish after save.
 */
export default function TiptapField({ value, onChange, label }: {
  value: string; onChange: (html: string) => void; label: string;
}) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: value,
    immediatelyRender: false, // SSR-safe (the editor page is client-only anyway)
    onUpdate: ({ editor: instance }) => onChange(instance.getHTML()),
  });
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <div className="rounded-lg border border-neutral-300 p-3 dark:border-neutral-700 [&_.ProseMirror]:min-h-24 [&_.ProseMirror]:outline-none">
        <EditorContent editor={editor} />
      </div>
    </label>
  );
}
```

- [ ] **Step 5: `MediaLibrary.tsx`** — modal dialog: grid of `listMedia()` thumbnails (`<img src={item.url}>`), an upload input (`uploadMedia`, then refresh list), select → `onPick({attachment_id: item.id, url: item.url, alt: ''})`; delete button per item calling the DELETE endpoint, 409 surfaced as "In use on page …". `data-testid="media-library"`, `data-testid="media-upload"`, `data-testid="media-item"`.

- [ ] **Step 6: Build + full manual pass** on `/editor/home`: edit hero title via form, edit an FAQ answer in Tiptap, pick an image for `image_text` after uploading one, save, publish, preview opens the draft banner page. Commit:

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A nextjs-app && git commit -m "feat(slice4): block props forms, Tiptap rich text, media library"
```

---

### Task 14: e2e — new specs + fixture migration

**Files:**
- Modify: `nextjs-app/e2e/odoo.ts`
- Modify: `nextjs-app/e2e/cms-page.spec.ts`
- Create: `nextjs-app/e2e/content.spec.ts` (blog + events + registration)
- Create: `nextjs-app/e2e/composer.spec.ts` (editor + publish + preview + media + newsletter)

- [ ] **Step 1: Migrate `e2e/odoo.ts` helpers**

`createPage`/`writePage` currently write `content_json` — switch to the new fields, wrapping bare block lists:

```ts
const wrap = (blocks: unknown[]) => ({ schema_version: 1, blocks });

export async function createPage(context: APIRequestContext, values: {
  name: string; slug: string; blocks?: unknown[]; published?: boolean;
}): Promise<number> {
  const content = wrap(values.blocks ?? []);
  return callKw<number>(context, 'website_api.block_page', 'create', [{
    name: values.name,
    slug: values.slug,
    draft_json: content,
    published_json: values.published === false ? false : content,
    is_published: values.published !== false,
    published_version: values.published === false ? 0 : 1,
  }]);
}

export async function writePageBlocks(
  context: APIRequestContext, id: number, blocks: unknown[],
): Promise<void> {
  // Mirrors an editor save+publish: write the draft, then publish so the
  // public copy + revalidation fire exactly like production.
  await callKw(context, 'website_api.block_page', 'write',
    [[id], { draft_json: wrap(blocks) }]);
  await callKw(context, 'website_api.block_page', 'action_publish', [[id]]);
}
```
Grep the specs for `writePage`/old shapes and update call sites. Add:

```ts
export async function createEditorUser(context: APIRequestContext, values: {
  login: string; password: string; name?: string;
}): Promise<number> {
  const groupUser = await resolveXmlId(context, 'base', 'group_user');
  const groupEditor = await resolveXmlId(context, 'website_api', 'group_website_api_editor');
  return callKw<number>(context, 'res.users', 'create', [{
    name: values.name ?? 'E2E Editor',
    login: values.login,
    email: values.login,
    password: values.password,
    group_ids: [[6, 0, [groupUser, groupEditor]]],
  }]);
}

export async function createBlogPost(context: APIRequestContext, values: {
  name: string; content?: string; published?: boolean;
}): Promise<{ id: number; blogId: number }> {
  const blogIds = await callKw<number[]>(context, 'blog.blog', 'search',
    [[]], { limit: 1 });
  const id = await callKw<number>(context, 'blog.post', 'create', [{
    name: values.name,
    blog_id: blogIds[0],
    content: values.content ?? '<p>E2E body</p>',
    is_published: values.published !== false,
    published_date: values.published !== false ? new Date().toISOString().slice(0, 19).replace('T', ' ') : false,
  }]);
  return { id, blogId: blogIds[0] };
}

export async function deleteBlogPostsByName(context: APIRequestContext, prefix: string) {
  const ids = await callKw<number[]>(context, 'blog.post', 'search',
    [[['name', 'like', `${prefix}%`]]]);
  if (ids.length) await callKw(context, 'blog.post', 'unlink', [ids]);
}

export async function createEvent(context: APIRequestContext, values: {
  name: string; published?: boolean; seatsMax?: number;
  freeTicket?: string; paidTicket?: string;
}): Promise<{ id: number; freeTicketId?: number; paidTicketId?: number }> {
  const inDays = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
  const id = await callKw<number>(context, 'event.event', 'create', [{
    name: values.name,
    date_begin: inDays(7),
    date_end: inDays(8),
    website_published: values.published !== false,
    ...(values.seatsMax ? { seats_limited: true, seats_max: values.seatsMax } : {}),
  }]);
  const result: { id: number; freeTicketId?: number; paidTicketId?: number } = { id };
  if (values.freeTicket) {
    result.freeTicketId = await callKw<number>(context, 'event.event.ticket',
      'create', [{ name: values.freeTicket, event_id: id, price: 0 }]);
  }
  if (values.paidTicket) {
    result.paidTicketId = await callKw<number>(context, 'event.event.ticket',
      'create', [{ name: values.paidTicket, event_id: id, price: 30 }]);
  }
  return result;
}

export async function deleteEventsByName(context: APIRequestContext, prefix: string) {
  const ids = await callKw<number[]>(context, 'event.event', 'search',
    [[['name', 'like', `${prefix}%`]]]);
  if (ids.length) {
    // registrations block unlink; sweep them first
    const registrationIds = await callKw<number[]>(context, 'event.registration',
      'search', [[['event_id', 'in', ids]]]);
    if (registrationIds.length) {
      await callKw(context, 'event.registration', 'unlink', [registrationIds]);
    }
    await callKw(context, 'event.event', 'unlink', [ids]);
  }
}

export async function slugFor(context: APIRequestContext, model: string, id: number): Promise<string> {
  // website's _slug is seo_name-aware; reproduce name-id the way the API
  // serialises it: read the record's website_url when available, else
  // build from display_name. Simplest robust route: call the API itself
  // in specs (list endpoints return slugs) — use this helper only where
  // the record was created unpublished.
  const [record] = await callKw<{ display_name: string }[]>(
    context, model, 'read', [[id], ['display_name']]);
  const base = record.display_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base}-${id}`;
}
```

- [ ] **Step 2: Update `cms-page.spec.ts`** to the new helper signatures (mechanical: same assertions, `createPage`/`writePageBlocks`; the revalidation-propagation test now goes through `action_publish` which is truer to production).

- [ ] **Step 3: `e2e/content.spec.ts`** — serial spec (matches suite style), `PREFIX = 'E2E Content'`:
  1. **Homepage renders the seeded composition**: `page.goto('/')`; assert hero title visible, `getByTestId('newsletter-submit')` exists, pricing plan names visible.
  2. **Blog list + detail**: create `${PREFIX} Post` via helper; `revalidateTags(['blog-list'])` via the revalidate route (config-param secret pinning pattern from existing specs — reuse how checkout.spec pins `website_api.revalidate_url`); goto `/blog`, click through to the post, assert `post-title` and body text; assert `<script` absent from rendered content.
  3. **Unpublished post invisible**: create with `published: false`; assert absent from `/blog` and its detail URL 404s (use `slugFor`).
  4. **Blog revalidation flip**: rename the post via `callKw` write + fire tags → reload `/blog` shows the new name (mirrors the cms-page propagation test).
  5. **Events list + detail + island**: create `${PREFIX} Event` (seatsMax 5, free + paid tickets); fire `event-list`; `/events` shows it; detail page: assert `event-title`, paid ticket row shows the price with a disabled control, **assert the initial HTML does NOT contain "5 seats left"** (`page.goto` then check `await page.content()` BEFORE the island fetch resolves is racy — instead fetch the raw HTML via `request.get(url)` and assert the seat string is absent from it) and that `getByTestId('event-seats')` eventually shows "5 seats left" (island).
  6. **Registration**: `createPortalUser` + storefront login (existing login flow helper from cart.spec); on the event page click the free ticket's Register (`data-testid` per ticket id); expect `register-done`; **idempotency**: click flow again after reload → still one registration (`callKw` search_count).
  7. **Anonymous register prompt**: logged-out click → "Sign in to register" link appears.
  8. **Newsletter island**: on `/`, fill `newsletter-email`, submit, expect `newsletter-done`; assert a `mailing.contact` exists via `callKw`, and clean it up.
  Teardown: `deleteEventsByName`, `deleteBlogPostsByName`, `deletePagesBySlug`, user sweepers — carts/products ordering rules don't apply here, but delete registrations before events (helper already does).

- [ ] **Step 4: `e2e/composer.spec.ts`** — `PREFIX = 'E2E Composer'`, slug `e2e-composer-page`:
  1. **Editor denial**: `/editor/e2e-composer-page` while anonymous → `editor-denied` visible. Sign in as PORTAL user → still `editor-denied` (403 path).
  2. **Editor happy path**: `createEditorUser` + login via storefront (`/login` — the Task 3 carve-out under test, e2e-level); createPage (published, one hero "Original title"); open `/editor/e2e-composer-page`; change hero title via the props form to "Draft title"; **Save draft**; public page still shows "Original title" (goto `/e2e-composer-page`).
  3. **Reorder + add**: add a `cta` block from the palette; move it up with `block-up`; save; reload editor; order persisted.
  4. **Publish**: click `editor-publish`; goto `/e2e-composer-page` → "Draft title" + the CTA visible (revalidation propagated; pin `website_api.revalidate_url` to the Playwright port in beforeAll like existing specs, restore in afterAll).
  5. **Preview flow**: edit the title again to "Preview only", save (do NOT publish). Click `editor-preview` — it opens a popup; instead of wrestling with `window.open`, mint the token via API (`callKw`-free: POST through `page.request` to `/api/v1/pages/.../preview-token` with the session+CSRF of the logged-in page context — or simpler, drive `page.evaluate(fetch)`); then `page.goto('/api/draft/enable?token=…')`; assert amber "Draft preview" banner + "Preview only" rendered; assert `/e2e-composer-page` WITHOUT the cookie (new context or after `/api/draft/disable`) still shows the published title.
  6. **Tampered/expired token**: flip one hex char of the signature → enable route answers 401 and no draft banner on subsequent goto; token for a non-editor session (log out first) → 401/403.
  7. **Media**: in the editor, open the media library on an `image_text` block, upload a small PNG fixture (`e2e/fixtures/pixel.png` — add a 1x1 png file), pick it, save, publish, assert the public page has an `img[src*="/web/image/"]`; second upload of the same file dedupes (assert via `callKw` search on checksum count == 2 attachments sharing checksum — or skip the assert; unit covers it).
  8. Teardown: delete the page, media attachments (`callKw` unlink by `res_model = website_api.media` + name prefix), editor user.

- [ ] **Step 5: Run the full e2e gate** (Odoo running; port 3100 free — stop any preview server first):

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run test:e2e
```
Expected: previous 32 + new ~16 all green. Fix what fails (the POST-diagnostics pattern from cart.spec — `waitForResponse` on the mutation and assert status with the body in the message — is the debugging tool of choice for flaky islands).

- [ ] **Step 6: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A nextjs-app && git commit -m "test(slice4): e2e coverage for content, composer, preview, media, registration"
```

---

### Task 15: Exit gate + docs

**Files:**
- Modify: `CLAUDE.md`, `docs/superpowers/specs/2026-07-31-roadmap.md`
- Verify only: `deploy/nginx.conf.example`

- [ ] **Step 1: Full Odoo suite** (server stopped): expect ~250 green, 0 failures. Record the count.
- [ ] **Step 2: Full e2e suite** (server running, 3100 free): expect ~48 green, 0 failures. Record the count.
- [ ] **Step 3: Fix every bug found; re-run both suites until clean.** (Per-slice exit gate — not optional.)
- [ ] **Step 4: Nginx check.** `/api/v1/*` → Odoo and `/web/image/*` → Odoo already cover every new endpoint; `/api/draft/*` and `/editor` fall through to Next by the existing default. Confirm nothing new is needed; if `limit_req` zones exist for mutations, note `POST /api/v1/events/*/register` + `/api/v1/newsletter/subscribe` in the example file comments.
- [ ] **Step 5: Update `CLAUDE.md`**: Current state → "Slices 0–4 COMPLETE" with new test counts; add a *Content & composer (Slice 4)* gotcha section (draft/published split + no-revalidate-on-draft-writes; the 13-block registry twins `utils/blocks.py` ↔ `lib/blocks.ts`; editor login carve-out; the sanctioned registration sudo; `post_date` filter is controller-side; `website_mass_mailing` dependency; preview secret pair `website_api.preview_secret` ↔ `PREVIEW_SECRET`; seeded homepage via `_seed_default_pages`).
- [ ] **Step 6: Tick Slice 4 in the roadmap decision log** (status + resolved forks: typed blocks, 13 types, flat blog URLs, editor group choice).
- [ ] **Step 7: Final commit.**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add -A && git commit -m "docs(slice4): exit gate green — update CLAUDE.md and roadmap"
```

---

## Self-review checklist (done at planning time)

- **Spec coverage**: blog read ✓ (T5/T10), event read + availability ✓ (T6/T10), free registration + all §8 denials ✓ (T6/T14), composer split + publish + validation ✓ (T1–T3/T12–T13), Draft Mode signed tokens ✓ (T3/T11/T14), media ✓ (T4/T13/T14), migration ✓ (T1), reconciliation #1 slug-redirect on blog/event ✓ (T5/T6), #2 sitemap ✓ (T7), #3 seo metadata on block_page ✓ (T1), #4 no event revalidate on register ✓ (T6), #5 shared `_register_revalidate` ✓ (everywhere).
- **Known deviations** are listed under "Plan-level decisions" and each is tied to a verified constraint.
- **Type consistency**: block type names are snake_case in Python, TS, and seeds; `attachment_id`/`url`/`alt` image shape identical in `utils/blocks.py`, `lib/blocks.ts`, media `_serialize`, and the delete-scan needle.
- **Out of scope confirmed**: paid tickets (422 + hint), comments, free-form builder, newsletter management UI, durable outbox (Slice 5), OpenAPI-generated schemas (Slice 5), SVG uploads.


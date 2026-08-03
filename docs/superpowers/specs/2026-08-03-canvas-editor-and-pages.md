# Canvas editing + pages screen — the real-CMS increment

**Date:** 2026-08-03 · **Status:** shipped with this commit

## Goal

Close the gap to Odoo's builder feel without adopting its failure mode:
create pages from the composer, edit content by clicking and typing ON the
rendered page, and keep the block bar on the right while doing it — while
every write still round-trips `utils/blocks.py::validate_content` and the
draft/publish split stays intact.

## Pages screen

- `/editor` is now a pages list + one-form "New page" (name auto-slugs,
  slug editable), landing straight in the composer on create.
- Two new editor-only endpoints in `controllers/composer.py`:
  `GET /api/v1/composer/pages` (drafts included, website-scoped) and
  `POST /api/v1/composer/pages`. Creation enforces a flat lowercase slug
  (`^[a-z0-9][a-z0-9-]{0,63}$`) and rejects `RESERVED_SLUGS` — the Next
  app's own static routes (`shop`, `cart`, `login`, `checkout`, `account`,
  `editor`, `blog`, `events`, `api`, `_next`); a page named `shop` would be
  shadowed by `app/shop` and unreachable forever. Duplicate slug answers a
  friendly 409 from a pre-check; `unique(slug, website_id)` remains the
  guarantee under a race. New pages start as private empty drafts (public
  404 until first publish).

## Canvas editing (DraftCanvasBridge)

`components/DraftCanvasBridge.tsx` mounts ONLY on the draft branch of the
page route and activates ONLY when framed (same-origin checked on every
postMessage, both directions):

- hover outlines + click-to-select: clicking a section expands its card;
- link clicks are suppressed while framed (a CTA click means "edit");
- elements carrying `data-editable="<prop>"` (scalar string props only —
  kickers, titles, subtitles, CTA/newsletter text) become plain-text
  contentEditable; typing posts `{type:'text', id, prop, value}` and the
  composer merges it into block props — the DOM being typed in IS the
  preview, which is what makes it WYSIWYG. Enter blurs (single-line
  semantics), pastes are stripped to plain text.
- Array items (FAQ entries, plan rows) and `rich_text` stay in the side
  forms deliberately; in-place Tiptap is a later increment.

This never widens the write path: canvas text lands in editor state and is
saved through the normal draft PUT. The `data-editable` attributes are
inert metadata on public pages (superseding the earlier "public DOM
byte-identical" note — attributes only, no behavior without the bridge).

## Odoo-builder layout

With the canvas open the grid flips to page-left / one 24rem sidebar-right
holding the block cards (Edit expands the form in place, in the bar),
palette and presets — per the user's "keep the block bar at the right"
request. New blocks and presets insert AFTER the selected block (canvas
semantics) instead of always appending.

## Verification

- Odoo: 392 unit tests (6 new: list/create authz, private empty draft,
  bad + reserved slugs, duplicate 409).
- e2e: 58 green, 2 new — the full CMS loop (create page in the UI →
  insert preset → publish → public API serves it) and canvas typing
  (click hero on the page → card expands → typed marker shows in the side
  form, survives save into the draft API).

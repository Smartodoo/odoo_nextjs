# Theme tokens v2 — type scale, heading weight, section density

**Date:** 2026-08-03 · **Status:** shipped with this commit

## Goal

Extend the theme document beyond palette/fonts/buttons so a whole site's
typographic scale and vertical rhythm are one curated choice in the theme
panel — the second half of "themes better than Odoo": Odoo exposes raw SCSS
numbers; we expose three named looks that cannot be combined into something
broken.

## Schema

Two new top-level dicts, enums only (first choice = pre-v2 rendering):

```
typography: { scale: editorial | compact | display,
              heading_weight: medium | regular | semibold }
spacing:    { density: editorial | compact | airy }
```

## The load-bearing decision: OPTIONAL keys

Every stored draft, published theme and all 31 shipped presets predate
these keys. `sanitize_published` re-runs the strict validator and answers
`DEFAULT_THEME` on failure — so if the keys were REQUIRED, the first read
after deploy would silently reset every live site to the default theme.
Therefore:

- Python (`utils/theme_tokens.py`): `OPTIONAL_TOP_KEYS = {typography,
  spacing}`; absent keys pass validation and stay absent in storage.
- Zod (`lib/theme.ts`): `.nullish().transform()` injects the defaults on
  read, so consumers always see both dicts.
- A dedicated unit test asserts a v1 document without the keys validates
  (`test_a_v1_document_without_v2_keys_still_validates`) — that test IS the
  compat guarantee.

## CSS wiring

`resolveCssVariables()` maps each enum to fluid `clamp()` values:
`--section-py`, `--section-py-tight`, `--type-display`, `--type-title`,
`--theme-heading-weight`. Four utilities in `globals.css` (INSIDE
`@layer components`, per the layering rule) consume them:
`.py-section`, `.py-section-tight`, `.text-display`, `.text-title`.
All block components now use these instead of hardcoded `py-20 sm:py-28` /
`text-3xl font-medium sm:text-4xl`; the `editorial` values reproduce the
old fixed rhythm exactly. `LogoStrip` (py-12) and panel-internal paddings
stay fixed — they are component geometry, not page rhythm.

## Panel + presets

The theme panel gains a "Typography & rhythm" section (three selects).
Applying a preset now PRESERVES the current `typography`/`spacing`: presets
are palettes and predate v2; copying the parse-injected defaults would
silently reset the author's rhythm (same family of trap as the preset
fonts note in CLAUDE.md).

## Verification

- Odoo: 386 unit tests, 4 new in `TestThemeTokens` (v1-doc compat, closed
  enums, round-trip, unknown-keys-in-v2-dicts).
- e2e: `published v2 tokens reach the public page as CSS variables` —
  selects compact/display/semibold in the panel, publishes, drains the
  outbox, and asserts the variables AND the consumed padding on an
  anonymous visitor's page.

## Out of scope

Per-cc surface treatments, preset thumbnails showing scale/density, the
preview iframe.

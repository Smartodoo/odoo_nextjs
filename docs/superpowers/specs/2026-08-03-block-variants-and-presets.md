# Block layout variants + section presets

**Date:** 2026-08-03 · **Status:** shipped with this commit

## Goal

Raise the visual ceiling of the composer without widening the block set:
each of four high-impact blocks gains a `variant` enum choosing between
curated layouts, and the editor gains one-click **section presets** —
pre-filled block sequences that give an author a designed page instead of a
blank canvas. This is the "themes better than Odoo" increment: variation
comes from curated layout choices, never free-form styling.

## Design

### `variant` prop

An ordinary enum prop, validated like `align`/`side`, on exactly four types:

| block          | variants (first = default = today's rendering)  |
|----------------|--------------------------------------------------|
| `hero`         | `standard`, `split`, `minimal`                   |
| `cta`          | `panel`, `band`, `split`                         |
| `feature_grid` | `grid`, `rows`                                   |
| `testimonials` | `grid`, `spotlight`                              |

- Python `_enum` already answers the FIRST choice for an absent value, so
  every published page and the seeded homepage stay valid and render
  identically — no migration.
- Both twins change together (`utils/blocks.py` + `lib/blocks.ts`), per the
  hand-kept-twins convention. The Zod side defaults with
  `.nullish().transform()` exactly like `align`.
- Renderers keep the editorial conventions: theme `cc` variables, hairline
  borders, `py-20 sm:py-28` rhythm, serif `font-medium tracking-tight`
  headings. A variant is a LAYOUT, never a colour scheme.

### Section presets

- Presets live in the FRONTEND ONLY (`components/editor/presets.ts`): they
  are draft JSON the composer inserts; Odoo's `validate_content` remains the
  sole authority on write. No Odoo change is needed or made for presets.
- **Presets must not carry `image` props.** `_image` verifies the
  attachment exists in the media library, so any hard-coded id would 422 on
  machines that lack it. Preset heroes are text-only; authors attach media
  afterwards.
- Inserted blocks get fresh ids via `newBlockId()`; inserting the same
  preset twice can never collide.
- Three presets ship: *Product launch*, *SaaS landing*, *Story*.

## Non-vacuous verification

- Python: invalid variant is REJECTED (a test that fails if the enum is
  removed), valid variants normalize, absence defaults.
- Twin parity for presets: an e2e test inserts a preset in the real editor
  and saves — the save round-trips through Python `validate_content`, so a
  preset that drifts from the server contract fails the suite loudly.
- A variant chosen in the editor survives save + reload.

## Out of scope (later increments)

Theme tokens v2 (type scale, density), preview iframe, more variants per
block, preset thumbnails.

# Website Themes — Design

**Date:** 2026-08-01
**Status:** Approved design, not yet planned.
**Depends on:** Slices 0–5b (composer, draft/publish, outbox revalidation, editor guard).

## 1. Goal

Bring Odoo's website-builder theming to the Next.js storefront: the *same*
palettes, fonts and options Odoo 19 ships, chosen and customised from the
composer, per website, with the draft → publish rhythm editors already know.

Verified against the Odoo 19 source before designing (all paths under
`server/addons/website/`): Odoo reduces a theme to a small token set defined
in `static/src/scss/primary_variables.scss`, customised by merging a user map
over a preset (`static/src/scss/options/user_values.scss` +
`options/colors/user_color_palette.scss`, applied by
`website.assets.make_scss_customization`, `assets.py:189-315`), and applied by
recompiling SCSS. Header/footer choices are template toggles
(`theme_models.py:219-246`). We adopt the vocabulary and the merge model,
and replace only the delivery: CSS variables instead of an SCSS recompile.

## 2. The token document

One JSON document per website. Keys use Odoo's own names so an Odoo-literate
admin recognises every knob.

```json
{
  "schema_version": 1,
  "palette_name": "default-light-1",
  "colors": {
    "o-color-1": "#7ED1ED",
    "o-color-2": "#FDE5C1",
    "o-color-3": "#FFFBF6",
    "o-color-4": "#FFFFFF",
    "o-color-5": "#384347"
  },
  "combinations": {
    "cc1": {"bg": "o-color-4", "text": null, "headings": null,
             "link": null, "btn_primary": "o-color-1", "btn_secondary": "o-color-2"},
    "cc2": {"bg": "o-color-3"}, "cc3": {"bg": "o-color-2"},
    "cc4": {"bg": "o-color-1"}, "cc5": {"bg": "o-color-5"}
  },
  "fonts": {"body": "Inter", "headings": "Inter Tight"},
  "layout": {"header": "default", "footer": "descriptive",
              "menu_cc": 1, "footer_cc": 1},
  "buttons": {"primary_style": "fill", "secondary_style": "outline",
               "radius": "0.5rem"}
}
```

Rules, all enforced by the write-side validator:

- **Colours** are 7-character `#RRGGBB` hex, nothing else.
- **Combination values** are either a palette reference (`"o-color-N"`) or a
  hex literal, or `null` meaning "derive": text/headings/link derive from the
  bg's contrast (computed at render time in one shared helper, not stored).
  An **omitted** key means the same as `null` — the example's partial
  `cc2..cc5` objects are complete documents, not shorthand. This mirrors
  Odoo's cc maps, where most entries are computed.
- **Fonts** come from the closed list Odoo ships
  (`primary_variables.scss:2265-2306`): SYSTEM_FONTS, Roboto, Open Sans,
  Source Sans Pro, Raleway, Noto Serif, Arvo, Inter Tight, Inter. No custom
  font uploads.
- **`layout.header`** ∈ {default, centered, minimal};
  **`layout.footer`** ∈ {descriptive, centered, minimal}. Three each in v1,
  modelled on Odoo's most-used templates — deliberately not the full 11/12
  matrix (`theme_models.py:219-246`).
- **`menu_cc` / `footer_cc`** ∈ 1..5 — which colour combination the header
  and footer use, exactly Odoo's `'menu'`/`'footer'` palette keys.
- **`buttons.primary_style`/`secondary_style`** ∈ {fill, outline, flat};
  `radius` a CSS length from a closed set {0, 0.25rem, 0.5rem, 2rem}.
- Unknown keys are rejected on write and ignored on read.

## 3. Presets — Odoo's actual palettes, extracted

Seed data holds a subset of Odoo's 46 palettes: every palette whose five
colours are **explicit hex values** in `primary_variables.scss` (the
`default-light-*` family and the explicit `generic-*` entries). Palettes
defined through `o-make-palette()` colour math are excluded from v1 rather
than approximated — a preset named like Odoo's but coloured differently
would be worse than its absence.

Extraction happens ONCE, at implementation time, by a small script that
parses the SCSS maps and emits `data/theme_presets.xml` seed records
(`website_api.theme_preset`: name, tokens JSON, noupdate=0 so upstream
refreshes reach existing databases on `-u`). The script is committed with
the plan so the extraction is reproducible when Odoo updates.

Picking a preset in the editor **copies** its tokens into the draft
(configurator semantics). Customising then edits the copy — the merge model
Odoo implements as user_values-over-palette, flattened at pick time instead
of render time. `palette_name` records provenance only; changing a preset
later never mutates a site that picked it.

## 4. Storage and API

**Model `website_api.theme`** — one record per website
(`website_id` unique), same split as `block_page`:

- `draft_json`, `published_json`, `published_version` (cache key, not
  history), `write_uid`/`write_date` for the editor UI.
- `action_publish()` copies draft → published, bumps the version, and
  enqueues `theme:<website_id>` **plus** the site-wide page tags through the
  revalidation outbox — a theme change restyles every page, so purging wide
  is correct, and the outbox already coalesces.
- Validation on write via `utils/theme_tokens.py` (strict); reads sanitise
  leniently. Missing record ⇒ the built-in default theme (Odoo's
  `default-light-1` + Inter/Inter Tight + default layout), so a fresh
  database renders correctly with zero setup.

**Endpoints** (all existing patterns — envelope, guard, website binding):

| Route | Auth | Purpose |
|---|---|---|
| `GET /api/v1/theme` | public | Published tokens for the request's website. ISR-cacheable, tagged `theme:<website_id>`. |
| `GET /api/v1/composer/theme` | editor | Draft + published + preset list, no-store. |
| `PUT /api/v1/composer/theme` | editor | Validate + save draft. No revalidation (drafts are private). |
| `POST /api/v1/composer/theme/publish` | editor | `action_publish()`. |

ACL: system full; editor read/write on the record; no public rows needed —
the public GET serialises through the controller, and the record itself
stays inaccessible, like `block_page` drafts.

## 5. Rendering

Where Odoo recompiles SCSS, Next emits CSS variables:

- **`lib/theme.ts`** — the Zod twin of `theme_tokens.py`. Fail-closed: any
  invalid document renders the built-in default theme, never a broken page
  (the same posture as `lib/blocks.ts`).
- **`app/layout.tsx`** fetches `GET /api/v1/theme` with
  `{tags: ['theme:<id>'], revalidate: 3600}` and emits the computed variable
  set on `<html style="...">`: the five palette colours, the five resolved
  combinations (`--o-cc1-bg`, `--o-cc1-text`, …), font families, button
  tokens. Contrast derivation for `null` combination values lives in ONE
  shared helper used by both the layout and the editor preview.
- **Fonts** load through `next/font/google` — but `next/font` requires
  literal font names at build time, so the closed font list maps to a
  build-time registry: all nine fonts declared once with
  `display: 'swap'` and only the chosen pair's class applied. Nine
  declarations is the price of a closed list; it also means no layout shift
  and no runtime Google request.
- **Components** stop hardcoding `neutral-*` colour classes and read the
  semantic variables. This is the one-time sweep: every block component,
  the chrome (header/footer), and the checkout/portal surfaces. Structural
  classes (spacing, grid) stay Tailwind; only colour, font-family and radius
  move to variables.
- **Header/footer variants** are components selected by `layout.header` /
  `layout.footer` in `layout.tsx`. The header keeps `prefetch={false}` links
  (the networkidle gotcha) in every variant.

Caching: the layout's theme fetch is tagged, so a publish purges every page
through the existing `revalidateTag` receiver — no new cache machinery.

## 6. Editor — the Theme tab

A second tab in `/editor` beside the page picker:

- **Preset gallery**: swatch cards (the five colours + font names) for each
  seeded preset; clicking copies tokens into the draft. Visually modelled on
  Odoo's configurator palette screen.
- **Customise panel**: colour inputs for o-color-1..5, cc assignment for
  menu/footer, font pair selects, header/footer variant pickers (thumbnail
  radio), button style/radius controls. All writes go through
  `PUT /composer/theme` on blur/change with the debounce pattern the page
  editor already uses.
- **Preview**: the editor iframe renders the site with the DRAFT tokens via
  the existing Draft Mode cookie — the draft variable set replaces the
  published one for that session only.
- **Publish** button with the same confirm + version display as pages.

## 7. Testing

- **Unit (Odoo)**: validator accept/reject per rule above; publish bumps
  version + enqueues the tags (outbox assertions, not postcommit);
  draft writes enqueue nothing; the public GET returns the default document
  when no record exists; editor-only routes 401/403 for anonymous and
  non-editor (denial tests with the composer's non-vacuity standard —
  assert the specific error code).
- **Unit (TS)**: `lib/theme.ts` twin — valid documents pass, each invalid
  mutation fails closed to the default; the contrast helper's derivations.
- **e2e**: editor picks a preset → publish → the public page's computed
  `background-color`/`font-family` changes (assert via
  `getComputedStyle`, not class names); a draft change does NOT restyle the
  public page until publish; anonymous cannot reach the theme endpoints.
- **Exit gate**: full unit + e2e suites green, per the standing per-slice
  rule.

## 8. Out of scope (deliberate)

Per-block style variants; custom font uploads; Google-font localisation
(Odoo downloads WOFF2 into attachments — `next/font` already self-hosts);
button ripple; the full header/footer template matrix; per-page theme
overrides; theme history/rollback (`published_version` is a cache key, the
same decision as pages).

## Reconciliation resolutions

Authoritative over the body, per project convention. The plan
([2026-08-01-website-themes.md](../plans/2026-08-01-website-themes.md))
applied three corrections, confirmed in implementation:

1. **The cache tag is the constant `theme`, not `theme:<website_id>`.** A
   Next fetch's tags are set *before* the response arrives, so the layout
   cannot tag by a website id it does not yet know. One deployment serves
   one website (`utils/context.py` binds by host), so the coarse tag purges
   exactly the right site; the record stays per-website regardless. Same
   trade the `sitemap` tag already makes.
2. **Publish enqueues ONLY `theme`** — not "plus the site-wide page tags"
   as the body says. The layout's theme fetch is part of every page's data,
   so every page purges on the `theme` tag automatically; enqueuing page
   tags too would double-purge.
3. **All nine fonts are declared with `preload: false`.** `next/font`
   requires literal calls per family at build time; nine *preloaded* fonts
   would add nine `<link rel=preload>` to every page. With `preload: false`
   only the `@font-face` rules are injected and the browser fetches the two
   families the CSS actually uses.

Execution findings (also authoritative):

- **The preset extractor emits a dict-literal, not JSON.** XML attribute
  `escape()` leaves double quotes intact (so a JSON string terminates the
  attribute) and the `fields.Json` column needs a real dict, so
  `tools/extract_theme_presets.py` writes each preset into
  `data/theme_presets.xml` as a Python dict literal in a plain
  `<record><field eval="...">`, evaluated by the XML loader's safe_eval —
  not JSON strings, and not a `<function>` element.
- **Core literal palettes may carry options after `o-color-5`.** The
  extractor accepts those trailing fields so all 17 explicit `generic-*`
  palettes ship alongside the 14 `default-light-*` palettes; it still
  excludes computed `o-make-palette()` entries rather than approximating.
- **Twin parity requires `fullmatch` and code-point counting.** Python's
  `$` matches before a trailing newline, so hex colours are checked with
  `re.fullmatch`; and Python `len()` counts code points where JS `.length`
  counts UTF-16 units, so `lib/theme.ts` measures `palette_name` with
  `[...value].length` — otherwise the twins disagree on the same input.
- **The cc-pairing rule: a `ccN` background must pair with `ccN`'s own
  text colour.** A surface that takes `--o-cc1-bg` but keeps a hardcoded
  (or another cc's) text colour goes illegible the moment an editor picks
  a dark palette. Themed surfaces read `--o-ccN-bg` and `--o-ccN-text`
  from the same N, and no hardcoded `neutral-*`/`dark:` colour classes
  remain on them.
- **Contrast-derived text chooses the higher WCAG contrast ratio.** A fixed
  luminance threshold made several shipped medium-tone palettes choose white
  text below 4.5:1 even when dark text was substantially clearer.
- **`buttons.secondary_style` is rendered independently from the primary
  style and is editable in the composer.** The `--o-ccN-link` variables remain
  the sole stored-and-validated token slot no component consumes yet.
  `menu_cc`/`footer_cc` ARE rendered (chrome) but have no editor control yet —
  presets carry them.

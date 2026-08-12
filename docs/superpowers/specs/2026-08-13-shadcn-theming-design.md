# Slice 6 — shadcn/tweakcn theming

**Status:** approved 2026-08-13. Replaces the Odoo `o-color/cc` theme model with the
shadcn token model, sourced from [tweakcn](https://github.com/jnsahaj/tweakcn)'s 36
built-in presets. Full replace, oklch, light+dark with a user toggle, full token set.

## Decisions (from brainstorming)

- **Full replace.** `o-color-1..5` / `cc1..cc5` are removed. Blocks consume shadcn
  semantic tokens via Tailwind utilities and a small set of `.surface-*` classes.
- **oklch** color values, stored verbatim from tweakcn (importer normalizes any
  non-oklch preset value to oklch).
- **Light + dark** palettes per theme; **user toggle** (light/dark/system) in site
  chrome, class-based (`html.dark`), no-flash inline script, cookie for SSR.
- **All 36 tweakcn presets** imported. Full shadcn token surface (32 colors, radius,
  3 fonts, parametric shadows, letter-spacing, spacing).
- Approach **A (semantic surfaces)**, hand-rolled dark toggle (no `next-themes`).

## Token document v2 (twins: `theme_tokens.py` strict ↔ `lib/theme.ts` fail-closed)

```
schema_version: 2
preset_name:    str (≤64)
radius:         str  (rem/px, regex-validated)
fonts:          { sans, serif, mono }   # each a family name from the FONTS allowlist
letter_spacing: str
spacing:        str
shadow:         { color, opacity, blur, spread, offset_x, offset_y }
light:          { <32 color keys> }      # oklch strings
dark:           { <32 color keys> }      # same keys, dark values
```

**32 color keys** (hyphenated, mirroring tweakcn 1:1 so emission is `--${key}`):
`background, foreground, card, card-foreground, popover, popover-foreground,
primary, primary-foreground, secondary, secondary-foreground, muted,
muted-foreground, accent, accent-foreground, destructive, destructive-foreground,
border, input, ring, chart-1..5, sidebar, sidebar-foreground, sidebar-primary,
sidebar-primary-foreground, sidebar-accent, sidebar-accent-foreground,
sidebar-border, sidebar-ring`.

Validation: colors match an `oklch(...)` regex; fonts ∈ allowlist; shadow fields
typed (opacity 0–1, px numbers). Strict unknown-key rejection preserved. Read side
fails closed to `DEFAULT_THEME` (v2, derived from `modern-minimal`).

## CSS emission & surfaces

- `ThemeStyle.tsx` → **server component emitting a `<style>`**: `:root{ …light… }`
  and `.dark{ …dark… }`, plus `--radius`, `--font-*` (mapped to next/font vars),
  `--letter-spacing`, `--spacing`, derived `--shadow-2xs..2xl` (tweakcn formula) and
  `--tracking-*`. Values are oklch/enum — escaped, no XSS surface.
- `globals.css` `@theme inline` maps shadcn vars → Tailwind utilities
  (`bg-background`, `bg-card`, `bg-primary text-primary-foreground`, `bg-muted`,
  `text-muted-foreground`, `bg-accent`, `border-border`, `ring-ring`,
  `rounded-[var(--radius)]`, `shadow-[var(--shadow-md)]`).
- New `@layer components` **surface classes** — `.surface-base/-muted/-card/-primary/
  -accent` — each sets bg **and** paired fg, replacing the `cc` ergonomic so blocks
  never hand-pair (keeps dark bands legible). `--o-*`, old `cc` bridges removed;
  `.btn-theme-primary/secondary` re-pointed to `--primary`/`--secondary`. Editorial
  primitives (`.kicker`, `.link-editorial`, `.py-section`, `.text-display`, inputs)
  kept, re-read new vars.

## Dark mode

`html.dark` class. No-flash inline `<head>` script: cookie `theme` → else
`prefers-color-scheme` → sets/removes `.dark` before paint. ISR-safe: both palettes
ship in the CSS; only the class differs per user. Toggle (light/dark/system) in
`SiteHeader` writes cookie + localStorage + toggles the class; SSR reads the cookie.

## Presets & fonts

- `tools/import_tweakcn_presets.py` reads the vendored `registry.json`, normalizes to
  the v2 doc, and **generates** `data/theme_presets.xml` (all 36, replacing the 31
  Odoo palettes) + prints the font union. `website_api.theme_preset.tokens_json`
  holds v2 docs.
- `lib/fonts.ts` registers every referenced Google family (~24) as literal next/font
  calls (`preload: false`). `FONTS`/`FONT_VAR` in both twins expand to that union;
  system stacks (Georgia, Menlo, ui-*) load nothing.

## Migration

`migrations/19.0.<next>/post-migrate.py`: stored v1 `website_api.theme` docs are
unparseable by v2 → reset draft/published to v2 `DEFAULT_THEME`, bump
`published_version`, enqueue a `theme` revalidation. Dev DB → reset (not convert).

## Composer Theme panel (proportionate)

Rebuild `ThemePanel.tsx`: preset gallery (each swatch shows light+dark primary/bg),
controls for primary/accent color, radius, the three fonts, and a light↔dark preview
switch driving the same `resolveCssVariables()` derivation. Save/publish unchanged.

## Testing (exit gate)

Rewrite `tests/test_theme.py` (v2 strict/oklch, migration reset, preset integrity),
`lib/theme.test.ts` (fail-closed to v2 default, oklch parse, light+dark emission),
`e2e/theme.spec.ts` (apply preset → publish → drain outbox → assert vars; dark toggle
flips `.dark` and swaps rendered colors). End with the full Playwright e2e + Odoo unit
suite; fix red before done.

## Build order

0. Branch + spec + vendor registry.json.  ✅
1. Token twins (`theme_tokens.py`, `lib/theme.ts`) + v2 DEFAULT.
2. Importer tool → `theme_presets.xml` + `lib/fonts.ts` union.
3. `globals.css` (@theme inline, surfaces, btn re-point) + `ThemeStyle.tsx` (`<style>`)
   + `layout.tsx` (no-flash script) + dark toggle in `SiteHeader`.
4. Rewrite 13 blocks + header/footer/pages to shadcn utilities/surfaces.
5. Composer `ThemePanel` rebuild; `website_theme` DEFAULT ref.
6. Migration reset; tests; run suites; green.
```

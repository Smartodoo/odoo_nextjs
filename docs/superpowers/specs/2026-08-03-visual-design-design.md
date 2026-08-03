# Visual design — Editorial & Premium (whole public site)

**Date:** 2026-08-03
**Status:** approved design, pre-implementation
**Decided with the user via visual companion:** direction **C — Editorial & Premium**, **light-dominant** (light pages, dark accent bands), typography **C — serif headlines + uppercase sans kickers**, scope **the whole public site** (blocks, chrome, blog, events, shop, PDP, cart, checkout, login, portal). The editor UI (`/editor`) is explicitly out of scope.

## Context

The public site is functionally complete (slices 0–5b) but visually bare and inconsistent: `border-black/10` is hardcoded 40+ times (invisible on dark palettes — a standing violation of the theming rule), section padding varies ad hoc (`py-12`/`py-16`/`py-24`), checkout and login use unstyled native inputs, prose text is hardcoded `text-neutral-700`, and links only change opacity on hover. The user decided (see memory `project-cms-strategy`) to design in-house with plain Tailwind v4 — no Tailwind Plus purchase, no external CMS — themed through the existing CSS-variable system so palette/fonts/radius stay editor-controlled.

Strategy: **foundations-first.** Build shared primitives once, then restyle every surface on top of them. A page-by-page restyle without the shared layer would recreate today's inconsistency.

## Design language

Editorial & premium, light-dominant:

- **Serif display headlines** (via `--theme-font-headings`), sans body. Default pairing changes to headings **Noto Serif** / body **Inter** — in BOTH twins (`lib/theme.ts` DEFAULT and `utils/theme_tokens.py`). Fonts remain fully switchable in the theme panel.
- **Uppercase sans kickers** — small tracked labels opening each section (`ACCOUNTING, RECONSIDERED`). The editorial signature.
- **Hairline rules instead of boxed cards** where possible (columns, feature lists, tables); dark cc5 bands (Stats, CTA) provide the drama on otherwise light pages.
- **Underlined editorial links** (`underline-offset`, hairline) instead of opacity-only hovers.
- One consistent **section rhythm** and a documented type scale.

## 1. Foundations (`nextjs-app/app/globals.css` + theme twins)

- `--theme-border`: themed hairline, `color-mix(in srgb, var(--o-ccN-text) 14%, transparent)` per color combination. Replaces every `border-black/10` / `border-neutral-200`. Fixes borders on dark palettes.
- `.kicker`: uppercase, `text-xs`, wide tracking, sans (`--theme-font-body`), palette-colored.
- Section rhythm: standard block padding `py-20 sm:py-28`; utility/commerce pages tighter. One scale, documented in globals.css.
- Type scale: serif display sizes for h1/h2; `.prose-basic` re-themed to `currentColor`/cc variables (no `text-neutral-700`), link styling to match the editorial underline.
- Form primitives: `.input-theme`, `.select-theme` — themed border, brand-colored focus ring, theme radius.
- `.btn-theme-primary` / `.btn-theme-secondary` and the `data-btn-primary-style`/`data-btn-secondary-style` contract are **unchanged** — `e2e/theme.spec.ts` asserts computed values on them.

## 2. Backend addition: optional `kicker` prop

Optional string (max 80 code points) on section-level blocks: hero, feature_grid, stats, testimonials, pricing_table, faq, cta, image_text, columns, product_grid, newsletter. NOT on rich_text or logo_strip.

- Both validator twins: `odoo-addon/website_api/utils/blocks.py` (strict on write) and `nextjs-app/lib/blocks.ts` (Zod, fail-closed on read; count with `[...value].length`).
- Editor: one optional TextField in `components/editor/BlockPropsForm.tsx` per affected block type.
- No migration: absent prop renders nothing; existing pages stay valid.
- Unit tests on the Python validator (accept, cap, reject non-string); the serializer shape changes, so `rm -rf .next/cache` before rebuild when verifying.

## 3. Chrome

- `components/chrome/SiteHeader.tsx`: nav as uppercase micro-labels with tracking; hairline bottom border via `--theme-border`; keep the 3 layout variants, the cc background/text wiring, `prefetch={false}`, MiniCart/AccountLink logic untouched.
- `components/SiteFooter.tsx`: hairline top rule, uppercase column headings, editorial link treatment; 3 variants keep their structure.

## 4. The 13 blocks (`components/blocks/*`)

All: serif title, optional kicker, standard section rhythm, themed borders. Per block:

- **Hero** — kicker over serif display headline, editorial CTA pair (primary button + underlined text link); image treatment stays.
- **RichText** — re-themed prose only.
- **Columns / FeatureGrid** — hairline top-rules per item instead of boxed cards; FeatureGrid keeps optional emoji icon, smaller.
- **ImageText** — serif h2 + kicker; themed border on decor panel.
- **LogoStrip** — stays cc2 band; small-caps label styled as kicker.
- **Stats** — keeps dark cc5 band; values in serif display, labels as micro-kickers; hairline vertical dividers.
- **Testimonials** — quote-forward figures: large serif quote, hairline rule, small author line (no boxed cards).
- **PricingTable** — hairline-separated columns; highlighted plan keeps `ring-brand`/`bg-surface`; price in serif display.
- **Faq** — keeps native `<details>`; hairline dividers, serif questions, visible focus state.
- **Cta** — keeps dark cc5 panel; serif headline + kicker.
- **ProductGrid** — editorial product cards: image, serif name, price as micro-label; underline on hover instead of scale-only.
- **Newsletter** — themed border, serif title, `.input-theme` on the island's input.

## 5. Content pages

- **Blog** (`app/blog/page.tsx`, `app/blog/[slug]/`): editorial index — serif titles, date/blog-name as uppercase micro-labels, hairline dividers; detail page: measure-constrained prose, cover treatment unchanged (module-asset URLs — see CLAUDE.md).
- **Events** (`app/events/page.tsx`, `app/events/[slug]/`): index rows with date as a prominent micro-label block, serif event names, hairline rules; detail follows blog detail.

## 6. Commerce + portal (restyle only — zero flow/island logic changes)

- **Shop** (`app/shop/page.tsx`): ProductGrid card language; item count as kicker.
- **PDP** (`app/shop/[slug]/page.tsx`): serif product title, price emphasis, `.btn-theme-primary` add-to-cart (islands untouched).
- **Cart** (`app/cart/page.tsx`, `components/CartContents.tsx`): proper line-item rows with hairline rules, themed quantity input.
- **Checkout** (`app/checkout/`, `components/checkout/*`): `.input-theme`/`.select-theme` on all fields, step sections with hairline rules + kicker step labels.
- **Login** (`app/login/page.tsx`): centered editorial card, themed inputs.
- **Portal** (`app/account/*`, `components/portal/DocumentTable.tsx`): tables with uppercase micro-label headers, hairline row rules, hover state, themed status badges.

## 7. Constraints (project rules honored)

- Every color from theme CSS variables; **no `neutral-*`, no `dark:`** on themed surfaces; a ccN background always pairs with the same N's text color.
- `.btn-theme-*` computed values and `data-btn-*-style` attributes unchanged (theme e2e contract).
- Twin parity: any `blocks.py` change mirrored in `blocks.ts` (code-point counting on the JS side).
- No new dependencies; plain Tailwind v4 utilities + CSS variables. Plain `<img>` stays (Odoo-served images).
- No prefetching `<Link>` added to global chrome.

## 8. Delivery phases — each ends green (project exit gate)

1. **Phase A:** foundations + kicker prop (both twins + tests) + chrome + all 13 blocks.
2. **Phase B:** blog + events pages.
3. **Phase C:** shop, PDP, cart, checkout, login, portal.

Per phase: Odoo unit suite (`--test-tags /website_api`, server stopped) + full Playwright e2e; visual pass over each restyled surface in the dev server on at least two palettes (a light and a dark one, e.g. a `generic-*` and a `default-light-*` preset) to prove the themed borders/contrast rules hold. After Phase A, `rm -rf .next/cache` before rebuild (block serializer shape changed).

## Resolutions

- Kickers are **optional props**, not derived text — blocks without one render no kicker; no content migration.
- Stats/CTA remain the only default-dark bands (light-dominant decision); the editor can still assign any cc to any surface the theme system already controls.
- Editor UI restyling is out of scope; `BlockPropsForm` only gains the kicker field.
- Implementation note: `--theme-border` is ONE global `color-mix(in srgb, currentColor 15%, transparent)` rather than the per-cc `--o-ccN-text 14%` variants the body text sketched — currentColor self-adapts per surface, which supersedes the per-cc enumeration. Do not "fix" it back.

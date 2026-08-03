# Editorial Visual Design Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the whole public site to the approved Editorial & Premium design (spec: `docs/superpowers/specs/2026-08-03-visual-design-design.md`) — light-dominant, serif headlines, uppercase kickers, hairline rules — with one optional `kicker` prop added to 11 block types.

**Architecture:** Foundations-first. Task 1–2 add shared CSS primitives (`--theme-border`/`border-hairline`, `.kicker`, `.input-theme`, editorial links) and switch the default font pairing in BOTH theme twins. Tasks 3–4 add the `kicker` prop to BOTH validator twins + the editor form. Everything after is restyling on top of those primitives — no logic changes anywhere.

**Tech Stack:** Tailwind CSS v4 (CSS-first, no config file), existing theme CSS variables (`--o-*`), Zod, Odoo 19 validators. No new dependencies.

**Working directory:** repo root `/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs` unless a step says otherwise. Odoo commands run from `/Users/hacenemeziani/Documents/github/odoo19` with config **`odoo-ce.conf`**. The Odoo unit suite needs the dev server STOPPED (`lsof -ti :8069 | xargs kill`); the e2e suite needs it RUNNING (`python3 server/odoo-bin -c odoo-ce.conf`).

**Shared conventions (referenced by every styling task):**
- Section rhythm: content blocks use `py-20 sm:py-28`; utility pages (shop/cart/portal) keep tighter `py-10`.
- Hairline borders: class `border-hairline` (defined Task 1) replaces every `border-black/10`, `border-black/5`, `border-neutral-200`, `divide-black/10`. It derives from `currentColor`, so it works on every cc surface including dark ones.
- Kicker: `<p className="kicker">…</p>` — small uppercase tracked label, muted via currentColor.
- Serif headings: heading font already flows from `--theme-font-headings`; editorial headings switch `font-semibold`→`font-medium` and stay `tracking-tight`.
- Editorial links: class `link-editorial` (underline, offset 4, muted decoration that darkens on hover) replaces opacity-only hover links in body content; chrome nav uses uppercase micro-labels instead.
- DO NOT touch: `.btn-theme-primary` / `.btn-theme-secondary` rules, `data-btn-*-style` handling, any `data-testid`, any `prefetch={false}`, any island logic. `e2e/theme.spec.ts` asserts computed values on the button classes.

---

## Phase A — foundations, kicker prop, chrome, 13 blocks

### Task 1: CSS foundations in globals.css

**Files:**
- Modify: `nextjs-app/app/globals.css`

- [ ] **Step 1: Add the hairline bridge to the `@theme inline` block**

In `nextjs-app/app/globals.css`, the block at lines 3–12 becomes:

```css
@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-brand: var(--o-color-1);
  --color-surface: var(--o-cc2-bg);
  --color-oncc1: var(--o-cc1-text);
  --color-hairline: var(--theme-border);
  --font-sans: var(--theme-font-body);
  --font-heading: var(--theme-font-headings);
  --radius-theme: var(--theme-radius);
}
```

- [ ] **Step 2: Define `--theme-border` in `:root`**

Inside the existing `:root` block (after the `--brand` line), add:

```css
  /* Hairline rule color, resolved against the TEXT color of whatever surface
     uses it — so a dark cc5 band gets a light hairline for free. currentColor
     inside color-mix resolves at the element that uses the variable. */
  --theme-border: color-mix(in srgb, currentColor 15%, transparent);
```

- [ ] **Step 3: Append the editorial primitives at the end of globals.css**

```css
/* --------------------------------------------------------------------------
   Editorial primitives (2026-08-03 visual design).
   Section rhythm convention: content blocks py-20 sm:py-28; utility pages
   keep py-10. Headings are serif via --theme-font-headings; the kicker is
   the sans counterpoint above them.
   -------------------------------------------------------------------------- */
.kicker {
  font-family: var(--theme-font-body, system-ui, sans-serif);
  font-size: 0.75rem;
  font-weight: 600;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: color-mix(in srgb, currentColor 55%, transparent);
}

.link-editorial {
  text-decoration: underline;
  text-underline-offset: 4px;
  text-decoration-thickness: 1px;
  text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
  transition: text-decoration-color 0.15s;
}
.link-editorial:hover { text-decoration-color: currentColor; }

.input-theme,
.select-theme {
  width: 100%;
  border-radius: var(--theme-radius, 0.5rem);
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  background: transparent;
  padding: 0.5rem 0.75rem;
  font-size: 0.875rem;
  color: inherit;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.input-theme:focus,
.select-theme:focus {
  border-color: var(--brand);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 25%, transparent);
}
```

- [ ] **Step 4: Verify the build compiles**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx next build 2>&1 | tail -5
```
Expected: build completes (warnings fine, no CSS errors).

- [ ] **Step 5: Commit**

```bash
git add nextjs-app/app/globals.css
git commit -m "feat: editorial CSS foundations - hairline, kicker, themed inputs"
```

### Task 2: Default serif font pairing in both theme twins

**Files:**
- Modify: `nextjs-app/lib/theme.ts:71`
- Modify: `nextjs-app/lib/theme.test.ts:99`
- Modify: `odoo-addon/website_api/utils/theme_tokens.py:43`

- [ ] **Step 1: Update the TS twin's expected default (test first)**

In `nextjs-app/lib/theme.test.ts` line 99, change:

```ts
  assert.ok(vars['--theme-font-headings'].includes('--font-inter-tight'));
```
to:
```ts
  assert.ok(vars['--theme-font-headings'].includes('--font-noto-serif'));
```

- [ ] **Step 2: Run the TS tests to verify the expected failure**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsx --test lib/theme.test.ts
```
Expected: FAIL on 'font and button tokens are emitted' (still inter-tight).

- [ ] **Step 3: Change both DEFAULTs**

`nextjs-app/lib/theme.ts` line 71:
```ts
  fonts: { body: 'Inter', headings: 'Noto Serif' },
```

`odoo-addon/website_api/utils/theme_tokens.py` line 43:
```python
    'fonts': {'body': 'Inter', 'headings': 'Noto Serif'},
```

- [ ] **Step 4: Run both unit suites**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsx --test lib/theme.test.ts
```
Expected: PASS (all tests).

```bash
lsof -ti :8069 | xargs kill; cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestThemeTokens --stop-after-init 2>&1 | grep -E "failed|error" | tail -3
```
Expected: `0 failed, 0 error` (test_theme.py builds its own docs with explicit fonts; only the DEFAULT changed).

- [ ] **Step 5: Commit**

```bash
git add nextjs-app/lib/theme.ts nextjs-app/lib/theme.test.ts odoo-addon/website_api/utils/theme_tokens.py
git commit -m "feat: default theme pairs Noto Serif headings with Inter body"
```

### Task 3: `kicker` prop — Python validator (write authority)

The 11 kicker-bearing types: `hero, columns, image_text, feature_grid, stats, testimonials, pricing_table, faq, cta, product_grid, newsletter` (NOT `rich_text`, NOT `logo_strip`).

**Files:**
- Modify: `odoo-addon/website_api/utils/blocks.py` (REGISTRY, lines 177–261)
- Test: `odoo-addon/website_api/tests/test_blocks.py`

- [ ] **Step 1: Write the failing tests**

Append to `TestBlockValidation` in `odoo-addon/website_api/tests/test_blocks.py` (matching its `self._content(...)` helper style):

```python
    def test_kicker_is_optional_and_kept(self):
        cleaned = validate_content(self.env, self._content({
            'id': 'k1', 'type': 'cta',
            'props': {'title': 'T', 'kicker': 'SINCE 2014',
                      'button': {'label': 'Go', 'href': '/shop'}},
        }))
        self.assertEqual(cleaned['blocks'][0]['props']['kicker'], 'SINCE 2014')

    def test_kicker_absent_reads_as_empty(self):
        cleaned = validate_content(self.env, self._content({
            'id': 'k2', 'type': 'cta',
            'props': {'title': 'T',
                      'button': {'label': 'Go', 'href': '/shop'}},
        }))
        self.assertEqual(cleaned['blocks'][0]['props']['kicker'], '')

    def test_kicker_over_cap_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content({
                'id': 'k3', 'type': 'cta',
                'props': {'title': 'T', 'kicker': 'x' * 81,
                          'button': {'label': 'Go', 'href': '/shop'}},
            }))

    def test_kicker_is_not_accepted_on_rich_text(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content({
                'id': 'k4', 'type': 'rich_text',
                'props': {'html': '<p>x</p>', 'kicker': 'NOPE'},
            }))
```

- [ ] **Step 2: Run them to verify they fail**

```bash
lsof -ti :8069 | xargs kill; cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestBlockValidation --stop-after-init 2>&1 | grep -E "FAIL|failed" | tail -5
```
Expected: `test_kicker_is_optional_and_kept` and `test_kicker_absent_reads_as_empty` FAIL ("Unknown keys: ['kicker']"); `test_kicker_over_cap_is_rejected` and `test_kicker_is_not_accepted_on_rich_text` already pass (unknown key rejection) — that is fine, they pin the behavior.

- [ ] **Step 3: Add the prop to the 11 REGISTRY entries**

In `odoo-addon/website_api/utils/blocks.py`, add this line as the FIRST entry inside the `_object({...})` shape of each of: `hero`, `columns`, `image_text`, `feature_grid`, `stats`, `testimonials`, `pricing_table`, `faq`, `cta`, `product_grid`, `newsletter`:

```python
        'kicker': _string(80, required=False),
```

Example — `stats` becomes:

```python
    'stats': _object({
        'kicker': _string(80, required=False),
        'items': _array(_object({
            'value': _string(40),
            'label': _string(120),
        }), 1, 8),
    }),
```

Do NOT touch `rich_text` or `logo_strip`.

- [ ] **Step 4: Run the block + composer tests**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestBlockValidation,/website_api:TestComposer --stop-after-init 2>&1 | grep -E "failed|error" | tail -3
```
Expected: `0 failed, 0 error`.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/blocks.py odoo-addon/website_api/tests/test_blocks.py
git commit -m "feat: optional kicker prop on 11 section blocks (write validator)"
```

### Task 4: `kicker` prop — Zod twin + editor form

**Files:**
- Modify: `nextjs-app/lib/blocks.ts` (BLOCK_SCHEMAS, lines 167–258)
- Modify: `nextjs-app/components/editor/BlockPropsForm.tsx`

- [ ] **Step 1: Mirror the prop in the Zod twin**

In `nextjs-app/lib/blocks.ts`, add this line as the FIRST field of the same 11 schemas (`hero`, `columns`, `image_text`, `feature_grid`, `stats`, `testimonials`, `pricing_table`, `faq`, `cta`, `product_grid`, `newsletter`):

```ts
    kicker: optionalText(80),
```

Example — `stats` becomes:

```ts
  stats: z.object({
    kicker: optionalText(80),
    items: z.array(z.object({ value: text(40), label: text(120) })).min(1).max(8),
  }),
```

Do NOT touch `rich_text` or `logo_strip`. (`optionalText` already counts code points — twin-parity is preserved.)

- [ ] **Step 2: Add the editor field**

In `nextjs-app/components/editor/BlockPropsForm.tsx`, add this element (identical in all 11 cases):

```tsx
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
```

Placement per case:
- `hero`, `image_text`, `feature_grid`, `pricing_table`, `faq`, `cta`, `product_grid`, `newsletter`: first child of the existing `<div className="space-y-4">`.
- `columns`, `stats`, `testimonials`: these cases currently return a bare `<ListField …/>`. Wrap each in a `<div className="space-y-4">` whose first child is the kicker `TextField` and second child is the existing `ListField` unchanged. Example for `stats`:

```tsx
    case 'stats':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <ListField<Props>
            label="Stats"
            name="items"
            items={rows(props, 'items')}
            max={8}
            create={() => ({ value: '0', label: 'New stat' })}
            onChange={(next) => setRows('items', next)}
            render={(item, update) => (
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField
                  label="Value"
                  name="stat-value"
                  value={str(item, 'value')}
                  maxLength={40}
                  onChange={(value) => update({ ...item, value })}
                />
                <TextField
                  label="Label"
                  name="stat-label"
                  value={str(item, 'label')}
                  maxLength={120}
                  onChange={(value) => update({ ...item, label: value })}
                />
              </div>
            )}
          />
        </div>
      );
```

- [ ] **Step 3: Typecheck + build**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit && npx tsx --test lib/theme.test.ts
```
Expected: no type errors, tests pass.

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/lib/blocks.ts nextjs-app/components/editor/BlockPropsForm.tsx
git commit -m "feat: kicker prop in Zod twin and composer form"
```

### Task 5: Chrome — SiteHeader + SiteFooter

**Files:**
- Modify: `nextjs-app/components/chrome/SiteHeader.tsx`
- Modify: `nextjs-app/components/SiteFooter.tsx`

- [ ] **Step 1: Restyle SiteHeader**

Replace the styling classes only (structure, props, testids, prefetch untouched):

- `NavLinks` default className (line 25): `'opacity-80 transition hover:opacity-100'` → `'text-xs font-semibold uppercase tracking-[0.14em] opacity-70 transition hover:opacity-100'`
- All three variants: `border-b border-black/10` → `border-b border-hairline`.
- Brand link (`Shop`): `text-lg font-semibold tracking-tight` → `font-heading text-lg font-medium tracking-tight` in `centered`/`default`; in `minimal` change `font-semibold` → `font-heading font-medium`.
- `default` variant nav (line 74): `gap-4 text-sm sm:gap-6` → `gap-5 sm:gap-7` (the size now lives on NavLinks); `centered` nav (line 47): `gap-6 text-sm` → `gap-6`; `minimal` nav keeps `gap-4`, drop the surrounding `text-sm` on line 59 → keep (MiniCart/AccountLink still want it) — leave line 59 unchanged.

Note: `MiniCart` and `AccountLink` render their own text; do not modify them.

- [ ] **Step 2: Restyle SiteFooter**

- All three variants: `border-t border-black/10` → `border-t border-hairline` (including the inner copyright divider at line 98).
- Column headings (line 81): `text-sm font-semibold` → `kicker` (the class from Task 1): `<p className="kicker">{column.heading}</p>`.
- Brand line (lines 38, 73): `text-lg font-semibold tracking-tight` → `font-heading text-lg font-medium tracking-tight`.
- Every footer `<Link>` className: `text-sm opacity-80 transition hover:opacity-100` → `link-editorial text-sm opacity-80 hover:opacity-100` (and the `text-xs` ones in `minimal` likewise keep `text-xs`).
- Descriptive variant: `py-14` → `py-16`, and the columns list spacing `mt-3 space-y-2` → `mt-4 space-y-2.5`.

- [ ] **Step 3: Visual check**

With Odoo running (`cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf` in another shell):

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run dev
```
Open http://localhost:3100/ — header nav shows uppercase tracked labels, serif brand, hairline borders; footer headings are kickers. Stop the dev server.

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/components/chrome/SiteHeader.tsx nextjs-app/components/SiteFooter.tsx
git commit -m "feat: editorial chrome - uppercase nav, serif brand, hairline rules"
```

### Task 6: Blocks — Hero, Cta, Stats (the dramatic three)

**Files:**
- Modify: `nextjs-app/components/blocks/Hero.tsx`
- Modify: `nextjs-app/components/blocks/Cta.tsx`
- Modify: `nextjs-app/components/blocks/Stats.tsx`

- [ ] **Step 1: Hero — kicker, serif display, editorial secondary link**

Replace the component body of `Hero.tsx` (imports and the file comment stay):

```tsx
export default function Hero(props: BlockProps<'hero'>) {
  const centered = props.align === 'center';
  return (
    <section className="hero-surface relative isolate overflow-hidden border-b border-hairline">
      <div
        className={`mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28 lg:px-8 lg:py-32 ${
          centered ? 'text-center' : ''
        }`}
      >
        {props.kicker && (
          <p className={`kicker mb-5 ${centered ? 'mx-auto' : ''}`}>{props.kicker}</p>
        )}
        <h1
          className={`text-4xl font-medium leading-[1.08] tracking-tight text-balance sm:text-6xl lg:text-7xl ${
            centered ? 'mx-auto max-w-4xl' : 'max-w-4xl'
          }`}
          style={{ color: 'var(--o-cc1-headings)' }}
        >
          {props.title}
        </h1>

        {props.subtitle && (
          <p
            className={`mt-6 max-w-2xl text-lg leading-8 text-pretty opacity-70 sm:text-xl ${
              centered ? 'mx-auto' : ''
            }`}
          >
            {props.subtitle}
          </p>
        )}

        {(props.primary_cta || props.secondary_cta) && (
          <div
            className={`mt-10 flex flex-wrap items-center gap-4 sm:gap-6 ${
              centered ? 'justify-center' : ''
            }`}
          >
            {props.primary_cta && (
              <Link
                href={props.primary_cta.href}
                prefetch={false}
                className="btn-theme-primary px-6 py-3 text-sm font-medium shadow-sm transition"
              >
                {props.primary_cta.label}
              </Link>
            )}
            {props.secondary_cta && (
              <Link
                href={props.secondary_cta.href}
                prefetch={false}
                className="link-editorial text-sm font-medium"
              >
                {props.secondary_cta.label} →
              </Link>
            )}
          </div>
        )}

        {props.image && (
          // Plain <img>, not next/image: the src is an Odoo /web/image/<id>
          // URL that already picks its variant server-side and cache-busts on
          // write, so the optimizer would only add a second cache with a
          // second invalidation problem in front of one that already works.
          <img
            src={props.image.url}
            alt={props.image.alt}
            loading="lazy"
            className="mx-auto mt-14 max-h-[520px] w-full max-w-5xl rounded-2xl object-cover shadow-2xl ring-1 ring-hairline"
          />
        )}
      </div>
    </section>
  );
}
```

(The secondary CTA becomes an editorial text link — the classic serif-era pairing of one button + one underlined link. `e2e/theme.spec.ts` reads `.btn-theme-secondary` computed styles from the THEME EDITOR preview and public pages that carry the class elsewhere — verify in Step 4 of the Phase A gate that the spec still passes; if it selected the hero's secondary button specifically, restore `.btn-theme-secondary` styling on this link INSTEAD of the editorial link and note it in the commit.)

- [ ] **Step 2: Cta — kicker + serif**

In `Cta.tsx`, inside the panel `<div>` before the `<h2>`, add:

```tsx
        {props.kicker && <p className="kicker mb-4">{props.kicker}</p>}
```
and change the `<h2>` className `text-3xl font-semibold tracking-tight text-balance sm:text-4xl` → `text-3xl font-medium tracking-tight text-balance sm:text-4xl`.

- [ ] **Step 3: Stats — kicker, serif values, hairline dividers**

Replace the `Stats.tsx` return (GRID_BY_COUNT and comments stay):

```tsx
  return (
    <section
      className="stat-band relative isolate overflow-hidden py-16 sm:py-20"
      style={{ backgroundColor: 'var(--o-cc5-bg)', color: 'var(--o-cc5-text)' }}
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-10 text-center">{props.kicker}</p>}
        <div className={`grid grid-cols-2 gap-y-10 divide-x divide-hairline text-center ${columns}`}>
          {props.items.map((item, index) => (
            <div key={index} className="px-2">
              <div className="font-heading text-4xl font-medium tracking-tight sm:text-5xl">{item.value}</div>
              <div className="kicker mt-3">{item.label}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
```

- [ ] **Step 4: Typecheck and commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit
git add components/blocks/Hero.tsx components/blocks/Cta.tsx components/blocks/Stats.tsx
git commit -m "feat: editorial hero, cta and stats blocks"
```

### Task 7: Blocks — RichText, Columns, ImageText, Faq (the prose four)

**Files:**
- Modify: `nextjs-app/components/blocks/RichText.tsx`
- Modify: `nextjs-app/components/blocks/Columns.tsx`
- Modify: `nextjs-app/components/blocks/ImageText.tsx`
- Modify: `nextjs-app/components/blocks/Faq.tsx`

- [ ] **Step 1: RichText — drop the hardcoded neutral color**

Line 11 of `RichText.tsx`:
```tsx
        <Prose html={props.html} className="text-base leading-7 text-neutral-700" />
```
becomes:
```tsx
        <Prose html={props.html} className="text-base leading-7 opacity-80" />
```
and the section padding `py-12 sm:py-16` → `py-16 sm:py-20`.

- [ ] **Step 2: Columns — hairline top-rules + kicker**

Replace the `Columns.tsx` return:

```tsx
  return (
    <section className="py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-10">{props.kicker}</p>}
        <div className={`grid grid-cols-1 gap-10 ${columns}`}>
          {props.columns.map((column, index) => (
            <div key={index} className="border-t border-hairline pt-6">
              {column.heading && (
                <h3 className="mb-3 text-lg font-medium tracking-tight" style={{ color: 'var(--o-cc1-headings)' }}>{column.heading}</h3>
              )}
              <Prose html={column.html} className="opacity-70" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
```

- [ ] **Step 3: ImageText — kicker + hairline decor border**

In `ImageText.tsx`: section `py-16 sm:py-24` → `py-20 sm:py-28`; decor panel `border border-black/10` → `border border-hairline`; image `ring-1 ring-neutral-900/5` → `ring-1 ring-hairline`; and before the `<h2>` add:

```tsx
          {props.kicker && <p className="kicker mb-4">{props.kicker}</p>}
```
Change the `<h2>` `font-semibold` → `font-medium`.

- [ ] **Step 4: Faq — hairline dividers, serif questions, focus state, kicker**

In `Faq.tsx`: section `py-16 sm:py-24` → `py-20 sm:py-28`. Before the `<h2>` add (kicker centered to match the title):

```tsx
        {props.kicker && <p className="kicker mb-4 text-center">{props.kicker}</p>}
```
`<h2>` `font-semibold` → `font-medium`. The wrapper `divide-y divide-black/10 border-y border-black/10` → `divide-y divide-hairline border-y border-hairline`. The `<summary>` className gains a focus ring:

```tsx
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded font-heading text-base font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--brand)]">
```

- [ ] **Step 5: Typecheck and commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit
git add components/blocks/RichText.tsx components/blocks/Columns.tsx components/blocks/ImageText.tsx components/blocks/Faq.tsx
git commit -m "feat: editorial prose blocks - rules not boxes, themed text"
```

### Task 8: Blocks — FeatureGrid, LogoStrip, Testimonials, PricingTable

**Files:**
- Modify: `nextjs-app/components/blocks/FeatureGrid.tsx`
- Modify: `nextjs-app/components/blocks/LogoStrip.tsx`
- Modify: `nextjs-app/components/blocks/Testimonials.tsx`
- Modify: `nextjs-app/components/blocks/PricingTable.tsx`

- [ ] **Step 1: FeatureGrid — top-rules instead of cards**

Replace the return:

```tsx
  return (
    <section className="py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {(props.kicker || props.title) && (
          <div className="mx-auto mb-12 max-w-2xl text-center sm:mb-16">
            {props.kicker && <p className="kicker mb-4">{props.kicker}</p>}
            {props.title && (
              <h2
                className="text-3xl font-medium tracking-tight text-balance sm:text-4xl"
                style={{ color: 'var(--o-cc1-headings)' }}
              >
                {props.title}
              </h2>
            )}
          </div>
        )}
        <div className="grid grid-cols-1 gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
          {props.items.map((item, index) => (
            <div key={index} className="border-t border-hairline pt-6">
              {item.icon && (
                <div aria-hidden className="mb-4 text-2xl">
                  {item.icon}
                </div>
              )}
              <h3 className="text-base font-medium tracking-tight">{item.title}</h3>
              {item.text && (
                <p className="mt-2 text-sm leading-6 opacity-70">
                  {item.text}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
```

- [ ] **Step 2: LogoStrip — hairline + kicker styling on the label**

In `LogoStrip.tsx`: section `border-b border-neutral-200` → `border-y border-hairline`; the title `<p>` className `mb-8 text-center text-xs font-semibold uppercase tracking-[0.2em] opacity-70` → `kicker mb-8 text-center`.

- [ ] **Step 3: Testimonials — quote-forward figures, no boxes**

Replace the return:

```tsx
  return (
    <section className="py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-10">{props.kicker}</p>}
        <div className="grid grid-cols-1 gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
          {props.items.map((item, index) => (
            <figure key={index} className="flex flex-col border-t border-hairline pt-6">
              <blockquote className="grow font-heading text-lg font-medium leading-7 text-balance">
                “{item.quote}”
              </blockquote>
              <figcaption className="mt-6 text-sm">
                <span className="block font-medium">{item.author}</span>
                {item.role && <span className="kicker mt-1 block">{item.role}</span>}
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
```

- [ ] **Step 4: PricingTable — hairline columns, serif prices, kicker**

Replace the return (GRID_BY_COUNT stays):

```tsx
  return (
    <section className="py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {(props.kicker || props.title) && (
          <div className="mb-12 text-center sm:mb-16">
            {props.kicker && <p className="kicker mb-4">{props.kicker}</p>}
            {props.title && (
              <h2 className="text-3xl font-medium tracking-tight text-balance sm:text-4xl">
                {props.title}
              </h2>
            )}
          </div>
        )}
        <div className={`mx-auto grid max-w-5xl grid-cols-1 gap-6 ${columns}`}>
          {props.plans.map((plan, index) => (
            <div
              key={index}
              className={`flex flex-col p-8 ${
                plan.highlighted
                  ? 'rounded-2xl bg-surface shadow-xl ring-2 ring-brand'
                  : 'border-t border-hairline'
              }`}
              style={plan.highlighted ? { color: 'var(--o-cc2-text)' } : undefined}
            >
              <h3 className="kicker">{plan.name}</h3>
              <p className="mt-5 font-heading text-4xl font-medium tracking-tight">{plan.price}</p>
              {plan.period && (
                <p className="mt-1 text-sm opacity-60">{plan.period}</p>
              )}
              {plan.features.length > 0 && (
                <ul className="mt-6 grow space-y-3 text-sm opacity-70">
                  {plan.features.map((feature, featureIndex) => (
                    <li key={featureIndex} className="flex gap-3">
                      <span aria-hidden className="mt-0.5 text-brand">
                        ✓
                      </span>
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              )}
              {plan.cta && (
                <Link
                  href={plan.cta.href}
                  prefetch={false}
                  className={`mt-8 block px-5 py-2.5 text-center text-sm font-medium transition ${
                    plan.highlighted ? 'btn-theme-primary' : 'btn-theme-secondary'
                  }`}
                >
                  {plan.cta.label}
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
```

- [ ] **Step 5: Typecheck and commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit
git add components/blocks/FeatureGrid.tsx components/blocks/LogoStrip.tsx components/blocks/Testimonials.tsx components/blocks/PricingTable.tsx
git commit -m "feat: editorial feature, logo, testimonial and pricing blocks"
```

### Task 9: Blocks — ProductGrid, Newsletter (+ island input)

**Files:**
- Modify: `nextjs-app/components/blocks/ProductGrid.tsx`
- Modify: `nextjs-app/components/blocks/Newsletter.tsx`
- Modify: `nextjs-app/components/NewsletterIsland.tsx:67`

- [ ] **Step 1: ProductGrid — kicker + editorial link**

In the header `<div>` (line 47–62): add the kicker before the title, change the title `font-semibold` → `font-medium`, and swap the "All products" link classes:

```tsx
        <div
          className={`mb-10 flex items-baseline gap-4 ${
            props.title || props.kicker ? 'justify-between' : 'justify-end'
          }`}
        >
          <div>
            {props.kicker && <p className="kicker mb-3">{props.kicker}</p>}
            {props.title && (
              <h2 className="text-3xl font-medium tracking-tight sm:text-4xl" style={{ color: 'var(--o-cc1-headings)' }}>{props.title}</h2>
            )}
          </div>
          <Link
            href="/shop"
            prefetch={false}
            className="link-editorial shrink-0 text-sm font-medium"
          >
            All products
          </Link>
        </div>
```
In the card, product name `<h3>` gains `font-heading`: `mt-4 text-sm font-medium …` → `mt-4 font-heading text-sm font-medium …`, and the price `<p>` className → `kicker mt-1`.

- [ ] **Step 2: Newsletter — hairline border, kicker**

In `Newsletter.tsx`, the card `<div>` `rounded-3xl border border-neutral-200 px-6 py-14` → `rounded-3xl border border-hairline px-6 py-14`; before the `<h2>` add:

```tsx
        {props.kicker && <p className="kicker mb-4">{props.kicker}</p>}
```
`<h2>` `font-semibold` → `font-medium`; and the text `<p>` `text-neutral-600` → `opacity-70`.

- [ ] **Step 3: NewsletterIsland input**

Line 67 className:
```
w-full rounded-full border border-neutral-300 px-5 py-2.5 text-sm outline-none transition focus:border-neutral-900
```
becomes:
```
input-theme rounded-full px-5 py-2.5
```

- [ ] **Step 4: Typecheck and commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit
git add components/blocks/ProductGrid.tsx components/blocks/Newsletter.tsx components/NewsletterIsland.tsx
git commit -m "feat: editorial product grid and newsletter blocks"
```

### Task 10: Phase A exit gate

- [ ] **Step 1: Clear the Data Cache** (the kicker changed the serializer shape — cached old-shape draft/page responses would mask the change):

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && rm -rf .next/cache
```

- [ ] **Step 2: Odoo unit suite (server stopped)**

```bash
lsof -ti :8069 | xargs kill; cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | grep -E "failed|error" | tail -3
```
Expected: `0 failed, 0 error` (345+ tests).

- [ ] **Step 3: e2e suite (Odoo running)**

Start Odoo in another shell (`cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf`), then:

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run test:e2e
```
Expected: all pass. Watch `theme.spec.ts` (computed button styles) and `composer.spec.ts` (12-block homepage) specifically. If theme.spec fails on the hero secondary button, apply the fallback noted in Task 6 Step 1.

- [ ] **Step 4: Two-palette visual pass**

With Odoo + `npm run dev` running: sign in at http://localhost:3100/login as `admin`/`admin`, open http://localhost:3100/editor/theme, apply a LIGHT preset (`default-light-*`) — check http://localhost:3100/ for: serif headlines, visible kickers, hairline rules visible. Then apply a DARK-leaning preset (a `generic-*` with a dark cc1) and re-check: hairlines still visible (they derive from currentColor), no illegible surface. Restore the original preset and publish.

- [ ] **Step 5: Fix anything found, then commit fixes**

Project rule: bugs found at the gate are fixed BEFORE the next phase.

---

## Phase B — blog + events

### Task 11: Blog index + detail

**Files:**
- Modify: `nextjs-app/app/blog/page.tsx`
- Modify: `nextjs-app/app/blog/[slug]/page.tsx`

- [ ] **Step 1: Blog index editorial header + cards**

In `app/blog/page.tsx`:
- Header (lines 19–21) becomes:
```tsx
      <header className="mb-12 border-b border-hairline pb-8">
        <p className="kicker mb-3">The journal</p>
        <h1 className="text-4xl font-medium tracking-tight" style={{ color: 'var(--o-cc1-headings)' }}>Blog</h1>
      </header>
```
- Meta row (line 41): `flex items-center gap-3 text-xs opacity-60` → `kicker flex items-center gap-3` and drop the inner `font-medium` on the blog name span.
- Title `<h2>` (line 45): `mt-2 text-lg font-semibold group-hover:underline group-hover:underline-offset-4` → `mt-3 font-heading text-xl font-medium group-hover:underline group-hover:underline-offset-4`.

- [ ] **Step 2: Blog detail measure + serif**

In `app/blog/[slug]/page.tsx`:
- The lede `<p>` (line 44): `text-sm opacity-60` → `kicker`.
- `<h1>` (line 47): `mt-2 text-4xl font-semibold tracking-tight` → `mt-4 text-4xl font-medium tracking-tight sm:text-5xl`.
- Tags (line 61): `rounded-full border border-black/10 px-3 py-1 text-xs opacity-70` → `rounded-full border border-hairline px-3 py-1 text-xs opacity-70`.

- [ ] **Step 3: Commit**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git add nextjs-app/app/blog
git commit -m "feat: editorial blog index and article pages"
```

### Task 12: Events index + detail

**Files:**
- Modify: `nextjs-app/app/events/page.tsx`
- Modify: `nextjs-app/app/events/[slug]/page.tsx`

- [ ] **Step 1: Events index — date-forward rows**

In `app/events/page.tsx`:
- Header (lines 29–31): same pattern as blog —
```tsx
      <header className="mb-12 border-b border-hairline pb-8">
        <p className="kicker mb-3">What&rsquo;s on</p>
        <h1 className="text-4xl font-medium tracking-tight" style={{ color: 'var(--o-cc1-headings)' }}>Events</h1>
      </header>
```
- Card `<Link>` (line 41): `flex h-full flex-col rounded-xl border border-black/10 p-6 transition hover:border-black/30` → `flex h-full flex-col border-t border-hairline pt-6 transition hover:border-current`.
- `<time>` (line 43): `text-xs font-medium uppercase tracking-wide opacity-60` → `kicker`.
- `<h2>` (line 46): `mt-2 text-lg font-semibold …` → `mt-3 font-heading text-xl font-medium group-hover:underline group-hover:underline-offset-4`.
- Tag pills (line 65): `border-black/10` → `border-hairline`.

- [ ] **Step 2: Event detail**

In `app/events/[slug]/page.tsx`:
- Date `<p>` (line 38): `text-sm opacity-60` → `kicker`.
- `<h1>` (line 41): `mt-2 text-4xl font-semibold tracking-tight` → `mt-4 text-4xl font-medium tracking-tight sm:text-5xl`.
- Tickets `<h2>` (line 54): `text-xl font-semibold` → `text-xl font-medium`, and give the section a rule: `<section className="mt-12">` → `<section className="mt-12 border-t border-hairline pt-8">`.

- [ ] **Step 3: Commit**

```bash
git add nextjs-app/app/events
git commit -m "feat: editorial events index and detail pages"
```

### Task 13: Phase B exit gate

- [ ] **Step 1: Odoo unit suite** — same command as Task 10 Step 2. Expected: 0 failed.
- [ ] **Step 2: e2e suite** — same as Task 10 Step 3 (blog.spec/events.spec use data-testids, which are untouched). Expected: all pass.
- [ ] **Step 3: Visual pass** — /blog, one article, /events, one event, on the default palette. Fix findings before Phase C.

---

## Phase C — commerce + portal

### Task 14: Shop + product page

**Files:**
- Modify: `nextjs-app/app/shop/page.tsx`
- Modify: `nextjs-app/app/shop/[slug]/page.tsx`

- [ ] **Step 1: Shop index**

In `app/shop/page.tsx`:
- Header (lines 20–25) becomes:
```tsx
      <header className="mb-10 flex items-end justify-between border-b border-hairline pb-8">
        <div>
          <p className="kicker mb-3">The catalog</p>
          <h1 className="text-4xl font-medium tracking-tight" style={{ color: 'var(--o-cc1-headings)' }}>Shop</h1>
        </div>
        <p className="kicker">
          {items.length} {items.length === 1 ? 'product' : 'products'}
        </p>
      </header>
```
- Product name `<h2>` (line 54): `mt-4 text-sm font-medium …` → `mt-4 font-heading text-sm font-medium group-hover:underline group-hover:underline-offset-4`.
- Price `<p>` (line 58): `mt-1 text-sm opacity-60` → `kicker mt-1`.

- [ ] **Step 2: Product page**

In `app/shop/[slug]/page.tsx`:
- Image frame (line 79): `overflow-hidden rounded-2xl border border-black/5` → `overflow-hidden rounded-2xl border border-hairline`.
- `<h1>` (line 92): `text-3xl font-bold` → `text-3xl font-medium tracking-tight sm:text-4xl`.
- Wrap the islands block (lines 94–104) in a rule: `<div className="mt-6">` → `<div className="mt-8 border-t border-hairline pt-6">`.

- [ ] **Step 3: Commit**

```bash
git add nextjs-app/app/shop
git commit -m "feat: editorial shop and product pages"
```

### Task 15: Cart + login

**Files:**
- Modify: `nextjs-app/app/cart/page.tsx`
- Modify: `nextjs-app/components/CartContents.tsx`
- Modify: `nextjs-app/app/login/page.tsx`
- Modify: `nextjs-app/components/LoginIsland.tsx` (3 input classNames)

- [ ] **Step 1: Cart shell**

`app/cart/page.tsx` main/h1 become:
```tsx
    <main className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <p className="kicker mb-3">Checkout · step 0</p>
      <h1 className="mb-8 text-3xl font-medium tracking-tight">Your cart</h1>
      <CartContents />
    </main>
```

- [ ] **Step 2: Cart contents**

In `components/CartContents.tsx` (testids and every rendered VALUE untouched — the e2e oracle compares amount text verbatim):
- Line `<li>` (line 41): `flex items-center gap-4 border-b py-3` → `flex items-center gap-4 border-b border-hairline py-4`.
- Quantity input (line 50): `w-16 rounded border px-2 py-1` → `input-theme w-16 px-2 py-1 text-center`.
- Remove button (line 55–61): add `className="link-editorial text-sm opacity-70 hover:opacity-100"` to the `<button>`.
- Totals `<dl>` (line 66): `mt-6 space-y-1` → `mt-6 space-y-1.5 border-t border-hairline pt-4`.

- [ ] **Step 3: Login**

`app/login/page.tsx` main/h1:
```tsx
    <main className="mx-auto w-full max-w-sm px-4 py-16 sm:px-6">
      <p className="kicker mb-3">Welcome back</p>
      <h1 className="mb-8 text-3xl font-medium tracking-tight">Sign in</h1>
      <LoginIsland />
    </main>
```
In `components/LoginIsland.tsx`, replace all 3 occurrences of the literal input className `mt-1 w-full rounded border px-3 py-2` (lines 86, 109, 114) with `input-theme mt-1`.

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/app/cart nextjs-app/app/login nextjs-app/components/CartContents.tsx nextjs-app/components/LoginIsland.tsx
git commit -m "feat: editorial cart and login"
```

### Task 16: Checkout

**Files:**
- Modify: `nextjs-app/components/checkout/CheckoutFlow.tsx:48`
- Modify: `nextjs-app/components/checkout/CheckoutSummary.tsx:16,28`
- Modify: `nextjs-app/components/checkout/ContactStep.tsx:76,82`
- Modify: `nextjs-app/components/checkout/AddressStep.tsx` (8 inputs)
- Modify: `nextjs-app/components/checkout/DeliveryStep.tsx:67`

All mechanical class swaps — no logic, no testids, no flow changes:

- [ ] **Step 1: Step sections and summary**

- `CheckoutFlow.tsx` line 48: `rounded border p-4` → `border-t border-hairline pt-5 pb-1` (steps become ruled sections, not boxes). If the step component renders a heading (`<h2>` inside), give it `className="kicker mb-3"` — check the actual heading markup in the file when editing and apply the kicker class to the step-title element.
- `CheckoutSummary.tsx` line 16: `h-fit rounded border p-4` → `h-fit rounded-2xl border border-hairline p-5`; line 28: `mt-4 space-y-1 border-t pt-3` → `mt-4 space-y-1 border-t border-hairline pt-3`.

- [ ] **Step 2: Inputs**

Replace every occurrence of the literal `mt-1 w-full rounded border px-3 py-2` in `ContactStep.tsx` (2×) and `AddressStep.tsx` (8×) with `input-theme mt-1`. In `DeliveryStep.tsx` line 67, the option row `flex items-center gap-3 rounded border px-3 py-2` → `flex items-center gap-3 rounded border border-hairline px-3 py-2 transition hover:border-current`.

- [ ] **Step 3: Verify the checkout e2e specs specifically**

With Odoo running:
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx playwright test checkout
```
Expected: all checkout specs pass.

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/components/checkout
git commit -m "feat: editorial checkout - themed inputs, ruled steps"
```

### Task 17: Portal

**Files:**
- Modify: `nextjs-app/app/account/layout.tsx`
- Modify: `nextjs-app/components/portal/AccountTabs.tsx:20`
- Modify: `nextjs-app/components/portal/DocumentTable.tsx`

- [ ] **Step 1: Account layout header**

`app/account/layout.tsx` heading block becomes:
```tsx
      <p className="kicker mb-2">Your account</p>
      <h1 className="text-3xl font-medium tracking-tight">Orders &amp; documents</h1>
```

- [ ] **Step 2: Tabs**

`AccountTabs.tsx` line 20: `flex gap-1 border-b border-black/10` → `flex gap-1 border-b border-hairline`; and in the tab className expression change `text-sm` → `text-xs font-semibold uppercase tracking-[0.14em]`.

- [ ] **Step 3: Document table**

In `DocumentTable.tsx`:
- Empty state (line 26): `border-black/10` → `border-hairline`.
- Wrapper (line 32): `border-black/10` → `border-hairline`.
- `<thead>` row (line 35): `border-b border-black/10 text-left text-xs uppercase tracking-wide opacity-60` → `border-b border-hairline text-left` and add `className="kicker"` styling by changing each `<th>` `px-4 py-3 font-medium` → `kicker px-4 py-3` (keep the `text-right` on the Total column).
- Body row (line 49): `border-b border-black/5 last:border-b-0 hover:bg-black/[0.02]` → `border-b border-hairline last:border-b-0 transition hover:bg-[color-mix(in_srgb,currentColor_4%,transparent)]`.
- Status pill (line 59): `border-black/10` → `border-hairline`.
- Reference link (line 53): add `link-editorial` → `font-medium link-editorial` (drop `underline-offset-4 hover:underline`).

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/app/account nextjs-app/components/portal
git commit -m "feat: editorial account portal"
```

### Task 18: Final exit gate

- [ ] **Step 1: Full Odoo unit suite** (server stopped) — Task 10 Step 2 command. Expected: 0 failed.
- [ ] **Step 2: Full e2e suite** (Odoo running) — Task 10 Step 3 command. Expected: 49+ pass, 0 fail.
- [ ] **Step 3: Two-palette visual sweep** of every touched surface: `/`, `/blog`, one article, `/events`, one event, `/shop`, one PDP, `/cart` (with an item), `/checkout`, `/login`, `/account/orders` (as `portal`/`portal`). Light preset then a dark-leaning preset, per Task 10 Step 4.
- [ ] **Step 4: Grep for regressions of the theming rule**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && grep -rn "border-black/\|border-neutral-\|text-neutral-\|divide-black/" components/blocks components/chrome components/portal components/checkout components/SiteFooter.tsx components/CartContents.tsx app/blog app/events app/shop app/cart app/login app/account | grep -v node_modules
```
Expected: no output (editor components under `components/editor/` are out of scope and may still match).
- [ ] **Step 5: Fix anything found; final commit.** Do not start any next slice until this gate is green (project exit-gate rule).

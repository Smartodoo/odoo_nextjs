# Editor redesign — canvas-first, Odoo-builder style

**Status: DRAFT — awaiting approval before build.**
Mockup: open `mockup.html` in a browser (3 screens, toggleable annotations).

## Goal

Editing feels like Odoo's website builder: the rendered page IS the editor.
You drag blocks onto the page where you want them, click a section to get
its options in the right bar, and type text directly on the page. Under
the hood nothing changes: the closed 13-block set, Odoo-side validation,
and the draft → publish split all stay.

## The three screens

### 1 · Pages (`/editor`)
Already shipped. List of every page (drafts included) + inline "New page"
(name auto-slugs). Creating lands straight in the editor.

### 2 · Editor — Blocks tab
- **Canvas-first**: the draft page opens automatically, filling the left
  side at full height. No card list in sight.
- **Right bar, tab "Blocks"**: the 13 block types as snippet tiles with
  mini-pictograms, then the 3 page presets. Items are **draggable onto the
  canvas** — a blue drop line shows exactly where the block will land —
  and clickable (inserts after the current selection).
- Toolbar: `Save` (primary) · `Publish` · `Open in tab` (old preview) ·
  `List view` (the current card-list editor, kept as a fallback and for
  fast bulk reordering).

### 3 · Editor — Customize tab
- **Click a section on the page**: it gets a selection outline + name tag
  (Odoo-style) and the right bar switches to "Customize" showing that
  block's form — all its fields, the Layout variant select, and a header
  with move ↑ ↓ and remove.
- **Inline WYSIWYG**: kickers, titles, subtitles and short text are
  editable directly on the page (dashed outline on hover, caret when
  focused). Typing streams into the Customize form live — two-way sync,
  the field glows to show it's mirroring.
- Lists (FAQ items, pricing plans, testimonials entries) and rich text
  stay in the Customize form — that's the deliberate boundary that keeps
  arbitrary markup out of the canvas.

## Interaction rules

| Action | Result |
|---|---|
| Open `/editor/<slug>` | Canvas opens automatically (silent fallback to List view if preview is unconfigured) |
| Hover a section | Soft outline |
| Click a section | Selection outline + tag; Customize tab opens with its form |
| Click a link/button in the canvas | Selects its block — never navigates |
| Drag a tile/preset over the canvas | Drop line between sections tracks the cursor |
| Drop | Block(s) inserted at the line, selected, Customize opens |
| Type on editable text | Page updates as you type; form field mirrors; dirty dot appears |
| Enter in a text | Blurs (single-line semantics) |
| Save | Draft persisted through Odoo validation; canvas re-renders the saved draft |
| Publish | Draft → live (unchanged pipeline) |

## What is deliberately NOT copied from Odoo

- No free-form HTML/class editing on the canvas — blocks stay typed and
  validated, which is what keeps every page fast and on-theme.
- No editing the live page — draft/publish stays.
- No snippet marketplace — the closed block set + presets is the product.

## Build plan (after approval)

1. Sidebar tabs + snippet tiles with pictograms (pure UI).
2. Auto-open canvas + "List view" toggle relabel.
3. Drag-from-sidebar → drop-line → insert (bridge already half-built,
   parked in git stash `wip: canvas-first editor`).
4. Customize tab (selected block form + move/remove).
5. e2e updates (existing card-based specs switch to List view first;
   new specs for drop-insert and two-way sync).

# Website Themes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Odoo's website-builder theming — its real palettes, fonts and options — selected and customised from the composer, per website, rendered by Next.js as CSS variables.

**Architecture:** A `website_api.theme` record per website with the `block_page` draft/publish split; a strict token validator (`utils/theme_tokens.py`) twinned by Zod (`lib/theme.ts`, fail-closed to the default theme); presets extracted from Odoo's own `primary_variables.scss` by a committed script; the Next root layout fetches the published tokens with a `theme` cache tag and emits CSS variables that Tailwind v4's existing `@theme inline` block maps to utilities. Publish enqueues the `theme` tag through the revalidation outbox — the layout fetch is part of every page, so one tag purges the whole site.

**Tech Stack:** Odoo 19 CE (existing addon patterns), Next 16 App Router, Tailwind v4 `@theme inline`, `next/font/google`, Zod, `node:test` for TS units, Playwright.

**Spec:** [`docs/superpowers/specs/2026-08-01-website-themes-design.md`](../specs/2026-08-01-website-themes-design.md)

---

## Corrections to the spec, applied here

1. **The cache tag is the constant `theme`, not `theme:<website_id>`.** A Next fetch's tags are set *before* the response arrives, so the layout cannot tag by a website id it does not yet know. One deployment serves one website (utils/context.py binds by host), so the coarse tag purges exactly the right site; the record stays per-website regardless. Same trade the sitemap tag already makes.
2. **Publish enqueues ONLY `theme`.** The spec said "plus the site-wide page tags" — unnecessary: the layout's theme fetch is part of every page's data, so every page purges on the `theme` tag automatically. Enqueuing page tags too would double-purge.
3. **All nine fonts are declared with `preload: false`.** `next/font` requires literal font names at build time (the spec knew this); what it didn't say is that nine *preloaded* fonts would add nine `<link rel=preload>` to every page. `preload: false` injects the `@font-face` rules only; the browser loads the two families the CSS actually uses.

## Verified ground truth

| Fact | Where |
|---|---|
| Explicit palettes parse as `'name': (\n 'o-color-N': #HEX,...)` | `odoo19/server/addons/website/static/src/scss/primary_variables.scss:1911-2041` |
| 9 theme fonts + Google URL specs | same file, `:2265-2306` |
| `block_page` publish pattern: `PUBLIC_FIELDS` gate + `_register_revalidate` module import | `models/website_block.py:3-94` |
| Composer route shape (`require_editor`, draft GET/PUT, publish POST) | `controllers/composer.py:67-118` |
| Tailwind v4 `@theme inline` already maps CSS vars to utilities | `nextjs-app/app/globals.css:11-17` |
| TS unit tests use `node:test`, run via `npx tsx --test` | `lib/psp/signature.test.ts:2` |
| `odooFetch(path, {tags, revalidate})` and `{forwardSession: true}` | `lib/odoo.ts`, `lib/portal.ts` |
| Root layout hardcodes header/footer and Geist fonts | `app/layout.tsx` |
| Editor entry lists pages at `/editor`, shell at `components/editor/EditorShell.tsx` | `app/editor/page.tsx` |

## File structure

**Odoo — create:** `utils/theme_tokens.py`, `models/website_theme.py`, `controllers/theme.py`, `tools/extract_theme_presets.py`, `data/theme_presets.xml`, `tests/test_theme.py`.
**Odoo — modify:** `utils/__init__.py`, `models/__init__.py`, `controllers/__init__.py`, `tests/__init__.py`, `__manifest__.py`, `security/ir.model.access.csv`.

**Next — create:** `lib/theme.ts`, `lib/theme.test.ts`, `lib/fonts.ts`, `components/ThemeStyle.tsx`, `components/chrome/SiteHeader.tsx` (3 variants in one file), `components/editor/ThemePanel.tsx`, `app/editor/theme/page.tsx`, `e2e/theme.spec.ts`.
**Next — modify:** `app/layout.tsx`, `app/globals.css`, `components/SiteFooter.tsx` (3 variants), `lib/composer.ts`, `app/editor/page.tsx`, block components (Task 7's sweep table).

---

# Phase A — Odoo

### Task 1: The token validator

**Files:**
- Create: `odoo-addon/website_api/utils/theme_tokens.py`
- Modify: `odoo-addon/website_api/utils/__init__.py`
- Test: `odoo-addon/website_api/tests/test_theme.py`

- [ ] **Step 1: Write the failing tests**

Create `odoo-addon/website_api/tests/test_theme.py`:

```python
"""Website themes: the token validator, the model, and the API.

The validator is the write-side twin of nextjs-app/lib/theme.ts. Python is
authoritative on write (strict, raises); TypeScript fails closed on read
(any invalid document renders the DEFAULT theme). Change one, change the
other - the pairing convention utils/blocks.py established.
"""

from odoo.exceptions import ValidationError
from odoo.tests import TransactionCase, tagged

from ..utils import theme_tokens


def _valid():
    """A minimal valid document. Tests mutate COPIES of this."""
    return {
        'schema_version': 1,
        'palette_name': 'default-light-1',
        'colors': {
            'o-color-1': '#7ED1ED', 'o-color-2': '#FDE5C1',
            'o-color-3': '#FFFBF6', 'o-color-4': '#FFFFFF',
            'o-color-5': '#384347',
        },
        'combinations': {
            'cc1': {'bg': 'o-color-4'}, 'cc2': {'bg': 'o-color-3'},
            'cc3': {'bg': 'o-color-2'}, 'cc4': {'bg': 'o-color-1'},
            'cc5': {'bg': 'o-color-5'},
        },
        'fonts': {'body': 'Inter', 'headings': 'Inter Tight'},
        'layout': {'header': 'default', 'footer': 'descriptive',
                   'menu_cc': 1, 'footer_cc': 1},
        'buttons': {'primary_style': 'fill', 'secondary_style': 'outline',
                    'radius': '0.5rem'},
    }


@tagged('post_install', '-at_install')
class TestThemeTokens(TransactionCase):

    def test_a_valid_document_round_trips(self):
        cleaned = theme_tokens.validate_tokens(_valid())
        self.assertEqual(cleaned['colors']['o-color-1'], '#7ED1ED')
        self.assertEqual(cleaned['fonts']['headings'], 'Inter Tight')

    def test_default_theme_is_itself_valid(self):
        # The fallback both runtimes render must never be the thing that
        # fails validation.
        theme_tokens.validate_tokens(theme_tokens.DEFAULT_THEME)

    def test_colors_must_be_seven_char_hex(self):
        for bad in ('#FFF', 'FFFFFF', '#GGGGGG', 'red', '#FFFFFF00', ''):
            doc = _valid()
            doc['colors']['o-color-1'] = bad
            with self.assertRaises(ValidationError, msg=repr(bad)):
                theme_tokens.validate_tokens(doc)

    def test_all_five_palette_colors_are_required(self):
        doc = _valid()
        del doc['colors']['o-color-3']
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_combination_values_are_ref_hex_or_absent(self):
        doc = _valid()
        doc['combinations']['cc1']['text'] = 'o-color-5'   # ref: fine
        doc['combinations']['cc1']['link'] = '#123456'     # hex: fine
        theme_tokens.validate_tokens(doc)
        doc['combinations']['cc1']['text'] = 'o-color-9'   # no such token
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_fonts_come_from_the_closed_list(self):
        doc = _valid()
        doc['fonts']['body'] = 'Comic Sans MS'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_layout_variants_are_the_closed_enums(self):
        for key, bad in (('header', 'hamburger'), ('footer', 'mega'),
                         ('menu_cc', 0), ('menu_cc', 6), ('footer_cc', 'x')):
            doc = _valid()
            doc['layout'][key] = bad
            with self.assertRaises(ValidationError, msg=f'{key}={bad!r}'):
                theme_tokens.validate_tokens(doc)

    def test_button_options_are_closed(self):
        doc = _valid()
        doc['buttons']['radius'] = '3px'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)
        doc = _valid()
        doc['buttons']['primary_style'] = 'ripple'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_unknown_keys_are_rejected(self):
        # Strict on write: a typo like 'fontz' must fail loudly here, not
        # silently render defaults on the frontend.
        for path in ('top', 'colors', 'layout'):
            doc = _valid()
            (doc if path == 'top' else doc[path])['surprise'] = 1
            with self.assertRaises(ValidationError, msg=path):
                theme_tokens.validate_tokens(doc)

    def test_non_dict_documents_are_rejected(self):
        for bad in (None, [], 'theme', 7):
            with self.assertRaises(ValidationError, msg=repr(bad)):
                theme_tokens.validate_tokens(bad)

    def test_sanitize_published_returns_default_for_garbage(self):
        # The read-side helper mirrors lib/theme.ts: NEVER raises, always
        # returns something renderable.
        self.assertEqual(theme_tokens.sanitize_published(None),
                         theme_tokens.DEFAULT_THEME)
        self.assertEqual(theme_tokens.sanitize_published({'colors': 3}),
                         theme_tokens.DEFAULT_THEME)
        doc = _valid()
        self.assertEqual(theme_tokens.sanitize_published(doc), doc)
```

Register: append `from . import test_theme` to `odoo-addon/website_api/tests/__init__.py`.

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestThemeTokens --stop-after-init
```

Expected: FAIL — `ImportError` / `AttributeError` on `theme_tokens`.

- [ ] **Step 3: Write the validator**

Create `odoo-addon/website_api/utils/theme_tokens.py`:

```python
"""The theme token document - validator and default.

Twin of nextjs-app/lib/theme.ts: Python is STRICT on write (raises
ValidationError), TypeScript FAILS CLOSED on read (invalid -> DEFAULT_THEME).
Change one, change the other.

The vocabulary is Odoo's own (website/static/src/scss/primary_variables.scss):
five palette colors o-color-1..5, five color combinations cc1..cc5, the
nine-font list, header/footer variants, button options. An omitted
combination key means "derive from the bg's contrast at render time".
"""

import re

from odoo.exceptions import ValidationError

HEX = re.compile(r'^#[0-9A-Fa-f]{6}$')
COLOR_KEYS = ('o-color-1', 'o-color-2', 'o-color-3', 'o-color-4', 'o-color-5')
CC_KEYS = ('cc1', 'cc2', 'cc3', 'cc4', 'cc5')
CC_VALUE_KEYS = ('bg', 'text', 'headings', 'link', 'btn_primary', 'btn_secondary')
# primary_variables.scss:2265-2306, verbatim.
FONTS = ('SYSTEM_FONTS', 'Roboto', 'Open Sans', 'Source Sans Pro', 'Raleway',
         'Noto Serif', 'Arvo', 'Inter Tight', 'Inter')
HEADERS = ('default', 'centered', 'minimal')
FOOTERS = ('descriptive', 'centered', 'minimal')
BUTTON_STYLES = ('fill', 'outline', 'flat')
RADII = ('0', '0.25rem', '0.5rem', '2rem')

DEFAULT_THEME = {
    'schema_version': 1,
    'palette_name': 'default-light-1',
    'colors': {
        'o-color-1': '#7ED1ED', 'o-color-2': '#FDE5C1',
        'o-color-3': '#FFFBF6', 'o-color-4': '#FFFFFF',
        'o-color-5': '#384347',
    },
    'combinations': {
        'cc1': {'bg': 'o-color-4'}, 'cc2': {'bg': 'o-color-3'},
        'cc3': {'bg': 'o-color-2'}, 'cc4': {'bg': 'o-color-1'},
        'cc5': {'bg': 'o-color-5'},
    },
    'fonts': {'body': 'Inter', 'headings': 'Inter Tight'},
    'layout': {'header': 'default', 'footer': 'descriptive',
               'menu_cc': 1, 'footer_cc': 1},
    'buttons': {'primary_style': 'fill', 'secondary_style': 'outline',
                'radius': '0.5rem'},
}

TOP_KEYS = frozenset(DEFAULT_THEME)


def _fail(message):
    raise ValidationError(f'Theme: {message}')


def _require_dict(value, name, allowed):
    if not isinstance(value, dict):
        _fail(f'{name} must be an object')
    unknown = set(value) - set(allowed)
    if unknown:
        _fail(f'{name} has unknown keys: {sorted(unknown)}')


def _hex(value, name):
    if not isinstance(value, str) or not HEX.match(value):
        _fail(f'{name} must be a #RRGGBB hex color, got {value!r}')
    return value


def _enum(value, name, allowed):
    if value not in allowed:
        _fail(f'{name} must be one of {list(allowed)}, got {value!r}')
    return value


def validate_tokens(document):
    """Strict validation. Returns the cleaned document or raises."""
    _require_dict(document, 'document', TOP_KEYS)
    for key in TOP_KEYS:
        if key not in document:
            _fail(f'missing {key!r}')
    if document['schema_version'] != 1:
        _fail(f"unsupported schema_version {document['schema_version']!r}")
    if not isinstance(document['palette_name'], str):
        _fail('palette_name must be a string')

    colors = document['colors']
    _require_dict(colors, 'colors', COLOR_KEYS)
    for key in COLOR_KEYS:
        _hex(colors.get(key), f'colors.{key}')

    combos = document['combinations']
    _require_dict(combos, 'combinations', CC_KEYS)
    for cc in CC_KEYS:
        combo = combos.get(cc)
        if combo is None:
            _fail(f'missing combinations.{cc}')
        _require_dict(combo, f'combinations.{cc}', CC_VALUE_KEYS)
        for key, value in combo.items():
            if value is None:
                continue  # None == omitted == derive at render time
            if isinstance(value, str) and value in COLOR_KEYS:
                continue
            if isinstance(value, str) and HEX.match(value):
                continue
            _fail(f'combinations.{cc}.{key} must be an o-color-N reference, '
                  f'a hex color or null, got {value!r}')

    fonts = document['fonts']
    _require_dict(fonts, 'fonts', ('body', 'headings'))
    _enum(fonts.get('body'), 'fonts.body', FONTS)
    _enum(fonts.get('headings'), 'fonts.headings', FONTS)

    layout = document['layout']
    _require_dict(layout, 'layout', ('header', 'footer', 'menu_cc', 'footer_cc'))
    _enum(layout.get('header'), 'layout.header', HEADERS)
    _enum(layout.get('footer'), 'layout.footer', FOOTERS)
    for key in ('menu_cc', 'footer_cc'):
        value = layout.get(key)
        if not isinstance(value, int) or isinstance(value, bool) \
                or not 1 <= value <= 5:
            _fail(f'layout.{key} must be an integer 1..5, got {value!r}')

    buttons = document['buttons']
    _require_dict(buttons, 'buttons',
                  ('primary_style', 'secondary_style', 'radius'))
    _enum(buttons.get('primary_style'), 'buttons.primary_style', BUTTON_STYLES)
    _enum(buttons.get('secondary_style'), 'buttons.secondary_style', BUTTON_STYLES)
    _enum(buttons.get('radius'), 'buttons.radius', RADII)

    return document


def sanitize_published(document):
    """Read-side: NEVER raises. Anything invalid renders the default theme,
    the exact posture of lib/theme.ts - a bad theme must never 500 a page."""
    try:
        return validate_tokens(document)
    except ValidationError:
        return DEFAULT_THEME
```

Add `from . import theme_tokens` to `odoo-addon/website_api/utils/__init__.py` **before** the `logging`/`auth_guard` lines (auth_guard stays last).

- [ ] **Step 4: Run to verify it passes**

Same command as Step 2. Expected: `11 tests, 0 failed`.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/theme_tokens.py odoo-addon/website_api/utils/__init__.py odoo-addon/website_api/tests/test_theme.py odoo-addon/website_api/tests/__init__.py && git commit -m "feat: theme token validator - Odoo's vocabulary, strict on write"
```

---

### Task 2: The theme model and presets model

**Files:**
- Create: `odoo-addon/website_api/models/website_theme.py`
- Modify: `odoo-addon/website_api/models/__init__.py`, `security/ir.model.access.csv`
- Test: `odoo-addon/website_api/tests/test_theme.py`

- [ ] **Step 1: Write the failing tests**

Append to `odoo-addon/website_api/tests/test_theme.py`:

```python
from .common import RevalidationProbe


@tagged('post_install', '-at_install')
class TestThemeModel(RevalidationProbe, TransactionCase):

    def setUp(self):
        super().setUp()
        self.website = self.env['website'].search([], limit=1)
        self._reset_pending()

    def _theme(self, **overrides):
        vals = {'website_id': self.website.id, 'draft_json': _valid()}
        vals.update(overrides)
        return self.env['website_api.theme'].create(vals)

    def test_one_theme_per_website(self):
        self._theme()
        from psycopg2 import IntegrityError
        with self.assertRaises(IntegrityError), self.env.cr.savepoint():
            self._theme()

    def test_draft_write_validates_strictly(self):
        theme = self._theme()
        bad = _valid()
        bad['colors']['o-color-1'] = 'purple'
        with self.assertRaises(ValidationError):
            theme.write({'draft_json': bad})

    def test_draft_write_fires_no_revalidation(self):
        # Drafts are private; purging a public cache for one would leak edit
        # cadence - the block_page decision, kept.
        self._theme()
        self.assertEqual(self._pending(), set())

    def test_publish_copies_bumps_and_enqueues_theme(self):
        theme = self._theme()
        version = theme.published_version
        theme.action_publish()
        self.assertEqual(theme.published_json, theme.draft_json)
        self.assertEqual(theme.published_version, version + 1)
        # ONLY 'theme': the layout fetch is part of every page, so this one
        # tag purges the whole site. Page tags on top would double-purge.
        self.assertEqual(self._pending(), {'theme'})

    def test_publish_refuses_an_invalid_draft(self):
        # Belt and braces with the write-time check: a draft that predates a
        # validator tightening must not become the published theme.
        theme = self._theme()
        self.env.cr.execute(
            "UPDATE website_api_theme SET draft_json = '{\"colors\": 3}' "
            "WHERE id = %s", (theme.id,))
        theme.invalidate_recordset()
        with self.assertRaises(ValidationError):
            theme.action_publish()

    def test_presets_exist_and_every_one_validates(self):
        presets = self.env['website_api.theme_preset'].search([])
        self.assertGreaterEqual(len(presets), 10,
                                'the seed data did not load')
        for preset in presets:
            theme_tokens.validate_tokens(preset.tokens_json)

    def test_preset_names_are_odoo_palette_names(self):
        names = set(self.env['website_api.theme_preset'].search([]).mapped('name'))
        self.assertIn('default-light-1', names)
```

(Presets assertions go RED now and GREEN after Task 3 — acceptable inside one
phase; run them again at Task 3's gate.)

- [ ] **Step 2: Run to verify the model tests fail**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf --test-enable --test-tags /website_api:TestThemeModel --stop-after-init
```

Expected: FAIL — `KeyError: 'website_api.theme'`.

- [ ] **Step 3: Write the model**

Create `odoo-addon/website_api/models/website_theme.py`:

```python
"""Per-website theme: draft/published token documents + Odoo-palette presets.

Same shape as website_api.block_page: strict validation on write, publishing
copies draft over published, bumps the cache-key version and enqueues
revalidation through the outbox. published_version is a CACHE KEY, not
history - the block_page decision, kept.
"""

from odoo import api, fields, models

# Module import, not `from .. import`: tests patch revalidate._register_revalidate.
from ..utils import revalidate, theme_tokens


class WebsiteTheme(models.Model):
    _name = 'website_api.theme'
    _description = 'Storefront theme (draft/published token documents)'

    website_id = fields.Many2one('website', required=True, ondelete='cascade')
    draft_json = fields.Json()
    published_json = fields.Json()
    published_version = fields.Integer(default=0, required=True)

    _website_uniq = models.Constraint(
        'unique(website_id)', 'One theme per website')

    @api.constrains('draft_json')
    def _check_draft(self):
        for theme in self:
            # fields.Json reads falsy back as False, never {} - validate only
            # what is actually there.
            if theme.draft_json:
                theme_tokens.validate_tokens(theme.draft_json)

    def action_publish(self):
        for theme in self:
            # Re-validate at the gate: a draft written before a validator
            # tightening must not ship. draft_json or DEFAULT: publishing an
            # empty draft resets the site to the default theme, deliberately.
            document = theme_tokens.validate_tokens(
                theme.draft_json or theme_tokens.DEFAULT_THEME)
            theme.write({
                'published_json': document,
                'published_version': theme.published_version + 1,
            })
        revalidate._register_revalidate(self.env, {'theme'})


class WebsiteThemePreset(models.Model):
    _name = 'website_api.theme_preset'
    _description = 'Built-in theme preset (extracted from Odoo palettes)'
    _order = 'sequence, id'

    name = fields.Char(required=True)
    sequence = fields.Integer(default=10)
    tokens_json = fields.Json(required=True)

    _name_uniq = models.Constraint('unique(name)', 'Preset names are unique')
```

Add `from . import website_theme` to `models/__init__.py` (after
`login_attempt`). Append to `security/ir.model.access.csv`:

```csv
access_website_api_theme_system,website_api.theme system,model_website_api_theme,base.group_system,1,1,1,1
access_website_api_theme_editor,website_api.theme editor,model_website_api_theme,website_api.group_website_api_editor,1,1,1,0
access_website_api_theme_preset_system,website_api.theme_preset system,model_website_api_theme_preset,base.group_system,1,1,1,1
access_website_api_theme_preset_editor,website_api.theme_preset editor,model_website_api_theme_preset,website_api.group_website_api_editor,1,0,0,0
```

No public row on either model: the public reads the published document
through the controller (Task 4), never the record — the block_page draft
posture.

- [ ] **Step 4: Run — model tests pass, preset tests still red**

Same command. Expected: the two preset tests FAIL (`0 >= 10`), everything
else passes. That is the Task 3 handoff, not a defect.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/models/website_theme.py odoo-addon/website_api/models/__init__.py odoo-addon/website_api/security/ir.model.access.csv odoo-addon/website_api/tests/test_theme.py && git commit -m "feat: website_api.theme model - draft/publish themes per website"
```

---

### Task 3: Preset extraction from Odoo's SCSS

**Files:**
- Create: `odoo-addon/website_api/tools/extract_theme_presets.py`, `odoo-addon/website_api/data/theme_presets.xml`
- Modify: `odoo-addon/website_api/__manifest__.py`

- [ ] **Step 1: Write the extractor**

Create `odoo-addon/website_api/tools/extract_theme_presets.py`:

```python
#!/usr/bin/env python3
"""Extract Odoo's explicitly-valued palettes into theme preset seed data.

Reads website/static/src/scss/primary_variables.scss and emits
data/theme_presets.xml. Committed so the extraction is REPRODUCIBLE when
Odoo updates: rerun, diff, review, ship.

Only palettes whose five o-color values are literal hex make it out.
Palettes built with o-make-palette() colour math are SKIPPED, not
approximated - a preset named like Odoo's but coloured differently would be
worse than its absence (spec section 3).

Usage:
    python3 extract_theme_presets.py /path/to/odoo/addons/website \
        > ../data/theme_presets.xml
"""

import json
import re
import sys
from pathlib import Path
from xml.sax.saxutils import escape

PALETTE = re.compile(
    r"'(?P<name>[a-z0-9-]+)':\s*\(\s*"
    r"'o-color-1':\s*(?P<c1>#[0-9A-Fa-f]{6}),\s*"
    r"'o-color-2':\s*(?P<c2>#[0-9A-Fa-f]{6}),\s*"
    r"'o-color-3':\s*(?P<c3>#[0-9A-Fa-f]{6}),\s*"
    r"'o-color-4':\s*(?P<c4>#[0-9A-Fa-f]{6}),\s*"
    r"'o-color-5':\s*(?P<c5>#[0-9A-Fa-f]{6}),?\s*\)",
)


def tokens_for(name, colors):
    return {
        'schema_version': 1,
        'palette_name': name,
        'colors': dict(zip(
            ('o-color-1', 'o-color-2', 'o-color-3', 'o-color-4', 'o-color-5'),
            colors)),
        'combinations': {
            'cc1': {'bg': 'o-color-4'}, 'cc2': {'bg': 'o-color-3'},
            'cc3': {'bg': 'o-color-2'}, 'cc4': {'bg': 'o-color-1'},
            'cc5': {'bg': 'o-color-5'},
        },
        'fonts': {'body': 'Inter', 'headings': 'Inter Tight'},
        'layout': {'header': 'default', 'footer': 'descriptive',
                   'menu_cc': 1, 'footer_cc': 1},
        'buttons': {'primary_style': 'fill', 'secondary_style': 'outline',
                    'radius': '0.5rem'},
    }


def main(website_addon_dir):
    scss = (Path(website_addon_dir)
            / 'static/src/scss/primary_variables.scss').read_text()
    records = []
    for sequence, match in enumerate(PALETTE.finditer(scss), start=1):
        name = match['name']
        tokens = tokens_for(
            name, [match[f'c{i}'].upper() for i in range(1, 6)])
        records.append(
            f'    <record id="theme_preset_{name.replace("-", "_")}" '
            f'model="website_api.theme_preset">\n'
            f'        <field name="name">{escape(name)}</field>\n'
            f'        <field name="sequence">{sequence}</field>\n'
            f'        <field name="tokens_json" eval="'
            f'{escape(repr(json.dumps(tokens)))}"/>\n'
            f'    </record>')
    if len(records) < 10:
        sys.exit(f'only {len(records)} explicit palettes found - '
                 'the SCSS format probably changed; fix the regex, do not ship')
    print('<?xml version="1.0" encoding="utf-8"?>')
    print('<!-- GENERATED by tools/extract_theme_presets.py. Do not hand-edit;')
    print('     rerun the extractor against the Odoo checkout and diff. -->')
    print('<odoo>')
    print('\n'.join(records))
    print('</odoo>')


if __name__ == '__main__':
    main(sys.argv[1])
```

- [ ] **Step 2: Run it and eyeball the output**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/odoo-addon/website_api/tools" && python3 extract_theme_presets.py /Users/hacenemeziani/Documents/github/odoo19/server/addons/website > ../data/theme_presets.xml && grep -c '<record' ../data/theme_presets.xml && head -12 ../data/theme_presets.xml
```

Expected: a record count ≥ 10 (the `default-light-*` family alone is 14) and
well-formed XML. Spot-check `default-light-1` carries `#7ED1ED`.

- [ ] **Step 3: Wire into the manifest**

In `__manifest__.py`, add `'data/theme_presets.xml',` to the `data` list
after `'data/ir_cron.xml',`. NOT noupdate: upstream palette refreshes should
reach existing databases on `-u` (spec section 3).

- [ ] **Step 4: Run the full theme test file**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestThemeTokens,/website_api:TestThemeModel --stop-after-init
```

Expected: 0 failed — the two preset tests from Task 2 now pass.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/tools/extract_theme_presets.py odoo-addon/website_api/data/theme_presets.xml odoo-addon/website_api/__manifest__.py && git commit -m "feat: seed theme presets extracted from Odoo's own palettes"
```

---

### Task 4: The theme API

**Files:**
- Create: `odoo-addon/website_api/controllers/theme.py`
- Modify: `odoo-addon/website_api/controllers/__init__.py`
- Test: `odoo-addon/website_api/tests/test_theme.py`

- [ ] **Step 1: Write the failing tests**

Append to `odoo-addon/website_api/tests/test_theme.py`:

```python
from .test_content_common import ContentCase


@tagged('post_install', '-at_install')
class TestThemeApi(ContentCase):
    """HTTP layer. ContentCase brings the editor + portal fixture users and
    the api_json helper with CSRF seeding."""

    def _current_website_theme(self):
        website = self.env['website'].get_current_website()
        return self.env['website_api.theme'].search(
            [('website_id', '=', website.id)], limit=1)

    def test_public_get_returns_default_when_no_record(self):
        self._current_website_theme().unlink()
        data = self.url_open('/api/v1/theme').json()['data']
        self.assertEqual(data['tokens']['palette_name'], 'default-light-1')
        self.assertEqual(data['version'], 0)

    def test_public_get_returns_published_not_draft(self):
        from ..utils import theme_tokens
        website = self.env['website'].get_current_website()
        self._current_website_theme().unlink()
        draft = dict(theme_tokens.DEFAULT_THEME, palette_name='draft-only')
        draft['colors'] = dict(draft['colors'], **{'o-color-1': '#111111'})
        self.env['website_api.theme'].create({
            'website_id': website.id, 'draft_json': draft})
        data = self.url_open('/api/v1/theme').json()['data']
        # Nothing published yet -> the default, never the draft.
        self.assertEqual(data['tokens']['palette_name'], 'default-light-1')

    def test_public_get_is_cacheable(self):
        # ISR consumes this; a no-store here would silently disable the
        # entire theme cache. Pin the ABSENCE of the header.
        response = self.url_open('/api/v1/theme')
        self.assertNotIn('no-store',
                         response.headers.get('Cache-Control', ''))

    def test_composer_get_requires_editor(self):
        # Non-vacuous denial: assert the CODE, not just a status that a
        # missing cookie could also produce.
        response = self.url_open('/api/v1/composer/theme')
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open('/api/v1/composer/theme')
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'forbidden')

    def test_composer_roundtrip_draft_publish(self):
        from ..utils import theme_tokens
        self.login('content-editor@example.com', 'editor123456')
        payload = dict(theme_tokens.DEFAULT_THEME)
        payload['colors'] = dict(payload['colors'], **{'o-color-1': '#123456'})
        put = self.api_json('/api/v1/composer/theme', {'tokens': payload},
                            method='PUT')
        self.assertEqual(put.status_code, 200, put.text)

        got = self.url_open('/api/v1/composer/theme').json()['data']
        self.assertEqual(got['draft']['colors']['o-color-1'], '#123456')
        self.assertGreaterEqual(len(got['presets']), 10)

        publish = self.api_json('/api/v1/composer/theme/publish', {})
        self.assertEqual(publish.status_code, 200, publish.text)
        public = self.url_open('/api/v1/theme').json()['data']
        self.assertEqual(public['tokens']['colors']['o-color-1'], '#123456')

    def test_put_rejects_invalid_tokens_with_422(self):
        from ..utils import theme_tokens
        self.login('content-editor@example.com', 'editor123456')
        payload = dict(theme_tokens.DEFAULT_THEME)
        payload['fonts'] = {'body': 'Papyrus', 'headings': 'Inter'}
        response = self.api_json('/api/v1/composer/theme',
                                 {'tokens': payload}, method='PUT')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'unprocessable')
```

Check `tests/test_content_common.py` for the exact editor fixture login
(`content-editor@example.com` / `editor123456` is the composer suite's; if it
differs, use what `ContentCase` actually creates — do not add a new fixture).

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf --test-enable --test-tags /website_api:TestThemeApi --stop-after-init
```

Expected: FAIL — 404s (routes do not exist).

- [ ] **Step 3: Write the controller**

Create `odoo-addon/website_api/controllers/theme.py`:

```python
"""Theme read + composer endpoints.

GET /api/v1/theme is ISR MATERIAL: cacheable, save_session=False, purged by
the 'theme' tag the model enqueues on publish. The composer routes are
no-store and editor-gated, exactly like controllers/composer.py.
"""

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint, require_editor
from ..utils.body import json_body
from ..utils.response import ApiError, success
from ..utils import theme_tokens

NO_STORE = [('Cache-Control', 'private, no-store')]


def _theme_record():
    website = request.env['website'].get_current_website()
    # sudo: infrastructure read of a record the public has no ACL row for -
    # the serializer below exposes ONLY the published tokens, same category
    # as ir.config_parameter reads.
    return request.env['website_api.theme'].sudo().search(
        [('website_id', '=', website.id)], limit=1), website


class ThemeController(http.Controller):

    @http.route('/api/v1/theme', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def theme(self, **kwargs):
        record, _website = _theme_record()
        return success({
            'tokens': theme_tokens.sanitize_published(
                record.published_json if record else None),
            'version': record.published_version if record else 0,
        })

    @http.route('/api/v1/composer/theme', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    @require_editor
    def composer_get(self, **kwargs):
        record, _website = _theme_record()
        presets = request.env['website_api.theme_preset'].search([])
        return success({
            'draft': (record.draft_json if record and record.draft_json
                      else theme_tokens.DEFAULT_THEME),
            'published': theme_tokens.sanitize_published(
                record.published_json if record else None),
            'version': record.published_version if record else 0,
            'presets': [{'name': preset.name, 'tokens': preset.tokens_json}
                        for preset in presets],
        }, headers=NO_STORE)

    @http.route('/api/v1/composer/theme', type='http', auth='public',
                methods=['PUT'], csrf=False)
    @api_endpoint()
    @require_editor
    def composer_put(self, **kwargs):
        body = json_body()
        tokens = body.get('tokens')
        record, website = _theme_record()
        # validate_tokens raises ValidationError -> the guard maps it to
        # 422 unprocessable; no manual handling needed.
        theme_tokens.validate_tokens(tokens)
        if record:
            record.write({'draft_json': tokens})
        else:
            request.env['website_api.theme'].sudo().create({
                'website_id': website.id, 'draft_json': tokens})
        return success({'saved': True}, headers=NO_STORE)

    @http.route('/api/v1/composer/theme/publish', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def composer_publish(self, **kwargs):
        record, website = _theme_record()
        if not record:
            record = request.env['website_api.theme'].sudo().create(
                {'website_id': website.id})
        record.action_publish()
        return success({'version': record.published_version},
                       headers=NO_STORE)
```

Add `from . import theme` to `controllers/__init__.py`.

**Why `sudo()` on the record everywhere:** editors have ACL rows, but the
PUBLIC GET must read the record with no public ACL at all, and the editor
create path must not depend on `create` rights the editor row grants
anyway. The controller serialises only validated token documents — the same
envelope-not-record posture as `block_page` drafts. The editor-gated writes
are authorised by `@require_editor`, not the ORM.

- [ ] **Step 4: Run to verify it passes**

Same command. Expected: `7 tests, 0 failed`. Then the whole file:

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf --test-enable --test-tags /website_api:TestThemeTokens,/website_api:TestThemeModel,/website_api:TestThemeApi --stop-after-init
```

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/controllers/theme.py odoo-addon/website_api/controllers/__init__.py odoo-addon/website_api/tests/test_theme.py && git commit -m "feat: theme API - public tokens read, composer draft/publish"
```

---

# Phase B — Next.js

### Task 5: The Zod twin and the contrast helper

**Files:**
- Create: `nextjs-app/lib/theme.ts`, `nextjs-app/lib/theme.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `nextjs-app/lib/theme.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_THEME,
  parseTheme,
  resolveCssVariables,
  type ThemeTokens,
} from './theme';

const valid: ThemeTokens = structuredClone(DEFAULT_THEME);

test('a valid document parses to itself', () => {
  assert.deepEqual(parseTheme(valid), valid);
});

test('anything invalid fails CLOSED to the default theme', () => {
  // The read-side posture: a bad theme must render the default, never
  // crash a page or half-apply. Mirrors utils/theme_tokens.py, which is
  // strict on write so this branch is unreachable in practice.
  for (const bad of [
    null,
    undefined,
    [],
    'theme',
    { ...valid, colors: { ...valid.colors, 'o-color-1': 'purple' } },
    { ...valid, fonts: { body: 'Papyrus', headings: 'Inter' } },
    { ...valid, layout: { ...valid.layout, header: 'hamburger' } },
    { ...valid, buttons: { ...valid.buttons, radius: '3px' } },
  ]) {
    assert.deepEqual(parseTheme(bad), DEFAULT_THEME);
  }
});

test('css variables carry the palette and resolve references', () => {
  const vars = resolveCssVariables(valid);
  assert.equal(vars['--o-color-1'], valid.colors['o-color-1']);
  // cc4's bg is the reference 'o-color-1' — resolved to the hex, because
  // CSS cannot chase our token indirection.
  assert.equal(vars['--o-cc4-bg'], valid.colors['o-color-1']);
});

test('omitted combination text derives by contrast', () => {
  const dark = structuredClone(valid);
  dark.colors['o-color-4'] = '#111111'; // cc1 bg -> near-black
  const darkVars = resolveCssVariables(dark);
  assert.equal(darkVars['--o-cc1-text'], '#FFFFFF');

  const light = structuredClone(valid);
  light.colors['o-color-4'] = '#FAFAFA';
  const lightVars = resolveCssVariables(light);
  assert.equal(lightVars['--o-cc1-text'], '#111827');
});

test('font and button tokens are emitted', () => {
  const vars = resolveCssVariables(valid);
  assert.equal(vars['--theme-radius'], valid.buttons.radius);
  assert.ok(vars['--theme-font-body'].includes('--font-inter'));
  assert.ok(vars['--theme-font-headings'].includes('--font-inter-tight'));
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsx --test lib/theme.test.ts
```

Expected: FAIL — cannot resolve `./theme`.

- [ ] **Step 3: Write lib/theme.ts**

```ts
import { z } from 'zod';

/**
 * The theme token document — Zod twin of utils/theme_tokens.py.
 *
 * Python is STRICT on write; this side FAILS CLOSED on read: anything that
 * does not parse renders DEFAULT_THEME, never a broken page. Change one,
 * change the other. `.strict()` everywhere for the same reason the Python
 * side rejects unknown keys — silent divergence is the failure mode.
 */

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const colorRef = z.enum(['o-color-1', 'o-color-2', 'o-color-3', 'o-color-4', 'o-color-5']);
const ccValue = z.union([colorRef, hex]).nullish();

export const FONTS = [
  'SYSTEM_FONTS', 'Roboto', 'Open Sans', 'Source Sans Pro', 'Raleway',
  'Noto Serif', 'Arvo', 'Inter Tight', 'Inter',
] as const;

const combination = z.object({
  bg: ccValue, text: ccValue, headings: ccValue, link: ccValue,
  btn_primary: ccValue, btn_secondary: ccValue,
}).strict();

const themeSchema = z.object({
  schema_version: z.literal(1),
  palette_name: z.string(),
  colors: z.object({
    'o-color-1': hex, 'o-color-2': hex, 'o-color-3': hex,
    'o-color-4': hex, 'o-color-5': hex,
  }).strict(),
  combinations: z.object({
    cc1: combination, cc2: combination, cc3: combination,
    cc4: combination, cc5: combination,
  }).strict(),
  fonts: z.object({
    body: z.enum(FONTS), headings: z.enum(FONTS),
  }).strict(),
  layout: z.object({
    header: z.enum(['default', 'centered', 'minimal']),
    footer: z.enum(['descriptive', 'centered', 'minimal']),
    menu_cc: z.number().int().min(1).max(5),
    footer_cc: z.number().int().min(1).max(5),
  }).strict(),
  buttons: z.object({
    primary_style: z.enum(['fill', 'outline', 'flat']),
    secondary_style: z.enum(['fill', 'outline', 'flat']),
    radius: z.enum(['0', '0.25rem', '0.5rem', '2rem']),
  }).strict(),
}).strict();

export type ThemeTokens = z.infer<typeof themeSchema>;

export const DEFAULT_THEME: ThemeTokens = {
  schema_version: 1,
  palette_name: 'default-light-1',
  colors: {
    'o-color-1': '#7ED1ED', 'o-color-2': '#FDE5C1',
    'o-color-3': '#FFFBF6', 'o-color-4': '#FFFFFF',
    'o-color-5': '#384347',
  },
  combinations: {
    cc1: { bg: 'o-color-4' }, cc2: { bg: 'o-color-3' },
    cc3: { bg: 'o-color-2' }, cc4: { bg: 'o-color-1' },
    cc5: { bg: 'o-color-5' },
  },
  fonts: { body: 'Inter', headings: 'Inter Tight' },
  layout: { header: 'default', footer: 'descriptive', menu_cc: 1, footer_cc: 1 },
  buttons: { primary_style: 'fill', secondary_style: 'outline', radius: '0.5rem' },
};

export function parseTheme(document: unknown): ThemeTokens {
  const parsed = themeSchema.safeParse(document);
  return parsed.success ? parsed.data : DEFAULT_THEME;
}

/** WCAG-ish relative luminance; enough to pick dark-on-light vs light-on-dark. */
function luminance(hexColor: string): number {
  const value = parseInt(hexColor.slice(1), 16);
  const [r, g, b] = [value >> 16 & 255, value >> 8 & 255, value & 255]
    .map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contrastText = (bg: string) => (luminance(bg) > 0.4 ? '#111827' : '#FFFFFF');

/** next/font variable names — must match lib/fonts.ts declarations. */
const FONT_VAR: Record<(typeof FONTS)[number], string> = {
  SYSTEM_FONTS: 'system-ui, sans-serif',
  Roboto: 'var(--font-roboto), sans-serif',
  'Open Sans': 'var(--font-open-sans), sans-serif',
  'Source Sans Pro': 'var(--font-source-sans), sans-serif',
  Raleway: 'var(--font-raleway), sans-serif',
  'Noto Serif': 'var(--font-noto-serif), serif',
  Arvo: 'var(--font-arvo), serif',
  'Inter Tight': 'var(--font-inter-tight), sans-serif',
  Inter: 'var(--font-inter), sans-serif',
};

/**
 * Flatten tokens into the CSS variable set the layout emits on <html> and
 * the editor preview reuses — the ONE shared derivation the spec requires.
 */
export function resolveCssVariables(theme: ThemeTokens): Record<string, string> {
  const resolve = (value: string | null | undefined): string | null =>
    value == null ? null : value.startsWith('#') ? value : theme.colors[value as keyof typeof theme.colors];

  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(theme.colors)) vars[`--${key}`] = value;

  for (const cc of ['cc1', 'cc2', 'cc3', 'cc4', 'cc5'] as const) {
    const combo = theme.combinations[cc];
    const bg = resolve(combo.bg) ?? theme.colors['o-color-4'];
    const derivedText = contrastText(bg);
    vars[`--o-${cc}-bg`] = bg;
    vars[`--o-${cc}-text`] = resolve(combo.text) ?? derivedText;
    vars[`--o-${cc}-headings`] = resolve(combo.headings) ?? derivedText;
    vars[`--o-${cc}-link`] = resolve(combo.link) ?? theme.colors['o-color-1'];
    vars[`--o-${cc}-btn-primary`] = resolve(combo.btn_primary) ?? theme.colors['o-color-1'];
    vars[`--o-${cc}-btn-secondary`] = resolve(combo.btn_secondary) ?? theme.colors['o-color-2'];
  }

  vars['--theme-font-body'] = FONT_VAR[theme.fonts.body];
  vars['--theme-font-headings'] = FONT_VAR[theme.fonts.headings];
  vars['--theme-radius'] = theme.buttons.radius;
  return vars;
}
```

- [ ] **Step 4: Run to verify it passes**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsx --test lib/theme.test.ts && npx tsc --noEmit
```

Expected: all tests pass; no type errors. (`zod` is already a dependency —
`lib/blocks.ts` uses it.)

- [ ] **Step 5: Commit**

```bash
git add nextjs-app/lib/theme.ts nextjs-app/lib/theme.test.ts && git commit -m "feat: theme token twin - fail-closed parse + the shared CSS-variable derivation"
```

---

### Task 6: Fonts, the ThemeStyle emitter, and chrome variants

**Files:**
- Create: `nextjs-app/lib/fonts.ts`, `nextjs-app/components/ThemeStyle.tsx`, `nextjs-app/components/chrome/SiteHeader.tsx`
- Modify: `nextjs-app/app/layout.tsx`, `nextjs-app/components/SiteFooter.tsx`, `nextjs-app/app/globals.css`

- [ ] **Step 1: The font registry**

Create `nextjs-app/lib/fonts.ts`:

```ts
/**
 * The nine Odoo theme fonts, declared once at build time.
 *
 * next/font REQUIRES literal font calls (it subsets at build), so a dynamic
 * "load whatever the theme says" is impossible — the closed list is what
 * makes theming buildable at all. `preload: false` on every one: the
 * variables are all attached to <html>, but only the two families the
 * theme's CSS actually uses get fetched by the browser. display:'swap'
 * keeps text visible during the load.
 *
 * SYSTEM_FONTS has no entry: it maps to a plain font stack in
 * lib/theme.ts's FONT_VAR and loads nothing.
 */
import {
  Arvo, Inter, Inter_Tight, Noto_Serif, Open_Sans, Raleway, Roboto,
  Source_Sans_3,
} from 'next/font/google';

const shared = { subsets: ['latin'] as const, display: 'swap' as const, preload: false };

const roboto = Roboto({ ...shared, weight: ['300', '400', '700'], variable: '--font-roboto' });
const openSans = Open_Sans({ ...shared, variable: '--font-open-sans' });
// Google renamed Source Sans Pro -> Source Sans 3; Odoo's list predates it.
const sourceSans = Source_Sans_3({ ...shared, variable: '--font-source-sans' });
const raleway = Raleway({ ...shared, variable: '--font-raleway' });
const notoSerif = Noto_Serif({ ...shared, variable: '--font-noto-serif' });
const arvo = Arvo({ ...shared, weight: ['400', '700'], variable: '--font-arvo' });
const interTight = Inter_Tight({ ...shared, variable: '--font-inter-tight' });
const inter = Inter({ ...shared, variable: '--font-inter' });

/** Join of every font variable class — applied to <html> unconditionally. */
export const fontVariableClasses = [
  roboto, openSans, sourceSans, raleway, notoSerif, arvo, interTight, inter,
].map((font) => font.variable).join(' ');
```

- [ ] **Step 2: The ThemeStyle emitter**

Create `nextjs-app/components/ThemeStyle.tsx`:

```tsx
import { draftMode } from 'next/headers';

import { odooFetch } from '@/lib/odoo';
import { parseTheme, resolveCssVariables, type ThemeTokens } from '@/lib/theme';

/**
 * Fetches the theme and returns the CSS-variable declarations for <html>.
 *
 * Published path: ISR-cached, tagged 'theme' — the tag a publish enqueues
 * through the outbox, so every page (this fetch is part of all of them)
 * purges on a theme publish.
 *
 * Draft Mode: the editor preview session sees the DRAFT tokens, no-store,
 * with the session forwarded so @require_editor authorises it. Errors fall
 * back to the published theme — a broken draft must not break preview
 * navigation, and parseTheme already fails closed beneath that.
 */
export async function themeStyle(): Promise<{ style: Record<string, string>; tokens: ThemeTokens }> {
  let document: unknown = null;
  const { isEnabled } = await draftMode();
  if (isEnabled) {
    try {
      const draft = await odooFetch<{ draft: unknown }>(
        '/api/v1/composer/theme', { forwardSession: true });
      document = draft.draft;
    } catch {
      document = null; // fall through to published below
    }
  }
  if (document == null) {
    const published = await odooFetch<{ tokens: unknown }>(
      '/api/v1/theme', { tags: ['theme'], revalidate: 3600 });
    document = published.tokens;
  }
  const tokens = parseTheme(document);
  return { style: resolveCssVariables(tokens), tokens };
}
```

Check `lib/odoo.ts`'s actual option names before wiring (`forwardSession`,
`tags`, `revalidate` — the portal and content libs show the exact signature);
adjust the two calls to match, not the other way round.

- [ ] **Step 3: Header and footer variants**

Create `nextjs-app/components/chrome/SiteHeader.tsx` — the existing header
JSX from `app/layout.tsx` moves here as the `default` variant, plus two
variants, all reading theme variables:

```tsx
import Link from 'next/link';

import MiniCart from '@/components/MiniCart';
import type { ThemeTokens } from '@/lib/theme';

/**
 * The three header variants (spec: modelled on Odoo's template_header_default
 * / _boxed-centered / _minimal). All links keep prefetch={false} — layout
 * links are in every page's viewport and a prefetching one hangs networkidle
 * (the CLAUDE.md gotcha); that rule applies to every variant equally.
 */

const NAV = [
  { href: '/shop', label: 'Products', testid: 'nav-shop' },
  { href: '/blog', label: 'Blog', testid: 'nav-blog' },
  { href: '/events', label: 'Events', testid: 'nav-events' },
] as const;

function NavLinks({ className }: { className?: string }) {
  return (
    <>
      {NAV.map((item) => (
        <Link key={item.href} href={item.href} prefetch={false}
          className={className ?? 'opacity-80 transition hover:opacity-100'}
          data-testid={item.testid}>
          {item.label}
        </Link>
      ))}
    </>
  );
}

export default function SiteHeader({ tokens }: { tokens: ThemeTokens }) {
  const cc = tokens.layout.menu_cc;
  const style = {
    backgroundColor: `var(--o-cc${cc}-bg)`,
    color: `var(--o-cc${cc}-text)`,
  } as React.CSSProperties;
  const variant = tokens.layout.header;

  if (variant === 'centered') {
    return (
      <header className="sticky top-0 z-40 border-b border-black/10" style={style} data-testid="site-header" data-variant="centered">
        <div className="mx-auto flex w-full max-w-7xl flex-col items-center gap-2 px-4 py-3.5">
          <Link href="/" prefetch={false} className="text-lg font-semibold tracking-tight">Shop</Link>
          <nav className="flex items-center gap-6 text-sm">
            <NavLinks />
            <MiniCart />
            <Link href="/login" prefetch={false} data-testid="nav-login">Sign in</Link>
          </nav>
        </div>
      </header>
    );
  }
  if (variant === 'minimal') {
    return (
      <header className="sticky top-0 z-40" style={style} data-testid="site-header" data-variant="minimal">
        <div className="mx-auto flex w-full max-w-7xl items-center justify-between px-4 py-2 text-sm">
          <Link href="/" prefetch={false} className="font-semibold">Shop</Link>
          <nav className="flex items-center gap-4">
            <NavLinks />
            <MiniCart />
            <Link href="/login" prefetch={false} data-testid="nav-login">Sign in</Link>
          </nav>
        </div>
      </header>
    );
  }
  return (
    <header className="sticky top-0 z-40 border-b border-black/10 backdrop-blur" style={style} data-testid="site-header" data-variant="default">
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        <Link href="/" prefetch={false} className="text-lg font-semibold tracking-tight">Shop</Link>
        <nav className="flex items-center gap-4 text-sm sm:gap-6">
          <NavLinks />
          <MiniCart />
          <Link href="/login" prefetch={false} data-testid="nav-login">Sign in</Link>
        </nav>
      </div>
    </header>
  );
}
```

Modify `components/SiteFooter.tsx` the same way: accept
`{ tokens: ThemeTokens }`, keep the current markup as the `descriptive`
variant, add `centered` (stacked, centre-aligned) and `minimal` (single
row: copyright + nav), all styled from `--o-cc<footer_cc>-*` variables and
carrying `data-testid="site-footer" data-variant={...}`.

- [ ] **Step 4: Wire the layout**

Modify `app/layout.tsx`:

```tsx
import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import CartProvider from "@/components/CartProvider";
import SiteHeader from "@/components/chrome/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import ThemeStyleNote from "@/components/ThemeStyle"; // themeStyle() helper import
import { themeStyle } from "@/components/ThemeStyle";
import { fontVariableClasses } from "@/lib/fonts";

export const metadata: Metadata = {
  title: { default: "Shop", template: "%s · Shop" },
  description: "Storefront",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const { style, tokens } = await themeStyle();
  return (
    <html lang="en" className={`${fontVariableClasses} h-full antialiased`}
      style={style as React.CSSProperties}>
      <body className="min-h-full flex flex-col">
        <CartProvider>
          <SiteHeader tokens={tokens} />
          {children}
          <SiteFooter tokens={tokens} />
        </CartProvider>
      </body>
    </html>
  );
}
```

(Drop the Geist imports; the `ThemeStyleNote` line above is illustrative of
the import cleanup — only `themeStyle` is imported.) In `app/globals.css`,
replace the font mapping and add the semantic bridge:

```css
@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-brand: var(--o-color-1);
  --color-surface: var(--o-cc2-bg);
  --color-oncc1: var(--o-cc1-text);
  --font-sans: var(--theme-font-body);
  --font-heading: var(--theme-font-headings);
  --radius-theme: var(--theme-radius);
}

:root {
  --background: var(--o-cc1-bg, #ffffff);
  --foreground: var(--o-cc1-text, #171717);
}

body { font-family: var(--theme-font-body, system-ui, sans-serif); }
h1, h2, h3, h4 { font-family: var(--theme-font-headings, inherit); }
```

Remove the old `--brand` block and the `prefers-color-scheme` override of
`--background`/`--foreground` (the theme owns those now; dark palettes come
from picking a dark preset, which is Odoo's model too).

- [ ] **Step 5: Build and eyeball**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf &
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit && rm -rf .next/cache && npm run build
```

Expected: clean build; `/` prerenders. `curl -s localhost:3100/ | grep -o 'style="[^"]*o-color-1[^"]*"' | head -1` after `next start` shows the emitted variables.

- [ ] **Step 6: Commit**

```bash
git add nextjs-app/lib/fonts.ts nextjs-app/components/ThemeStyle.tsx nextjs-app/components/chrome/SiteHeader.tsx nextjs-app/components/SiteFooter.tsx nextjs-app/app/layout.tsx nextjs-app/app/globals.css && git commit -m "feat: theme-driven layout - CSS variables, nine-font registry, chrome variants"
```

---

### Task 7: The component sweep

**Files (all Modify):** `components/blocks/*.tsx` (all 13 + index), `components/AddToCartIsland.tsx`, `components/checkout/*.tsx`, `components/portal/DocumentTable.tsx`, `app/account/**/page.tsx` — every file the grep below lists.

- [ ] **Step 1: Inventory the hardcoded colors**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && grep -rln "neutral-900\|neutral-100\|bg-white\|text-brand\|bg-brand\|rounded-full\|rounded-xl" components/ app/ --include="*.tsx" | sort
```

The output is the sweep's checklist — paste it into the working notes and
tick files off. Structural classes (spacing, grid, borders-for-layout) stay;
ONLY colour, font-family and radius move to theme tokens (spec section 5).

- [ ] **Step 2: Apply the substitution rules**

| Was | Becomes | Why |
|---|---|---|
| `bg-neutral-900 text-white` on primary buttons | `.btn-theme-primary` (defined below) | button style + radius are theme tokens |
| `bg-white`/`bg-neutral-50` section backgrounds in blocks | `style={{backgroundColor: 'var(--o-cc1-bg)'}}` or `-cc2-` for alternating sections | Odoo's cc system |
| `text-neutral-900` headings inside themed sections | `style={{color: 'var(--o-cc1-headings)'}}` | derived contrast |
| `text-brand` / `bg-brand` | keep — `--color-brand` now maps to `--o-color-1` in globals.css, so these RETHEME FOR FREE | no edit needed |
| `rounded-full`/`rounded-xl` on BUTTONS only | `rounded-[var(--theme-radius)]` | radius token; card radii stay |
| `dark:` colour variants in swept files | remove | dark is a palette choice now, not a media query |

Add the shared button classes to `app/globals.css`:

```css
.btn-theme-primary {
  border-radius: var(--theme-radius);
  background: var(--o-cc1-btn-primary);
  color: #fff;
  border: 1px solid var(--o-cc1-btn-primary);
}
.btn-theme-primary:hover { filter: brightness(0.92); }
[data-btn-primary-style='outline'] .btn-theme-primary,
.btn-theme-primary[data-style='outline'] {
  background: transparent;
  color: var(--o-cc1-btn-primary);
}
[data-btn-primary-style='flat'] .btn-theme-primary,
.btn-theme-primary[data-style='flat'] { border-color: transparent; background: transparent; color: var(--o-cc1-btn-primary); }
.btn-theme-secondary {
  border-radius: var(--theme-radius);
  background: var(--o-cc1-btn-secondary);
  color: var(--o-cc1-text);
  border: 1px solid var(--o-cc1-btn-secondary);
}
[data-btn-secondary-style='outline'] .btn-theme-secondary,
.btn-theme-secondary[data-style='outline'] {
  background: transparent;
  color: var(--o-cc1-btn-secondary);
}
[data-btn-secondary-style='flat'] .btn-theme-secondary,
.btn-theme-secondary[data-style='flat'] { border-color: transparent; background: transparent; color: var(--o-cc1-btn-secondary); }
```

The layout sets independent `data-btn-primary-style` and
`data-btn-secondary-style` attributes on `<body>` so each fill/outline/flat
choice applies without touching each button's JSX twice.

Work file-by-file from the Step 1 inventory; keep every `data-testid`
untouched (the e2e suite keys on them). Checkout's payment button and the
portal tables use `.btn-theme-primary` / cc variables exactly like blocks —
the spec includes those surfaces.

- [ ] **Step 3: Verify no hardcoded palette survives in swept files, then full e2e**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && grep -rn "bg-neutral-9\|text-neutral-9.*heading\|dark:bg-neutral" components/blocks/ | head
lsof -ti :3100 | xargs kill 2>/dev/null; npm run test:e2e
```

Expected: no survivors in blocks; the FULL e2e suite green — this is the
step most likely to break existing specs, fix forward here, do not defer.

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/components nextjs-app/app && git commit -m "refactor: colour, font and radius read theme tokens across blocks, chrome, checkout, portal"
```

---

### Task 8: The editor Theme tab

**Files:**
- Create: `nextjs-app/components/editor/ThemePanel.tsx`, `nextjs-app/app/editor/theme/page.tsx`
- Modify: `nextjs-app/lib/composer.ts`, `nextjs-app/app/editor/page.tsx`

- [ ] **Step 1: Extend lib/composer.ts**

Read the file first and follow its exact fetch/error conventions, then add:

```ts
import { parseTheme, type ThemeTokens } from '@/lib/theme';

export type ThemePreset = { name: string; tokens: ThemeTokens };

export async function getComposerTheme(): Promise<{
  draft: ThemeTokens; published: ThemeTokens; version: number; presets: ThemePreset[];
}> {
  const data = await apiCall<{
    draft: unknown; published: unknown; version: number;
    presets: { name: string; tokens: unknown }[];
  }>('/api/v1/composer/theme');
  return {
    draft: parseTheme(data.draft),
    published: parseTheme(data.published),
    version: data.version,
    presets: data.presets.map((preset) => ({
      name: preset.name, tokens: parseTheme(preset.tokens) })),
  };
}

export function putComposerTheme(tokens: ThemeTokens) {
  return apiCall('/api/v1/composer/theme', {
    method: 'PUT', body: JSON.stringify({ tokens }) });
}

export function publishComposerTheme() {
  return apiCall<{ version: number }>('/api/v1/composer/theme/publish', {
    method: 'POST', body: '{}' });
}
```

(`apiCall` is `lib/api.ts`'s browser client — the same one the page editor
uses; it already carries CSRF + session.)

- [ ] **Step 2: The panel**

Create `nextjs-app/components/editor/ThemePanel.tsx` — a client component
mirroring EditorShell's save/publish rhythm (read EditorShell.tsx's debounce
and status-line pattern and reuse it rather than inventing one):

```tsx
'use client';

/**
 * The composer Theme tab.
 *
 * Preset gallery -> clicking COPIES the preset's tokens into the draft
 * (configurator semantics: provenance in palette_name, never a live link).
 * Customise panel edits the copy. Save = PUT draft (debounced like the page
 * editor); Publish = POST publish. Preview: the draft is rendered onto this
 * page's own swatch strip via resolveCssVariables - the same derivation the
 * public layout uses, which is what makes the preview honest.
 */

import { useEffect, useRef, useState } from 'react';

import {
  getComposerTheme, publishComposerTheme, putComposerTheme,
  type ThemePreset,
} from '@/lib/composer';
import {
  DEFAULT_THEME, FONTS, resolveCssVariables, type ThemeTokens,
} from '@/lib/theme';

const COLOR_KEYS = ['o-color-1', 'o-color-2', 'o-color-3', 'o-color-4', 'o-color-5'] as const;

export default function ThemePanel() {
  const [draft, setDraft] = useState<ThemeTokens | null>(null);
  const [presets, setPresets] = useState<ThemePreset[]>([]);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState('');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    getComposerTheme().then((data) => {
      setDraft(data.draft); setPresets(data.presets); setVersion(data.version);
    }).catch(() => setStatus('Failed to load the theme'));
  }, []);

  function update(next: ThemeTokens) {
    setDraft(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try { await putComposerTheme(next); setStatus('Saved'); }
      catch (error) { setStatus(error instanceof Error ? error.message : 'Save failed'); }
    }, 600);
  }

  if (!draft) return <p className="p-8 text-sm">Loading…</p>;
  const preview = resolveCssVariables(draft);

  return (
    <div className="mx-auto max-w-4xl p-6" data-testid="theme-panel">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Theme</h1>
        <div className="flex items-center gap-3 text-sm">
          <span data-testid="theme-status">{status}</span>
          <span className="opacity-60">v{version}</span>
          <button type="button" data-testid="theme-publish"
            className="rounded-full bg-black px-4 py-2 text-white"
            onClick={async () => {
              try {
                await putComposerTheme(draft);
                const result = await publishComposerTheme();
                setVersion(result.version); setStatus('Published');
              } catch (error) {
                setStatus(error instanceof Error ? error.message : 'Publish failed');
              }
            }}>
            Publish
          </button>
        </div>
      </div>

      {/* Live swatch strip driven by the SAME derivation the site uses. */}
      <div className="mt-6 flex gap-2" data-testid="theme-preview" style={preview as React.CSSProperties}>
        {(['cc1', 'cc2', 'cc3', 'cc4', 'cc5'] as const).map((cc) => (
          <div key={cc} className="flex h-16 flex-1 items-center justify-center rounded text-xs"
            style={{ background: `var(--o-${cc}-bg)`, color: `var(--o-${cc}-text)` }}>
            {cc}
          </div>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Presets</h2>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="theme-presets">
        {presets.map((preset) => (
          <button key={preset.name} type="button" data-testid={`preset-${preset.name}`}
            className="rounded border border-black/10 p-2 text-left text-xs hover:border-black/40"
            onClick={() => update(structuredClone(preset.tokens))}>
            <span className="mb-2 flex gap-1">
              {COLOR_KEYS.map((key) => (
                <span key={key} className="h-4 w-4 rounded-sm border border-black/10"
                  style={{ background: preset.tokens.colors[key] }} />
              ))}
            </span>
            {preset.name}
          </button>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Colors</h2>
      <div className="mt-3 flex gap-4">
        {COLOR_KEYS.map((key) => (
          <label key={key} className="text-xs">
            {key}
            <input type="color" value={draft.colors[key]} data-testid={`color-${key}`}
              className="mt-1 block h-9 w-14"
              onChange={(changed) => update({
                ...draft, colors: { ...draft.colors, [key]: changed.target.value.toUpperCase() } })} />
          </label>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Fonts</h2>
      <div className="mt-3 flex gap-6">
        {(['body', 'headings'] as const).map((slot) => (
          <label key={slot} className="text-sm">
            {slot}
            <select value={draft.fonts[slot]} data-testid={`font-${slot}`}
              className="mt-1 block rounded border px-2 py-1"
              onChange={(changed) => update({
                ...draft, fonts: { ...draft.fonts, [slot]: changed.target.value as ThemeTokens['fonts'][typeof slot] } })}>
              {FONTS.map((font) => <option key={font}>{font}</option>)}
            </select>
          </label>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Layout</h2>
      <div className="mt-3 flex gap-6 text-sm">
        <label>Header
          <select value={draft.layout.header} data-testid="layout-header"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              layout: { ...draft.layout, header: changed.target.value as ThemeTokens['layout']['header'] } })}>
            {['default', 'centered', 'minimal'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>Footer
          <select value={draft.layout.footer} data-testid="layout-footer"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              layout: { ...draft.layout, footer: changed.target.value as ThemeTokens['layout']['footer'] } })}>
            {['descriptive', 'centered', 'minimal'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
      </div>

      <h2 className="mt-8 font-medium">Buttons</h2>
      <div className="mt-3 flex gap-6 text-sm">
        <label>Primary style
          <select value={draft.buttons.primary_style} data-testid="btn-primary-style"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              buttons: { ...draft.buttons, primary_style: changed.target.value as ThemeTokens['buttons']['primary_style'] } })}>
            {['fill', 'outline', 'flat'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>Radius
          <select value={draft.buttons.radius} data-testid="btn-radius"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              buttons: { ...draft.buttons, radius: changed.target.value as ThemeTokens['buttons']['radius'] } })}>
            {['0', '0.25rem', '0.5rem', '2rem'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: The route and the tab link**

Create `nextjs-app/app/editor/theme/page.tsx` following
`app/editor/page.tsx`'s auth/guard pattern EXACTLY (read it first — it
gates on the editor session and renders the denied screen otherwise), with
`<ThemePanel />` as the authorised body. Add a "Theme" link beside the page
list in `app/editor/page.tsx`'s chrome (`data-testid="editor-theme-link"`,
`prefetch={false}`).

- [ ] **Step 4: Typecheck + manual smoke**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit && npm run dev
```

Sign in as admin at `/login`, open `/editor/theme`: presets render with
swatches, picking one flips the preview strip, Publish bumps the version,
and the storefront restyles after the outbox cron (or immediately via
`drainRevalidationOutbox` in the console flow — the e2e does it properly).

- [ ] **Step 5: Commit**

```bash
git add nextjs-app/components/editor/ThemePanel.tsx nextjs-app/app/editor nextjs-app/lib/composer.ts && git commit -m "feat: composer Theme tab - presets, customise, publish"
```

---

# Phase C — e2e and the exit gate

### Task 9: e2e, suites, docs

**Files:**
- Create: `nextjs-app/e2e/theme.spec.ts`
- Modify: `docs/superpowers/specs/2026-08-01-website-themes-design.md` (reconciliation), `CLAUDE.md`, roadmap

- [ ] **Step 1: Write the e2e spec**

Create `nextjs-app/e2e/theme.spec.ts`:

```ts
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo, callKw, drainRevalidationOutbox,
  getConfigParam, setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

/**
 * The theming loop, end to end: pick a preset in the composer, publish,
 * the PUBLIC page's computed styles change; a draft alone changes nothing.
 * Asserts computed CSS values, never class names - the whole feature is
 * "the same markup, different variables".
 */

const ORIGINS_PARAM = 'website_api.allowed_origins';
const EDITOR_LOGIN = process.env.ODOO_LOGIN ?? 'admin';
const EDITOR_PASSWORD = process.env.ODOO_PASSWORD ?? 'admin';

let odoo: APIRequestContext;
let originalOrigins: string | false;
let themeIds: number[] = [];

async function signIn(page: Page, login: string, password: string) {
  await page.goto('/login');
  await page.getByTestId('login-input').fill(login);
  await page.getByTestId('password-input').fill(password);
  await page.getByTestId('login-submit').click();
  await expect.poll(() => page.evaluate(async () =>
    Boolean((await (await fetch('/api/v1/me', { cache: 'no-store', credentials: 'same-origin' })).json())?.data?.authenticated),
  ), { timeout: 15_000 }).toBe(true);
}

const headerBg = (page: Page) =>
  page.getByTestId('site-header').evaluate((el) => getComputedStyle(el).backgroundColor);

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);
  await setConfigParam(odoo, 'website_api.revalidate_url', `${BASE_URL}/api/revalidate`);
  // Start from NO theme record: the suite must find the default, and
  // teardown restores that state.
  themeIds = await callKw<number[]>(odoo, 'website_api.theme', 'search', [[]]);
  if (themeIds.length) await callKw(odoo, 'website_api.theme', 'unlink', [themeIds]);
});

test.afterAll(async () => {
  const ids = await callKw<number[]>(odoo, 'website_api.theme', 'search', [[]]);
  if (ids.length) await callKw(odoo, 'website_api.theme', 'unlink', [ids]);
  await drainRevalidationOutbox(odoo);
  await setConfigParam(odoo, ORIGINS_PARAM, originalOrigins === false ? null : originalOrigins);
  await odoo.dispose();
});

test('publishing a preset restyles the public site; a draft alone does not', async ({ page, browser }) => {
  await signIn(page, EDITOR_LOGIN, EDITOR_PASSWORD);
  await page.goto('/editor/theme');
  await expect(page.getByTestId('theme-panel')).toBeVisible();

  const anonymous = await browser.newContext();
  const publicPage = await anonymous.newPage();
  await publicPage.goto('/');
  const before = await headerBg(publicPage);

  // A DARK preset so the change is unmistakable in computed styles.
  await page.getByTestId('preset-default-light-2').click();
  await page.getByTestId('color-o-color-4').fill('#191a1e'); // cc1 bg -> dark
  await expect(page.getByTestId('theme-status')).toHaveText('Saved', { timeout: 10_000 });

  // Draft saved, NOT published: the public page must be unchanged.
  await publicPage.reload();
  expect(await headerBg(publicPage)).toBe(before);

  await page.getByTestId('theme-publish').click();
  await expect(page.getByTestId('theme-status')).toHaveText('Published');
  await drainRevalidationOutbox(odoo);

  await expect.poll(async () => {
    await publicPage.reload();
    return headerBg(publicPage);
  }, { timeout: 15_000 }).not.toBe(before);
  // rgb(25, 26, 30) is #191A1E - the value we set, resolved through the
  // cc derivation and served to an anonymous visitor.
  expect(await headerBg(publicPage)).toBe('rgb(25, 26, 30)');
  await anonymous.close();
});

test('the theme endpoints refuse non-editors', async ({ page }) => {
  const anonymous = await page.request.get('/api/v1/composer/theme');
  expect(anonymous.status()).toBe(401);
  const put = await page.request.put('/api/v1/composer/theme', {
    data: { tokens: {} } });
  expect([401, 403]).toContain(put.status());
});

test('the public theme read is cacheable and well-formed', async ({ request }) => {
  const response = await request.get('/api/v1/theme');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control'] ?? '').not.toContain('no-store');
  const body = await response.json();
  expect(body.data.tokens.colors['o-color-1']).toMatch(/^#[0-9A-F]{6}$/i);
});
```

- [ ] **Step 2: Run it**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf &
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && lsof -ti :3100 | xargs kill 2>/dev/null; npx playwright test e2e/theme.spec.ts
```

Expected: 3 passed. The publish test exercises the WHOLE loop: composer PUT
-> publish -> outbox -> revalidate webhook -> ISR purge -> anonymous render.

- [ ] **Step 3: The full exit gate**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf &
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && rm -rf .next/cache && lsof -ti :3100 | xargs kill 2>/dev/null; npm run test:e2e
```

Expected: both suites 0 failed (the API gained shapes — the cold cache
matters). Fix anything red before the docs step; the gate is the gate.

- [ ] **Step 4: Docs**

- Spec: record the three corrections from this plan's header under
  **Reconciliation resolutions**.
- `CLAUDE.md`: a `### Themes` subsection — the twin-validator pairing
  (`theme_tokens.py` / `lib/theme.ts`), the constant `theme` tag decision,
  `preload: false` on the nine fonts, and "colour/font/radius come from CSS
  variables; never reintroduce hardcoded `neutral-*` in themed surfaces".
- Roadmap: add the themes slice row with the final suite counts.

- [ ] **Step 5: Commit**

```bash
git add nextjs-app/e2e/theme.spec.ts docs CLAUDE.md && git commit -m "feat: theme e2e - the publish loop restyles the public site; docs closed"
```

---

## Self-review

**Spec coverage.** §2 token document → Tasks 1 & 5 (twins, key-for-key). §3
presets/extractor → Task 3 (explicit-only rule enforced by the `< 10` guard).
§4 model + four endpoints + ACL → Tasks 2 & 4. §5 rendering (variables,
fonts, sweep, variants, tag) → Tasks 6 & 7. §6 editor tab → Task 8. §7
testing → each task's tests + Task 9's gate. §8 exclusions: nothing here
implements them. Spec's `theme:<website_id>` tag and "plus page tags" are
AMENDED, not silently dropped — recorded in the header and written back in
Task 9's docs step.

**Placeholders.** Task 3 step 2 asks for an eyeball with concrete
expectations; Task 6's SiteFooter and Task 8's route page are specified by
pattern reference plus exact requirements rather than full transcription —
each names the file to copy the pattern from and the testids that must
exist. Everything else carries complete code.

**Type consistency.** `validate_tokens`/`sanitize_published`/`DEFAULT_THEME`
(Tasks 1→2→4); `parseTheme`/`resolveCssVariables`/`DEFAULT_THEME`/`FONTS`
(Tasks 5→6→8→9); `themeStyle()` consumed only in Task 6's layout;
`getComposerTheme`/`putComposerTheme`/`publishComposerTheme` (Task 8);
testids `theme-panel`, `theme-publish`, `theme-status`, `preset-<name>`,
`color-o-color-N`, `site-header` (Tasks 6/8 → 9) — all match.

**Known risk, named:** Task 7 is the widest diff (every themed surface) and
gates on the FULL e2e suite inside the task, not at the end — that is
deliberate, so breakage is found next to its cause.

"""The theme token document (v2) - validator and default.

Twin of nextjs-app/lib/theme.ts: Python is STRICT on write (raises
ValidationError), TypeScript FAILS CLOSED on read (invalid -> DEFAULT_THEME).
Change one, change the other.

The vocabulary is shadcn/ui's, sourced from tweakcn (jnsahaj/tweakcn): 32 color
tokens carried as a light AND a dark oklch palette, a radius, three font
families, tweakcn's six parametric shadow fields, letter-spacing and spacing.
Presets are generated from the vendored registry by
tools/import_tweakcn_presets.py; DEFAULT_THEME below is its `modern-minimal`
output, kept exact.

Slice 6 replaced the Odoo o-color/cc model (schema_version 1). A stored v1
document does not validate here; migration 19.0.3.0.0 resets it.
"""

import copy
import json
import re

from odoo.exceptions import ValidationError

SCHEMA_VERSION = 2

# The 32 shadcn color tokens (hyphenated, mirroring tweakcn/shadcn 1:1 so CSS
# emission is `--<key>`). Light and dark carry the identical key set.
COLOR_KEYS = (
    'background', 'foreground', 'card', 'card-foreground', 'popover',
    'popover-foreground', 'primary', 'primary-foreground', 'secondary',
    'secondary-foreground', 'muted', 'muted-foreground', 'accent',
    'accent-foreground', 'destructive', 'destructive-foreground', 'border',
    'input', 'ring', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5',
    'sidebar', 'sidebar-foreground', 'sidebar-primary',
    'sidebar-primary-foreground', 'sidebar-accent', 'sidebar-accent-foreground',
    'sidebar-border', 'sidebar-ring',
)
SHADOW_KEYS = ('color', 'opacity', 'blur', 'spread', 'offset_x', 'offset_y')
FONT_SLOTS = ('sans', 'serif', 'mono')

# The next/font-registered families plus the SYSTEM sentinel. Union of every
# family the 36 presets reference (tools/import_tweakcn_presets.py prints it).
# Keep in lockstep with lib/fonts.ts and lib/theme.ts FONTS.
FONTS = (
    'SYSTEM', 'DM Sans', 'Fira Code', 'Geist', 'Geist Mono', 'Georgia',
    'IBM Plex Mono', 'Inter', 'JetBrains Mono', 'Libre Baskerville', 'Lora',
    'Menlo', 'Merriweather', 'Montserrat', 'Open Sans', 'Outfit', 'Oxanium',
    'Playfair Display', 'Plus Jakarta Sans', 'Poppins', 'Quicksand', 'Roboto',
    'Roboto Mono', 'Source Code Pro', 'Source Serif 4', 'Space Mono',
    'Ubuntu Mono',
)

TOP_KEYS = frozenset((
    'schema_version', 'preset_name', 'radius', 'fonts', 'letter_spacing',
    'spacing', 'shadow', 'light', 'dark',
))

# Colors are oklch only (the "keep oklch" decision); the importer normalizes
# any non-oklch preset value. fullmatch, not match: Python's $ matches before a
# trailing newline, and a value this strict writer accepts but the Zod twin
# rejects silently reverts the site to the default theme.
OKLCH = re.compile(r'oklch\(\s*[0-9.]+(?:\s+[0-9.]+){0,2}(?:\s*/\s*[0-9.]+%?)?\s*\)')
# A radius / spacing / blur length: a non-negative number with an optional
# rem/px/em unit, or bare 0. Deliberately narrow — these reach a <style> tag.
LENGTH = re.compile(r'(?:[0-9]*\.?[0-9]+(?:rem|px|em)?|0)')
# Shadow spread and offsets (and letter-spacing) may be negative in CSS.
SIGNED_LENGTH = re.compile(r'-?(?:[0-9]*\.?[0-9]+(?:rem|px|em)?|0)')
# shadow-color arrives as `hsl(...)` (or oklch) - a CSS color, no parens abuse.
SHADOW_COLOR = re.compile(r'(?:hsl|oklch|rgb)a?\([^()]*\)|#[0-9A-Fa-f]{3,8}')

DEFAULT_THEME = json.loads(r'''
{
  "schema_version": 2,
  "preset_name": "modern-minimal",
  "radius": "0.375rem",
  "fonts": {"sans": "Inter", "serif": "Source Serif 4", "mono": "JetBrains Mono"},
  "letter_spacing": "0em",
  "spacing": "0.25rem",
  "shadow": {"color": "hsl(0 0% 0%)", "opacity": "0.1", "blur": "3px",
             "spread": "0px", "offset_x": "0", "offset_y": "1px"},
  "light": {
    "background": "oklch(1.00 0 0)", "foreground": "oklch(0.32 0 0)",
    "card": "oklch(1.00 0 0)", "card-foreground": "oklch(0.32 0 0)",
    "popover": "oklch(1.00 0 0)", "popover-foreground": "oklch(0.32 0 0)",
    "primary": "oklch(0.62 0.19 259.81)", "primary-foreground": "oklch(1.00 0 0)",
    "secondary": "oklch(0.97 0.00 264.54)", "secondary-foreground": "oklch(0.45 0.03 256.80)",
    "muted": "oklch(0.98 0.00 247.84)", "muted-foreground": "oklch(0.55 0.02 264.36)",
    "accent": "oklch(0.95 0.03 236.82)", "accent-foreground": "oklch(0.38 0.14 265.52)",
    "destructive": "oklch(0.64 0.21 25.33)", "destructive-foreground": "oklch(1.00 0 0)",
    "border": "oklch(0.93 0.01 264.53)", "input": "oklch(0.93 0.01 264.53)",
    "ring": "oklch(0.62 0.19 259.81)",
    "chart-1": "oklch(0.62 0.19 259.81)", "chart-2": "oklch(0.55 0.22 262.88)",
    "chart-3": "oklch(0.49 0.22 264.38)", "chart-4": "oklch(0.42 0.18 265.64)",
    "chart-5": "oklch(0.38 0.14 265.52)",
    "sidebar": "oklch(0.98 0.00 247.84)", "sidebar-foreground": "oklch(0.32 0 0)",
    "sidebar-primary": "oklch(0.62 0.19 259.81)", "sidebar-primary-foreground": "oklch(1.00 0 0)",
    "sidebar-accent": "oklch(0.95 0.03 236.82)", "sidebar-accent-foreground": "oklch(0.38 0.14 265.52)",
    "sidebar-border": "oklch(0.93 0.01 264.53)", "sidebar-ring": "oklch(0.62 0.19 259.81)"
  },
  "dark": {
    "background": "oklch(0.20 0 0)", "foreground": "oklch(0.92 0 0)",
    "card": "oklch(0.27 0 0)", "card-foreground": "oklch(0.92 0 0)",
    "popover": "oklch(0.27 0 0)", "popover-foreground": "oklch(0.92 0 0)",
    "primary": "oklch(0.62 0.19 259.81)", "primary-foreground": "oklch(1.00 0 0)",
    "secondary": "oklch(0.27 0 0)", "secondary-foreground": "oklch(0.92 0 0)",
    "muted": "oklch(0.27 0 0)", "muted-foreground": "oklch(0.72 0 0)",
    "accent": "oklch(0.38 0.14 265.52)", "accent-foreground": "oklch(0.88 0.06 254.13)",
    "destructive": "oklch(0.64 0.21 25.33)", "destructive-foreground": "oklch(1.00 0 0)",
    "border": "oklch(0.37 0 0)", "input": "oklch(0.37 0 0)",
    "ring": "oklch(0.62 0.19 259.81)",
    "chart-1": "oklch(0.71 0.14 254.62)", "chart-2": "oklch(0.62 0.19 259.81)",
    "chart-3": "oklch(0.55 0.22 262.88)", "chart-4": "oklch(0.49 0.22 264.38)",
    "chart-5": "oklch(0.42 0.18 265.64)",
    "sidebar": "oklch(0.20 0 0)", "sidebar-foreground": "oklch(0.92 0 0)",
    "sidebar-primary": "oklch(0.62 0.19 259.81)", "sidebar-primary-foreground": "oklch(1.00 0 0)",
    "sidebar-accent": "oklch(0.38 0.14 265.52)", "sidebar-accent-foreground": "oklch(0.88 0.06 254.13)",
    "sidebar-border": "oklch(0.37 0 0)", "sidebar-ring": "oklch(0.62 0.19 259.81)"
  }
}
''')


def _fail(message):
    raise ValidationError(f'Theme: {message}')


def _require_dict(value, name, allowed):
    if not isinstance(value, dict):
        _fail(f'{name} must be an object')
    unknown = set(value) - set(allowed)
    if unknown:
        _fail(f'{name} has unknown keys: {sorted(unknown)}')


def _fullmatch(pattern, value, name):
    # No .strip(): the Zod twin's `$` does not match before a trailing newline,
    # so a value we leniently accepted here would fail-close to the default on
    # the frontend. Reject exactly what the twin rejects.
    if not isinstance(value, str) or not pattern.fullmatch(value):
        _fail(f'{name} is invalid, got {value!r}')
    return value


def _palette(palette, name):
    _require_dict(palette, name, COLOR_KEYS)
    for key in COLOR_KEYS:
        if key not in palette:
            _fail(f'missing {name}.{key}')
        _fullmatch(OKLCH, palette[key], f'{name}.{key}')


def validate_tokens(document):
    """Strict validation. Returns the document or raises ValidationError."""
    _require_dict(document, 'document', TOP_KEYS)
    for key in TOP_KEYS:
        if key not in document:
            _fail(f'missing {key!r}')

    version = document['schema_version']
    if isinstance(version, bool) or version != SCHEMA_VERSION:
        _fail(f'unsupported schema_version {version!r}')

    if not isinstance(document['preset_name'], str):
        _fail('preset_name must be a string')
    if len(document['preset_name']) > 64:
        _fail('preset_name is too long')

    _fullmatch(LENGTH, document['radius'], 'radius')
    _fullmatch(SIGNED_LENGTH, document['letter_spacing'], 'letter_spacing')
    _fullmatch(LENGTH, document['spacing'], 'spacing')

    fonts = document['fonts']
    _require_dict(fonts, 'fonts', FONT_SLOTS)
    for slot in FONT_SLOTS:
        if fonts.get(slot) not in FONTS:
            _fail(f'fonts.{slot} must be one of the allowed families, '
                  f'got {fonts.get(slot)!r}')

    shadow = document['shadow']
    _require_dict(shadow, 'shadow', SHADOW_KEYS)
    _fullmatch(SHADOW_COLOR, shadow.get('color'), 'shadow.color')
    opacity = shadow.get('opacity')
    try:
        if not 0 <= float(opacity) <= 1:
            raise ValueError
    except (TypeError, ValueError):
        _fail(f'shadow.opacity must be a number in 0..1, got {opacity!r}')
    _fullmatch(LENGTH, shadow.get('blur'), 'shadow.blur')
    for key in ('spread', 'offset_x', 'offset_y'):
        _fullmatch(SIGNED_LENGTH, shadow.get(key), f'shadow.{key}')

    _palette(document['light'], 'light')
    _palette(document['dark'], 'dark')
    return document


def sanitize_published(document):
    """Read-side: NEVER raises. Anything invalid renders a fresh copy of the
    default theme - the exact posture of lib/theme.ts. A bad theme must never
    500 a page."""
    try:
        return validate_tokens(document)
    except ValidationError:
        return copy.deepcopy(DEFAULT_THEME)

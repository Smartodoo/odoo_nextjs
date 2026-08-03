"""The theme token document - validator and default.

Twin of nextjs-app/lib/theme.ts: Python is STRICT on write (raises
ValidationError), TypeScript FAILS CLOSED on read (invalid -> DEFAULT_THEME).
Change one, change the other.

The vocabulary is Odoo's own (website/static/src/scss/primary_variables.scss):
five palette colors o-color-1..5, five color combinations cc1..cc5, the
nine-font list, header/footer variants, button options. An omitted
combination key means "derive from the bg's contrast at render time".
"""

import copy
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
# Tokens v2 (spec 2026-08-03). The first choice of each enum is the
# pre-v2 rendering.
TYPE_SCALES = ('editorial', 'compact', 'display')
HEADING_WEIGHTS = ('medium', 'regular', 'semibold')
DENSITIES = ('editorial', 'compact', 'airy')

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
    'fonts': {'body': 'Inter', 'headings': 'Noto Serif'},
    'layout': {'header': 'default', 'footer': 'descriptive',
               'menu_cc': 1, 'footer_cc': 1},
    'buttons': {'primary_style': 'fill', 'secondary_style': 'outline',
                'radius': '0.5rem'},
    'typography': {'scale': 'editorial', 'heading_weight': 'medium'},
    'spacing': {'density': 'editorial'},
}

TOP_KEYS = frozenset(DEFAULT_THEME)
# v2 keys are OPTIONAL: every stored theme and shipped preset predates them,
# and a required key would make sanitize_published silently reset every live
# site to the default theme on the first read after deploy. Absent means
# "the defaults"; the Zod twin injects them on read.
OPTIONAL_TOP_KEYS = frozenset({'typography', 'spacing'})


def _fail(message):
    raise ValidationError(f'Theme: {message}')


def _require_dict(value, name, allowed):
    if not isinstance(value, dict):
        _fail(f'{name} must be an object')
    unknown = set(value) - set(allowed)
    if unknown:
        _fail(f'{name} has unknown keys: {sorted(unknown)}')


def _hex(value, name):
    # fullmatch, not match: Python's $ matches before a trailing newline, and
    # a value the strict writer accepts but the Zod twin rejects silently
    # reverts the site to the default theme.
    if not isinstance(value, str) or not HEX.fullmatch(value):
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
        if key not in document and key not in OPTIONAL_TOP_KEYS:
            _fail(f'missing {key!r}')
    version = document['schema_version']
    if isinstance(version, bool) or version != 1:
        _fail(f'unsupported schema_version {version!r}')
    if not isinstance(document['palette_name'], str):
        _fail('palette_name must be a string')
    if len(document['palette_name']) > 64:
        _fail('palette_name is too long')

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
            if isinstance(value, str) and HEX.fullmatch(value):  # fullmatch: see _hex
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

    if 'typography' in document:
        typography = document['typography']
        _require_dict(typography, 'typography', ('scale', 'heading_weight'))
        _enum(typography.get('scale'), 'typography.scale', TYPE_SCALES)
        _enum(typography.get('heading_weight'), 'typography.heading_weight',
              HEADING_WEIGHTS)

    if 'spacing' in document:
        spacing = document['spacing']
        _require_dict(spacing, 'spacing', ('density',))
        _enum(spacing.get('density'), 'spacing.density', DENSITIES)

    return document


def sanitize_published(document):
    """Read-side: NEVER raises. Anything invalid renders a fresh copy of the
    default theme, the exact posture of lib/theme.ts - a bad theme must never
    500 a page."""
    try:
        return validate_tokens(document)
    except ValidationError:
        return copy.deepcopy(DEFAULT_THEME)

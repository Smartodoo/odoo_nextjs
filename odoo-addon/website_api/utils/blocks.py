"""The closed, typed block library — the Python source of truth.

Locked decision D-4.1: a FIXED set of 13 block types with validated props,
stored as an ordered flat list {id, type, props}. Unknown types fail closed.
The Zod schemas in nextjs-app/lib/blocks.ts mirror this file field-for-field
(hand-kept in sync until Slice 5 generates both from one contract).

Two entry points:
  validate_content(env, content)  -- WRITE path (composer PUT). Strict:
      any violation raises ValidationError (=> 422). Sanitizes every
      html-bearing prop in place and returns the cleaned dict.
  sanitize_published(content)     -- READ path (public GET). Lenient:
      drops unknown/invalid blocks instead of failing, so one rogue row
      can never 500 a public page. No env needed: html was already
      sanitized on write.
"""
from odoo.exceptions import ValidationError
from odoo.tools.mail import html_sanitize

MAX_BLOCKS = 60
MAX_ID_LEN = 40

# Strictest useful profile: keep structural tags, strip every attribute we
# don't need, all inline style, all classes, forms and conditional comments.
_SANITIZE_KWARGS = dict(
    silent=True, sanitize_tags=True, sanitize_attributes=True,
    sanitize_style=True, sanitize_form=True, strip_style=True,
    strip_classes=True,
)


def _clean_html(value, max_len):
    if not isinstance(value, str):
        raise ValidationError("Rich text must be a string.")
    if len(value) > max_len:
        raise ValidationError("Rich text is too long.")
    return html_sanitize(value, **_SANITIZE_KWARGS) or ''


# -- primitive validators (each returns the cleaned value) ----------------

def _string(max_len, required=True):
    def check(env, value):
        if value in (None, ''):
            if required:
                raise ValidationError("A required text field is missing.")
            return ''
        if not isinstance(value, str):
            raise ValidationError("Expected a string.")
        if len(value) > max_len:
            raise ValidationError("Text too long (max %s chars)." % max_len)
        return value
    return check


def _html(max_len):
    def check(env, value):
        return _clean_html(value or '', max_len)
    return check


def _boolean(env, value):
    if value is None:
        return False
    if not isinstance(value, bool):
        raise ValidationError("Expected a boolean.")
    return value


def _int_range(lo, hi, default):
    def check(env, value):
        if value is None:
            return default
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValidationError("Expected an integer.")
        if not lo <= value <= hi:
            raise ValidationError("Integer out of range [%s, %s]." % (lo, hi))
        return value
    return check


def _enum(*choices):
    def check(env, value):
        if value is None:
            return choices[0]
        if value not in choices:
            raise ValidationError("Value must be one of %s." % (choices,))
        return value
    return check


def _href(env, value):
    ok = isinstance(value, str) and 0 < len(value) <= 500 and (
        value.startswith('/') or value.startswith('https://')
        or value.startswith('http://'))
    # A leading '//' OR '/\' is protocol-relative: browsers read both as
    # "same scheme, NEW HOST", so '/\evil.example' leaves the site while
    # looking site-relative. The positive prefix whitelist above would
    # happily accept it, which is how open redirects get shipped.
    if not ok or value[:2] in ('//', '/\\'):
        raise ValidationError(
            "Links must be site-relative ('/...') or http(s) URLs.")
    return value


def _object(shape, required=True):
    def check(env, value):
        if value in (None, {}, ''):
            if required:
                raise ValidationError("A required object is missing.")
            return None
        if not isinstance(value, dict):
            raise ValidationError("Expected an object.")
        unknown = set(value) - set(shape)
        if unknown:
            raise ValidationError("Unknown keys: %s" % sorted(unknown))
        return {key: validator(env, value.get(key))
                for key, validator in shape.items()}
    return check


def _array(item_validator, min_items, max_items):
    def check(env, value):
        if not isinstance(value, list):
            raise ValidationError("Expected a list.")
        if not min_items <= len(value) <= max_items:
            raise ValidationError(
                "List length must be within [%s, %s]." % (min_items, max_items))
        return [item_validator(env, item) for item in value]
    return check


def _image(env, value):
    """Media reference: id + a /web/image URL + alt text.

    The URL prefix pin means a page can never embed an external image
    (no mixed content, no exfil beacons); the attachment existence check
    keeps the editor's media library the only source.
    """
    checker = _object({
        'attachment_id': _int_range(1, 2**31 - 1, None),
        'url': _string(500),
        'alt': _string(200, required=False),
    }, required=False)
    cleaned = checker(env, value)
    if cleaned is None:
        return None
    if cleaned['attachment_id'] is None:
        raise ValidationError("Image needs an attachment_id.")
    if not cleaned['url'].startswith('/web/image/'):
        raise ValidationError("Images must be served from /web/image/.")
    # The URL must point at the attachment it claims. Otherwise the
    # delete-time reference scan (controllers/media.py) clears one id while
    # the page renders another — and the still-visible image gets deleted.
    leading = cleaned['url'][len('/web/image/'):]
    digits = ''
    for character in leading:
        if not character.isdigit():
            break
        digits += character
    if not digits or int(digits) != cleaned['attachment_id']:
        raise ValidationError("Image URL must reference its attachment id.")
    # No `if env is not None` escape hatch: this existence check is the
    # property that keeps the media library the only image source, so it
    # must be impossible to skip by passing a falsy env.
    exists = env['ir.attachment'].sudo().search_count(
        [('id', '=', cleaned['attachment_id']),
         ('res_model', '=', 'website_api.media')])
    if not exists:
        raise ValidationError("Image attachment does not exist.")
    return cleaned


_CTA = _object({'label': _string(80), 'href': _href}, required=False)
_CTA_REQUIRED = _object({'label': _string(80), 'href': _href})

REGISTRY = {
    'hero': _object({
        'kicker': _string(80, required=False),
        'title': _string(200),
        'subtitle': _string(500, required=False),
        'primary_cta': _CTA,
        'secondary_cta': _CTA,
        'image': _image,
        'align': _enum('center', 'left'),
        # Layout variant (spec 2026-08-03). `_enum` answers the FIRST choice
        # for an absent value, so the first choice must remain the
        # pre-variant rendering or published pages change on upgrade.
        'variant': _enum('standard', 'split', 'minimal'),
    }),
    'rich_text': _object({'html': _html(50_000)}),
    'columns': _object({
        'kicker': _string(80, required=False),
        'columns': _array(_object({
            'heading': _string(120, required=False),
            'html': _html(10_000),
        }), 1, 4),
    }),
    'image_text': _object({
        'kicker': _string(80, required=False),
        'title': _string(200),
        'html': _html(10_000),
        'image': _image,
        'side': _enum('left', 'right'),
    }),
    'feature_grid': _object({
        'kicker': _string(80, required=False),
        'title': _string(200, required=False),
        'items': _array(_object({
            'icon': _string(8, required=False),  # an emoji, not markup
            'title': _string(120),
            'text': _string(500, required=False),
        }), 1, 12),
        'variant': _enum('grid', 'rows'),
    }),
    'logo_strip': _object({
        'title': _string(200, required=False),
        'logos': _array(_object({
            'name': _string(80),
            'image': _image,
        }), 1, 12),
    }),
    'stats': _object({
        'kicker': _string(80, required=False),
        'items': _array(_object({
            'value': _string(40),
            'label': _string(120),
        }), 1, 8),
    }),
    'testimonials': _object({
        'kicker': _string(80, required=False),
        'items': _array(_object({
            'quote': _string(600),
            'author': _string(120),
            'role': _string(120, required=False),
        }), 1, 6),
        'variant': _enum('grid', 'spotlight'),
    }),
    'pricing_table': _object({
        'kicker': _string(80, required=False),
        'title': _string(200, required=False),
        # price is marketing COPY (a string), never arithmetic: the
        # pricing oracle stays in Odoo, per the locked decision.
        'plans': _array(_object({
            'name': _string(80),
            'price': _string(40),
            'period': _string(40, required=False),
            'features': _array(_string(120), 0, 12),
            'cta': _CTA,
            'highlighted': _boolean,
        }), 1, 4),
    }),
    'faq': _object({
        'kicker': _string(80, required=False),
        'title': _string(200, required=False),
        'items': _array(_object({
            'q': _string(300),
            'a': _html(5_000),
        }), 1, 20),
    }),
    'cta': _object({
        'kicker': _string(80, required=False),
        'title': _string(200),
        'text': _string(500, required=False),
        'button': _CTA_REQUIRED,
        'variant': _enum('panel', 'band', 'split'),
    }),
    'product_grid': _object({
        'kicker': _string(80, required=False),
        'title': _string(200, required=False),
        'limit': _int_range(1, 12, 8),
        'category_id': _int_range(1, 2**31 - 1, None),
    }),
    'newsletter': _object({
        'kicker': _string(80, required=False),
        'title': _string(200, required=False),
        'text': _string(500, required=False),
    }),
}


def validate_content(env, content):
    """Strict write-path validation. Returns the cleaned content dict."""
    if not isinstance(content, dict):
        raise ValidationError("Content must be an object.")
    if content.get('schema_version') != 1:
        raise ValidationError("Unsupported schema_version.")
    blocks = content.get('blocks')
    if not isinstance(blocks, list):
        raise ValidationError("'blocks' must be a list.")
    if len(blocks) > MAX_BLOCKS:
        raise ValidationError("A page holds at most %s blocks." % MAX_BLOCKS)
    seen_ids, cleaned = set(), []
    for block in blocks:
        if not isinstance(block, dict):
            raise ValidationError("Each block must be an object.")
        block_id = block.get('id')
        if (not isinstance(block_id, str) or not block_id
                or len(block_id) > MAX_ID_LEN
                or not block_id.replace('-', '').replace('_', '').isalnum()):
            raise ValidationError("Invalid block id.")
        if block_id in seen_ids:
            raise ValidationError("Duplicate block id: %s" % block_id)
        seen_ids.add(block_id)
        block_type = block.get('type')
        if block_type not in REGISTRY:
            raise ValidationError("Unknown block type: %r" % block_type)
        extra = set(block) - {'id', 'type', 'props'}
        if extra:
            raise ValidationError("Unknown block keys: %s" % sorted(extra))
        props = REGISTRY[block_type](env, block.get('props') or {})
        cleaned.append({'id': block_id, 'type': block_type, 'props': props})
    return {'schema_version': 1, 'blocks': cleaned}


def sanitize_published(content):
    """Lenient read-path filter: keep only blocks whose type is known.

    Accepts the canonical dict shape AND the legacy bare-list shape
    (pre-migration content_json rows were plain lists).
    """
    if isinstance(content, list):
        blocks = content
    elif isinstance(content, dict):
        blocks = content.get('blocks') or []
    else:
        blocks = []
    kept = [
        {'id': block.get('id') or '', 'type': block['type'],
         'props': block.get('props') or {}}
        for block in blocks
        if isinstance(block, dict) and block.get('type') in REGISTRY
    ]
    return {'schema_version': 1, 'blocks': kept}

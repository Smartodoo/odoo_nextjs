"""Client query parameters -> validated Odoo domain.

Client-supplied domains are never accepted: they permit domain injection and
arbitrarily expensive queries. Only the filters below exist, each with a fixed
field and a coerced type.
"""
from .response import ApiError

MAX_LIMIT = 60
DEFAULT_LIMIT = 24


def _as_int(name, raw):
    try:
        return int(raw)
    except (TypeError, ValueError):
        raise ApiError(422, 'invalid_filter', f"'{name}' must be an integer")


def _as_float(name, raw):
    try:
        return float(raw)
    except (TypeError, ValueError):
        raise ApiError(422, 'invalid_filter', f"'{name}' must be a number")


# name -> callable(value) returning a domain leaf list
FILTERS = {
    'category_id': lambda v: [('public_categ_ids', 'child_of', _as_int('category_id', v))],
    'q': lambda v: [('name', 'ilike', str(v)[:100])],
    'price_min': lambda v: [('list_price', '>=', _as_float('price_min', v))],
    'price_max': lambda v: [('list_price', '<=', _as_float('price_max', v))],
}

PAGINATION_PARAMS = ('limit', 'cursor')


def build_domain(params):
    """Translate whitelisted query params into a domain. Unknown params are rejected."""
    domain = []
    for key, value in (params or {}).items():
        if key in PAGINATION_PARAMS:
            continue
        if key not in FILTERS:
            raise ApiError(422, 'invalid_filter', f"Unknown filter '{key}'")
        domain += FILTERS[key](value)
    return domain


def parse_pagination(params):
    """Return (limit, cursor). Keyset pagination: cursor is the last seen id.

    Keyset beats OFFSET on large catalogs because Postgres still scans the rows
    it skips.
    """
    params = params or {}
    limit = DEFAULT_LIMIT
    if params.get('limit'):
        limit = min(max(_as_int('limit', params['limit']), 1), MAX_LIMIT)
    cursor = _as_int('cursor', params['cursor']) if params.get('cursor') else None
    return limit, cursor

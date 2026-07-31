"""Request-body parsing for type='http' routes.

We deliberately stay on type='http' (type='json' would wrap everything in a
JSON-RPC envelope and defeat our own), so Odoo hands us the raw bytes and every
parse failure is ours to translate. Werkzeug's own BadRequest would escape the
guard as an HTML 400/500; these helpers raise ApiError instead so a client typo
reads as 422 with a machine-readable code.
"""

import json

from odoo.http import request

from .response import ApiError


def json_body():
    """Parse the request body as a JSON object. Empty body -> {}."""
    raw = request.httprequest.data
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        raise ApiError(422, 'invalid_json', 'Request body is not valid JSON') from exc
    if not isinstance(parsed, dict):
        raise ApiError(422, 'invalid_json', 'Request body must be a JSON object')
    return parsed


def require_int(body, key, default=None):
    """Read an integer field, or raise 422.

    Quantities are integers on purpose: Odoo's own ecommerce cart coerces to int
    (website_sale/controllers/cart.py), and a float quantity that silently
    truncates is a defect the customer only finds on the invoice. A float STRING
    is rejected rather than truncated for the same reason.
    """
    if key not in body or body[key] is None:
        if default is not None:
            return default
        raise ApiError(422, 'invalid_field', f"'{key}' is required")
    value = body[key]
    if isinstance(value, bool):  # bool is an int subclass; never a valid id/qty
        raise ApiError(422, 'invalid_field', f"'{key}' must be an integer")
    try:
        return int(str(value))
    except (TypeError, ValueError) as exc:
        raise ApiError(422, 'invalid_field', f"'{key}' must be an integer") from exc


def require_id_list(body, key):
    """Read an optional list of database ids, or raise 422."""
    value = body.get(key) or []
    if not isinstance(value, list):
        raise ApiError(422, 'invalid_field', f"'{key}' must be a list of ids")
    try:
        return [int(item) for item in value]
    except (TypeError, ValueError) as exc:
        raise ApiError(422, 'invalid_field', f"'{key}' must be a list of ids") from exc

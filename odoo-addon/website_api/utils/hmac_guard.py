"""Shared-secret authentication for the server-to-server settle route.

This route is deliberately exempt from the cookie/CSRF guard: the caller is the
Next.js webhook handler, which has no browser session and no CSRF cookie. The
exemption is safe ONLY because the signature check below is strictly stronger
than the thing it replaces.

Three independent conditions must hold:
  1. the signature matches HMAC-SHA256(secret, "<timestamp>.<raw body>")
  2. the timestamp is inside a short window
  3. the event id has not been claimed before (website_api.psp_event)

(1) alone is replayable forever. (1)+(2) is replayable inside the window.
(3) closes it, and lives in the database because Slice 5 runs multiple workers
and a process-local set would silently stop working there.

The signed payload includes the timestamp, not just the body: signing the body
alone would let an attacker who captured one request replace the timestamp
header and slide the window forward indefinitely.
"""

import hashlib
import hmac
import logging
import time

from odoo.http import request

from .response import ApiError

_logger = logging.getLogger(__name__)

SECRET_PARAM = 'website_api.psp_shared_secret'
SIGNATURE_HEADER = 'X-WebsiteApi-Signature'
TIMESTAMP_HEADER = 'X-WebsiteApi-Timestamp'

# Generous enough for clock skew between two processes, short enough that a
# captured request is useless by the time it could be replayed manually.
TOLERANCE_SECONDS = 300


def verify_settle_signature():
    """Authenticate the caller and return the raw body. Raises ApiError on failure."""
    raw = request.httprequest.get_data()
    secret = request.env['ir.config_parameter'].sudo().get_param(SECRET_PARAM)
    if not secret:
        # Fail CLOSED. An unset secret must never mean "accept everything" -
        # that would leave a misconfigured deployment with a public endpoint
        # that confirms orders.
        _logger.error("website_api: %s is not configured; refusing settle", SECRET_PARAM)
        raise ApiError(503, 'not_configured', 'Settlement is not configured')

    signature = request.httprequest.headers.get(SIGNATURE_HEADER) or ''
    timestamp = request.httprequest.headers.get(TIMESTAMP_HEADER) or ''
    try:
        age = abs(time.time() - int(timestamp))
    except (TypeError, ValueError):
        raise ApiError(403, 'bad_signature', 'Invalid signature')
    if age > TOLERANCE_SECONDS:
        raise ApiError(403, 'bad_signature', 'Invalid signature')

    expected = hmac.new(
        secret.encode(), timestamp.encode() + b'.' + raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        # One message for every failure mode, so the endpoint cannot be used as
        # an oracle for which part of the credential was wrong.
        raise ApiError(403, 'bad_signature', 'Invalid signature')
    return raw

import functools
import hmac
import logging
import secrets
from urllib.parse import urlparse

from psycopg2 import errors as pg_errors

from odoo.http import request

from .context import apply_request_context
from .response import ApiError, error, map_exception

_logger = logging.getLogger(__name__)

# Postgres conflicts that Odoo RETRIES for us, up to 5 attempts
# (odoo/service/model.py:29-30, PG_CONCURRENCY_EXCEPTIONS_TO_RETRY).
#
# retrying() sits directly above this decorator on the stack, so it only ever
# sees what we let escape. Enveloping one of these would CONSUME it — we would
# return a tidy 500 and the retry that was about to succeed would never run,
# turning a transient conflict into a hard failure for the caller. That is
# worst on /settle: a payment refused because two requests touched the same
# partner row, when a second attempt would have posted it.
#
# These must therefore propagate. They are the one exception class this guard
# does NOT own.
PG_RETRY_EXCEPTIONS = (
    pg_errors.LockNotAvailable,
    pg_errors.SerializationFailure,
    pg_errors.DeadlockDetected,
)

SAFE_METHODS = ('GET', 'HEAD', 'OPTIONS')
CSRF_COOKIE = 'csrf_token'
CSRF_HEADER = 'X-CSRF-Token'
ALLOWED_ORIGINS_PARAM = 'website_api.allowed_origins'


def _allowed_origins():
    raw = request.env['ir.config_parameter'].sudo().get_param(ALLOWED_ORIGINS_PARAM, '')
    return {o.strip().rstrip('/') for o in raw.split(',') if o.strip()}


def _origin_of(value):
    parsed = urlparse(value)
    if not parsed.scheme or not parsed.netloc:
        return None
    return f'{parsed.scheme}://{parsed.netloc}'


def _check_csrf():
    """Double-submit token + Origin/Referer allowlist on state-changing methods.

    We bypass Odoo's own CSRF protection (it is bound to its session/form layer),
    so cookie-authenticated mutations would otherwise be forgeable cross-site.
    SameSite alone does not cover top-level form POSTs.
    """
    http_request = request.httprequest
    if http_request.method in SAFE_METHODS:
        return

    cookie_token = http_request.cookies.get(CSRF_COOKIE)
    header_token = http_request.headers.get(CSRF_HEADER)
    if not cookie_token or not header_token or not hmac.compare_digest(cookie_token, header_token):
        raise ApiError(403, 'csrf_failed', 'CSRF token missing or invalid')

    allowed = _allowed_origins()
    if allowed:
        raw = http_request.headers.get('Origin') or http_request.headers.get('Referer') or ''
        origin = _origin_of(raw)
        if origin is None or origin not in allowed:
            raise ApiError(403, 'origin_rejected', 'Origin not allowed')


def _seed_csrf_cookie(response):
    """Give the SPA a token on any safe GET so its first mutation can double-submit.

    Deliberately NOT httpOnly: the double-submit pattern requires the client to
    read this value and echo it in a header a cross-site form cannot set.
    """
    if request.httprequest.cookies.get(CSRF_COOKIE):
        return response
    response.set_cookie(
        CSRF_COOKIE,
        secrets.token_urlsafe(32),
        httponly=False,
        samesite='Lax',
        secure=request.httprequest.scheme == 'https',
        path='/',
    )
    return response


def api_endpoint(csrf=True):
    """Wrap a controller body: bind context, enforce CSRF, map errors to the envelope.

    Without this, an uncaught ORM exception returns Odoo's HTML error page
    instead of JSON, and later slices silently lose website scoping.
    """
    def decorator(func):
        @functools.wraps(func)
        def wrapper(*args, **kwargs):
            try:
                apply_request_context()
                if csrf:
                    _check_csrf()
                response = func(*args, **kwargs)
                # Flush INSIDE the guard. Odoo flushes after the controller has
                # returned - odoo.service.model.retrying() calls env.cr.flush()
                # once our decorator is off the stack - so a python constraint,
                # a failing compute or a deferred precommit hook would surface
                # as werkzeug's HTML error page instead of our JSON envelope.
                # cr.flush() (rather than env.flush_all()) is used on purpose:
                # it is the exact call retrying() makes, so it covers precommit
                # callbacks too, and the later flush becomes a no-op. Callbacks
                # empties its queue when it runs, so nothing fires twice.
                request.env.cr.flush()
                response = _seed_csrf_cookie(response)
            except PG_RETRY_EXCEPTIONS:
                # Deliberately NOT enveloped - see PG_RETRY_EXCEPTIONS above.
                # Odoo's retrying() is one frame up and will re-run the whole
                # request; swallowing this here is what turns a recoverable
                # conflict into a 500.
                raise
            except Exception as exc:  # noqa: BLE001 - deliberate boundary
                status, code, message = map_exception(exc)
                if status >= 500:
                    # An ApiError is a DELIBERATE answer, even at 5xx (e.g. the
                    # 503 a fail-closed guard returns when its secret is
                    # unset). Logging it with a traceback as "unhandled" trains
                    # readers to ignore the stack traces that do matter.
                    if isinstance(exc, ApiError):
                        _logger.warning("website_api: %s answered %s %s",
                                        func.__name__, status, code)
                    else:
                        _logger.exception(
                            "website_api: unhandled error in %s", func.__name__)
                # Seed the token on errors too: a client whose very first call
                # 404s would otherwise never receive one and could never make a
                # state-changing request. Seeding is wrapped separately so a
                # failure there degrades to a token-less envelope rather than
                # escaping the guard as an HTML 500.
                response = error(status, code, message)
                try:
                    response = _seed_csrf_cookie(response)
                except Exception:  # noqa: BLE001
                    _logger.exception("website_api: could not seed the CSRF cookie")
                return response
            return response
        return wrapper
    return decorator


def require_user(func):
    """Reject the public user. Apply INSIDE api_endpoint so the error is enveloped.

    Authorization itself stays in Odoo: this only asserts "someone is logged in".
    Which records they may see is decided by record rules, never by the frontend.
    """
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        if request.env.user._is_public():
            raise ApiError(401, 'unauthorized', 'Authentication required')
        return func(*args, **kwargs)
    return wrapper


EDITOR_GROUP = 'website_api.group_website_api_editor'


def require_editor(func):
    """401 for anonymous, 403 for any authenticated non-editor.

    The editor group is THE authorization gate for composer/media routes;
    the Next.js editor UI merely reflects it. base.group_system passes so
    the admin can always operate the composer.
    """
    @functools.wraps(func)
    def wrapper(*args, **kwargs):
        user = request.env.user
        if user._is_public():
            raise ApiError(401, 'unauthorized', 'Authentication required')
        if not (user.has_group(EDITOR_GROUP)
                or user.has_group('base.group_system')):
            raise ApiError(403, 'forbidden', 'Editor access required')
        return func(*args, **kwargs)
    return wrapper

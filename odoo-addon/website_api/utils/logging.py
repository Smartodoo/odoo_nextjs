"""Correlate Odoo log lines with the Nginx-minted X-Request-Id.

Nginx mints $request_id and forwards it to both runtimes
(deploy/nginx.conf.example), the envelope already echoes it back to the caller
(utils/response.py), and this filter puts it on every log record so a support
request quoting one id can be traced across Nginx, Next.js and Odoo.

The filter must be TOTAL. Cron jobs, the shell and module loading all log
through the same handlers with no request in scope; a filter that raises or
omits the attribute there makes the formatter die with a KeyError and the line
disappears. '-' is the placeholder, matching Nginx's own convention for an
absent field.
"""

import logging

from odoo.http import request

PLACEHOLDER = '-'

# The value is a correlation hint from outside, not an identity. Truncate it
# and strip anything that could forge a second, plausible-looking log line -
# a newline here would let a caller fabricate log entries.
MAX_LENGTH = 64
_ALLOWED = set('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-')


def sanitize(raw):
    clean = ''.join(c for c in (raw or '') if c in _ALLOWED)[:MAX_LENGTH]
    return clean or PLACEHOLDER


class RequestIdFilter(logging.Filter):

    def filter(self, record):
        request_id = PLACEHOLDER
        try:
            if request:
                request_id = sanitize(
                    request.httprequest.headers.get('X-Request-Id'))
        except Exception:  # noqa: BLE001 - logging must never raise
            pass
        record.request_id = request_id
        return True


def install():
    """Attach the filter to the root handlers.

    Called at addon module load, not from post_init_hook: the hook only runs on
    install (odoo/modules/loading.py:227-230), so a worker booting an
    already-installed database would never get the filter.

    Idempotent - a handler that already carries one is skipped, so a reload
    under dev_mode does not stack filters.
    """
    for handler in logging.getLogger().handlers:
        if not any(isinstance(f, RequestIdFilter) for f in handler.filters):
            handler.addFilter(RequestIdFilter())

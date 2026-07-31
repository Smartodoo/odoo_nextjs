"""Best-effort per-account login throttle.

Odoo's own _assert_can_auth cools down per SOURCE IP (res_users.py:1212), which
an attacker defeats by rotating IPs against one account. This counter is keyed
on the login string instead, closing that gap.

It is DELIBERATELY best-effort and process-local, exactly like Odoo's own
_login_failures map (res_users.py:1245): with multiple workers each holds its
own counter. The real front line is the Nginx limit_req zone on /api/v1/auth/,
and Slice 5 moves this to a shared store. Do not mistake it for a hard lockout.
"""

import datetime
import threading

MAX_FAILURES = 5
COOLDOWN = datetime.timedelta(minutes=5)

_lock = threading.Lock()
_failures = {}


def _now():
    return datetime.datetime.now()


def is_locked(login):
    with _lock:
        count, last = _failures.get(login, (0, None))
    if count < MAX_FAILURES or last is None:
        return False
    if _now() - last > COOLDOWN:
        clear(login)
        return False
    return True


def record_failure(login):
    with _lock:
        count, _last = _failures.get(login, (0, None))
        _failures[login] = (count + 1, _now())


def clear(login):
    with _lock:
        _failures.pop(login, None)


def reset():
    """Drop every counter. Exists for tests.

    The state above outlives a transaction rollback, so a test that burns
    attempts would otherwise poison every later test in the same process.
    """
    with _lock:
        _failures.clear()

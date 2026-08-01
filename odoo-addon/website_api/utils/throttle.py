"""Per-account login throttle, shared across workers.

Odoo's own _assert_can_auth cools down per SOURCE IP (res_users.py:1212),
which an attacker defeats by rotating IPs against one account. This counter is
keyed on the login string instead, closing that gap.

It used to be a module-level dict, exactly like Odoo's own _login_failures
map. That is fine for one process and silently useless for two: with
`workers = 2` an attacker gets MAX_FAILURES attempts PER WORKER, and every
restart resets the count. Slice 5b moved it to a table.

**Every operation here - including the read - runs on its OWN CURSOR and
commits independently.** Two separate reasons, both load-bearing:

1. Odoo connects with ISOLATION_LEVEL_REPEATABLE_READ (sql_db.py:373), so the
   caller's transaction reads a snapshot fixed at its first statement. A read
   on that cursor cannot see failures another worker committed since - which
   is precisely the cross-worker visibility this table exists to provide. A
   shared store read through a stale snapshot is still a per-process throttle,
   only with more moving parts.

2. An auth failure path can roll back for reasons unrelated to the throttle,
   and a count that rolls back with it is decorative.

The cooldown is compared IN SQL rather than against a Python datetime: the
column is `timestamp without time zone` and the insert stamps it with now(),
so letting the database do both halves keeps them consistent no matter what
the session timezone is.

The Nginx limit_req zone on /api/v1/auth/ remains the first line - it stops
the flood before Odoo ever forks a request for it. This is the per-account
backstop behind it, not a replacement.
"""

import datetime

MODEL = 'website_api.login_attempt'
MAX_FAILURES = 5
COOLDOWN = datetime.timedelta(minutes=5)


def is_locked(env, login):
    with env.registry.cursor() as cr:
        cr.execute(
            """
            SELECT failures >= %s, last_failure > now() - %s::interval
              FROM website_api_login_attempt
             WHERE login = %s
            """,
            (MAX_FAILURES, COOLDOWN, login),
        )
        row = cr.fetchone()

    if not row:
        return False
    tripped, within_cooldown = row
    if not tripped:
        return False
    if not within_cooldown:
        # Expired. Drop the row rather than leaving it: record_failure()
        # INCREMENTS, so a stale row at the cap would re-lock the account on
        # the very next failure instead of granting a fresh allowance.
        clear(env, login)
        return False
    return True


def record_failure(env, login):
    """Increment on a separate cursor that commits immediately.

    ON CONFLICT rather than search-then-write: two workers can miss each
    other's row in the same instant, and the resulting IntegrityError would
    surface on an auth path.
    """
    with env.registry.cursor() as cr:
        cr.execute(
            """
            INSERT INTO website_api_login_attempt
                        (login, failures, last_failure, create_date, write_date)
                 VALUES (%s, 1, now(), now(), now())
            ON CONFLICT (login) DO UPDATE
                    SET failures = website_api_login_attempt.failures + 1,
                        last_failure = now(),
                        write_date = now()
            """,
            (login,),
        )


def clear(env, login):
    """Exact match, never a pattern: % and _ are legal in an email local part,
    so an =ilike lookup would let failures against a_b@example.com clear - or
    lock - axb@example.com."""
    with env.registry.cursor() as cr:
        cr.execute("DELETE FROM website_api_login_attempt WHERE login = %s", (login,))

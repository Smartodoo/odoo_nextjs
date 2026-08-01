"""The per-account login throttle, now shared across workers.

Odoo's own _assert_can_auth cools down per SOURCE IP, which an attacker
defeats by rotating IPs against one account. This counter is keyed on the
login string, which closes that gap - but only if every worker sees the same
count. Before this change it was a module-level dict, so `workers = 2` meant
MAX_FAILURES per worker and a full reset on restart.

MEASURED, not assumed: switching is_locked() back to the caller's cursor - the
obvious implementation, and the one this task was originally specified with -
makes test_an_account_locks_after_the_configured_failures fail outright. Odoo
connects REPEATABLE READ (sql_db.py:373), so the caller's snapshot predates
every failure another cursor committed. A shared table read through a stale
snapshot is still a per-process throttle.
"""

from odoo.tests import TransactionCase, tagged

from ..utils import throttle


@tagged('post_install', '-at_install')
class TestLoginThrottle(TransactionCase):

    def setUp(self):
        super().setUp()
        self.login = 'throttle-target@example.com'
        throttle.clear(self.env, self.login)
        self.addCleanup(throttle.clear, self.env, self.login)

    def test_an_account_locks_after_the_configured_failures(self):
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        self.assertTrue(throttle.is_locked(self.env, self.login))

    def test_one_failure_short_of_the_cap_does_not_lock(self):
        for _ in range(throttle.MAX_FAILURES - 1):
            throttle.record_failure(self.env, self.login)
        self.assertFalse(throttle.is_locked(self.env, self.login))

    def test_a_successful_login_clears_the_count(self):
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        throttle.clear(self.env, self.login)
        self.assertFalse(throttle.is_locked(self.env, self.login))

    def test_the_lock_expires_after_the_cooldown(self):
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        with self.registry.cursor() as cr:
            cr.execute(
                "UPDATE website_api_login_attempt "
                "   SET last_failure = now() - interval '1 hour' WHERE login = %s",
                (self.login,))
        self.assertFalse(throttle.is_locked(self.env, self.login))

    def test_the_counter_is_visible_to_a_SECOND_connection(self):
        # THE test. A module-level dict passes every assertion above and fails
        # only this one, which is exactly the shape of the bug being fixed:
        # with workers >= 2 the attacker gets MAX_FAILURES attempts per worker.
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        with self.registry.cursor() as cr:
            other = self.env(cr=cr)
            self.assertTrue(throttle.is_locked(other, self.login))

    def test_counting_a_failure_survives_a_rollback(self):
        # An auth failure path may roll back for reasons that have nothing to
        # do with the throttle. If the count rolls back with it, the throttle
        # is decorative.
        #
        # A savepoint, not cr.rollback(): TransactionCase forbids rolling back
        # the test cursor (common.py:1071). The probe parameter is what makes
        # this non-vacuous - it proves the rollback really did undo work on
        # this cursor, so "the count survived" is a result and not an artefact
        # of nothing having been rolled back.
        class Bail(Exception):
            pass

        probe = 'website_api.throttle_rollback_probe'
        with self.assertRaises(Bail), self.env.cr.savepoint():
            throttle.record_failure(self.env, self.login)
            self.env['ir.config_parameter'].sudo().set_param(probe, 'written')
            raise Bail

        self.assertFalse(self.env['ir.config_parameter'].sudo().get_param(probe),
                         'the savepoint did not roll anything back')
        with self.registry.cursor() as cr:
            record = self.env(cr=cr)['website_api.login_attempt'].sudo().search(
                [('login', '=', self.login)])
            self.assertEqual(record.failures, 1)

    def test_a_login_with_sql_wildcards_is_matched_exactly(self):
        # % and _ are legal in an email local part. An =ilike lookup without
        # escaping would let one attacker's failures lock a different account.
        throttle.clear(self.env, 'a_b@example.com')
        throttle.clear(self.env, 'axb@example.com')
        self.addCleanup(throttle.clear, self.env, 'a_b@example.com')
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, 'a_b@example.com')
        self.assertTrue(throttle.is_locked(self.env, 'a_b@example.com'))
        self.assertFalse(throttle.is_locked(self.env, 'axb@example.com'))

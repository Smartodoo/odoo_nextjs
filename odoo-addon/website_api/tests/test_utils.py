import json
import logging
from unittest.mock import patch

from psycopg2 import IntegrityError, errors

from odoo.exceptions import (
    AccessDenied,
    AccessError,
    ConcurrencyError,
    MissingError,
    UserError,
    ValidationError,
)
from odoo.tests import TransactionCase, tagged

from ..utils.context import allowed_company_ids
from ..utils.response import ApiError, map_exception
from ..utils.revalidate import _register_revalidate
from .common import RevalidationProbe


@tagged('post_install', '-at_install')
class TestErrorMap(TransactionCase):

    def test_access_error_maps_to_403(self):
        self.assertEqual(map_exception(AccessError('nope'))[:2], (403, 'forbidden'))

    def test_missing_error_maps_to_404(self):
        self.assertEqual(map_exception(MissingError('gone'))[:2], (404, 'not_found'))

    def test_validation_error_maps_to_422(self):
        self.assertEqual(map_exception(ValidationError('bad'))[:2], (422, 'unprocessable'))

    def test_user_error_maps_to_422(self):
        self.assertEqual(map_exception(UserError('bad'))[:2], (422, 'unprocessable'))

    def test_integrity_error_maps_to_409(self):
        self.assertEqual(map_exception(IntegrityError('dup'))[:2], (409, 'conflict'))

    def test_unknown_error_maps_to_500_without_leaking_detail(self):
        status, code, message = map_exception(RuntimeError('secret internal detail'))
        self.assertEqual((status, code), (500, 'internal'))
        self.assertNotIn('secret internal detail', message)

    def test_api_error_carries_its_own_status(self):
        self.assertEqual(
            map_exception(ApiError(401, 'unauthorized', 'Authentication required'))[:2],
            (401, 'unauthorized'),
        )

    def test_subclasses_are_checked_before_user_error(self):
        # AccessError/MissingError/ValidationError all subclass UserError, so a
        # naive isinstance(exc, UserError) check first would swallow them as 422.
        self.assertEqual(map_exception(AccessError('nope'))[0], 403)
        self.assertEqual(map_exception(MissingError('gone'))[0], 404)

    def test_access_denied_maps_to_401_not_422(self):
        # AccessDenied subclasses UserError but is a SIBLING of AccessError, so
        # without its own row it falls through to UserError and returns 422.
        # An authentication failure is 401, never "unprocessable entity".
        self.assertEqual(map_exception(AccessDenied())[:2], (401, 'unauthorized'))

    def test_concurrency_error_maps_to_409(self):
        self.assertEqual(map_exception(ConcurrencyError('clash'))[:2], (409, 'conflict'))


@tagged('post_install', '-at_install')
class TestErrorMessageLeakage(TransactionCase):
    """The envelope must not disclose internals to the caller (I-3)."""

    def test_access_error_message_does_not_leak_the_model_name(self):
        # Odoo's own AccessError text names the user id and the technical model.
        real = AccessError(
            "Sorry, Public user (id=3) doesn't have 'read' access to: "
            "- Headless CMS Page (website_api.block_page)"
        )
        message = map_exception(real)[2]
        self.assertNotIn('website_api.block_page', message)
        self.assertNotIn('id=3', message)

    def test_access_denied_message_does_not_echo_the_exception(self):
        message = map_exception(AccessDenied('wrong password for user bob'))[2]
        self.assertNotIn('bob', message)

    def test_integrity_error_message_does_not_leak_constraint_detail(self):
        real = IntegrityError(
            'duplicate key value violates unique constraint '
            '"website_api_block_page_slug_website_uniq"\nDETAIL:  Key (slug)=(about-us) exists.'
        )
        message = map_exception(real)[2]
        self.assertNotIn('slug', message)
        self.assertNotIn('about-us', message)

    def test_user_facing_errors_are_still_echoed(self):
        # These are written BY developers FOR end users; hiding them would make
        # the API useless. Only the internals-bearing classes are redacted.
        self.assertEqual(map_exception(UserError('Quantity must be positive'))[2],
                         'Quantity must be positive')
        self.assertEqual(map_exception(ValidationError('Slug is required'))[2],
                         'Slug is required')


@tagged('post_install', '-at_install')
class TestCompanyBinding(TransactionCase):
    """I-5: binding the website company must never raise for the caller."""

    def setUp(self):
        super().setUp()
        self.website = self.env['website'].search([], limit=1)
        self.other_company = self.env['res.company'].create({'name': 'Unrelated Co'})

    def test_public_user_gets_the_website_company(self):
        public = self.website.user_id
        self.assertEqual(allowed_company_ids(self.website, public), [self.website.company_id.id])

    def test_member_of_the_website_company_gets_it(self):
        user = self.env['res.users'].create({
            'name': 'Member', 'login': 'wapi-member',
            'company_id': self.website.company_id.id,
            'company_ids': [(6, 0, [self.website.company_id.id])],
        })
        self.assertEqual(allowed_company_ids(self.website, user), [self.website.company_id.id])

    def test_outsider_falls_back_to_their_own_company(self):
        # Forcing the website company here makes env.company raise AccessError
        # lazily, deep inside unrelated code, with no useful stack.
        user = self.env['res.users'].create({
            'name': 'Outsider', 'login': 'wapi-outsider',
            'company_id': self.other_company.id,
            'company_ids': [(6, 0, [self.other_company.id])],
        })
        self.assertEqual(allowed_company_ids(self.website, user), [self.other_company.id])

    def test_outsider_binding_does_not_raise_on_env_company(self):
        user = self.env['res.users'].create({
            'name': 'Outsider2', 'login': 'wapi-outsider2',
            'company_id': self.other_company.id,
            'company_ids': [(6, 0, [self.other_company.id])],
        })
        env = self.env(user=user, context=dict(
            self.env.context, allowed_company_ids=allowed_company_ids(self.website, user)))
        self.assertTrue(env.company)  # would raise AccessError before the fix


@tagged('post_install', '-at_install')
class TestPageRevalidationHooks(RevalidationProbe, TransactionCase):

    def setUp(self):
        super().setUp()
        icp = self.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3000/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')
        self._reset_pending()

    def test_create_queues_the_page_tag(self):
        # Since the draft/published split, creating an UNPUBLISHED page is
        # deliberately silent (nothing public changed); a published create fires.
        self.env['website_api.block_page'].create(
            {'name': 'A', 'slug': 'a', 'is_published': True})
        self.assertIn('page:a', self._pending())

    def test_create_of_a_draft_page_is_silent(self):
        self.env['website_api.block_page'].create({'name': 'D', 'slug': 'd'})
        self.assertEqual(self._pending(), set())

    def test_write_queues_both_old_and_new_slug(self):
        page = self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self._reset_pending()
        page.write({'slug': 'a-renamed'})
        # The old URL's cache entry must be invalidated too, or it serves
        # forever. Since Slice 4: every public content change also purges the
        # sitemap, and a slug rename mints a 301 => the redirect map is stale.
        self.assertEqual(self._pending(),
                         {'page:a', 'page:a-renamed', 'sitemap', 'redirects'})

    def test_unlink_queues_the_page_tag(self):
        page = self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self._reset_pending()
        page.unlink()
        self.assertIn('page:a', self._pending())

    def test_bulk_write_emits_one_union_not_n_requests(self):
        Page = self.env['website_api.block_page']
        pages = Page.create([{'name': 'A', 'slug': 'a'}, {'name': 'B', 'slug': 'b'}])
        self._reset_pending()
        pages.write({'is_published': True})
        # 'sitemap' is queued once per page by the hook, so the coalescing is
        # what makes this ONE row rather than two - and one row is what makes
        # the drain send one request instead of N.
        self.assertEqual(self._pending(), {'page:a', 'page:b', 'sitemap'})
        self.assertEqual(
            self.env['website_api.revalidation_outbox'].search_count(
                [('tag', '=', 'sitemap'), ('state', '=', 'pending')]), 1)


@tagged('post_install', '-at_install')
class TestConcurrencyRetryPassthrough(TransactionCase):
    """Postgres conflicts must ESCAPE the guard so Odoo can retry them.

    odoo/service/model.py retries LockNotAvailable, SerializationFailure and
    DeadlockDetected up to 5 times, and retrying() is one frame above
    @api_endpoint. Enveloping one of them consumes it: the caller gets a tidy
    500 and the retry that was about to succeed never runs.

    Found for real — two e2e specs touching the same res_partner raced, the
    settle endpoint answered 500, and the payment failed for a reason Odoo
    would have resolved by itself on the next attempt.
    """

    def _wrapped(self, exc):
        """Run a body that raises `exc` through the REAL decorator.

        Only the collaborators that need a live request are stubbed:
        apply_request_context, and the two response builders (error() reads
        the request id). The exception handling under test is untouched.
        """
        from ..utils import auth_guard

        @auth_guard.api_endpoint(csrf=False)
        def body():
            raise exc

        with patch.object(auth_guard, 'apply_request_context', lambda: None), \
                patch.object(auth_guard, 'error',
                             lambda status, code, message: (status, code)), \
                patch.object(auth_guard, '_seed_csrf_cookie', lambda r: r):
            return body()

    def test_serialization_failure_propagates(self):
        with self.assertRaises(errors.SerializationFailure):
            self._wrapped(errors.SerializationFailure('concurrent update'))

    def test_deadlock_propagates(self):
        with self.assertRaises(errors.DeadlockDetected):
            self._wrapped(errors.DeadlockDetected('deadlock'))

    def test_lock_not_available_propagates(self):
        with self.assertRaises(errors.LockNotAvailable):
            self._wrapped(errors.LockNotAvailable('locked'))

    def test_an_ordinary_error_is_still_enveloped(self):
        # The other half. Without it, a guard that simply re-raised
        # EVERYTHING would pass the three tests above and the envelope --
        # this decorator's entire purpose -- would be gone.
        self.assertEqual(self._wrapped(ValidationError('bad input')),
                         (422, 'unprocessable'))


@tagged('post_install', '-at_install')
class TestRequestIdLogging(TransactionCase):

    def test_the_filter_injects_a_placeholder_outside_a_request(self):
        # Cron and shell code log through the same handlers. If the filter
        # raises or omits the attribute there, the formatter dies with a
        # KeyError and takes the log line with it - which is how a logging
        # change turns into a silent outage.
        from ..utils.logging import RequestIdFilter
        record = logging.LogRecord('x', logging.INFO, __file__, 1, 'msg', (), None)
        self.assertTrue(RequestIdFilter().filter(record))
        self.assertEqual(record.request_id, '-')

    def test_a_forged_id_cannot_inject_a_second_log_line(self):
        # The id arrives in a header, so it is attacker-controlled. A newline
        # in a log line is how one request fabricates a plausible second entry.
        from ..utils.logging import sanitize
        self.assertEqual(sanitize('abc-123\nERROR fake line'), 'abc-123ERRORfakeline')
        self.assertEqual(sanitize(''), '-')
        self.assertEqual(sanitize(None), '-')
        self.assertEqual(len(sanitize('x' * 500)), 64)

    def test_installing_twice_does_not_stack_filters(self):
        # dev_mode reloads the addon on every edit. Stacking a filter per
        # reload would quietly turn one log line into N.
        from ..utils.logging import RequestIdFilter, install
        install()
        install()
        for handler in logging.getLogger().handlers:
            attached = [f for f in handler.filters if isinstance(f, RequestIdFilter)]
            self.assertLessEqual(len(attached), 1)

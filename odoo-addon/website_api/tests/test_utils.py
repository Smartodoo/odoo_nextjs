import json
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
from ..utils.revalidate import _DATA_KEY, _post_tags, _register_revalidate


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
class TestRevalidatePost(TransactionCase):
    """Cover the actual Odoo -> Next.js wire contract (I-6) and C-1."""

    def test_post_tags_sends_a_json_post_with_the_secret_header(self):
        with patch('urllib.request.urlopen') as urlopen:
            _post_tags('http://127.0.0.1:3100/api/revalidate', 's3cret', {'page:b', 'page:a'})
            self.assertEqual(urlopen.call_count, 1)
            req = urlopen.call_args.args[0]

        self.assertEqual(req.get_method(), 'POST')
        self.assertEqual(req.full_url, 'http://127.0.0.1:3100/api/revalidate')
        # Header keys are capitalised by urllib, so compare case-insensitively.
        headers = {k.lower(): v for k, v in req.header_items()}
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertEqual(headers['x-revalidate-secret'], 's3cret')
        self.assertEqual(json.loads(req.data.decode()), {'tags': ['page:a', 'page:b']})

    def test_post_tags_uses_a_short_timeout(self):
        with patch('urllib.request.urlopen') as urlopen:
            _post_tags('http://127.0.0.1:3100/api/revalidate', 's', {'page:a'})
        self.assertLessEqual(urlopen.call_args.kwargs['timeout'], 2)

    def test_transport_failure_does_not_propagate(self):
        with patch('urllib.request.urlopen', side_effect=OSError('connection refused')):
            _post_tags('http://127.0.0.1:3100/api/revalidate', 's', {'page:a'})

    def test_unexpected_error_does_not_propagate(self):
        # C-1 REGRESSION: this runs as a post-commit callback, AFTER the SQL
        # commit already succeeded. Raising here 500s a write that did commit,
        # skips every other module's post-commit callback, and leaves the
        # cursor's Callbacks state dirty for the next transaction.
        with patch('urllib.request.urlopen', side_effect=RuntimeError('boom')):
            _post_tags('http://127.0.0.1:3100/api/revalidate', 's', {'page:a'})

    def test_malformed_url_does_not_propagate(self):
        # C-1: urllib.request.Request('not a url') raises ValueError before any
        # network call, so building the Request outside the try was fatal.
        _post_tags('not a url', 's', {'page:a'})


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
class TestRevalidateRegistration(TransactionCase):

    def setUp(self):
        super().setUp()
        icp = self.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3000/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)

    def test_tags_accumulate_and_dedupe_within_one_transaction(self):
        _register_revalidate(self.env, {'page:a'})
        _register_revalidate(self.env, {'page:b', 'page:a'})
        self.assertEqual(self.env.cr.postcommit.data[_DATA_KEY], {'page:a', 'page:b'})

    def test_only_one_callback_is_registered_per_transaction(self):
        before = len(self.env.cr.postcommit._funcs)
        _register_revalidate(self.env, {'page:a'})
        _register_revalidate(self.env, {'page:b'})
        _register_revalidate(self.env, {'page:c'})
        self.assertEqual(len(self.env.cr.postcommit._funcs) - before, 1)

    def test_empty_tag_set_registers_nothing(self):
        before = len(self.env.cr.postcommit._funcs)
        _register_revalidate(self.env, set())
        self.assertEqual(len(self.env.cr.postcommit._funcs), before)
        self.assertNotIn(_DATA_KEY, self.env.cr.postcommit.data)

    def test_unconfigured_target_is_a_no_op(self):
        self.env['ir.config_parameter'].sudo().set_param('website_api.revalidate_url', '')
        before = len(self.env.cr.postcommit._funcs)
        _register_revalidate(self.env, {'page:a'})
        self.assertEqual(len(self.env.cr.postcommit._funcs), before)


@tagged('post_install', '-at_install')
class TestPageRevalidationHooks(TransactionCase):

    def setUp(self):
        super().setUp()
        icp = self.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3000/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)

    def _pending(self):
        return self.env.cr.postcommit.data.get(_DATA_KEY, set())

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
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)
        page.write({'slug': 'a-renamed'})
        # The old URL's cache entry must be invalidated too, or it serves
        # forever. Since Slice 4: every public content change also purges the
        # sitemap, and a slug rename mints a 301 => the redirect map is stale.
        self.assertEqual(self._pending(),
                         {'page:a', 'page:a-renamed', 'sitemap', 'redirects'})

    def test_unlink_queues_the_page_tag(self):
        page = self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)
        page.unlink()
        self.assertIn('page:a', self._pending())

    def test_bulk_write_emits_one_union_not_n_requests(self):
        Page = self.env['website_api.block_page']
        pages = Page.create([{'name': 'A', 'slug': 'a'}, {'name': 'B', 'slug': 'b'}])
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)
        before = len(self.env.cr.postcommit._funcs)
        pages.write({'is_published': True})
        self.assertEqual(len(self.env.cr.postcommit._funcs) - before, 1)
        self.assertEqual(self._pending(), {'page:a', 'page:b', 'sitemap'})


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

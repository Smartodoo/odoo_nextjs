from psycopg2 import IntegrityError

from odoo.exceptions import AccessError, MissingError, UserError, ValidationError
from odoo.tests import TransactionCase, tagged

from ..utils.response import ApiError, map_exception
from ..utils.revalidate import _DATA_KEY, _register_revalidate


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
        self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self.assertIn('page:a', self._pending())

    def test_write_queues_both_old_and_new_slug(self):
        page = self.env['website_api.block_page'].create({'name': 'A', 'slug': 'a'})
        self.env.cr.postcommit.data.pop(_DATA_KEY, None)
        page.write({'slug': 'a-renamed'})
        # The old URL's cache entry must be invalidated too, or it serves forever.
        self.assertEqual(self._pending(), {'page:a', 'page:a-renamed'})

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
        self.assertEqual(self._pending(), {'page:a', 'page:b'})

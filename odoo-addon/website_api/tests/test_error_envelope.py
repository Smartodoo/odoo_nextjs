"""End-to-end proof that a real ORM exception leaves as a JSON envelope (I-1).

The unit tests around map_exception only prove the mapping table. They cannot
prove that the exception actually reaches map_exception: an error raised at
FLUSH time is thrown by odoo.service.model.retrying() AFTER the controller has
returned, i.e. outside anything the decorator used to wrap (C-2). That gap is
invisible without an HTTP-level test, so it gets one.

The probe routes below live in the tests package, which Odoo imports only when
running tests. They are therefore never part of the shipped API surface. The
routing map is an ormcache ('routing'), so it is cleared once these controller
classes exist, otherwise a map built earlier in the run would not know them.
"""

from odoo import http
from odoo.exceptions import ValidationError
from odoo.http import request
from odoo.tests import HttpCase, tagged

from ..utils.auth_guard import api_endpoint

PROBE_ROOT = '/website_api/tests/probe'


class ErrorProbeController(http.Controller):
    """Test-only endpoints that raise genuine ORM errors through the guard."""

    @http.route(
        f'{PROBE_ROOT}/missing', type='http', auth='public', methods=['GET'],
        csrf=False, save_session=False,
    )
    @api_endpoint()
    def probe_missing(self, **kwargs):
        # A real MissingError from the ORM, not a hand-constructed one.
        return request.env['website_api.block_page'].sudo().browse(2_000_000_000).name

    @http.route(
        f'{PROBE_ROOT}/access/<int:page_id>', type='http', auth='public', methods=['GET'],
        csrf=False, save_session=False,
    )
    @api_endpoint()
    def probe_access(self, page_id, **kwargs):
        # Reading a row the public record rule excludes raises a real AccessError
        # whose stock message names the user id and the technical model.
        return request.env['website_api.block_page'].browse(page_id).name

    @http.route(
        f'{PROBE_ROOT}/flush', type='http', auth='public', methods=['GET'],
        csrf=False, save_session=False,
    )
    @api_endpoint()
    def probe_flush(self, **kwargs):
        """Raise at FLUSH time, after the controller body has already returned.

        A precommit callback is the honest stand-in here: it is fired by
        env.cr.flush(), which is precisely the call odoo.service.model.retrying()
        makes once the controller has returned, and it is the same hook core
        modules use for deferred work that can raise (mail_thread._track_finalize,
        account.company's try_loading). A real SQL constraint would also raise at
        this point but would additionally poison the PG transaction, so the test
        would then be measuring the abort rather than the enveloping.
        """
        def raise_at_flush():
            raise ValidationError('constraint violated at flush time')

        request.env.cr.precommit.add(raise_at_flush)
        return request.make_json_response({'data': 'ok'})


@tagged('post_install', '-at_install')
class TestErrorEnvelopeEndToEnd(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        # The probe controllers only became importable now; force a rebuild.
        cls.env.registry.clear_cache('routing')

    @classmethod
    def tearDownClass(cls):
        cls.env.registry.clear_cache('routing')
        super().tearDownClass()

    def _assert_envelope(self, response, status, code):
        self.assertEqual(response.status_code, status)
        self.assertIn('application/json', response.headers['Content-Type'])
        self.assertNotIn('<html', response.text.lower())
        body = response.json()
        self.assertEqual(body['error']['code'], code)
        self.assertIn('message', body['error'])
        self.assertIn('details', body['error'])
        self.assertIn('request_id', body['meta'])
        return body

    def test_missing_error_becomes_a_404_json_envelope(self):
        self._assert_envelope(self.url_open(f'{PROBE_ROOT}/missing'), 404, 'not_found')

    def test_access_error_becomes_a_403_json_envelope(self):
        draft = self.env['website_api.block_page'].create({
            'name': 'Draft', 'slug': 'probe-draft', 'is_published': False,
        })
        self.env.flush_all()
        response = self.url_open(f'{PROBE_ROOT}/access/{draft.id}')
        body = self._assert_envelope(response, 403, 'forbidden')
        # I-3 end to end: Odoo's stock AccessError text names the technical
        # model and the offending user id. Neither may reach the caller.
        self.assertNotIn('block_page', body['error']['message'])
        self.assertNotIn('block_page', response.text)

    def test_flush_time_error_becomes_a_json_envelope_not_html(self):
        # C-2 REGRESSION: without an explicit flush inside the guard this
        # returns werkzeug's HTML 500 page, because retrying() flushes after
        # the controller returns and the decorator is no longer on the stack.
        self._assert_envelope(self.url_open(f'{PROBE_ROOT}/flush'), 422, 'unprocessable')

    def test_error_responses_still_seed_the_csrf_cookie(self):
        # A client whose very first call errors must still get a token,
        # otherwise it can never make a state-changing request.
        response = self.url_open(f'{PROBE_ROOT}/missing')
        self.assertIn('csrf_token', response.cookies.get_dict())

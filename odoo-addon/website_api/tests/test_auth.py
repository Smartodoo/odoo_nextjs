import json

from odoo.tests import HttpCase, tagged

from ..utils import throttle


@tagged('post_install', '-at_install')
class AuthCase(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.portal_user = cls.env['res.users'].create({
            'name': 'Portal Probe',
            'login': 'portal.probe@example.com',
            'password': 'portal-probe-pw-1',
            'group_ids': [(6, 0, [cls.env.ref('base.group_portal').id])],
        })
        cls.internal_user = cls.env['res.users'].create({
            'name': 'Internal Probe',
            'login': 'internal.probe@example.com',
            'password': 'internal-probe-pw-1',
            'group_ids': [(6, 0, [cls.env.ref('base.group_user').id])],
        })

    def setUp(self):
        super().setUp()
        # Pin the allowlist rather than inherit deployment config: the guard
        # rejects an origin-less mutation as soon as the parameter is non-empty.
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', 'http://localhost:3100')

        # Our throttle is PROCESS-local, not transactional, and HttpCase serves
        # requests from threads in this very process - so a test that burns
        # attempts would lock every later test out with the wrong error code.
        throttle.reset()

        # Odoo's own cooldown (res_users.py:1212) is keyed on the SOURCE IP, and
        # every request in this suite comes from 127.0.0.1. Left enabled it
        # would answer 401 for the whole class after any five failures, hiding
        # the per-account throttle that is actually under test here. Clearing
        # the registry map is not enough: a single test method can exceed the
        # threshold on its own.
        failures = getattr(self.env.registry, '_login_failures', None)
        if failures is not None:
            failures.clear()
        self.env['ir.config_parameter'].sudo().set_param('base.login_cooldown_after', '0')

        self.url_open('/api/v1/me')  # seeds the csrf_token cookie
        self.token = self.opener.cookies.get('csrf_token')

    def post(self, path, payload):
        return self.url_open(
            path,
            data=json.dumps(payload).encode(),
            headers={
                'Content-Type': 'application/json',
                'X-CSRF-Token': self.token,
                'Origin': 'http://localhost:3100',
            },
        )


@tagged('post_install', '-at_install')
class TestLogin(AuthCase):

    def test_a_portal_user_logs_in_and_the_session_sticks(self):
        body = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        }).json()
        self.assertFalse(body['data']['mfa_required'])
        self.assertEqual(body['data']['user']['id'], self.portal_user.id)

        # The session must survive the response, or the cart is anonymous again
        # on the very next request. This is what save_session=False would break.
        me = self.url_open('/api/v1/me').json()
        self.assertTrue(me['data']['authenticated'])

    def test_an_internal_user_is_refused_and_left_logged_out(self):
        # No employee session may ever be minted through the storefront API.
        # Correct credentials, and still 403.
        response = self.post('/api/v1/auth/login', {
            'login': 'internal.probe@example.com', 'password': 'internal-probe-pw-1',
        })
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'internal_login_forbidden')

        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'],
                         'an internal session survived a rejected login')

    def test_a_wrong_password_is_401_with_a_generic_message(self):
        response = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'wrong',
        })
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()['error']['code'], 'invalid_credentials')

    def test_an_unknown_login_is_indistinguishable_from_a_wrong_password(self):
        # User enumeration guard: same status, same code, same message.
        unknown = self.post('/api/v1/auth/login', {
            'login': 'nobody@example.com', 'password': 'wrong',
        })
        wrong = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'also-wrong',
        })
        self.assertEqual(unknown.status_code, wrong.status_code)
        self.assertEqual(unknown.json()['error'], wrong.json()['error'])

    def test_login_without_a_csrf_token_is_refused(self):
        response = self.url_open(
            '/api/v1/auth/login',
            data=json.dumps({'login': 'portal.probe@example.com',
                             'password': 'portal-probe-pw-1'}).encode(),
            headers={'Content-Type': 'application/json'},
        )
        self.assertEqual(response.status_code, 403)

    def test_repeated_failures_trip_the_account_throttle(self):
        for _ in range(6):
            self.post('/api/v1/auth/login',
                      {'login': 'portal.probe@example.com', 'password': 'wrong'})
        # The correct password is now refused during the cooldown window, and
        # the response must not reveal that the password was right.
        response = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        })
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'login_throttled')

    def test_the_throttle_is_keyed_on_the_account_not_the_process(self):
        # The positive control for the test above: another account must still be
        # able to log in, or "throttled" would be indistinguishable from
        # "login is simply broken after any failure".
        for _ in range(6):
            self.post('/api/v1/auth/login',
                      {'login': 'nobody@example.com', 'password': 'wrong'})
        response = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        })
        self.assertEqual(response.status_code, 200)

    def test_logging_out_clears_the_session(self):
        self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        })
        response = self.post('/api/v1/auth/logout', {})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['logged_out'])

        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'])

    def test_logout_requires_a_session(self):
        response = self.post('/api/v1/auth/logout', {})
        self.assertEqual(response.status_code, 401)

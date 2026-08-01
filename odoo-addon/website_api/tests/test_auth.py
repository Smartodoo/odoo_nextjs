import base64
import json
import os
import time

from odoo.tests import HttpCase, tagged

from odoo.addons.auth_totp.models.totp import TOTP_SECRET_SIZE, hotp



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

        # Our throttle commits on its OWN cursor (utils/throttle.py), precisely
        # so a count survives a rollback - which means TransactionCase's
        # rollback does NOT undo it and a test that burns attempts would lock
        # every later test out with the wrong error code. Clear the table.
        with self.registry.cursor() as cr:
            cr.execute("DELETE FROM website_api_login_attempt")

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

    def test_editor_internal_user_may_log_in(self):
        editor = self.env['res.users'].create({
            'name': 'Login Editor', 'login': 'login-editor@example.com',
            'email': 'login-editor@example.com', 'password': 'editor123456',
            'group_ids': [
                (4, self.env.ref('base.group_user').id),
                (4, self.env.ref('website_api.group_website_api_editor').id),
            ],
        })
        response = self.post('/api/v1/auth/login', {
            'login': 'login-editor@example.com', 'password': 'editor123456'})
        self.assertEqual(response.status_code, 200)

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


@tagged('post_install', '-at_install')
class TestCartMergeOnLogin(AuthCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.website = cls.env['website'].search([], limit=1)
        cls.product_a, cls.product_b, cls.product_c = [
            cls.env['product.product'].create({
                'name': f'Merge Probe {suffix}', 'list_price': 10.0,
                'sale_ok': True, 'is_published': True, 'type': 'consu',
            })
            for suffix in ('A', 'B', 'C')
        ]

    def _add(self, product, quantity):
        return self.post('/api/v1/cart/lines',
                         {'product_id': product.id, 'quantity': quantity})

    def _login(self):
        return self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        }).json()

    def _user_cart_with(self, lines):
        cart = self.env['sale.order'].create({
            'partner_id': self.portal_user.partner_id.id,
            'website_id': self.website.id,
        })
        for product, qty in lines:
            self.env['sale.order.line'].create({
                'order_id': cart.id, 'product_id': product.id, 'product_uom_qty': qty,
            })
        return cart

    def test_guest_lines_merge_into_the_users_existing_cart(self):
        user_cart = self._user_cart_with(((self.product_a, 3), (self.product_c, 1)))

        # Anonymous cart in this session: A(2), B(1).
        self._add(self.product_a, 2)
        guest_cart_id = self._add(self.product_b, 1).json()['data']['cart']['id']
        self.assertNotEqual(guest_cart_id, user_cart.id,
                            'the fixture never produced a distinct guest cart')

        body = self._login()

        merged = {line['product_id']: line['qty'] for line in body['data']['cart']['lines']}
        self.assertEqual(merged.get(self.product_a.id), 5, 'quantities were not summed')
        self.assertEqual(merged.get(self.product_b.id), 1, 'a guest-only line was lost')
        self.assertEqual(merged.get(self.product_c.id), 1, 'a user-only line was lost')
        self.assertEqual(body['data']['cart']['id'], user_cart.id,
                         "the merge target must be the user's own cart")

        guest_cart = self.env['sale.order'].browse(guest_cart_id)
        guest_cart.invalidate_recordset(['state'])
        self.assertEqual(guest_cart.state, 'cancel',
                         'the guest cart must be cancelled, never deleted')

    def test_a_guest_cart_with_no_user_cart_is_simply_adopted(self):
        self._add(self.product_a, 2)
        body = self._login()

        cart = body['data']['cart']
        self.assertEqual(len(cart['lines']), 1)
        self.assertEqual(cart['lines'][0]['qty'], 2)
        self.assertEqual(
            self.env['sale.order'].browse(cart['id']).partner_id,
            self.portal_user.partner_id,
            'an adopted guest cart must be reassigned to the partner')

    def test_logging_in_with_no_guest_cart_keeps_the_user_cart(self):
        user_cart = self._user_cart_with(((self.product_c, 4),))
        body = self._login()
        self.assertEqual(body['data']['cart']['id'], user_cart.id)
        self.assertEqual(body['data']['cart']['lines'][0]['qty'], 4)

    def test_the_merged_cart_is_the_one_the_next_request_sees(self):
        # The merge is worthless if it only fixes the login response: the
        # session key must point at the surviving cart, or the very next
        # /api/v1/cart falls back to the cancelled guest order or re-resurrects
        # an abandoned one.
        user_cart = self._user_cart_with(((self.product_c, 1),))
        self._add(self.product_a, 2)
        self._login()

        cart = self.url_open('/api/v1/cart').json()['data']['cart']
        self.assertEqual(cart['id'], user_cart.id)
        self.assertEqual(
            {line['product_id']: line['qty'] for line in cart['lines']},
            {self.product_c.id: 1, self.product_a.id: 2})

    def test_merging_re_evaluates_prices_under_the_users_pricelist(self):
        # Prices belong to Odoo even across a merge: the guest may have been on
        # a geo/anonymous pricelist that the account does not get.
        self._add(self.product_a, 1)
        body = self._login()

        cart = self.env['sale.order'].browse(body['data']['cart']['id'])
        self.assertEqual(cart.pricelist_id,
                         self.portal_user.partner_id.property_product_pricelist)
        self.assertEqual(body['data']['cart']['lines'][0]['price_unit'],
                         cart.order_line[0].price_unit)


@tagged('post_install', '-at_install')
class TestMfa(AuthCase):
    """The TOTP protocol, exercised against auth_totp's real check.

    Nothing here is mocked. The code is derived from the user's own secret with
    Odoo's own hotp(), so a green run means auth_totp accepted a value it
    computed independently - patching _check_credentials would only prove that
    the controller calls a stub.
    """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.totp_user = cls.env['res.users'].create({
            'name': 'Totp Probe',
            'login': 'totp.probe@example.com',
            'password': 'totp-probe-pw-1',
            'group_ids': [(6, 0, [cls.env.ref('base.group_portal').id])],
        })
        # totp_secret is groups=NO_ACCESS with a raw-SQL inverse
        # (auth_totp/models/res_users.py:222), so sudo().write is the only way
        # in. TOTP_SECRET_SIZE is in bits; b32 wants bytes.
        cls.totp_user.sudo().totp_secret = base64.b32encode(
            os.urandom(TOTP_SECRET_SIZE // 8)).decode()

    def setUp(self):
        super().setUp()
        # Guard against a vacuous suite: if the fixture silently failed to take,
        # every assertion below would still pass for the wrong reason - a user
        # with no second factor is finalized by the password alone.
        self.assertTrue(self.totp_user.sudo().totp_enabled,
                        'the fixture did not enable TOTP; these tests would be vacuous')
        self.assertEqual(self.totp_user.sudo()._mfa_type(), 'totp')
        self.assertTrue(self.totp_user.sudo()._mfa_url(),
                        'Odoo would finalize this session without a second factor')

    def _current_code(self):
        """The code auth_totp is expecting right now, from the user's own secret.

        Odoo 19's TOTP class exposes only match(); the code itself comes from
        the module-level hotp() over the same counter match() scans
        (auth_totp/models/totp.py:44).
        """
        secret = self.totp_user.sudo().totp_secret
        return str(hotp(base64.b32decode(secret), int(time.time() / 30))).zfill(6)

    def _password_login(self):
        return self.post('/api/v1/auth/login', {
            'login': 'totp.probe@example.com', 'password': 'totp-probe-pw-1',
        })

    def test_a_password_alone_does_not_finalize_a_totp_session(self):
        body = self._password_login().json()
        self.assertTrue(body['data']['mfa_required'])
        self.assertNotIn('user', body['data'],
                         'a partial session must not expose the user')

        # The critical assertion: the session is NOT usable yet.
        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'],
                         'a TOTP user got a usable session from a password alone')

    def test_a_valid_code_finalizes_the_session(self):
        self._password_login()
        body = self.post('/api/v1/auth/mfa', {'totp_token': self._current_code()}).json()
        self.assertFalse(body['data']['mfa_required'])
        self.assertEqual(body['data']['user']['id'], self.totp_user.id)

        me = self.url_open('/api/v1/me').json()
        self.assertTrue(me['data']['authenticated'])

    def test_a_wrong_code_is_401_and_leaves_the_session_partial(self):
        self._password_login()
        wrong = '000000' if self._current_code() != '000000' else '111111'
        response = self.post('/api/v1/auth/mfa', {'totp_token': wrong})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()['error']['code'], 'invalid_totp')

        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'])

    def test_a_malformed_code_is_422(self):
        self._password_login()
        response = self.post('/api/v1/auth/mfa', {'totp_token': 'not-a-code'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'invalid_totp_format')

    def test_mfa_without_a_pending_login_is_409(self):
        response = self.post('/api/v1/auth/mfa', {'totp_token': '123456'})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()['error']['code'], 'no_pending_mfa')

    def test_a_valid_code_for_a_session_that_never_logged_in_is_refused(self):
        # Knowing the code is not enough: without pre_uid there is nothing to
        # finalize, and the endpoint must not go looking for a user itself.
        response = self.post('/api/v1/auth/mfa', {'totp_token': self._current_code()})
        self.assertEqual(response.status_code, 409)

        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'])

    def test_the_guest_cart_still_merges_across_the_second_factor(self):
        # The cart id is read from the session on the LOGIN request but consumed
        # on the MFA one; a merge that only works for password-only accounts
        # would silently drop every TOTP shopper's basket.
        product = self.env['product.product'].create({
            'name': 'Mfa Merge Probe', 'list_price': 10.0,
            'sale_ok': True, 'is_published': True, 'type': 'consu',
        })
        self.post('/api/v1/cart/lines', {'product_id': product.id, 'quantity': 3})

        self._password_login()
        body = self.post('/api/v1/auth/mfa', {'totp_token': self._current_code()}).json()

        cart = body['data']['cart']
        self.assertEqual(cart['lines'][0]['qty'], 3)
        self.assertEqual(
            self.env['sale.order'].browse(cart['id']).partner_id,
            self.totp_user.partner_id)

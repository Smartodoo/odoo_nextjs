from odoo.tests import HttpCase, tagged


@tagged('post_install', '-at_install')
class TestMe(HttpCase):

    def test_anonymous_caller_is_not_authenticated(self):
        body = self.url_open('/api/v1/me').json()
        self.assertFalse(body['data']['authenticated'])
        self.assertIsNone(body['data']['partner'])

    def test_session_cookie_binds_the_request_to_the_real_user(self):
        # Proves auth='public' + a session cookie yields the logged-in user,
        # which is what makes Odoo's record rules apply to our endpoints.
        self.authenticate('admin', 'admin')
        body = self.url_open('/api/v1/me').json()
        self.assertTrue(body['data']['authenticated'])
        self.assertEqual(
            body['data']['partner']['id'],
            self.env.ref('base.user_admin').partner_id.id,
        )

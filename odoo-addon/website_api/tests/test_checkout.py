"""Checkout step endpoints: summary, contact, address.

The summary is the single authoritative snapshot: every money value it carries
is Odoo's own, and the minor-units integer the PSP will charge is computed by
payment.utils - never by TypeScript. The contact and address steps mutate the
session's cart only; the anti-takeover and stale-intent tests are DENIALS and
each one is mutation-tested (delete the control, watch the test fail).
"""

from .common import CheckoutCommon


class TestCheckoutSummary(CheckoutCommon):

    def test_summary_totals_are_odoos_own(self):
        self.seed_cart(qty=2)
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.status_code, 200, response.text)
        data = self.json_of(response)['data']['summary']

        order = self.env['sale.order'].search(
            [('id', '=', data['order_id'])], limit=1).sudo()
        self.assertEqual(data['amount_untaxed'], order.amount_untaxed)
        self.assertEqual(data['amount_tax'], order.amount_tax)
        self.assertEqual(data['amount_total'], order.amount_total)
        self.assertEqual(data['currency'], order.currency_id.name)

    def test_summary_exposes_minor_units_computed_by_odoo(self):
        # The PSP charges in minor units. If TypeScript did the *100 it would be
        # doing money arithmetic, and it would be wrong for JPY (0 decimals) and
        # for the currencies in payment.utils.CURRENCY_MINOR_UNITS.
        self.seed_cart()
        data = self.json_of(self.api_get('/api/v1/checkout/summary'))['data']['summary']
        order = self.env['sale.order'].browse(data['order_id']).sudo()
        from odoo.addons.payment import utils as payment_utils
        self.assertEqual(
            data['amount_total_minor'],
            payment_utils.to_minor_currency_units(order.amount_total, order.currency_id))
        self.assertIsInstance(data['amount_total_minor'], int)

    def test_summary_is_never_cached(self):
        self.seed_cart()
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.headers.get('Cache-Control'), 'private, no-store')
        self.assertEqual(response.headers.get('Vary'), 'Cookie')

    def test_summary_without_a_cart_is_404(self):
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_cart')

    def test_steps_start_incomplete(self):
        self.seed_cart()
        steps = self.json_of(self.api_get('/api/v1/checkout/summary'))['data']['summary']['steps']
        self.assertFalse(steps['contact'])
        self.assertFalse(steps['address'])
        self.assertFalse(steps['delivery'])
        self.assertFalse(steps['ready_to_pay'])

    def test_summary_never_leaks_cost_or_margin_fields(self):
        self.seed_cart()
        data = self.json_of(self.api_get('/api/v1/checkout/summary'))['data']['summary']
        blob = str(data)
        for leaked in ('margin', 'purchase_price', 'standard_price'):
            self.assertNotIn(leaked, blob)


class TestCheckoutContact(CheckoutCommon):

    def _user_cleanup(self, user):
        # Ordering is load-bearing (CLAUDE.md e2e teardown, same FKs here):
        # carts first (sale_order.partner_id RESTRICTs the partner), then the
        # user, then the partner - res.partner._unlink_except_user refuses to
        # drop a contact while its user still exists (base/res_partner.py:930).
        partner = user.partner_id

        def cleanup():
            self.env['sale.order'].sudo().search(
                [('partner_id', '=', partner.id), ('state', '=', 'draft')]).unlink()
            user.unlink()
            partner.unlink()

        self.addCleanup(cleanup)

    def test_guest_contact_creates_a_partner_and_binds_the_order(self):
        cart = self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact',
                                  {'email': 'ada@example.com', 'name': 'Ada Lovelace'})
        self.assertEqual(response.status_code, 200, response.text)
        summary = self.json_of(response)['data']['summary']
        self.assertTrue(summary['steps']['contact'])
        self.assertEqual(summary['contact']['email'], 'ada@example.com')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_id.email, 'ada@example.com')
        self.assertFalse(order.partner_id.user_ids, "a guest partner must not gain a login")

    def test_guest_contact_reuses_a_prior_guest_partner(self):
        guest = self.env['res.partner'].create(
            {'name': 'Returning guest', 'email': 'guest@example.com'})
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'GUEST@example.com'})
        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_id, guest,
                         "email match must be case-insensitive and must reuse, not duplicate")

    def test_guest_contact_wildcards_do_not_match_other_partners(self):
        # =ilike passes the value to SQL ILIKE as-is, so % and _ inside it are
        # LIVE WILDCARDS - and both are legal in an email local part, so the
        # shape check lets them through. Unescaped, 'a%b@example.com' would
        # match and bind this pre-existing partner (and echo their details back
        # through the summary). The helper must escape the pattern.
        bystander = self.env['res.partner'].create(
            {'name': 'Wildcard bystander', 'email': 'axb@example.com'})
        cart = self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact', {'email': 'a%b@example.com'})
        self.assertEqual(response.status_code, 200, response.text)
        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertNotEqual(order.partner_id, bystander,
                            "an ILIKE wildcard in the email matched another partner")
        self.assertEqual(order.partner_id.email, 'a%b@example.com')

    def test_guest_contact_refuses_an_email_that_owns_a_user(self):
        # DENIAL. Silently binding an anonymous cart to a real account is an
        # account-takeover primitive: the attacker would then read that
        # partner's order through the confirmation endpoint.
        user = self.env['res.users'].create({
            'name': 'Real customer', 'login': 'real@example.com',
            'email': 'real@example.com',
            'group_ids': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self._user_cleanup(user)
        cart = self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact', {'email': 'real@example.com'})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.json_of(response)['error']['code'], 'account_exists')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertNotEqual(order.partner_id, user.partner_id,
                            "the order must NOT have been bound to the account")

    def test_contact_rejects_an_invalid_email(self):
        self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact', {'email': 'not-an-email'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'invalid_email')

    def test_contact_without_csrf_is_refused(self):
        self.seed_cart()
        response = self.api_write(
            '/api/v1/checkout/contact', {'email': 'ada@example.com'}, csrf=False)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.json_of(response)['error']['code'], 'csrf_failed')

    def test_logged_in_contact_ignores_the_body_email(self):
        # A logged-in shopper's partner comes from the session, never from the
        # request. Otherwise anyone could re-point their own order at another
        # partner and then read that partner's details back out of the summary.
        user = self.env['res.users'].create({
            'name': 'Portal shopper', 'login': 'shopper@example.com',
            'email': 'shopper@example.com', 'password': 'shopper-password-1',
            'group_ids': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self._user_cleanup(user)
        self.authenticate('shopper@example.com', 'shopper-password-1')
        cart = self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact', {'email': 'victim@example.com'})
        self.assertEqual(response.status_code, 200, response.text)
        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_id, user.partner_id)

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

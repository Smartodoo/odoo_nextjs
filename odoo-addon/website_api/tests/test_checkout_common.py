"""Self-test for the CheckoutCommon fixture base.

Every later Odoo task in this slice inherits from CheckoutCommon, so a broken
fixture would surface as a wall of unrelated failures in whichever task happens
to land next. These three tests exercise the fixture's own contract - the decoy,
the seeding helper and the CSRF/Origin pair - so the blame lands here instead.
"""

import json

from .common import CheckoutCommon


class TestCheckoutFixtures(CheckoutCommon):

    def test_the_decoy_desynchronises_template_and_variant_ids(self):
        # The decoy is the whole reason a route that confuses product.template
        # with product.product cannot pass here by accident.
        self.assertEqual(len(self.decoy.product_variant_ids), 2)
        self.assertNotEqual(self.variant.id, self.product.id)
        self.assertEqual(len(self.product.product_variant_ids), 1)

    def test_the_accounting_and_delivery_fixtures_resolve(self):
        self.assertTrue(self.company.chart_template,
                        "no chart of accounts - account.payment could not post")
        self.assertTrue(self.provider.journal_id)
        self.assertEqual(self.carrier_fixed.delivery_type, 'fixed')
        self.assertEqual(self.carrier_rule.delivery_type, 'base_on_rule')
        self.assertEqual(len(self.carrier_rule.price_rule_ids), 2)

    def test_seed_cart_returns_odoos_own_totals(self):
        cart = self.seed_cart(qty=2)
        order = self.env['sale.order'].browse(cart['id'])
        self.assertEqual(order.state, 'draft')
        self.assertEqual(cart['cart_quantity'], 2)
        # The oracle assertion: the wire numbers are the ORM's numbers.
        self.assertEqual(cart['amount_total'], order.amount_total)
        self.assertEqual(cart['amount_tax'], order.amount_tax)

    def test_api_write_sends_a_pair_the_guard_actually_checks(self):
        """Positive control plus both denials.

        Without the positive control the two 403s would still pass if the
        endpoint were simply broken; without the denials the helper could be
        sending a token the guard never compares. CLAUDE.md records that the
        guard answers the same csrf_failed for a MISSING cookie as for a
        mismatched one, so the mismatch case is asserted with the cookie
        already seeded.
        """
        body = json.dumps({'product_id': self.variant.id, 'quantity': 1}).encode()

        self.assertEqual(self.seed_cart()['cart_quantity'], 1)

        token = self.opener.cookies.get('csrf_token')
        self.assertTrue(token, "the CSRF cookie was never seeded")

        forged_origin = self.url_open(
            '/api/v1/cart/lines', data=body,
            headers={'Content-Type': 'application/json', 'X-CSRF-Token': token,
                     'Origin': 'https://evil.example'})
        self.assertEqual(forged_origin.status_code, 403)
        self.assertEqual(self.json_of(forged_origin)['error']['code'], 'origin_rejected',
                         "the allowlist is not pinned to the port this run started on")

        bad_token = self.url_open(
            '/api/v1/cart/lines', data=body,
            headers={'Content-Type': 'application/json',
                     'X-CSRF-Token': 'not-the-cookie-value',
                     'Origin': self.base_url()})
        self.assertEqual(bad_token.status_code, 403)
        self.assertEqual(self.json_of(bad_token)['error']['code'], 'csrf_failed')

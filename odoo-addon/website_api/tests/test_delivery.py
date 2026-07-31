"""Delivery rating and selection.

Every price asserted here is Odoo's own rate_shipment output; the two DENIAL
tests (client-supplied price, unavailable carrier) are mutation-tested - delete
the control, watch the test fail - because a denial test that survives deleting
the control is decoration.
"""

from .common import CheckoutCommon


class TestCheckoutDelivery(CheckoutCommon):

    def _ready_for_delivery(self, qty=1):
        cart = self.seed_cart(qty=qty)
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        return self.env['sale.order'].browse(cart['id']).sudo()

    def test_methods_are_rated_by_odoo(self):
        order = self._ready_for_delivery()
        response = self.api_get('/api/v1/checkout/delivery-methods')
        self.assertEqual(response.status_code, 200, response.text)
        methods = {m['carrier_id']: m for m in self.json_of(response)['data']['methods']}

        self.assertIn(self.carrier_fixed.id, methods)
        self.assertEqual(
            methods[self.carrier_fixed.id]['price'],
            self.carrier_fixed.rate_shipment(order)['price'])

    def test_base_on_rule_prices_by_weight_tier(self):
        light = self._ready_for_delivery(qty=1)        # 2.0 kg -> first tier
        light_price = self.carrier_rule.rate_shipment(light)['price']
        methods = {m['carrier_id']: m for m in
                   self.json_of(self.api_get('/api/v1/checkout/delivery-methods'))['data']['methods']}
        self.assertEqual(methods[self.carrier_rule.id]['price'], light_price)
        self.assertGreater(light_price, 0.0)

    def test_delivery_methods_require_an_address(self):
        self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        response = self.api_get('/api/v1/checkout/delivery-methods')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_address')

    def test_selecting_a_carrier_adds_the_delivery_line_and_raises_the_total(self):
        order = self._ready_for_delivery()
        before = order.amount_total
        response = self.api_write('/api/v1/checkout/delivery',
                                  {'carrier_id': self.carrier_fixed.id})
        self.assertEqual(response.status_code, 200, response.text)

        order.invalidate_recordset()
        self.assertEqual(order.carrier_id, self.carrier_fixed)
        self.assertTrue(order.order_line.filtered('is_delivery'))
        self.assertGreater(order.amount_total, before)

        summary = self.json_of(response)['data']['summary']
        self.assertEqual(summary['carrier']['id'], self.carrier_fixed.id)
        self.assertTrue(summary['steps']['delivery'])
        self.assertEqual(summary['amount_total'], order.amount_total)

    def test_a_client_supplied_price_is_ignored(self):
        # DENIAL. The server re-rates. If the body's price were trusted, a
        # shopper could ship for free - or for a negative amount.
        order = self._ready_for_delivery()
        self.api_write('/api/v1/checkout/delivery',
                       {'carrier_id': self.carrier_fixed.id, 'price': 0.0, 'amount': -50})
        order.invalidate_recordset()
        line = order.order_line.filtered('is_delivery')
        self.assertEqual(line.price_unit, self.carrier_fixed.rate_shipment(order)['price'])
        self.assertGreater(line.price_unit, 0.0)

    def test_an_unavailable_carrier_is_refused(self):
        # DENIAL. _match_address fails -> rate_shipment success=False.
        restricted = self.carrier_fixed.copy({
            'name': 'Belgium only',
            'country_ids': [(6, 0, [self.env.ref('base.be').id])],
        })
        restricted.is_published = True
        self._ready_for_delivery()
        self.env.flush_all()
        response = self.api_write('/api/v1/checkout/delivery', {'carrier_id': restricted.id})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'carrier_unavailable')

    def test_an_unpublished_carrier_is_neither_listed_nor_selectable(self):
        # DENIAL. Odoo's own storefront only offers published carriers
        # (_get_delivery_methods, website_sale/models/sale_order.py:815-820);
        # a headless checkout must not widen that - an unpublished carrier is
        # typically an internal or not-yet-live method.
        hidden = self.carrier_fixed.copy({'name': 'Warehouse internal'})
        hidden.is_published = False
        self._ready_for_delivery()
        self.env.flush_all()

        methods = self.json_of(
            self.api_get('/api/v1/checkout/delivery-methods'))['data']['methods']
        self.assertNotIn(hidden.id, [m['carrier_id'] for m in methods])

        response = self.api_write('/api/v1/checkout/delivery', {'carrier_id': hidden.id})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'carrier_unavailable')

    def test_changing_the_carrier_cancels_a_draft_transaction(self):
        # STALE INTENT GUARD, carrier flavour. Draft is the only state this
        # guard can ever meet through request.cart: the moment a tx is pending
        # or beyond, Odoo evicts the cart from the session entirely
        # (website_sale/models/website.py:789-796; see
        # TestCheckoutAddress.test_a_cart_with_a_pending_transaction_is_frozen).
        order = self._ready_for_delivery()
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        order.invalidate_recordset()
        tx = self.env['payment.transaction'].sudo().create({
            'provider_id': self.provider.id,
            'payment_method_id': self.payment_method.id,
            'amount': order.amount_total,
            'currency_id': order.currency_id.id,
            'partner_id': order.partner_id.id,
            'provider_reference': 'pi_carrier_stale',
            'sale_order_ids': [(6, 0, order.ids)],
        })
        self.assertEqual(tx.state, 'draft')
        # url_open never flushes this env, and the route reads the DATABASE:
        # without this flush the route might not see the tx at all, and a dirty
        # test-side write could later flush OVER the 'cancel' the route wrote.
        self.env.flush_all()

        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_rule.id})
        tx.invalidate_recordset()
        self.assertEqual(tx.state, 'cancel',
                         "the stale intent survived a carrier change")

    def test_reselecting_does_not_stack_delivery_lines(self):
        order = self._ready_for_delivery()
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_rule.id})
        order.invalidate_recordset()
        self.assertEqual(len(order.order_line.filtered('is_delivery')), 1,
                         "set_delivery_line must replace, not append")

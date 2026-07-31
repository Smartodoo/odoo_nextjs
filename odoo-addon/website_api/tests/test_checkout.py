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


class TestCheckoutAddress(CheckoutCommon):

    def _with_contact(self):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        return cart

    def test_address_is_written_and_completes_the_step(self):
        cart = self._with_contact()
        response = self.api_write(
            '/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.assertEqual(response.status_code, 200, response.text)
        summary = self.json_of(response)['data']['summary']
        self.assertTrue(summary['steps']['address'])
        self.assertEqual(summary['address']['city'], 'Arlington')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_shipping_id.zip, '22202')

    def test_address_requires_contact_first(self):
        self.seed_cart()
        response = self.api_write(
            '/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_contact')

    def test_address_rejects_a_missing_required_field(self):
        self._with_contact()
        payload = dict(self.address_payload)
        del payload['city']
        response = self.api_write('/api/v1/checkout/address', payload, method='PUT')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'invalid_address')

    def _stale_intent(self, order, provider_reference):
        return self.env['payment.transaction'].sudo().create({
            'provider_id': self.provider.id,
            'payment_method_id': self.payment_method.id,
            'amount': order.amount_total,
            'currency_id': order.currency_id.id,
            'partner_id': order.partner_id.id,
            'provider_reference': provider_reference,
            'sale_order_ids': [(6, 0, order.ids)],
        })

    def test_address_change_cancels_a_draft_transaction(self):
        # STALE INTENT GUARD. The address changes taxes, which changes
        # amount_total. An intent created for the old total must not be able to
        # confirm the order at the new one. Draft is the only state this guard
        # can ever meet through request.cart: the moment a tx is pending or
        # beyond, Odoo evicts the cart from the session (see the next test).
        cart = self._with_contact()
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        order = self.env['sale.order'].browse(cart['id']).sudo()
        tx = self._stale_intent(order, 'pi_stale')
        self.assertEqual(tx.state, 'draft')
        # url_open never flushes this env, and the route reads the DATABASE:
        # without this flush the route might not see the tx at all, and a dirty
        # test-side write could later flush OVER the 'cancel' the route wrote.
        self.env.flush_all()

        changed = dict(self.address_payload, city='Boston', zip='02108')
        response = self.api_write('/api/v1/checkout/address', changed, method='PUT')
        self.assertEqual(response.status_code, 200, response.text)
        # The route wrote through the request cursor; drop the cached copy.
        tx.invalidate_recordset()
        self.assertEqual(tx.state, 'cancel',
                         "the stale intent survived an address change")

    def test_a_cart_with_a_pending_transaction_is_frozen(self):
        # Once a tx reaches 'pending', Odoo itself refuses to resolve the cart:
        # _get_and_cache_current_cart calls sale_reset() when
        # get_portal_last_transaction() is pending/authorized/done
        # (website_sale/models/website.py:789-796; _get_last skips drafts,
        # payment/models/payment_transaction.py:1254-1260). So a pending intent
        # can never race an address change - the order is unreachable, which is
        # the freeze this suite must pin down rather than fight.
        cart = self._with_contact()
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        order = self.env['sale.order'].browse(cart['id']).sudo()
        tx = self._stale_intent(order, 'pi_frozen')
        tx._set_pending()
        self.assertEqual(tx.state, 'pending')
        self.env.flush_all()

        changed = dict(self.address_payload, city='Boston', zip='02108')
        response = self.api_write('/api/v1/checkout/address', changed, method='PUT')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_cart')

        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertEqual(tx.state, 'pending', "the frozen intent must not be touched")
        self.assertNotEqual(order.partner_shipping_id.city, 'Boston',
                            "the frozen order's address must not have changed")

    def test_logged_in_shoppers_own_contact_is_not_overwritten(self):
        user = self.env['res.users'].create({
            'name': 'Portal shopper 2', 'login': 'shopper2@example.com',
            'email': 'shopper2@example.com', 'password': 'shopper-password-2',
            'street': 'Home street', 'city': 'Home city',
            'group_ids': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self._user_cleanup(user)
        self.authenticate('shopper2@example.com', 'shopper-password-2')
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(user.partner_id.city, 'Home city',
                         "the account's own address was rewritten by an order-level change")
        self.assertEqual(order.partner_shipping_id.city, 'Arlington')
        self.assertEqual(order.partner_shipping_id.parent_id, user.partner_id)


class TestCheckoutTransaction(CheckoutCommon):

    def _ready_to_pay(self):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        return self.env['sale.order'].browse(cart['id']).sudo()

    def test_transaction_amount_is_re_read_from_the_order(self):
        order = self._ready_to_pay()
        response = self.api_write('/api/v1/checkout/transaction',
                                  {'provider_reference': 'pi_1', 'amount': 1})
        self.assertEqual(response.status_code, 200, response.text)
        data = self.json_of(response)['data']['transaction']

        tx = self.env['payment.transaction'].sudo().search(
            [('provider_reference', '=', 'pi_1')])
        self.assertEqual(len(tx), 1)
        order.invalidate_recordset()
        self.assertEqual(tx.amount, order.amount_total,
                         "the client-sent amount of 1 must have been ignored")
        self.assertEqual(data['amount'], order.amount_total)
        # DRAFT on purpose, not pending: _set_pending here would make
        # _get_and_cache_current_cart evict the session cart
        # (website_sale/models/website.py:789-796) and 404 every later checkout
        # call. Draft is also honest - intent created, nothing paid yet - and
        # _set_done accepts it directly (payment_transaction.py:931).
        self.assertEqual(tx.state, 'draft')

    def test_the_cart_survives_transaction_creation(self):
        # Pins the draft-state design above: if someone "fixes" the endpoint
        # back to _set_pending, the session cart is evicted and this 404s.
        order = self._ready_to_pay()
        self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_alive'})
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.json_of(response)['data']['summary']['order_id'], order.id)

    def test_provider_reference_is_never_returned_to_the_browser(self):
        self._ready_to_pay()
        response = self.api_write('/api/v1/checkout/transaction',
                                  {'provider_reference': 'pi_secret'})
        self.assertNotIn('pi_secret', response.text)

    def test_creating_twice_with_the_same_reference_is_idempotent(self):
        self._ready_to_pay()
        first = self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_dup'})
        second = self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_dup'})
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(
            self.json_of(first)['data']['transaction']['reference'],
            self.json_of(second)['data']['transaction']['reference'])
        self.assertEqual(
            len(self.env['payment.transaction'].sudo().search(
                [('provider_reference', '=', 'pi_dup')])), 1)

    def test_transaction_is_refused_when_the_order_is_not_ready(self):
        self.seed_cart()  # no contact, no address, no carrier
        response = self.api_write('/api/v1/checkout/transaction',
                                  {'provider_reference': 'pi_early'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'order_not_ready')

    def test_transaction_records_the_ref_in_the_session_ledger(self):
        order = self._ready_to_pay()
        self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_ledger'})
        # The confirmation endpoint authorizes on this ledger, not on the ref.
        response = self.api_get('/api/v1/checkout/order/%s' % order.name)
        self.assertEqual(response.status_code, 200, response.text)


class TestCheckoutOrderRead(CheckoutCommon):

    def _paid_ready_order(self):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_read'})
        return self.env['sale.order'].browse(cart['id']).sudo()

    def test_order_read_reports_odoo_state(self):
        order = self._paid_ready_order()
        data = self.json_of(self.api_get('/api/v1/checkout/order/%s' % order.name))['data']['order']
        self.assertEqual(data['state'], 'draft')
        self.assertFalse(data['is_confirmed'])
        self.assertEqual(data['amount_total'], order.amount_total)

    def test_order_read_is_never_cached(self):
        order = self._paid_ready_order()
        response = self.api_get('/api/v1/checkout/order/%s' % order.name)
        self.assertEqual(response.headers.get('Cache-Control'), 'private, no-store')

    def test_a_foreign_reference_is_404_not_another_partners_totals(self):
        # DENIAL. Order names are sequential, so guessing one is trivial. The
        # session ledger, not the ref, is the authorization.
        other = self.env['sale.order'].sudo().create({
            'partner_id': self.env['res.partner'].sudo().create(
                {'name': 'Someone else', 'email': 'else@example.com'}).id,
        })
        self.addCleanup(other.unlink)
        self.seed_cart()
        self.env.flush_all()
        response = self.api_get('/api/v1/checkout/order/%s' % other.name)
        self.assertEqual(response.status_code, 404)
        self.assertNotIn(str(other.amount_total), response.text)

    def test_an_unknown_reference_is_404(self):
        self.assertEqual(self.api_get('/api/v1/checkout/order/S99999999').status_code, 404)

    def test_a_logged_in_partner_can_read_their_own_order_without_the_ledger(self):
        user = self.env['res.users'].create({
            'name': 'Portal reader', 'login': 'reader@example.com',
            'email': 'reader@example.com', 'password': 'reader-password-1',
            'group_ids': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self._user_cleanup(user)
        order = self.env['sale.order'].sudo().create({'partner_id': user.partner_id.id})
        self.addCleanup(order.unlink)
        self.env.flush_all()
        self.authenticate('reader@example.com', 'reader-password-1')
        response = self.api_get('/api/v1/checkout/order/%s' % order.name)
        self.assertEqual(response.status_code, 200, response.text)

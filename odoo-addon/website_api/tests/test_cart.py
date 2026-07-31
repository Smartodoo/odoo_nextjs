import json

from odoo.tests import HttpCase, TransactionCase, tagged

from ..utils.cart import serialize_cart, serialize_quote


class CartFixtures:
    """Shared seed. website_sale needs a published, sellable, storable product."""

    @classmethod
    def _seed(cls, env):
        cls.website = env['website'].search([], limit=1)
        cls.product = env['product.product'].create({
            'name': 'Cart Probe',
            'list_price': 100.0,
            'sale_ok': True,
            'is_published': True,
            'type': 'consu',
        })
        # account.tax needs tax_group_id and country_id spelled out here. Both
        # are required=True with a precompute that reads the company's chart of
        # accounts (account_tax.py:295-315); this DB has none installed, so both
        # precomputes resolve to nothing and the insert hits a NOT NULL
        # constraint. Seeding them keeps the fixture independent of localisation.
        cls.tax_country = env.company.account_fiscal_country_id \
            or env.company.country_id or env.ref('base.us')
        cls.tax_group = env['account.tax.group'].search([
            ('company_id', '=', env.company.id),
            ('country_id', 'in', (cls.tax_country.id, False)),
        ], limit=1) or env['account.tax.group'].create({
            'name': 'Probe Tax Group',
            'company_id': env.company.id,
            'country_id': cls.tax_country.id,
        })
        cls.tax = env['account.tax'].create({
            'name': 'Probe VAT 5%',
            'amount': 5.0,
            'amount_type': 'percent',
            'type_tax_use': 'sale',
            'country_id': cls.tax_country.id,
            'tax_group_id': cls.tax_group.id,
        })
        cls.product.taxes_id = [(6, 0, cls.tax.ids)]


@tagged('post_install', '-at_install')
class TestCartSerializer(TransactionCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)
        cls.order = cls.env['sale.order'].create({
            'partner_id': cls.env.ref('base.public_partner').id,
            'website_id': cls.website.id,
        })
        cls.env['sale.order.line'].create({
            'order_id': cls.order.id,
            'product_id': cls.product.id,
            'product_uom_qty': 2,
        })

    def test_empty_cart_projection_has_zero_totals_and_no_lines(self):
        empty = self.env['sale.order']
        payload = serialize_cart(empty)
        self.assertIsNone(payload['id'])
        self.assertEqual(payload['lines'], [])
        self.assertEqual(payload['cart_quantity'], 0)
        self.assertEqual(payload['amount_total'], 0.0)

    def test_every_money_field_equals_the_orm_value(self):
        # The oracle assertion. If serialize_cart ever computes instead of
        # reads, these stop matching.
        payload = serialize_cart(self.order)
        self.assertEqual(payload['amount_untaxed'], self.order.amount_untaxed)
        self.assertEqual(payload['amount_tax'], self.order.amount_tax)
        self.assertEqual(payload['amount_total'], self.order.amount_total)
        line = payload['lines'][0]
        orm_line = self.order.order_line[0]
        self.assertEqual(line['price_unit'], orm_line.price_unit)
        self.assertEqual(line['price_subtotal'], orm_line.price_subtotal)
        self.assertEqual(line['price_tax'], orm_line.price_tax)
        self.assertEqual(line['price_total'], orm_line.price_total)

    def test_the_projection_never_leaks_cost_or_margin_fields(self):
        # A whitelist regression guard: standard_price/margin reaching a
        # storefront payload would publish the company's cost base.
        payload = serialize_cart(self.order)
        flat = repr(payload)
        for leaked in ('standard_price', 'margin', 'purchase_price'):
            self.assertNotIn(leaked, flat)

    def test_quote_tax_groups_sum_to_the_orm_tax_amount(self):
        quote = serialize_quote(self.order)
        self.assertEqual(quote['grand_total'], self.order.amount_total)
        self.assertEqual(quote['subtotal'], self.order.amount_untaxed)
        summed = sum(group['amount'] for group in quote['tax_groups'])
        self.assertAlmostEqual(summed, self.order.amount_tax, places=2)

    def test_quote_of_an_empty_cart_is_all_zero(self):
        quote = serialize_quote(self.env['sale.order'])
        self.assertEqual(quote['grand_total'], 0.0)
        self.assertEqual(quote['tax_groups'], [])


@tagged('post_install', '-at_install')
class TestCartRead(HttpCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)

    def test_anonymous_cart_is_empty_and_not_created_on_read(self):
        # A GET must never create a sale.order. Otherwise every crawler hit
        # leaves an abandoned cart behind and the ERP fills with junk.
        before = self.env['sale.order'].search_count([])
        body = self.url_open('/api/v1/cart').json()
        self.env.invalidate_all()
        self.assertIsNone(body['data']['cart']['id'])
        self.assertEqual(body['data']['cart']['lines'], [])
        self.assertEqual(self.env['sale.order'].search_count([]), before)

    def test_cart_response_is_never_shared_cache(self):
        response = self.url_open('/api/v1/cart')
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))
        self.assertIn('Cookie', response.headers.get('Vary', ''))

    def test_quote_of_an_empty_cart_is_zero(self):
        body = self.url_open('/api/v1/quote').json()
        self.assertEqual(body['data']['quote']['grand_total'], 0.0)


@tagged('post_install', '-at_install')
class TestCartWrite(HttpCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)

    def setUp(self):
        super().setUp()
        # Pin the allowlist instead of inheriting whatever this database
        # happens to carry: the guard rejects an origin-less mutation whenever
        # the parameter is non-empty, so an unpinned value makes every write
        # test depend on deployment config.
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', 'http://localhost:3100')

    def _post(self, path, payload, method='POST'):
        """Post JSON with a valid double-submit CSRF pair.

        The token is seeded by the Slice 0 guard on any safe GET, so we make one
        first and echo the cookie back in the header - exactly what the browser
        client does. Origin goes with it for the same reason: a browser always
        sends it on a state-changing request, and the guard's allowlist check
        has nothing to match without it.
        """
        self.url_open('/api/v1/me')                      # seeds the csrf_token cookie
        token = self.opener.cookies.get('csrf_token')
        return self.url_open(
            path,
            data=json.dumps(payload).encode(),
            headers={
                'Content-Type': 'application/json',
                'X-CSRF-Token': token,
                'Origin': 'http://localhost:3100',
            },
            method=method,
        )

    def test_adding_a_line_creates_a_draft_order_with_odoo_money(self):
        body = self._post('/api/v1/cart/lines',
                          {'product_id': self.product.id, 'quantity': 2}).json()
        cart = body['data']['cart']
        self.assertEqual(cart['cart_quantity'], 2)

        order = self.env['sale.order'].browse(cart['id'])
        self.assertEqual(order.state, 'draft')
        # THE ORACLE ASSERTION: the wire numbers are the ORM's numbers.
        self.assertEqual(cart['amount_total'], order.amount_total)
        self.assertEqual(cart['amount_tax'], order.amount_tax)
        self.assertEqual(cart['lines'][0]['price_subtotal'], order.order_line[0].price_subtotal)

    def test_adding_the_same_variant_twice_sums_one_line(self):
        # Guards the _cart_find_product_line dedup path (sale_order.py:318).
        self._post('/api/v1/cart/lines', {'product_id': self.product.id, 'quantity': 2})
        body = self._post('/api/v1/cart/lines',
                          {'product_id': self.product.id, 'quantity': 3}).json()
        cart = body['data']['cart']
        self.assertEqual(len(cart['lines']), 1, 'dedup failed: a second line was created')
        self.assertEqual(cart['lines'][0]['qty'], 5)

    def test_unknown_product_is_422(self):
        response = self._post('/api/v1/cart/lines', {'product_id': 99999999, 'quantity': 1})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'product_not_addable')

    def test_unpublished_product_cannot_be_added(self):
        # _is_add_to_cart_allowed is the gate; an unpublished product must not
        # be purchasable just because the caller guessed its id.
        hidden = self.env['product.product'].create({
            'name': 'Hidden Probe', 'list_price': 10.0, 'sale_ok': True,
            'is_published': False, 'type': 'consu',
        })
        response = self._post('/api/v1/cart/lines', {'product_id': hidden.id, 'quantity': 1})
        self.assertEqual(response.status_code, 422)

    def test_zero_or_negative_quantity_is_rejected_on_add(self):
        for bad in (0, -3):
            response = self._post('/api/v1/cart/lines',
                                  {'product_id': self.product.id, 'quantity': bad})
            self.assertEqual(response.status_code, 422, f'quantity={bad} was accepted')

    def test_missing_product_id_is_422(self):
        response = self._post('/api/v1/cart/lines', {'quantity': 1})
        self.assertEqual(response.status_code, 422)

    def test_patching_a_line_sets_an_absolute_quantity(self):
        added = self._post('/api/v1/cart/lines',
                           {'product_id': self.product.id, 'quantity': 2}).json()
        line_id = added['data']['cart']['lines'][0]['id']

        body = self._post(f'/api/v1/cart/lines/{line_id}', {'quantity': 5},
                          method='PATCH').json()
        self.assertEqual(body['data']['cart']['lines'][0]['qty'], 5)

    def test_deleting_a_line_empties_the_cart(self):
        added = self._post('/api/v1/cart/lines',
                           {'product_id': self.product.id, 'quantity': 2}).json()
        line_id = added['data']['cart']['lines'][0]['id']

        body = self._post(f'/api/v1/cart/lines/{line_id}', {}, method='DELETE').json()
        self.assertEqual(body['data']['cart']['lines'], [])
        self.assertEqual(body['data']['cart']['cart_quantity'], 0)

    def test_patch_to_zero_removes_the_line(self):
        added = self._post('/api/v1/cart/lines',
                           {'product_id': self.product.id, 'quantity': 2}).json()
        line_id = added['data']['cart']['lines'][0]['id']
        body = self._post(f'/api/v1/cart/lines/{line_id}', {'quantity': 0},
                          method='PATCH').json()
        self.assertEqual(body['data']['cart']['lines'], [])

    def test_a_foreign_line_id_cannot_be_mutated(self):
        # THE IDOR TEST. Session A owns a line; session B (this one) tries to
        # change it. Odoo validates line membership in request.cart.order_line,
        # so the write must not land - and we must NOT 404, because that would
        # confirm the id exists in someone else's cart.
        #
        # This session needs a cart of its own first, or the request short-
        # circuits on the empty-cart branch and never reaches the membership
        # check (sale_order.py:413) that is the actual subject here.
        self._post('/api/v1/cart/lines', {'product_id': self.product.id, 'quantity': 1})

        victim_order = self.env['sale.order'].create({
            'partner_id': self.env.ref('base.public_partner').id,
            'website_id': self.website.id,
        })
        victim_line = self.env['sale.order.line'].create({
            'order_id': victim_order.id,
            'product_id': self.product.id,
            'product_uom_qty': 7,
        })

        response = self._post(f'/api/v1/cart/lines/{victim_line.id}', {'quantity': 99},
                              method='PATCH')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['cart']['warning'],
                        'a foreign line id should return a warning, not silence')

        victim_line.invalidate_recordset(['product_uom_qty'])
        self.assertEqual(victim_line.product_uom_qty, 7,
                         'IDOR: another session\'s line was modified')

    def test_a_nonexistent_line_id_does_not_leak_existence(self):
        response = self._post('/api/v1/cart/lines/99999999', {'quantity': 2}, method='PATCH')
        self.assertEqual(response.status_code, 200)


@tagged('post_install', '-at_install')
class TestCartCsrf(HttpCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)

    def setUp(self):
        super().setUp()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', 'http://localhost:3100')
        self.url_open('/api/v1/me')  # seed the csrf_token cookie
        self.token = self.opener.cookies.get('csrf_token')

    def _lines_count(self):
        return self.env['sale.order.line'].search_count(
            [('product_id', '=', self.product.id)])

    def _add(self, headers):
        return self.url_open(
            '/api/v1/cart/lines',
            data=json.dumps({'product_id': self.product.id, 'quantity': 1}).encode(),
            headers={'Content-Type': 'application/json', **headers},
        )

    def test_a_forged_origin_is_rejected_and_writes_nothing(self):
        before = self._lines_count()
        response = self._add({'X-CSRF-Token': self.token, 'Origin': 'https://evil.example'})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'origin_rejected')
        self.env.invalidate_all()
        self.assertEqual(self._lines_count(), before, 'a forged-origin request wrote a line')

    def test_a_missing_csrf_token_is_rejected(self):
        before = self._lines_count()
        response = self._add({'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'csrf_failed')
        self.env.invalidate_all()
        self.assertEqual(self._lines_count(), before)

    def test_a_mismatched_csrf_token_is_rejected(self):
        response = self._add({'X-CSRF-Token': 'not-the-cookie-value',
                              'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)

    def test_a_matching_token_and_allowed_origin_succeeds(self):
        # The positive control. Without it the three tests above would still
        # pass if the endpoint were simply broken.
        response = self._add({'X-CSRF-Token': self.token, 'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 200)


@tagged('post_install', '-at_install')
class TestCartUrlSurface(HttpCase):

    def test_no_cart_route_accepts_an_order_id(self):
        """Contract test against a future IDOR regression.

        The cart is session-bound. If someone ever adds /api/v1/cart/<int:id>,
        authorization silently moves from "the session owns this cart" to
        "the caller knows the number", and that is exactly the mistake this
        project's locked decisions exist to prevent.
        """
        cart_rules = [
            rule for rule in self.env['ir.http'].routing_map().iter_rules()
            if rule.rule.startswith('/api/v1/cart') or rule.rule.startswith('/api/v1/quote')
        ]
        self.assertTrue(cart_rules, 'cart routes are not registered at all')
        for rule in cart_rules:
            self.assertNotIn(
                'order_id', rule.arguments,
                f'{rule.rule} accepts an order id; the cart must come from the session')
            for argument in rule.arguments:
                self.assertEqual(
                    argument, 'line_id',
                    f'{rule.rule} takes an unexpected path argument {argument!r}')

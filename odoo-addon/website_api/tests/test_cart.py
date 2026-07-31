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

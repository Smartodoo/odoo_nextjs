"""Shared test fixtures.

Mostly the checkout suite, plus RevalidationProbe at the bottom, which every
suite asserting on cache invalidation uses.

Three things here are load-bearing and were learned the hard way:

1. The chart of accounts. account.payment cannot post without one, and this
   development database started with none. We load generic_coa inside the test
   transaction when it is missing, so the suite is deterministic whether or not
   tools/load_chart_of_accounts.py has been run - rather than skipping, which
   would hide a real failure.

2. Origin + CSRF. _check_csrf rejects a missing Origin once the allowlist is
   non-empty, and a browser always sends one on a state-changing request. Tests
   that omit it 403 for the wrong reason. We pin the allowlist to base_url()
   here instead of trusting whatever this machine has stored - the port is
   allocated per test run, so a hard-coded value would be wrong half the time.

3. A two-variant decoy product. In this database a single-variant product's
   product.product id EQUALS its product.template id because both sequences
   advanced together, so a route that confuses them passes here and breaks on a
   real catalogue. The decoy desynchronises the sequences; setUpClass asserts
   the divergence really happened rather than assuming it.
"""

import json

from odoo.tests import HttpCase, tagged


@tagged('post_install', '-at_install')
class CheckoutCommon(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.company = cls.env.company
        if not cls.company.chart_template:
            cls.env['account.chart.template'].try_loading(
                'generic_coa', cls.company, install_demo=False)

        cls.provider = cls.env.ref('website_api.payment_provider_stripe_api')
        cls.payment_method = cls.env.ref('payment.payment_method_card')
        cls.payment_method.active = True

        cls.website = cls.env['website'].search([], limit=1)

        # Decoy first: two variants, so template ids and variant ids diverge.
        # PostgreSQL sequences are non-transactional, so this desynchronisation
        # survives the rollback and is effectively permanent for this database.
        colour = cls.env['product.attribute'].create({
            'name': 'Checkout decoy colour',
            'create_variant': 'always',
            'value_ids': [
                (0, 0, {'name': 'Decoy red'}),
                (0, 0, {'name': 'Decoy blue'}),
            ],
        })
        cls.decoy = cls.env['product.template'].create({
            'name': 'Checkout decoy',
            'is_published': True,
            'sale_ok': True,
            'type': 'consu',
            'list_price': 5.0,
            'attribute_line_ids': [(0, 0, {
                'attribute_id': colour.id,
                'value_ids': [(6, 0, colour.value_ids.ids)],
            })],
        })
        assert len(cls.decoy.product_variant_ids) == 2, \
            "the decoy did not generate two variants; check create_variant='always'"

        cls.product = cls.env['product.template'].create({
            'name': 'Checkout widget',
            'is_published': True,
            'sale_ok': True,
            'type': 'consu',
            'list_price': 100.0,
            'weight': 2.0,
        })
        cls.variant = cls.product.product_variant_id
        assert cls.variant.id != cls.product.id, \
            "template and variant ids still coincide - the decoy did not desynchronise them"

        cls.delivery_product = cls.env['product.product'].create({
            'name': 'Checkout delivery charge',
            'type': 'service',
            'invoice_policy': 'order',
            'sale_ok': False,
            'purchase_ok': False,
            'list_price': 0.0,
        })
        cls.carrier_fixed = cls.env['delivery.carrier'].create({
            'name': 'Flat rate',
            'delivery_type': 'fixed',
            'fixed_price': 9.0,
            'product_id': cls.delivery_product.id,
            'is_published': True,
        })
        cls.carrier_rule = cls.env['delivery.carrier'].create({
            'name': 'By weight',
            'delivery_type': 'base_on_rule',
            'product_id': cls.delivery_product.id,
            'is_published': True,
            'price_rule_ids': [
                (0, 0, {'variable': 'weight', 'operator': '<=', 'max_value': 5.0,
                        'list_base_price': 4.0, 'list_price': 0.0, 'variable_factor': 'weight'}),
                (0, 0, {'variable': 'weight', 'operator': '<=', 'max_value': 1000.0,
                        'list_base_price': 4.0, 'list_price': 2.0, 'variable_factor': 'weight'}),
            ],
        })

        cls.country = cls.env.ref('base.us')
        cls.address_payload = {
            'name': 'Grace Hopper',
            'street': '1 Navy Yard',
            'city': 'Arlington',
            'zip': '22202',
            'country_id': cls.country.id,
            'phone': '+1 555 0100',
        }

    def setUp(self):
        super().setUp()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', self.base_url())
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.psp_shared_secret', 'test-settle-secret')

    # ---- request helpers -------------------------------------------------

    def api_get(self, path):
        return self.url_open(path, headers={'Origin': self.base_url()})

    def api_write(self, path, payload, method='POST', csrf=True):
        """Send a mutation the way a browser would: Origin + double-submit token.

        The CSRF guard answers the same 403 csrf_failed for a MISSING cookie as
        for a mismatched token, so a test that fires a mutation before the
        cookie has been seeded goes green without exercising the comparison.
        We always do a safe GET first and assert the cookie landed.
        """
        headers = {'Content-Type': 'application/json', 'Origin': self.base_url()}
        if csrf:
            self.api_get('/api/v1/cart')
            token = self.opener.cookies.get('csrf_token')
            self.assertTrue(token, "the CSRF cookie was never seeded")
            headers['X-CSRF-Token'] = token
        return self.url_open(
            path, data=json.dumps(payload).encode(), headers=headers,
            method=method, timeout=30)

    def json_of(self, response):
        return response.json()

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

    def seed_cart(self, qty=1):
        """Add the widget to the session cart and return the parsed cart."""
        response = self.api_write(
            '/api/v1/cart/lines', {'product_id': self.variant.id, 'quantity': qty})
        self.assertEqual(response.status_code, 200, response.text)
        return self.json_of(response)['data']['cart']


class RevalidationProbe:
    """Observe queued cache tags.

    Before Slice 5b these assertions reached into `cr.postcommit.data` and
    `cr.postcommit._funcs` - cursor internals - because the tags only existed
    as a pending callback. They are rows in a table now, written in the same
    transaction as the change, so a test can simply read them. That the
    assertions got shorter is the point: the durability fix also removed a
    layer of test coupling to Odoo's cursor implementation.
    """

    def _pending(self):
        return set(self.env['website_api.revalidation_outbox'].search(
            [('state', '=', 'pending')]).mapped('tag'))

    def _reset_pending(self):
        self.env['website_api.revalidation_outbox'].search(
            [('state', '=', 'pending')]).unlink()

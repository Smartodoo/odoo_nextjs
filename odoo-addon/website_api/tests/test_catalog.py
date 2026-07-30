from odoo.tests import HttpCase, TransactionCase, tagged


@tagged('post_install', '-at_install')
class TestCatalogContext(TransactionCase):

    def test_apply_request_context_is_importable_and_exposes_lazies(self):
        # Guard against the seam silently disappearing: _get_combination_info
        # reads request.pricelist, so these names are a hard contract.
        from ..utils import context
        for attribute in ('apply_request_context', 'REQUEST_LAZIES'):
            self.assertTrue(hasattr(context, attribute), f'missing {attribute}')
        self.assertEqual(
            set(context.REQUEST_LAZIES),
            {'pricelist', 'fiscal_position', 'cart'},
        )


@tagged('post_install', '-at_install')
class TestCatalogEndpoints(HttpCase):

    def setUp(self):
        super().setUp()
        Template = self.env['product.template']
        self.published = Template.create({
            'name': 'E2E Blue Chair',
            'list_price': 99.0,
            'is_published': True,
            'website_published': True,
        })
        self.unpublished = Template.create({
            'name': 'E2E Hidden Prototype',
            'list_price': 12.0,
            'is_published': False,
        })

    def test_listing_returns_published_products(self):
        body = self.url_open('/api/v1/catalog/products').json()
        names = [item['name'] for item in body['data']['items']]
        self.assertIn('E2E Blue Chair', names)

    def test_listing_hides_unpublished_products(self):
        # DENIAL TEST: unpublished products must never reach an anonymous caller.
        response = self.url_open('/api/v1/catalog/products')
        self.assertNotIn('E2E Hidden Prototype', response.text)

        # Scoped to the two fixtures so the assertion cannot pass merely because
        # the hidden product fell outside the default page of the catalog.
        scoped = self.url_open('/api/v1/catalog/products?q=E2E').json()
        names = [item['name'] for item in scoped['data']['items']]
        self.assertIn('E2E Blue Chair', names)
        self.assertNotIn('E2E Hidden Prototype', names)

    def test_listing_never_exposes_cost_fields(self):
        response = self.url_open('/api/v1/catalog/products')
        self.assertNotIn('standard_price', response.text)
        # Same guarantee on every other catalog payload, not just the listing.
        for path in (
            f'/api/v1/catalog/products/{self.published.id}',
            f'/api/v1/catalog/products/{self.published.id}/offer',
            f'/api/v1/catalog/products/{self.published.id}/availability',
        ):
            self.assertNotIn('standard_price', self.url_open(path).text, path)

    def test_listing_rejects_an_unknown_filter(self):
        response = self.url_open('/api/v1/catalog/products?standard_price=1')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'invalid_filter')

    def test_detail_returns_pricing_from_odoo(self):
        body = self.url_open(f'/api/v1/catalog/products/{self.published.id}').json()
        self.assertEqual(body['data']['id'], self.published.id)
        self.assertIsNotNone(body['data']['default_combination']['price'])

    def test_detail_404s_for_an_unpublished_product(self):
        response = self.url_open(f'/api/v1/catalog/products/{self.unpublished.id}')
        self.assertEqual(response.status_code, 404)

    def test_price_island_is_never_cached(self):
        response = self.url_open(f'/api/v1/catalog/products/{self.published.id}/offer')
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))

    def test_availability_island_is_never_cached(self):
        response = self.url_open(f'/api/v1/catalog/products/{self.published.id}/availability')
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))

    def test_categories_endpoint_returns_a_list(self):
        body = self.url_open('/api/v1/catalog/categories').json()
        self.assertIsInstance(body['data']['items'], list)

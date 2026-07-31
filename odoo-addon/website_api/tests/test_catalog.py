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
        # Two assertions, because the default page is capped: on a database with
        # demo data the 27 demo products fill it and a freshly created fixture
        # never appears, so asserting the fixture on the UNSCOPED listing would
        # make this test pass or fail on how big the catalogue happens to be.
        # The unscoped call still has to answer something; the scoped call is
        # what proves a published product is actually reachable.
        body = self.url_open('/api/v1/catalog/products').json()
        self.assertTrue(
            [item['name'] for item in body['data']['items']],
            "the default listing returned no products at all")

        scoped = self.url_open('/api/v1/catalog/products?q=E2E').json()
        names = [item['name'] for item in scoped['data']['items']]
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

    # -- currency --------------------------------------------------------
    # Every payload that carries a price carries the ISO code that price is
    # denominated in. Without it the storefront can only print a bare number,
    # and "1500.00" is not a price.
    def _company_currency(self):
        return self.published.currency_id.name

    def test_listing_labels_the_price_with_its_currency(self):
        data = self.url_open(
            '/api/v1/catalog/products?q=Blue+Chair').json()['data']
        item = next(i for i in data['items'] if i['id'] == self.published.id)
        self.assertEqual(item['list_price'], 99.0)
        self.assertEqual(item['currency'], self._company_currency())
        # An ISO 4217 code, not a symbol: Intl.NumberFormat places the symbol
        # per the READER's locale, which a hardcoded '$' cannot do.
        self.assertRegex(item['currency'], r'^[A-Z]{3}$')

    def test_detail_labels_both_prices_with_their_own_currency(self):
        data = self.url_open(
            f'/api/v1/catalog/products/{self.published.id}').json()['data']
        self.assertEqual(data['currency'], self._company_currency())
        # default_combination is pricelist-converted, so it carries its OWN
        # code rather than inheriting the catalogue one.
        self.assertRegex(data['default_combination']['currency'], r'^[A-Z]{3}$')

    def test_offer_labels_the_personalised_price(self):
        data = self.url_open(
            f'/api/v1/catalog/products/{self.published.id}/offer'
        ).json()['data']
        self.assertRegex(data['currency'], r'^[A-Z]{3}$')

    def test_currency_is_readable_anonymously(self):
        # res.currency is public-readable (base ir.model.access.csv:59), but
        # this pins it: reading a related model on an anonymous endpoint is
        # exactly how the events endpoint once 403'd on res.partner. Assert
        # a 200 AND a populated code — a 403 would surface as an error
        # envelope with no 'items' key at all.
        self.env.invalidate_all()
        response = self.url_open(
            '/api/v1/catalog/products?q=Blue+Chair')
        self.assertEqual(response.status_code, 200)
        item = next(i for i in response.json()['data']['items']
                    if i['id'] == self.published.id)
        self.assertTrue(item['currency'])





@tagged('post_install', '-at_install')
class TestCatalogQueryCost(HttpCase):
    """A listing must batch. If query count grows with rows, serialisation is
    calling per-record methods in a loop.

    Adapted from the plan's assertQueryCount(__system__=200) form on purpose.
    assertQueryCount asserts an ABSOLUTE UPPER BOUND (odoo/tests/common.py:649-658
    fails only when count > expected), so a ceiling of 200 would happily accept a
    40-row N+1 costing ~90 queries - it could not detect the regression it is
    named for. The intent is preserved by measuring both requests and comparing
    them RELATIVELY: a batched listing costs the same whether it returns 5 rows
    or 40.
    """

    # Slack for incidental per-request work (session, routing) that is unrelated
    # to row count. An N+1 over 35 extra rows costs far more than this.
    SLACK = 2

    def _query_cost(self, url):
        """Queries issued while serving one request. HttpCase shares the test
        cursor with the request thread, so sql_log_count sees them."""
        self.env.flush_all()
        self.env.cr.flush()
        before = self.cr.sql_log_count
        response = self.url_open(url)
        self.assertEqual(response.status_code, 200)
        return self.cr.sql_log_count - before, response.json()

    def test_listing_query_count_does_not_scale_with_row_count(self):
        Template = self.env['product.template']
        Template.create([
            {'name': f'E2E Bulk {i}', 'list_price': 10.0, 'is_published': True}
            for i in range(60)
        ])
        self.env.flush_all()

        # Warm the routing map and session so the first request's fixed setup
        # cost does not masquerade as row-dependent cost.
        self.url_open('/api/v1/catalog/products?limit=1')

        cost_few, few = self._query_cost('/api/v1/catalog/products?limit=5')
        cost_many, many = self._query_cost('/api/v1/catalog/products?limit=40')

        # Guard the guard: if the catalog were too small, both requests would
        # return the same rows and the comparison would prove nothing.
        self.assertEqual(len(few['data']['items']), 5)
        self.assertEqual(len(many['data']['items']), 40)

        self.assertLessEqual(
            cost_many, cost_few + self.SLACK,
            f'listing serialisation scales with row count: {cost_few} queries for '
            f'5 rows but {cost_many} for 40 - something is calling a per-record '
            f'method inside the loop in utils/catalog.py',
        )

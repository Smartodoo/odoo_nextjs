from odoo.tests import HttpCase, TransactionCase, tagged

from .common import RevalidationProbe


@tagged('post_install', '-at_install')
class TestSlugRedirect(TransactionCase):

    def _slugs(self, from_path):
        return self.env['website_api.redirect'].search([('from_path', '=', from_path)])

    def _public_url(self, product):
        """The URL Odoo itself publishes for this product.

        website_url is a computed field with no @api.depends, so its cached
        value survives a write; invalidating first is what makes a before/after
        comparison meaningful instead of tautological.
        """
        product.invalidate_recordset(['website_url'])
        return product.website_url

    def test_renaming_a_product_slug_creates_a_301(self):
        product = self.env['product.template'].create({
            'name': 'Redirect Probe', 'is_published': True, 'seo_name': 'redirect-probe',
        })
        old_url = self._public_url(product)
        # Pin the URL shape: Odoo slugs are "<seo-name>-<id>", and a redirect
        # keyed on anything else would never match a real inbound request.
        self.assertEqual(old_url, f'/shop/redirect-probe-{product.id}')

        product.write({'seo_name': 'redirect-probe-renamed'})
        new_url = self._public_url(product)
        self.assertEqual(new_url, f'/shop/redirect-probe-renamed-{product.id}')

        redirect = self._slugs(old_url)
        self.assertTrue(redirect, 'no redirect row was created for the old slug')
        self.assertEqual(redirect.to_path, new_url)
        self.assertEqual(redirect.code, '301')

    def test_renaming_a_product_without_a_seo_name_also_creates_a_301(self):
        # Without a seo_name the public URL is derived from the NAME, so a plain
        # rename moves the URL just as destructively.
        product = self.env['product.template'].create({
            'name': 'Nameslug Probe', 'is_published': True,
        })
        old_url = self._public_url(product)
        self.assertEqual(old_url, f'/shop/nameslug-probe-{product.id}')

        product.write({'name': 'Nameslug Probe Renamed'})
        new_url = self._public_url(product)

        redirect = self._slugs(old_url)
        self.assertTrue(redirect, 'no redirect row was created for the old name-derived slug')
        self.assertEqual(redirect.to_path, new_url)

    def test_no_redirect_when_the_slug_is_unchanged(self):
        product = self.env['product.template'].create({
            'name': 'Stable Probe', 'is_published': True, 'seo_name': 'stable-probe',
        })
        old_url = self._public_url(product)
        product.write({'name': 'Stable Probe Renamed Title'})
        # seo_name wins over name in the URL, so the public URL did not move.
        self.assertEqual(self._public_url(product), old_url)
        self.assertFalse(self._slugs(old_url))

    def test_renaming_back_does_not_create_a_redirect_loop(self):
        product = self.env['product.template'].create({
            'name': 'Loop Probe', 'is_published': True, 'seo_name': 'loop-a',
        })
        url_a = self._public_url(product)
        product.write({'seo_name': 'loop-b'})
        url_b = self._public_url(product)
        product.write({'seo_name': 'loop-a'})

        # A row whose target equals its source would send the browser in circles.
        for redirect in self.env['website_api.redirect'].search([]):
            self.assertNotEqual(redirect.from_path, redirect.to_path)
        # The surviving row must point at where the product actually lives now.
        self.assertEqual(self._slugs(url_b).to_path, url_a)
        self.assertFalse(self._slugs(url_a))

    def test_a_second_rename_flattens_the_chain_instead_of_hopping(self):
        product = self.env['product.template'].create({
            'name': 'Chain Probe', 'is_published': True, 'seo_name': 'chain-a',
        })
        url_a = self._public_url(product)
        product.write({'seo_name': 'chain-b'})
        url_b = self._public_url(product)
        product.write({'seo_name': 'chain-c'})
        url_c = self._public_url(product)

        # A -> B -> C chain costs the crawler an extra hop and bleeds link
        # equity; both stale URLs must point straight at the live one.
        self.assertEqual(self._slugs(url_a).to_path, url_c)
        self.assertEqual(self._slugs(url_b).to_path, url_c)


@tagged('post_install', '-at_install')
class TestRedirectEndpoint(HttpCase):

    def test_hydration_endpoint_lists_active_redirects(self):
        self.env['website_api.redirect'].create({
            'from_path': '/shop/old', 'to_path': '/shop/new', 'code': '301',
        })
        body = self.url_open('/api/v1/seo/redirects').json()
        pairs = {(item['from'], item['to']) for item in body['data']['items']}
        self.assertIn(('/shop/old', '/shop/new'), pairs)

    def test_hydration_endpoint_hides_archived_redirects(self):
        self.env['website_api.redirect'].create({
            'from_path': '/shop/retired', 'to_path': '/shop/live',
            'code': '301', 'active': False,
        })
        body = self.url_open('/api/v1/seo/redirects').json()
        froms = {item['from'] for item in body['data']['items']}
        self.assertNotIn('/shop/retired', froms)

    def test_sitemap_endpoint_lists_published_products_only(self):
        Template = self.env['product.template']
        listed = Template.create({
            'name': 'Sitemap Probe', 'is_published': True, 'seo_name': 'sitemap-probe',
        })
        hidden = Template.create({'name': 'Sitemap Hidden Probe', 'is_published': False})
        self.env.flush_all()

        body = self.url_open('/api/v1/seo/sitemap').json()
        paths = {item['path'] for item in body['data']['items']}
        self.assertIn(f'/shop/sitemap-probe-{listed.id}', paths)
        self.assertNotIn(f'/shop/sitemap-hidden-probe-{hidden.id}', paths)


@tagged('post_install', '-at_install')
class TestProductRevalidationHooks(RevalidationProbe, TransactionCase):
    """A product change in the ERP has to reach the ISR-cached storefront.

    /shop and /sitemap.xml are cached for an hour. Without these tags a newly
    published product is invisible for up to an hour and an unpublished one
    keeps being advertised - the frontend has no other way to learn about it.
    """

    def setUp(self):
        super().setUp()
        icp = self.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3100/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')
        self._reset_pending()

    def test_creating_a_product_queues_the_listing_and_sitemap_tags(self):
        self.env['product.template'].create({'name': 'Reval Probe', 'is_published': True})
        self.assertLessEqual({'product-list', 'sitemap'}, self._pending())

    def test_publishing_a_product_queues_its_own_tag_too(self):
        product = self.env['product.template'].create({'name': 'Reval Publish Probe'})
        self._reset_pending()
        product.write({'is_published': True})
        self.assertLessEqual(
            {'product-list', 'sitemap', f'product:{product.id}'}, self._pending())

    def test_an_irrelevant_write_does_not_queue_anything(self):
        # Storefront-invisible fields are written constantly by the ERP (stock
        # moves, accounting). Revalidating on those would POST to the frontend
        # on writes that cannot change a single rendered byte.
        product = self.env['product.template'].create({'name': 'Reval Quiet Probe'})
        self._reset_pending()
        product.write({'description_purchase': 'internal note for buyers'})
        self.assertFalse(self._pending())

    def test_bulk_write_emits_one_union_not_n_requests(self):
        Template = self.env['product.template']
        products = Template.create([{'name': 'Reval Bulk A'}, {'name': 'Reval Bulk B'}])
        self._reset_pending()
        products.write({'is_published': True})
        # Both products queue 'product-list' and 'sitemap'. The partial unique
        # index collapses each to ONE row, which is what makes the cron send a
        # single request instead of one per record.
        outbox = self.env['website_api.revalidation_outbox']
        for tag in ('product-list', 'sitemap'):
            self.assertEqual(
                outbox.search_count([('tag', '=', tag), ('state', '=', 'pending')]), 1)

from datetime import timedelta

from odoo import fields as odoo_fields
from odoo.tests import tagged

from .test_content_common import ContentCase


@tagged('post_install', '-at_install')
class TestNewsletter(ContentCase):

    def test_subscribe_creates_contact_and_subscription(self):
        response = self.api_json('/api/v1/newsletter/subscribe',
                                 {'email': 'reader@example.com'})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['subscribed'])
        contact = self.env['mailing.contact'].search(
            [('email', '=', 'reader@example.com')])
        self.assertEqual(len(contact), 1)
        self.assertTrue(contact.subscription_ids)

    def test_subscribe_is_idempotent(self):
        for _ in range(2):
            response = self.api_json('/api/v1/newsletter/subscribe',
                                     {'email': 'twice@example.com'})
            self.assertEqual(response.status_code, 200)
        self.assertEqual(self.env['mailing.contact'].search_count(
            [('email', '=', 'twice@example.com')]), 1)
        self.assertEqual(self.env['mailing.subscription'].search_count(
            [('contact_id.email', '=', 'twice@example.com')]), 1)

    def test_subscribe_answers_the_same_for_a_new_and_a_known_address(self):
        """DENIAL TEST: the endpoint must not be a subscriber-enumeration
        oracle — a brand new address and an already-subscribed one get a
        byte-identical body."""
        first = self.api_json('/api/v1/newsletter/subscribe',
                              {'email': 'oracle@example.com'})
        second = self.api_json('/api/v1/newsletter/subscribe',
                               {'email': 'oracle@example.com'})
        self.assertEqual(first.status_code, second.status_code)
        self.assertEqual(first.json()['data'], second.json()['data'])

    def test_resubscribe_clears_the_opt_out(self):
        self.api_json('/api/v1/newsletter/subscribe',
                      {'email': 'returning@example.com'})
        subscription = self.env['mailing.subscription'].search(
            [('contact_id.email', '=', 'returning@example.com')])
        subscription.opt_out = True
        self.api_json('/api/v1/newsletter/subscribe',
                      {'email': 'returning@example.com'})
        subscription.invalidate_recordset(['opt_out'])
        self.assertFalse(subscription.opt_out)

    def test_subscribe_rejects_garbage_and_requires_csrf(self):
        response = self.api_json('/api/v1/newsletter/subscribe',
                                 {'email': 'not-an-email'})
        self.assertEqual(response.status_code, 422)
        response = self.url_open(
            '/api/v1/newsletter/subscribe',
            data='{"email": "x@example.com"}',
            headers={'Content-Type': 'application/json',
                     'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)
        self.assertFalse(self.env['mailing.contact'].search_count(
            [('email', '=', 'x@example.com')]))


@tagged('post_install', '-at_install')
class TestSitemapExtension(ContentCase):

    def test_sitemap_includes_pages_blog_events(self):
        page = self.make_page('sitemap-page')
        blog = self.env['blog.blog'].create({'name': 'Sitemap Blog'})
        post = self.env['blog.post'].create({
            'name': 'Sitemap Post', 'blog_id': blog.id,
            'content': '<p>x</p>', 'is_published': True})
        event = self.env['event.event'].create({
            'name': 'Sitemap Event', 'website_published': True,
            'date_begin': odoo_fields.Datetime.now() + timedelta(days=1),
            'date_end': odoo_fields.Datetime.now() + timedelta(days=2)})
        self.make_page('sitemap-draft', published=False)
        paths = {item['path'] for item in
                 self.url_open('/api/v1/seo/sitemap').json()['data']['items']}
        self.assertIn('/sitemap-page', paths)
        self.assertIn(page._public_url(), paths)
        self.assertIn(post._public_url(), paths)
        self.assertIn(event._public_url(), paths)
        self.assertNotIn('/sitemap-draft', paths)
        # data/pages.xml may already have seeded 'home' in this database;
        # the slug is unique per website, so never create a second one.
        Page = self.env['website_api.block_page']
        Page.search([('slug', '=', 'home')], limit=1) or self.make_page('home')
        paths = {item['path'] for item in
                 self.url_open('/api/v1/seo/sitemap').json()['data']['items']}
        self.assertIn('/', paths)

    def test_sitemap_hides_unpublished_blog_and_events(self):
        """DENIAL TEST: record rules — not the controller — keep unpublished
        content out, so the sitemap can never leak an embargoed URL."""
        blog = self.env['blog.blog'].create({'name': 'Hidden Blog'})
        post = self.env['blog.post'].create({
            'name': 'Hidden Post', 'blog_id': blog.id,
            'content': '<p>x</p>', 'is_published': False})
        event = self.env['event.event'].create({
            'name': 'Hidden Event', 'website_published': False,
            'date_begin': odoo_fields.Datetime.now() + timedelta(days=1),
            'date_end': odoo_fields.Datetime.now() + timedelta(days=2)})
        paths = {item['path'] for item in
                 self.url_open('/api/v1/seo/sitemap').json()['data']['items']}
        self.assertNotIn(post._public_url(), paths)
        self.assertNotIn(event._public_url(), paths)

    def test_sitemap_skips_events_that_are_over(self):
        past = self.env['event.event'].create({
            'name': 'Past Event', 'website_published': True,
            'date_begin': odoo_fields.Datetime.now() - timedelta(days=3),
            'date_end': odoo_fields.Datetime.now() - timedelta(days=2)})
        paths = {item['path'] for item in
                 self.url_open('/api/v1/seo/sitemap').json()['data']['items']}
        self.assertNotIn(past._public_url(), paths)

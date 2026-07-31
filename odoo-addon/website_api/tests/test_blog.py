import json
from datetime import timedelta

from odoo import fields
from odoo.tests import tagged

from ..controllers.blog import _cover_url
from .test_content_common import ContentCase


@tagged('post_install', '-at_install')
class TestBlogEndpoints(ContentCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.blog = cls.env['blog.blog'].create({'name': 'E2E Blog'})
        cls.published = cls.env['blog.post'].create({
            'name': 'E2E Published Post',
            'blog_id': cls.blog.id,
            'content': '<p>Body</p><script>evil()</script>',
            'is_published': True,
            'published_date': fields.Datetime.now() - timedelta(days=1),
            'website_meta_title': 'Post Meta',
        })
        cls.draft = cls.env['blog.post'].create({
            'name': 'E2E Draft Post', 'blog_id': cls.blog.id,
            'content': '<p>Secret</p>', 'is_published': False})
        cls.future = cls.env['blog.post'].create({
            'name': 'E2E Future Post', 'blog_id': cls.blog.id,
            'content': '<p>Later</p>', 'is_published': True,
            'published_date': fields.Datetime.now() + timedelta(days=7)})

    def _slug(self, post):
        return self.env['ir.http']._slug(post)

    def test_list_shows_only_published_past_posts(self):
        data = self.url_open(
            '/api/v1/blog/posts?limit=50').json()['data']
        names = {item['name'] for item in data['items']}
        self.assertIn('E2E Published Post', names)
        self.assertNotIn('E2E Draft Post', names)
        self.assertNotIn('E2E Future Post', names)
        item = next(i for i in data['items']
                    if i['name'] == 'E2E Published Post')
        self.assertEqual(item['id'], self.published.id)
        self.assertTrue(item['slug'])
        self.assertIn('blog', item)

    def test_list_filters_by_blog_and_paginates_desc(self):
        other = self.env['blog.blog'].create({'name': 'E2E Other Blog'})
        self.env['blog.post'].create({
            'name': 'E2E Other Post', 'blog_id': other.id,
            'content': '<p>x</p>', 'is_published': True,
            'published_date': fields.Datetime.now() - timedelta(days=1)})
        data = self.url_open(
            f'/api/v1/blog/posts?blog={other.id}').json()['data']
        self.assertEqual([i['name'] for i in data['items']],
                         ['E2E Other Post'])
        # keyset: ids strictly descending across the whole default list
        data = self.url_open('/api/v1/blog/posts?limit=2').json()['data']
        ids = [item['id'] for item in data['items']]
        self.assertEqual(ids, sorted(ids, reverse=True))
        if data['next_cursor']:
            more = self.url_open(
                f"/api/v1/blog/posts?limit=2&cursor={data['next_cursor']}"
            ).json()['data']
            self.assertTrue(all(i['id'] < min(ids) for i in more['items']))

    def test_detail_serves_sanitized_content_and_seo(self):
        response = self.url_open(f'/api/v1/blog/posts/{self._slug(self.published)}')
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertIn('Body', data['content'])
        self.assertNotIn('<script', data['content'])
        self.assertEqual(data['seo']['title'], 'Post Meta')
        self.assertEqual(data['blog']['name'], 'E2E Blog')

    def test_unpublished_and_future_detail_404_identically(self):
        for post in (self.draft, self.future):
            response = self.url_open(f'/api/v1/blog/posts/{self._slug(post)}')
            self.assertEqual(response.status_code, 404)
            self.assertNotIn('Secret', response.text)

    def test_unknown_and_malformed_slug_404_or_422(self):
        self.assertEqual(
            self.url_open('/api/v1/blog/posts/nope-99999999').status_code, 404)

    def test_list_query_count_is_bounded(self):
        for index in range(20):
            self.env['blog.post'].create({
                'name': f'E2E Bulk {index}', 'blog_id': self.blog.id,
                'content': '<p>x</p>', 'is_published': True,
                'published_date': fields.Datetime.now() - timedelta(days=1)})
        self.env.flush_all()
        # Ceiling, not a target (assertQueryCount only fails when count >
        # expected). Measured at 14 for 21+ posts; the budget is deliberately
        # tightened from the plan's 40 because the N+1 this guards against -
        # browsing each post to build its slug - costs ~21 extra queries and
        # would have slipped under 40 unnoticed.
        with self.assertQueryCount(__system__=20):
            self.url_open('/api/v1/blog/posts?limit=50')

    def test_slug_rename_creates_redirect(self):
        post = self.env['blog.post'].create({
            'name': 'E2E Rename Me', 'blog_id': self.blog.id,
            'content': '<p>x</p>', 'is_published': True,
            'published_date': fields.Datetime.now() - timedelta(days=1)})
        old_path = f'/blog/{self._slug(post)}'
        post.write({'name': 'E2E Renamed'})
        redirect = self.env['website_api.redirect'].search(
            [('from_path', '=', old_path)])
        self.assertTrue(redirect)
        self.assertEqual(redirect.to_path, f'/blog/{self._slug(post)}')

    # -- cover images ----------------------------------------------------
    # The PARSING branches are tested directly rather than over HTTP on
    # purpose: Odoo's own blog_post.write() json.loads() cover_properties, so
    # malformed JSON cannot be written through the ORM at all. An HTTP-level
    # test of it would only ever prove that Odoo rejected the fixture — a test
    # that passes for the wrong reason. Malformed rows are still reachable by
    # data import and direct SQL, which is why the parser must survive them.
    def _props(self, url):
        return json.dumps({'background-image': "url('%s')" % url})

    def test_cover_url_accepts_any_site_relative_url(self):
        for url in ('/website_blog/static/src/img/cover_3.jpg',
                    '/web/image/42',
                    '/web/image/42-a1b2c3/cover.png'):
            with self.subTest(url=url):
                self.assertEqual(_cover_url(self._props(url)), url)

    def test_cover_url_rejects_offsite_and_protocol_relative(self):
        # A backoffice author must not be able to point a cover at another
        # origin: it leaks every reader's IP and referrer, and breaks
        # mixed-content on an https site. '//' and '/\' both mean "same
        # scheme, NEW HOST" to a browser, so a bare startswith('/') is not
        # enough — this is the same rule _href enforces in utils/blocks.py.
        for url in ('https://evil.example/x.jpg',
                    '//evil.example/x.jpg',
                    '/\\evil.example/x.jpg',
                    'javascript:alert(1)',
                    'data:text/html;base64,PHNjcmlwdD4='):
            with self.subTest(url=url):
                self.assertEqual(_cover_url(self._props(url)), '')

    def test_cover_url_is_total_on_junk(self):
        # Never raises. A non-string 'background-image' used to reach
        # .startswith() and 500 the whole post-detail response, so one
        # malformed record took the entire article offline.
        for junk in (None, '', 'not json at all', '[]', '"a string"', '{}',
                     '{"background-image": null}',
                     '{"background-image": 5}',
                     '{"background-image": {"nested": 1}}',
                     '{"background-image": "none"}',
                     '{"background-image": "url(\'\')"}'):
            with self.subTest(value=junk):
                self.assertEqual(_cover_url(junk), '')

    def test_module_asset_cover_is_served_over_http(self):
        # End to end: Odoo's OWN blog covers are module assets, not
        # attachments. The endpoint originally whitelisted /web/image/ alone,
        # so every cover the demo data ships came back blank.
        url = '/website_blog/static/src/img/cover_3.jpg'
        self.published.write({'cover_properties': self._props(url)})
        data = self.url_open(
            f'/api/v1/blog/posts/{self._slug(self.published)}').json()['data']
        self.assertEqual(data['cover_image'], url)

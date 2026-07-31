from odoo.tests import HttpCase, tagged


@tagged('post_install', '-at_install')
class TestPages(HttpCase):

    def setUp(self):
        super().setUp()
        Page = self.env['website_api.block_page']
        self.published = Page.create({
            'name': 'About Us',
            'slug': 'about-us',
            'is_published': True,
            'published_json': {'schema_version': 1, 'blocks': [
                {'type': 'hero', 'props': {'title': 'Hello'}}]},
        })
        self.draft = Page.create({
            'name': 'Secret Draft',
            'slug': 'secret-draft',
            'is_published': False,
            'published_json': {'schema_version': 1, 'blocks': [
                {'type': 'hero', 'props': {'title': 'Unreleased'}}]},
        })

    def test_published_page_returns_200(self):
        response = self.url_open('/api/v1/pages/about-us')
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body['data']['slug'], 'about-us')
        self.assertEqual(body['data']['name'], 'About Us')
        self.assertEqual(body['data']['blocks'][0]['props']['title'], 'Hello')

    def test_response_uses_the_standard_envelope(self):
        body = self.url_open('/api/v1/pages/about-us').json()
        self.assertIn('data', body)
        self.assertIn('meta', body)
        self.assertIn('request_id', body['meta'])

    def test_unknown_slug_returns_404_envelope_not_html(self):
        response = self.url_open('/api/v1/pages/no-such-page')
        self.assertEqual(response.status_code, 404)
        self.assertIn('application/json', response.headers['Content-Type'])
        self.assertEqual(response.json()['error']['code'], 'not_found')

    def test_draft_page_is_not_readable_by_the_public(self):
        # DENIAL TEST: an unpublished page must never reach an anonymous caller.
        response = self.url_open('/api/v1/pages/secret-draft')
        self.assertEqual(response.status_code, 404)
        self.assertNotIn('Unreleased', response.text)

    def test_csrf_token_cookie_is_seeded_on_a_safe_get(self):
        response = self.url_open('/api/v1/pages/about-us')
        self.assertIn('csrf_token', response.cookies.get_dict())

    def test_unset_published_json_reads_back_falsy_not_an_empty_list(self):
        # I-8: fields.Json stores an empty value as SQL NULL (convert_to_column
        # returns None for anything falsy) and reads it back as False, so no
        # default= can ever make this field yield []. Consumers must therefore
        # write `page.published_json or {}` — this test pins that contract down
        # so a future "let's add a default back" change fails loudly.
        page = self.env['website_api.block_page'].create({
            'name': 'No Blocks', 'slug': 'no-blocks', 'is_published': True,
        })
        self.assertIs(page.published_json, False)
        # And it survives a cache round-trip, i.e. it is what the DB holds.
        page.invalidate_recordset(['published_json'])
        self.assertIs(page.published_json, False)

    def test_page_without_blocks_still_returns_an_empty_list(self):
        self.env['website_api.block_page'].create({
            'name': 'Bare', 'slug': 'bare', 'is_published': True,
        })
        self.env.flush_all()
        body = self.url_open('/api/v1/pages/bare').json()
        self.assertEqual(body['data']['blocks'], [])

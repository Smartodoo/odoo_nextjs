import json

from odoo.tests import tagged

from .test_content_common import ContentCase

HERO = {'id': 'h1', 'type': 'hero', 'props': {'title': 'Draft title'}}
CONTENT = {'schema_version': 1, 'blocks': [HERO]}


@tagged('post_install', '-at_install')
class TestComposerEndpoints(ContentCase):

    def _page(self, slug='composer-page', **kw):
        return self.make_page(slug, blocks=[
            {'id': 'p1', 'type': 'hero', 'props': {'title': 'Published title'}},
        ], **kw)

    # -- public read -----------------------------------------------------
    def test_public_read_serves_published_json_with_seo_and_version(self):
        page = self._page()
        page.write({'website_meta_title': 'Meta T',
                    'website_meta_description': 'Meta D'})
        response = self.url_open('/api/v1/pages/composer-page')
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertEqual(data['blocks'][0]['props']['title'], 'Published title')
        self.assertEqual(data['published_version'], 1)
        self.assertEqual(data['seo']['title'], 'Meta T')

    def test_public_read_drops_unknown_block_types(self):
        page = self._page('rogue-page')
        page.published_json = {'schema_version': 1, 'blocks': [
            {'id': 'ok', 'type': 'hero', 'props': {'title': 'Keep'}},
            {'id': 'bad', 'type': 'marquee', 'props': {}}]}
        data = self.url_open('/api/v1/pages/rogue-page').json()['data']
        self.assertEqual([b['id'] for b in data['blocks']], ['ok'])

    def test_draft_edit_does_not_change_public_output(self):
        self._page('stable-page')
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/pages/stable-page/draft',
                                 CONTENT, method='PUT')
        self.assertEqual(response.status_code, 200)
        self.logout()
        data = self.url_open('/api/v1/pages/stable-page').json()['data']
        self.assertEqual(data['blocks'][0]['props']['title'], 'Published title')

    # -- editor endpoints ------------------------------------------------
    def test_draft_get_requires_auth_then_editor(self):
        self._page('locked-page')
        response = self.url_open('/api/v1/pages/locked-page/draft')
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open('/api/v1/pages/locked-page/draft')
        self.assertEqual(response.status_code, 403)

    def test_draft_put_denials(self):
        self._page('deny-page')
        # anonymous
        response = self.api_json('/api/v1/pages/deny-page/draft', CONTENT, 'PUT')
        self.assertEqual(response.status_code, 401)
        # portal (authenticated, not an editor)
        self.login('content-portal@example.com', 'portal123456')
        response = self.api_json('/api/v1/pages/deny-page/draft', CONTENT, 'PUT')
        self.assertEqual(response.status_code, 403)
        # editor without CSRF header
        self.login('editor@example.com', 'editor123456')
        response = self.url_open(
            '/api/v1/pages/deny-page/draft', data=json.dumps(CONTENT),
            headers={'Content-Type': 'application/json',
                     'Origin': 'http://localhost:3100'},
            method='PUT')
        self.assertEqual(response.status_code, 403)

    def test_draft_put_validates_and_saves(self):
        page = self._page('edit-page')
        self.login('editor@example.com', 'editor123456')
        bad = {'schema_version': 1, 'blocks': [
            {'id': 'x', 'type': 'marquee', 'props': {}}]}
        response = self.api_json('/api/v1/pages/edit-page/draft', bad, 'PUT')
        self.assertEqual(response.status_code, 422)
        response = self.api_json('/api/v1/pages/edit-page/draft', CONTENT, 'PUT')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['draft_updated_at'])
        self.assertEqual(page.draft_json['blocks'][0]['props']['title'],
                         'Draft title')

    def test_publish_copies_draft_and_fires_one_tag_set(self):
        page = self._page('publish-page', published=False)
        self.login('editor@example.com', 'editor123456')
        self.api_json('/api/v1/pages/publish-page/draft', CONTENT, 'PUT')
        response = self.api_json('/api/v1/pages/publish-page/publish', {})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['data']['published_version'], 1)
        self.assertTrue(page.is_published)
        self.assertEqual(page.published_json['blocks'][0]['props']['title'],
                         'Draft title')
        self.logout()
        data = self.url_open('/api/v1/pages/publish-page').json()['data']
        self.assertEqual(data['blocks'][0]['props']['title'], 'Draft title')

    def test_unknown_slug_404s_the_same_for_all_editor_routes(self):
        self.login('editor@example.com', 'editor123456')
        for path, method, payload in (
                ('/api/v1/pages/ghost/draft', 'GET', None),
                ('/api/v1/pages/ghost/draft', 'PUT', CONTENT),
                ('/api/v1/pages/ghost/publish', 'POST', {}),
                ('/api/v1/pages/ghost/preview-token', 'POST', {})):
            if method == 'GET':
                response = self.url_open(path)
            else:
                response = self.api_json(path, payload, method)
            self.assertEqual(response.status_code, 404, path)

    def test_publish_and_preview_token_are_editor_gated(self):
        # Without this, deleting @require_editor from either route leaves the
        # whole suite green — every other test on them logs in as an editor.
        self._page('gated-page')
        paths = ('/api/v1/pages/gated-page/publish',
                 '/api/v1/pages/gated-page/preview-token')
        for path in paths:
            self.assertEqual(self.api_json(path, {}).status_code, 401, path)
        self.login('content-portal@example.com', 'portal123456')
        for path in paths:
            response = self.api_json(path, {})
            self.assertEqual(response.status_code, 403, path)
            self.assertEqual(response.json()['error']['code'], 'forbidden', path)

    def test_draft_of_another_website_is_not_reachable_by_slug(self):
        # slug is unique per WEBSITE, so an unscoped editor lookup would hand
        # back whichever site's page happens to sort first.
        other_site = self.env['website'].create({'name': 'Other Site'})
        self.make_page('shared-slug', published=False,
                       website_id=other_site.id,
                       name='Other site page')
        self.login('editor@example.com', 'editor123456')
        response = self.url_open('/api/v1/pages/shared-slug/draft')
        self.assertEqual(response.status_code, 404)

    # -- preview tokens --------------------------------------------------
    def test_preview_token_minted_and_shaped(self):
        self._page('token-page')
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.preview_secret', 'preview-secret-for-tests')
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/pages/token-page/preview-token', {})
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertIn('token', data)
        self.assertEqual(data['slug'], 'token-page')
        payload, _, signature = data['token'].partition('.')
        self.assertTrue(payload and signature)

    def test_preview_token_fails_closed_without_secret(self):
        self._page('closed-page')
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.preview_secret', '')
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/pages/closed-page/preview-token', {})
        self.assertEqual(response.status_code, 503)

    # -- pages list + create (real-CMS increment, spec 2026-08-03) --------

    def test_pages_list_requires_editor(self):
        response = self.url_open('/api/v1/composer/pages')
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open('/api/v1/composer/pages')
        self.assertEqual(response.status_code, 403)

    def test_pages_list_includes_unpublished_drafts(self):
        self._page('listed-live')
        self.env['website_api.block_page'].create({
            'name': 'Only a draft', 'slug': 'listed-draft',
            'website_id': self.website.id})
        self.login('editor@example.com', 'editor123456')
        items = self.url_open('/api/v1/composer/pages').json()['data']['items']
        by_slug = {item['slug']: item for item in items}
        self.assertIn('listed-live', by_slug)
        self.assertIn('listed-draft', by_slug)
        self.assertTrue(by_slug['listed-live']['is_published'])
        self.assertFalse(by_slug['listed-draft']['is_published'])
        self.assertEqual(by_slug['listed-draft']['name'], 'Only a draft')

    def test_create_page_starts_as_private_empty_draft(self):
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/composer/pages',
                                 {'name': 'About the team', 'slug': 'team'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['data']['slug'], 'team')
        draft = self.url_open('/api/v1/pages/team/draft').json()['data']
        self.assertEqual(draft['draft']['blocks'], [])
        self.assertFalse(draft['is_published'])
        self.logout()
        # Not published: the public route must not know it exists.
        self.assertEqual(self.url_open('/api/v1/pages/team').status_code, 404)

    def test_create_page_rejects_bad_and_reserved_slugs(self):
        self.login('editor@example.com', 'editor123456')
        for bad in ('Team Page', 'team/nested', '-team', '', 'x' * 65,
                    'shop', 'cart', 'login', 'checkout', 'account',
                    'editor', 'api', 'blog', 'events'):
            response = self.api_json('/api/v1/composer/pages',
                                     {'name': 'X', 'slug': bad})
            self.assertEqual(response.status_code, 422, repr(bad))

    def test_create_page_duplicate_slug_is_a_409(self):
        self._page('taken')
        self.login('editor@example.com', 'editor123456')
        response = self.api_json('/api/v1/composer/pages',
                                 {'name': 'Again', 'slug': 'taken'})
        self.assertEqual(response.status_code, 409)

    def test_create_page_requires_editor(self):
        response = self.api_json('/api/v1/composer/pages',
                                 {'name': 'Nope', 'slug': 'nope'})
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.api_json('/api/v1/composer/pages',
                                 {'name': 'Nope', 'slug': 'nope'})
        self.assertEqual(response.status_code, 403)

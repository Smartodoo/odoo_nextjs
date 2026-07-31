"""Shared fixtures for the Slice 4 content suites + block_page model tests.

ContentCase gives every content test:
  - an editor user (INTERNAL + website_api.group_website_api_editor),
  - a portal user (non-editor, for 403 denials),
  - CSRF helpers identical in spirit to AuthCase.post() but with
    method support (PUT/DELETE) and file upload.
"""
from unittest.mock import patch

from odoo.tests import HttpCase, tagged

from odoo.addons.website_api.utils import revalidate


class ContentCase(HttpCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.website = cls.env['website'].get_current_website()
        cls.editor_user = cls.env['res.users'].create({
            'name': 'Content Editor',
            'login': 'editor@example.com',
            'email': 'editor@example.com',
            'password': 'editor123456',
            'group_ids': [
                (4, cls.env.ref('base.group_user').id),
                (4, cls.env.ref('website_api.group_website_api_editor').id),
            ],
        })
        cls.portal_user = cls.env['res.users'].create({
            'name': 'Content Portal',
            'login': 'content-portal@example.com',
            'email': 'content-portal@example.com',
            'password': 'portal123456',
            'group_ids': [(4, cls.env.ref('base.group_portal').id)],
        })

    def setUp(self):
        super().setUp()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', 'http://localhost:3100')
        # Seed the CSRF cookie the way the browser does: one safe GET.
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')
        self.assertTrue(self.token, 'CSRF cookie must be seeded before mutations')

    # -- request helpers -------------------------------------------------
    def login(self, login, password):
        self.authenticate(login, password)
        # authenticate() swaps the session cookie; re-seed CSRF for it.
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')

    def logout(self):
        """Drop back to the anonymous session (authenticate(None, None) mints a
        fresh, unauthenticated one) and re-read the CSRF token for it."""
        self.authenticate(None, None)
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')

    def api_json(self, path, payload=None, method='POST'):
        return self.url_open(
            path,
            data=None if payload is None else __import__('json').dumps(payload),
            headers={
                'Content-Type': 'application/json',
                'X-CSRF-Token': self.token or '',
                'Origin': 'http://localhost:3100',
            },
            method=method,
        )

    def make_page(self, slug, blocks=None, published=True, **extra):
        content = {'schema_version': 1, 'blocks': blocks or []}
        vals = {
            'name': slug.title(),
            'slug': slug,
            'draft_json': content,
            'published_json': content if published else False,
            'is_published': published,
            'published_version': 1 if published else 0,
            'website_id': self.website.id,
        }
        vals.update(extra)
        return self.env['website_api.block_page'].create(vals)


@tagged('post_install', '-at_install')
class TestBlockPageModel(ContentCase):
    def test_action_publish_copies_draft_and_bumps_version(self):
        page = self.make_page('pub-flow', published=False)
        page.draft_json = {'schema_version': 1, 'blocks': [
            {'id': 'b1', 'type': 'hero', 'props': {'title': 'Hi'}}]}
        page.action_publish()
        self.assertTrue(page.is_published)
        self.assertEqual(page.published_version, 1)
        self.assertEqual(page.published_json['blocks'][0]['props']['title'], 'Hi')
        page.draft_json = {'schema_version': 1, 'blocks': []}
        page.action_publish()
        self.assertEqual(page.published_version, 2)
        self.assertEqual(page.published_json['blocks'], [])

    def test_draft_write_does_not_register_revalidation(self):
        page = self.make_page('draft-quiet')
        with patch.object(revalidate, '_register_revalidate') as mocked:
            page.write({'draft_json': {'schema_version': 1, 'blocks': []},
                        'draft_updated_at': False})
            mocked.assert_not_called()

    def test_publish_registers_page_and_sitemap_tags_once(self):
        page = self.make_page('tagged-page', published=False)
        with patch.object(revalidate, '_register_revalidate') as mocked:
            page.action_publish()
        tags = set().union(*(set(c.args[1]) for c in mocked.call_args_list))
        self.assertIn('page:tagged-page', tags)
        self.assertIn('sitemap', tags)

    def test_slug_rename_creates_redirect(self):
        page = self.make_page('old-slug')
        page.write({'slug': 'new-slug'})
        redirect = self.env['website_api.redirect'].search(
            [('from_path', '=', '/old-slug')])
        self.assertEqual(redirect.to_path, '/new-slug')

    def test_home_public_url_is_root(self):
        # data/pages.xml seeds a 'home' page on install AND upgrade, and the
        # slug is unique per website — reuse it rather than minting a second.
        Page = self.env['website_api.block_page']
        page = Page.search([('slug', '=', 'home')], limit=1) or self.make_page('home')
        self.assertEqual(page._public_url(), '/')

    def test_seo_metadata_fields_exist(self):
        page = self.make_page('seo-page')
        # website.seo.metadata contributes these; reading must not raise.
        self.assertFalse(page.website_meta_title)
        self.assertFalse(page.website_meta_description)

    def test_seed_default_pages_is_idempotent_and_valid(self):
        Page = self.env['website_api.block_page']
        Page.search([('slug', '=', 'home')]).unlink()
        Page._seed_default_pages()
        home = Page.search([('slug', '=', 'home')])
        self.assertEqual(len(home), 1)
        self.assertTrue(home.is_published)
        self.assertEqual(home.published_version, 1)
        types = [block['type'] for block in home.published_json['blocks']]
        for expected in ('hero', 'logo_strip', 'feature_grid', 'stats',
                         'image_text', 'testimonials', 'pricing_table',
                         'faq', 'cta', 'product_grid', 'newsletter'):
            self.assertIn(expected, types)
        # The seed must pass the strict write validator (no drift):
        from odoo.addons.website_api.utils.blocks import validate_content
        validate_content(self.env, home.published_json)
        marker = home.name
        Page._seed_default_pages()          # re-run: no dup, no overwrite
        self.assertEqual(Page.search_count([('slug', '=', 'home')]), 1)
        self.assertEqual(Page.search([('slug', '=', 'home')]).name, marker)

    def test_seed_never_overwrites_an_edited_home_page(self):
        """The seed runs on EVERY upgrade; an editor's live homepage must
        survive it untouched."""
        Page = self.env['website_api.block_page']
        Page.search([('slug', '=', 'home')]).unlink()
        edited = self.make_page('home', blocks=[
            {'id': 'mine', 'type': 'rich_text', 'props': {'html': '<p>Mine</p>'}}])
        edited.write({'name': 'My Home'})
        Page._seed_default_pages()
        self.assertEqual(Page.search_count([('slug', '=', 'home')]), 1)
        self.assertEqual(edited.name, 'My Home')
        self.assertEqual(edited.published_json['blocks'][0]['id'], 'mine')

    def test_seeded_home_is_served_by_the_public_page_endpoint(self):
        Page = self.env['website_api.block_page']
        Page.search([('slug', '=', 'home')]).unlink()
        Page._seed_default_pages()
        body = self.url_open('/api/v1/pages/home').json()
        self.assertEqual(body['data']['slug'], 'home')
        types = {block['type'] for block in body['data']['blocks']}
        self.assertIn('hero', types)
        self.assertIn('newsletter', types)

    def test_migration_copies_content_json(self):
        """Exercise the real migration script against a simulated legacy table."""
        import importlib.util
        from pathlib import Path
        cr = self.env.cr
        cr.execute("ALTER TABLE website_api_block_page ADD COLUMN content_json jsonb")
        page = self.make_page('legacy', published=True)
        legacy = [{'id': 'l1', 'type': 'hero', 'props': {'title': 'Legacy'}}]
        cr.execute(
            "UPDATE website_api_block_page SET content_json = %s,"
            " draft_json = NULL, published_json = NULL, published_version = 0"
            " WHERE id = %s", (__import__('json').dumps(legacy), page.id))
        script = Path(__file__).parent.parent / 'migrations' / '19.0.2.0.0' / 'post-migrate.py'
        spec = importlib.util.spec_from_file_location('wa_migrate', script)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.migrate(cr, '19.0.1.0.0')
        page.invalidate_recordset()
        self.assertEqual(page.published_json, legacy)
        self.assertEqual(page.draft_json, legacy)
        self.assertEqual(page.published_version, 1)
        cr.execute("SELECT column_name FROM information_schema.columns"
                   " WHERE table_name='website_api_block_page' AND column_name='content_json'")
        self.assertFalse(cr.fetchall(), 'migration must drop content_json')
        module.migrate(cr, '19.0.1.0.0')  # idempotent re-run must not raise

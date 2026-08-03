from odoo.exceptions import ValidationError
from odoo.tests import TransactionCase, tagged

from odoo.addons.website_api.utils.blocks import (
    validate_content, sanitize_published,
)


@tagged('post_install', '-at_install')
class TestBlockValidation(TransactionCase):

    def _content(self, *blocks):
        return {'schema_version': 1, 'blocks': list(blocks)}

    def test_valid_hero_passes_and_is_normalized(self):
        content = self._content({'id': 'b1', 'type': 'hero', 'props': {
            'title': 'Welcome', 'subtitle': 'Sub',
            'primary_cta': {'label': 'Shop', 'href': '/shop'}}})
        cleaned = validate_content(self.env, content)
        self.assertEqual(cleaned['blocks'][0]['props']['title'], 'Welcome')

    def test_unknown_block_type_is_rejected_on_write(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'x', 'type': 'marquee', 'props': {}}))

    def test_unknown_prop_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'x', 'type': 'hero',
                 'props': {'title': 'ok', 'onclick': 'evil()'}}))

    def test_script_is_stripped_from_rich_text(self):
        content = self._content({'id': 'r1', 'type': 'rich_text', 'props': {
            'html': '<p onclick="x()">Hello</p><script>evil()</script>'
                    '<style>body{}</style>'}})
        cleaned = validate_content(self.env, content)
        html = cleaned['blocks'][0]['props']['html']
        self.assertIn('Hello', html)
        self.assertNotIn('<script', html)
        self.assertNotIn('onclick', html)
        self.assertNotIn('<style', html)

    def test_faq_answers_are_sanitized(self):
        content = self._content({'id': 'f1', 'type': 'faq', 'props': {
            'items': [{'q': 'Q?', 'a': '<p>A</p><script>x</script>'}]}})
        cleaned = validate_content(self.env, content)
        self.assertNotIn('<script', cleaned['blocks'][0]['props']['items'][0]['a'])

    def test_columns_reject_nested_columns(self):
        # columns hold html strings, not child blocks; the schema simply has
        # no recursion point — assert the prop shape is enforced.
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'c1', 'type': 'columns',
                 'props': {'columns': [{'blocks': []}]}}))

    def test_external_image_url_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'i1', 'type': 'image_text', 'props': {
                    'title': 'T', 'html': '<p>x</p>', 'side': 'left',
                    'image': {'attachment_id': 1,
                              'url': 'https://evil.example/x.png',
                              'alt': 'x'}}}))

    def test_dangling_attachment_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'i1', 'type': 'image_text', 'props': {
                    'title': 'T', 'html': '<p>x</p>', 'side': 'left',
                    'image': {'attachment_id': 99999999,
                              'url': '/web/image/99999999', 'alt': 'x'}}}))

    def _cta(self, href):
        return self._content({'id': 'b1', 'type': 'cta', 'props': {
            'title': 'Go', 'button': {'label': 'x', 'href': href}}})

    def test_javascript_href_is_rejected(self):
        for href in ('javascript:alert(1)', 'JavaScript:alert(1)',
                     'java\tscript:alert(1)', 'data:text/html;base64,eA==',
                     'vbscript:msgbox(1)'):
            with self.assertRaises(ValidationError, msg=href):
                validate_content(self.env, self._cta(href))

    def test_protocol_relative_href_is_rejected(self):
        # '//host' and '/\host' both mean "same scheme, NEW HOST" to a
        # browser, so a positive '/'-prefix whitelist alone ships an open
        # redirect: the link looks internal and leaves the site.
        for href in ('//evil.example/x', '/\\evil.example', '//evil.example'):
            with self.assertRaises(ValidationError, msg=href):
                validate_content(self.env, self._cta(href))

    def test_site_relative_and_http_hrefs_are_accepted(self):
        # The mirror image: the guard must not break legitimate links.
        for href in ('/shop', '/blog/post-1', 'https://example.com/x',
                     'http://example.com'):
            cleaned = validate_content(self.env, self._cta(href))
            self.assertEqual(
                cleaned['blocks'][0]['props']['button']['href'], href)

    def test_duplicate_block_ids_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(
                {'id': 'dup', 'type': 'hero', 'props': {'title': 'a'}},
                {'id': 'dup', 'type': 'hero', 'props': {'title': 'b'}}))

    def test_block_count_cap(self):
        blocks = [{'id': f'b{i}', 'type': 'hero', 'props': {'title': 'x'}}
                  for i in range(61)]
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content(*blocks))

    def test_sanitize_published_drops_unknown_types_silently(self):
        # Defence-in-depth on the READ path: legacy/rogue rows must render
        # without the unknown block, never 500.
        content = self._content(
            {'id': 'ok', 'type': 'hero', 'props': {'title': 'Keep'}},
            {'id': 'bad', 'type': 'marquee', 'props': {}})
        kept = sanitize_published(content)
        self.assertEqual([b['id'] for b in kept['blocks']], ['ok'])

    def test_sanitize_published_accepts_legacy_bare_list(self):
        kept = sanitize_published([
            {'id': 'ok', 'type': 'hero', 'props': {'title': 'Keep'}}])
        self.assertEqual(len(kept['blocks']), 1)
        self.assertEqual(kept['schema_version'], 1)

    def test_kicker_is_optional_and_kept(self):
        cleaned = validate_content(self.env, self._content({
            'id': 'k1', 'type': 'cta',
            'props': {'title': 'T', 'kicker': 'SINCE 2014',
                      'button': {'label': 'Go', 'href': '/shop'}},
        }))
        self.assertEqual(cleaned['blocks'][0]['props']['kicker'], 'SINCE 2014')

    def test_kicker_absent_reads_as_empty(self):
        cleaned = validate_content(self.env, self._content({
            'id': 'k2', 'type': 'cta',
            'props': {'title': 'T',
                      'button': {'label': 'Go', 'href': '/shop'}},
        }))
        self.assertEqual(cleaned['blocks'][0]['props']['kicker'], '')

    def test_kicker_over_cap_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content({
                'id': 'k3', 'type': 'cta',
                'props': {'title': 'T', 'kicker': 'x' * 81,
                          'button': {'label': 'Go', 'href': '/shop'}},
            }))

    def test_kicker_is_not_accepted_on_rich_text(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content({
                'id': 'k4', 'type': 'rich_text',
                'props': {'html': '<p>x</p>', 'kicker': 'NOPE'},
            }))

    # -- layout variants (spec 2026-08-03) --------------------------------

    def test_variant_accepted_and_kept_on_each_variant_block(self):
        cases = [
            ('hero', 'split', {'title': 'T'}),
            ('cta', 'band', {'title': 'T',
                             'button': {'label': 'Go', 'href': '/shop'}}),
            ('feature_grid', 'rows', {'items': [{'title': 'F'}]}),
            ('testimonials', 'spotlight',
             {'items': [{'quote': 'Q', 'author': 'A'}]}),
        ]
        for block_type, variant, props in cases:
            cleaned = validate_content(self.env, self._content({
                'id': 'v1', 'type': block_type,
                'props': dict(props, variant=variant)}))
            self.assertEqual(
                cleaned['blocks'][0]['props']['variant'], variant,
                'variant not kept on %s' % block_type)

    def test_variant_absent_defaults_to_current_rendering(self):
        cleaned = validate_content(self.env, self._content(
            {'id': 'v2', 'type': 'hero', 'props': {'title': 'T'}},
            {'id': 'v3', 'type': 'cta', 'props': {
                'title': 'T', 'button': {'label': 'Go', 'href': '/shop'}}},
        ))
        self.assertEqual(cleaned['blocks'][0]['props']['variant'], 'standard')
        self.assertEqual(cleaned['blocks'][1]['props']['variant'], 'panel')

    def test_unknown_variant_is_rejected(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content({
                'id': 'v4', 'type': 'hero',
                'props': {'title': 'T', 'variant': 'jumbotron'}}))

    def test_variant_is_not_accepted_on_blocks_without_variants(self):
        with self.assertRaises(ValidationError):
            validate_content(self.env, self._content({
                'id': 'v5', 'type': 'stats',
                'props': {'items': [{'value': '1', 'label': 'L'}],
                          'variant': 'grid'}}))

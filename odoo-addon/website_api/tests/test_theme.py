"""Website themes: the token validator, the model, and the API.

The validator is the write-side twin of nextjs-app/lib/theme.ts. Python is
authoritative on write (strict, raises); TypeScript fails closed on read (any
invalid document renders the DEFAULT theme). Change one, change the other - the
pairing convention utils/blocks.py established.

Slice 6 replaced the Odoo o-color/cc model with shadcn/tweakcn tokens
(schema_version 2): a light + a dark oklch palette, radius, three fonts, the
parametric shadow, letter-spacing, spacing.
"""

import copy
from types import SimpleNamespace
from unittest.mock import patch

from psycopg2 import IntegrityError, errorcodes
from psycopg2 import errors as pg_errors

from odoo.exceptions import ValidationError
from odoo.tests import TransactionCase, tagged

from ..utils import theme_tokens
from ..models.website_theme import ThemeCreationRace
from .common import RevalidationProbe


def _valid():
    """A minimal valid v2 document. Tests mutate COPIES of this.

    Deliberately differs from DEFAULT_THEME (preset_name + light.primary), so
    "returned my document" and "fell back to the default" are distinguishable.
    """
    doc = copy.deepcopy(theme_tokens.DEFAULT_THEME)
    doc['preset_name'] = 'e2e-fixture'
    doc['light']['primary'] = 'oklch(0.55 0.22 20)'
    return doc


@tagged('post_install', '-at_install')
class TestThemeTokens(TransactionCase):

    def test_a_valid_document_round_trips(self):
        cleaned = theme_tokens.validate_tokens(_valid())
        self.assertEqual(cleaned['light']['primary'], 'oklch(0.55 0.22 20)')
        self.assertEqual(cleaned['fonts']['sans'], 'Inter')

    def test_default_theme_is_itself_valid(self):
        theme_tokens.validate_tokens(theme_tokens.DEFAULT_THEME)

    def test_a_trailing_newline_is_not_a_color(self):
        # Python's $ matches before a trailing newline; the Zod twin's $ does
        # not. _fullmatch does NOT strip, so both reject it identically.
        doc = _valid()
        doc['light']['primary'] = 'oklch(0.5 0 0)\n'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_colors_must_be_oklch(self):
        for bad in ('#FFFFFF', 'rgb(0,0,0)', 'red', 'hsl(0 0% 0%)', '', 'oklch()'):
            doc = _valid()
            doc['light']['primary'] = bad
            with self.assertRaises(ValidationError, msg=repr(bad)):
                theme_tokens.validate_tokens(doc)

    def test_every_color_token_is_required_in_both_palettes(self):
        for mode in ('light', 'dark'):
            doc = _valid()
            del doc[mode]['ring']
            with self.assertRaises(ValidationError, msg=mode):
                theme_tokens.validate_tokens(doc)

    def test_fonts_come_from_the_closed_list(self):
        for slot in ('sans', 'serif', 'mono'):
            doc = _valid()
            doc['fonts'][slot] = 'Comic Sans MS'
            with self.assertRaises(ValidationError, msg=slot):
                theme_tokens.validate_tokens(doc)

    def test_radius_rejects_a_style_break_out(self):
        doc = _valid()
        doc['radius'] = '1rem; } body { display: none'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_shadow_opacity_must_be_zero_to_one(self):
        for bad in ('5', '-0.1', 'x', ''):
            doc = _valid()
            doc['shadow']['opacity'] = bad
            with self.assertRaises(ValidationError, msg=repr(bad)):
                theme_tokens.validate_tokens(doc)

    def test_shadow_spread_and_offsets_may_be_negative(self):
        doc = _valid()
        doc['shadow']['spread'] = '-2px'
        doc['shadow']['offset_x'] = '-1px'
        theme_tokens.validate_tokens(doc)  # must not raise

    def test_unknown_keys_are_rejected(self):
        # Strict on write: a typo must fail loudly here, not silently render
        # defaults on the frontend.
        for path in ('top', 'light', 'fonts', 'shadow'):
            doc = _valid()
            (doc if path == 'top' else doc[path])['surprise'] = 1
            with self.assertRaises(ValidationError, msg=path):
                theme_tokens.validate_tokens(doc)

    def test_preset_name_is_capped_at_64(self):
        doc = _valid()
        doc['preset_name'] = 'x' * 65
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_schema_version_true_is_not_two(self):
        # True == 1 in Python; the Zod twin's z.literal(2) rejects it.
        doc = _valid()
        doc['schema_version'] = True
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_a_v1_document_is_rejected(self):
        # The reset migration exists precisely because v1 no longer validates.
        v1 = {'schema_version': 1, 'palette_name': 'x', 'colors': {},
              'combinations': {}, 'fonts': {}, 'layout': {}, 'buttons': {}}
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(v1)

    def test_non_dict_documents_are_rejected(self):
        for bad in (None, [], 'theme', 7):
            with self.assertRaises(ValidationError, msg=repr(bad)):
                theme_tokens.validate_tokens(bad)

    def test_sanitize_published_returns_default_for_garbage(self):
        self.assertEqual(theme_tokens.sanitize_published(None),
                         theme_tokens.DEFAULT_THEME)
        self.assertEqual(theme_tokens.sanitize_published({'light': 3}),
                         theme_tokens.DEFAULT_THEME)
        doc = _valid()
        self.assertEqual(theme_tokens.sanitize_published(doc), doc)

    def test_sanitize_fallback_is_a_fresh_copy(self):
        fallback = theme_tokens.sanitize_published(None)
        self.assertIsNot(fallback, theme_tokens.DEFAULT_THEME)
        self.assertEqual(fallback, theme_tokens.DEFAULT_THEME)


@tagged('post_install', '-at_install')
class TestThemeModel(RevalidationProbe, TransactionCase):

    def setUp(self):
        super().setUp()
        self.website = self.env['website'].search([], limit=1)
        self.env['website_api.theme'].search([
            ('website_id', '=', self.website.id),
        ]).unlink()
        self._reset_pending()

    def _theme(self, **overrides):
        vals = {'website_id': self.website.id, 'draft_json': _valid()}
        vals.update(overrides)
        return self.env['website_api.theme'].create(vals)

    def test_one_theme_per_website(self):
        self._theme()
        with self.assertRaises(IntegrityError), self.env.cr.savepoint():
            self._theme()

    def test_concurrent_first_creation_requests_an_odoo_retry(self):
        class WebsiteUniqueViolation(IntegrityError):
            @property
            def diag(self):
                return SimpleNamespace(
                    constraint_name='website_api_theme_website_uniq')

        model = self.env['website_api.theme']
        with patch.object(type(model), 'create',
                          side_effect=WebsiteUniqueViolation('concurrent')):
            with self.assertRaises(ThemeCreationRace) as caught:
                model._create_for_website(self.website, {'draft_json': _valid()})
        self.assertIsInstance(caught.exception, pg_errors.SerializationFailure)
        self.assertEqual(caught.exception.pgcode,
                         errorcodes.SERIALIZATION_FAILURE)

    def test_draft_write_validates_strictly(self):
        theme = self._theme()
        bad = _valid()
        bad['light']['primary'] = 'purple'
        with self.assertRaises(ValidationError):
            theme.write({'draft_json': bad})

    def test_draft_write_fires_no_revalidation(self):
        self._theme()
        self.assertEqual(self._pending(), set())

    def test_publish_copies_bumps_and_enqueues_theme(self):
        theme = self._theme()
        version = theme.published_version
        theme.action_publish()
        self.assertEqual(theme.published_json, theme.draft_json)
        self.assertEqual(theme.published_version, version + 1)
        self.assertEqual(self._pending(), {'theme'})

    def test_publish_refuses_an_invalid_draft(self):
        theme = self._theme()
        self.env.cr.execute(
            "UPDATE website_api_theme SET draft_json = '{\"light\": 3}' "
            "WHERE id = %s", (theme.id,))
        theme.invalidate_recordset()
        with self.assertRaises(ValidationError):
            theme.action_publish()

    def test_presets_exist_and_every_one_validates(self):
        presets = self.env['website_api.theme_preset'].search([])
        self.assertEqual(len(presets), 36, 'the tweakcn seed data did not load')
        for preset in presets:
            theme_tokens.validate_tokens(preset.tokens_json)

    def test_preset_names_include_the_known_tweakcn_titles(self):
        names = set(self.env['website_api.theme_preset'].search([]).mapped('name'))
        for expected in ('Modern Minimal', 'Cosmic Night', 'Supabase', 'Claude'):
            self.assertIn(expected, names)


from .test_content_common import ContentCase  # noqa: E402


@tagged('post_install', '-at_install')
class TestThemeApi(ContentCase):
    """HTTP layer. ContentCase brings the editor + portal fixture users and the
    api_json helper with CSRF seeding."""

    def _current_website_theme(self):
        website = self.env['website'].get_current_website()
        return self.env['website_api.theme'].search(
            [('website_id', '=', website.id)], limit=1)

    def test_public_get_returns_default_when_no_record(self):
        self._current_website_theme().unlink()
        data = self.url_open('/api/v1/theme').json()['data']
        self.assertEqual(data['tokens']['preset_name'], 'modern-minimal')
        self.assertEqual(data['version'], 0)

    def test_public_get_returns_published_not_draft(self):
        website = self.env['website'].get_current_website()
        self._current_website_theme().unlink()
        draft = copy.deepcopy(theme_tokens.DEFAULT_THEME)
        draft['preset_name'] = 'draft-only'
        self.env['website_api.theme'].create({
            'website_id': website.id, 'draft_json': draft})
        data = self.url_open('/api/v1/theme').json()['data']
        # Nothing published yet -> the default, never the draft.
        self.assertEqual(data['tokens']['preset_name'], 'modern-minimal')

    def test_public_get_is_cacheable(self):
        response = self.url_open('/api/v1/theme')
        self.assertNotIn('no-store',
                         response.headers.get('Cache-Control', ''))

    def test_composer_get_requires_editor(self):
        response = self.url_open('/api/v1/composer/theme')
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open('/api/v1/composer/theme')
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'forbidden')

    def test_composer_roundtrip_draft_publish(self):
        self.login('editor@example.com', 'editor123456')
        payload = copy.deepcopy(theme_tokens.DEFAULT_THEME)
        payload['light']['primary'] = 'oklch(0.4 0.1 120)'
        put = self.api_json('/api/v1/composer/theme', {'tokens': payload},
                            method='PUT')
        self.assertEqual(put.status_code, 200, put.text)

        got = self.url_open('/api/v1/composer/theme').json()['data']
        self.assertEqual(got['draft']['light']['primary'], 'oklch(0.4 0.1 120)')
        self.assertEqual(len(got['presets']), 36)

        publish = self.api_json('/api/v1/composer/theme/publish', {})
        self.assertEqual(publish.status_code, 200, publish.text)
        public = self.url_open('/api/v1/theme').json()['data']
        self.assertEqual(public['tokens']['light']['primary'], 'oklch(0.4 0.1 120)')

    def test_put_rejects_invalid_tokens_with_422(self):
        self.login('editor@example.com', 'editor123456')
        payload = copy.deepcopy(theme_tokens.DEFAULT_THEME)
        payload['fonts'] = {'sans': 'Papyrus', 'serif': 'Inter', 'mono': 'Inter'}
        response = self.api_json('/api/v1/composer/theme',
                                 {'tokens': payload}, method='PUT')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'unprocessable')

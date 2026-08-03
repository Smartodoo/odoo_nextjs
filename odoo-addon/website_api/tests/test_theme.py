"""Website themes: the token validator, the model, and the API.

The validator is the write-side twin of nextjs-app/lib/theme.ts. Python is
authoritative on write (strict, raises); TypeScript fails closed on read
(any invalid document renders the DEFAULT theme). Change one, change the
other - the pairing convention utils/blocks.py established.
"""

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
    """A minimal valid document. Tests mutate COPIES of this.

    Deliberately differs from DEFAULT_THEME (o-color-1 and palette_name),
    so "returned my document" and "fell back to the default" are
    distinguishable in assertions.
    """
    return {
        'schema_version': 1,
        'palette_name': 'e2e-fixture',
        'colors': {
            'o-color-1': '#7ED1EE', 'o-color-2': '#FDE5C1',
            'o-color-3': '#FFFBF6', 'o-color-4': '#FFFFFF',
            'o-color-5': '#384347',
        },
        'combinations': {
            'cc1': {'bg': 'o-color-4'}, 'cc2': {'bg': 'o-color-3'},
            'cc3': {'bg': 'o-color-2'}, 'cc4': {'bg': 'o-color-1'},
            'cc5': {'bg': 'o-color-5'},
        },
        'fonts': {'body': 'Inter', 'headings': 'Inter Tight'},
        'layout': {'header': 'default', 'footer': 'descriptive',
                   'menu_cc': 1, 'footer_cc': 1},
        'buttons': {'primary_style': 'fill', 'secondary_style': 'outline',
                    'radius': '0.5rem'},
    }


@tagged('post_install', '-at_install')
class TestThemeTokens(TransactionCase):

    def test_a_valid_document_round_trips(self):
        cleaned = theme_tokens.validate_tokens(_valid())
        self.assertEqual(cleaned['colors']['o-color-1'], '#7ED1EE')
        self.assertEqual(cleaned['fonts']['headings'], 'Inter Tight')

    def test_default_theme_is_itself_valid(self):
        # The fallback both runtimes render must never be the thing that
        # fails validation.
        theme_tokens.validate_tokens(theme_tokens.DEFAULT_THEME)

    def test_a_trailing_newline_is_not_a_hex_color(self):
        # Python's $ matches before a trailing newline; the Zod twin's $ does
        # not. Anything the strict writer accepts must render, not fall back.
        doc = _valid()
        doc['colors']['o-color-1'] = '#AABBCC\n'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_colors_must_be_seven_char_hex(self):
        for bad in ('#FFF', 'FFFFFF', '#GGGGGG', 'red', '#FFFFFF00', ''):
            doc = _valid()
            doc['colors']['o-color-1'] = bad
            with self.assertRaises(ValidationError, msg=repr(bad)):
                theme_tokens.validate_tokens(doc)

    def test_all_five_palette_colors_are_required(self):
        doc = _valid()
        del doc['colors']['o-color-3']
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_combination_values_are_ref_hex_or_absent(self):
        doc = _valid()
        doc['combinations']['cc1']['text'] = 'o-color-5'   # ref: fine
        doc['combinations']['cc1']['link'] = '#123456'     # hex: fine
        theme_tokens.validate_tokens(doc)
        doc['combinations']['cc1']['text'] = 'o-color-9'   # no such token
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_fonts_come_from_the_closed_list(self):
        doc = _valid()
        doc['fonts']['body'] = 'Comic Sans MS'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_layout_variants_are_the_closed_enums(self):
        for key, bad in (('header', 'hamburger'), ('footer', 'mega'),
                         ('menu_cc', 0), ('menu_cc', 6), ('footer_cc', 'x')):
            doc = _valid()
            doc['layout'][key] = bad
            with self.assertRaises(ValidationError, msg=f'{key}={bad!r}'):
                theme_tokens.validate_tokens(doc)

    def test_button_options_are_closed(self):
        doc = _valid()
        doc['buttons']['radius'] = '3px'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)
        doc = _valid()
        doc['buttons']['primary_style'] = 'ripple'
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_unknown_keys_are_rejected(self):
        # Strict on write: a typo like 'fontz' must fail loudly here, not
        # silently render defaults on the frontend.
        for path in ('top', 'colors', 'layout'):
            doc = _valid()
            (doc if path == 'top' else doc[path])['surprise'] = 1
            with self.assertRaises(ValidationError, msg=path):
                theme_tokens.validate_tokens(doc)

    def test_a_v1_document_without_v2_keys_still_validates(self):
        # THE backward-compat property of tokens v2 (spec 2026-08-03):
        # every stored draft, published theme and shipped preset predates
        # `typography`/`spacing`. If absence failed validation,
        # sanitize_published would silently reset every live site to the
        # default theme on the first read after deploy.
        doc = _valid()
        self.assertNotIn('typography', doc)
        self.assertNotIn('spacing', doc)
        cleaned = theme_tokens.validate_tokens(doc)
        self.assertNotIn('typography', cleaned)  # absent stays absent

    def test_typography_and_spacing_are_closed_enums(self):
        for path, key, bad in (
                ('typography', 'scale', 'huge'),
                ('typography', 'heading_weight', '900'),
                ('spacing', 'density', 'cozy')):
            doc = _valid()
            doc[path] = dict(theme_tokens.DEFAULT_THEME[path], **{key: bad})
            with self.assertRaises(ValidationError, msg=f'{path}.{key}'):
                theme_tokens.validate_tokens(doc)

    def test_valid_v2_keys_round_trip(self):
        doc = _valid()
        doc['typography'] = {'scale': 'display', 'heading_weight': 'semibold'}
        doc['spacing'] = {'density': 'airy'}
        cleaned = theme_tokens.validate_tokens(doc)
        self.assertEqual(cleaned['typography']['scale'], 'display')
        self.assertEqual(cleaned['spacing']['density'], 'airy')

    def test_unknown_keys_inside_v2_dicts_are_rejected(self):
        doc = _valid()
        doc['typography'] = {'scale': 'editorial', 'heading_weight': 'medium',
                             'kerning': 'tight'}
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_non_dict_documents_are_rejected(self):
        for bad in (None, [], 'theme', 7):
            with self.assertRaises(ValidationError, msg=repr(bad)):
                theme_tokens.validate_tokens(bad)

    def test_sanitize_published_returns_default_for_garbage(self):
        # The read-side helper mirrors lib/theme.ts: NEVER raises, always
        # returns something renderable.
        self.assertEqual(theme_tokens.sanitize_published(None),
                         theme_tokens.DEFAULT_THEME)
        self.assertEqual(theme_tokens.sanitize_published({'colors': 3}),
                         theme_tokens.DEFAULT_THEME)
        doc = _valid()
        self.assertEqual(theme_tokens.sanitize_published(doc), doc)

    def test_schema_version_true_is_not_one(self):
        # True == 1 in Python; the Zod twin's z.literal(1) rejects it, so
        # letting it through here would strand the frontend on the default.
        doc = _valid()
        doc['schema_version'] = True
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_menu_cc_true_is_not_one(self):
        doc = _valid()
        doc['layout']['menu_cc'] = True
        with self.assertRaises(ValidationError):
            theme_tokens.validate_tokens(doc)

    def test_sanitize_fallback_is_a_fresh_copy(self):
        # The first serializer that annotates the fallback dict must not
        # corrupt the process-wide default for every later request.
        fallback = theme_tokens.sanitize_published(None)
        self.assertIsNot(fallback, theme_tokens.DEFAULT_THEME)
        self.assertEqual(fallback, theme_tokens.DEFAULT_THEME)


@tagged('post_install', '-at_install')
class TestThemeModel(RevalidationProbe, TransactionCase):

    def setUp(self):
        super().setUp()
        self.website = self.env['website'].search([], limit=1)
        # The demo database is persistent and an editor may have published a
        # theme before this suite runs. Each test owns the singleton state it
        # asserts on; the TransactionCase rollback restores the user's record.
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
        bad['colors']['o-color-1'] = 'purple'
        with self.assertRaises(ValidationError):
            theme.write({'draft_json': bad})

    def test_draft_write_fires_no_revalidation(self):
        # Drafts are private; purging a public cache for one would leak edit
        # cadence - the block_page decision, kept.
        self._theme()
        self.assertEqual(self._pending(), set())

    def test_publish_copies_bumps_and_enqueues_theme(self):
        theme = self._theme()
        version = theme.published_version
        theme.action_publish()
        self.assertEqual(theme.published_json, theme.draft_json)
        self.assertEqual(theme.published_version, version + 1)
        # ONLY 'theme': the layout fetch is part of every page, so this one
        # tag purges the whole site. Page tags on top would double-purge.
        self.assertEqual(self._pending(), {'theme'})

    def test_publish_refuses_an_invalid_draft(self):
        # Belt and braces with the write-time check: a draft that predates a
        # validator tightening must not become the published theme.
        theme = self._theme()
        self.env.cr.execute(
            "UPDATE website_api_theme SET draft_json = '{\"colors\": 3}' "
            "WHERE id = %s", (theme.id,))
        theme.invalidate_recordset()
        with self.assertRaises(ValidationError):
            theme.action_publish()

    def test_presets_exist_and_every_one_validates(self):
        presets = self.env['website_api.theme_preset'].search([])
        self.assertGreaterEqual(len(presets), 10,
                                'the seed data did not load')
        for preset in presets:
            theme_tokens.validate_tokens(preset.tokens_json)

    def test_preset_names_are_odoo_palette_names(self):
        names = set(self.env['website_api.theme_preset'].search([]).mapped('name'))
        expected = {
            *(f'generic-{index}' for index in range(1, 18)),
            *(f'default-light-{index}' for index in range(1, 15)),
        }
        self.assertEqual(names, expected)


from .test_content_common import ContentCase  # noqa: E402


@tagged('post_install', '-at_install')
class TestThemeApi(ContentCase):
    """HTTP layer. ContentCase brings the editor + portal fixture users and
    the api_json helper with CSRF seeding."""

    def _current_website_theme(self):
        website = self.env['website'].get_current_website()
        return self.env['website_api.theme'].search(
            [('website_id', '=', website.id)], limit=1)

    def test_public_get_returns_default_when_no_record(self):
        self._current_website_theme().unlink()
        data = self.url_open('/api/v1/theme').json()['data']
        self.assertEqual(data['tokens']['palette_name'], 'default-light-1')
        self.assertEqual(data['version'], 0)

    def test_public_get_returns_published_not_draft(self):
        from ..utils import theme_tokens
        website = self.env['website'].get_current_website()
        self._current_website_theme().unlink()
        draft = dict(theme_tokens.DEFAULT_THEME, palette_name='draft-only')
        draft['colors'] = dict(draft['colors'], **{'o-color-1': '#111111'})
        self.env['website_api.theme'].create({
            'website_id': website.id, 'draft_json': draft})
        data = self.url_open('/api/v1/theme').json()['data']
        # Nothing published yet -> the default, never the draft.
        self.assertEqual(data['tokens']['palette_name'], 'default-light-1')

    def test_public_get_is_cacheable(self):
        # ISR consumes this; a no-store here would silently disable the
        # entire theme cache. Pin the ABSENCE of the header.
        response = self.url_open('/api/v1/theme')
        self.assertNotIn('no-store',
                         response.headers.get('Cache-Control', ''))

    def test_composer_get_requires_editor(self):
        # Non-vacuous denial: assert the CODE, not just a status that a
        # missing cookie could also produce.
        response = self.url_open('/api/v1/composer/theme')
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open('/api/v1/composer/theme')
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'forbidden')

    def test_composer_roundtrip_draft_publish(self):
        from ..utils import theme_tokens
        self.login('editor@example.com', 'editor123456')
        payload = dict(theme_tokens.DEFAULT_THEME)
        payload['colors'] = dict(payload['colors'], **{'o-color-1': '#123456'})
        put = self.api_json('/api/v1/composer/theme', {'tokens': payload},
                            method='PUT')
        self.assertEqual(put.status_code, 200, put.text)

        got = self.url_open('/api/v1/composer/theme').json()['data']
        self.assertEqual(got['draft']['colors']['o-color-1'], '#123456')
        self.assertGreaterEqual(len(got['presets']), 10)

        publish = self.api_json('/api/v1/composer/theme/publish', {})
        self.assertEqual(publish.status_code, 200, publish.text)
        public = self.url_open('/api/v1/theme').json()['data']
        self.assertEqual(public['tokens']['colors']['o-color-1'], '#123456')

    def test_put_rejects_invalid_tokens_with_422(self):
        from ..utils import theme_tokens
        self.login('editor@example.com', 'editor123456')
        payload = dict(theme_tokens.DEFAULT_THEME)
        payload['fonts'] = {'body': 'Papyrus', 'headings': 'Inter'}
        response = self.api_json('/api/v1/composer/theme',
                                 {'tokens': payload}, method='PUT')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'unprocessable')

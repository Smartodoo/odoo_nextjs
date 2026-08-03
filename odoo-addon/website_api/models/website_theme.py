"""Per-website theme: draft/published token documents + Odoo-palette presets.

Same shape as website_api.block_page: strict validation on write, publishing
copies draft over published, bumps the cache-key version and enqueues
revalidation through the outbox. published_version is a CACHE KEY, not
history - the block_page decision, kept.
"""

from psycopg2 import IntegrityError, errorcodes
from psycopg2 import errors as pg_errors

from odoo import api, fields, models

# Module import, not `from .. import`: tests patch revalidate._register_revalidate.
from ..utils import revalidate, theme_tokens

WEBSITE_UNIQUE_CONSTRAINT = 'website_api_theme_website_uniq'


class ThemeCreationRace(pg_errors.SerializationFailure):
    """Ask Odoo's request boundary to retry a concurrent first creation.

    A manually-created psycopg2 exception has no pgcode, but Odoo's retry
    logger looks it up. Supplying the real serialization code preserves the
    exact retry contract used by a database-raised SerializationFailure.
    """

    @property
    def pgcode(self):
        return errorcodes.SERIALIZATION_FAILURE


class WebsiteTheme(models.Model):
    _name = 'website_api.theme'
    _description = 'Storefront theme (draft/published token documents)'

    website_id = fields.Many2one('website', required=True, ondelete='cascade')
    draft_json = fields.Json()
    published_json = fields.Json()
    published_version = fields.Integer(default=0, required=True)

    _website_uniq = models.Constraint(
        'unique(website_id)', 'One theme per website')

    @api.constrains('draft_json')
    def _check_draft(self):
        for theme in self:
            # fields.Json reads falsy back as False, never {} - validate only
            # what is actually there.
            if theme.draft_json:
                theme_tokens.validate_tokens(theme.draft_json)

    @api.model
    def _create_for_website(self, website, values=None):
        """Create the singleton through ORM and retry a concurrent winner.

        Two first requests can both observe no row. The unique constraint is
        the arbiter; converting only that conflict into SerializationFailure
        makes Odoo rerun the whole request with a fresh REPEATABLE READ
        snapshot. Other integrity errors keep their original meaning.
        """
        website.ensure_one()
        values = dict(values or {}, website_id=website.id)
        try:
            with self.env.cr.savepoint():
                return self.create(values)
        except IntegrityError as exc:
            if exc.diag.constraint_name != WEBSITE_UNIQUE_CONSTRAINT:
                raise
            raise ThemeCreationRace(
                'A theme for this website was created concurrently') from exc

    def action_publish(self):
        for theme in self:
            # Re-validate at the gate: a draft written before a validator
            # tightening must not ship. draft_json or DEFAULT: publishing an
            # empty draft resets the site to the default theme, deliberately.
            document = theme_tokens.validate_tokens(
                theme.draft_json or theme_tokens.DEFAULT_THEME)
            theme.write({
                'published_json': document,
                'published_version': theme.published_version + 1,
            })
        revalidate._register_revalidate(self.env, {'theme'})


class WebsiteThemePreset(models.Model):
    _name = 'website_api.theme_preset'
    _description = 'Built-in theme preset (extracted from Odoo palettes)'
    _order = 'sequence, id'

    name = fields.Char(required=True)
    sequence = fields.Integer(default=10)
    tokens_json = fields.Json(required=True)

    _name_uniq = models.Constraint('unique(name)', 'Preset names are unique')

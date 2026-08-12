"""Slice 6: reset stored themes to the v2 shadcn default.

The v1 token document (o-color/cc, schema_version 1) does not validate under
the shadcn v2 validator, so a stored draft/published theme would fail-close to
the default on read and could never be re-published. Rather than convert a
model with no field overlap, we reset both documents on every existing
website_api.theme row to the fresh v2 DEFAULT_THEME, bump the cache-key version,
and enqueue a 'theme' revalidation so the frontend purges.

Dev-database reset (not a value-preserving migration) — see the Slice 6 spec.
post-migrate so the new columns/registry are already in place.
"""

from odoo import SUPERUSER_ID, api

from odoo.addons.website_api.utils import revalidate, theme_tokens


def migrate(cr, version):
    env = api.Environment(cr, SUPERUSER_ID, {})
    themes = env['website_api.theme'].search([])
    if not themes:
        return
    default = theme_tokens.DEFAULT_THEME
    for theme in themes:
        theme.write({
            'draft_json': dict(default),
            'published_json': dict(default),
            'published_version': theme.published_version + 1,
        })
    revalidate._register_revalidate(env, {'theme'})

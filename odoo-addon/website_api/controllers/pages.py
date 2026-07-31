from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.blocks import sanitize_published
from ..utils.response import ApiError, success


class PagesController(http.Controller):

    @http.route(
        '/api/v1/pages/<string:slug>',
        type='http', auth='public', methods=['GET'],
        csrf=False, save_session=False,
    )
    @api_endpoint()
    def get_page(self, slug, **kwargs):
        """Return one published CMS page.

        published_json ONLY: draft_json is never readable here, whatever the
        caller's rights — the draft has its own editor-gated endpoint. The
        public ir.rule already restricts this model to published rows; the
        explicit domain below is defence in depth, not the primary control.
        """
        page = request.env['website_api.block_page'].search([
            ('slug', '=', slug),
            ('website_published', '=', True),
        ], limit=1)
        if not page:
            raise ApiError(404, 'not_found', 'Page not found')
        # Lenient read-path filter: an unknown block type is DROPPED rather
        # than raised, so one rogue row can never 500 a public page. It also
        # absorbs the legacy bare-list shape migrated rows may still hold.
        content = sanitize_published(page.published_json)
        return success({
            'slug': page.slug,
            'name': page.name,
            # A cache key for the frontend, not a version history.
            'published_version': page.published_version,
            'seo': {
                'title': page.website_meta_title or page.name,
                'description': page.website_meta_description or '',
                'og_image': page.website_meta_og_img or '',
            },
            'blocks': content['blocks'],
        })

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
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

        The public ir.rule already restricts this model to published rows; the
        explicit domain below is defence in depth, not the primary control.
        """
        page = request.env['website_api.block_page'].search([
            ('slug', '=', slug),
            ('website_published', '=', True),
        ], limit=1)
        if not page:
            raise ApiError(404, 'not_found', 'Page not found')
        return success({
            'slug': page.slug,
            'name': page.name,
            'blocks': page.content_json or [],
        })

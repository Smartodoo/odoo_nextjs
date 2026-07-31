from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.response import success

# Minimal fields only: this endpoint is polled for the whole URL set, so reading
# full records would put avoidable load on the ERP. seo_name and name feed the
# slug, write_date feeds lastmod.
SITEMAP_FIELDS = ['id', 'seo_name', 'name', 'default_code', 'write_date']


class SeoController(http.Controller):

    @http.route('/api/v1/seo/redirects', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def redirects(self, **kwargs):
        """Full redirect map. Next.js middleware hydrates this ONCE and serves
        from memory - never one Odoo call per request."""
        rows = request.env['website_api.redirect'].search_read(
            [('active', '=', True)], ['from_path', 'to_path', 'code'])
        return success({'items': [
            {'from': r['from_path'], 'to': r['to_path'], 'code': r['code']} for r in rows
        ]})

    @http.route('/api/v1/seo/sitemap', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def sitemap(self, **kwargs):
        """Minimal URL enumeration for sitemap generation.

        Paths come from the same _public_url() the redirect mixin uses, so the
        sitemap can never advertise a URL shape the redirect store does not
        recognise.
        """
        products = request.env['product.template'].search(
            [('website_published', '=', True)])
        # One prefetch pass for the whole recordset before the loop.
        products.read(SITEMAP_FIELDS, load=None)
        return success({'items': [
            {
                'path': product._public_url(),
                'lastmod': product.write_date.isoformat() if product.write_date else None,
            }
            for product in products
        ]})

from odoo import fields, http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.response import success

# Minimal fields only: this endpoint is polled for the whole URL set, so reading
# full records would put avoidable load on the ERP. seo_name and name feed the
# slug, write_date feeds lastmod.
SITEMAP_FIELDS = ['id', 'seo_name', 'name', 'default_code', 'write_date']
# Same idea per model: prefetch exactly what _public_url() + lastmod need.
PAGE_FIELDS = ['id', 'slug', 'write_date']
SLUG_FIELDS = ['id', 'name', 'seo_name', 'write_date']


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

        Visibility is enforced by RECORD RULES on the public request env, not by
        domains re-derived here: blog.post, event.event and block_page all carry
        a "published only" rule, so an unpublished row is invisible to this
        search the same way it is invisible to its own read endpoint. The only
        extra filters are the two that are NOT about publication — a blog post
        embargoed until a future post_date, and an event that is already over.
        """
        def entry(record):
            return {
                'path': record._public_url(),
                'lastmod': record.write_date.isoformat() if record.write_date else None,
            }

        now = fields.Datetime.now()

        products = request.env['product.template'].search(
            [('website_published', '=', True)])
        # One prefetch pass for the whole recordset before the loop.
        products.read(SITEMAP_FIELDS, load=None)
        items = [entry(product) for product in products]

        pages = request.env['website_api.block_page'].search(
            [('website_published', '=', True)])
        pages.read(PAGE_FIELDS, load=None)
        items += [entry(page) for page in pages]

        # post_date is the embargo Odoo's own controllers apply client-side;
        # the record rule only covers website_published.
        posts = request.env['blog.post'].search([('post_date', '<=', now)])
        posts.read(SLUG_FIELDS, load=None)
        items += [entry(post) for post in posts]

        events = request.env['event.event'].search([('date_end', '>=', now)])
        events.read(SLUG_FIELDS, load=None)
        items += [entry(event) for event in events]

        return success({'items': items})

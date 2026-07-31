from odoo import models


class ProductTemplate(models.Model):
    _name = 'product.template'
    _inherit = ['product.template', 'website_api.slug_redirect.mixin']

    def _public_url(self):
        """The storefront URL of this product.

        Built with Odoo's own _slug so it is byte-identical to what
        website_sale's website_url publishes ("/shop/<seo-name-or-name>-<id>").
        Recomputing the slug format here by hand would drift the moment Odoo
        changes its slugify rules, and a redirect keyed on a URL nobody visits
        is worse than no redirect at all.
        """
        self.ensure_one()
        return '/shop/%s' % self.env['ir.http']._slug(self)

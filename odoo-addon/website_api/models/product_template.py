from odoo import api, models

# Module attribute, not `from ... import _register_revalidate`: tests patch
# `revalidate._register_revalidate`, and a direct name binding here would keep
# calling the real function behind the mock's back.
from ..utils import revalidate

# Fields that can change a rendered byte of the storefront. Deliberately a
# whitelist: an ERP writes product.template constantly (costing, replenishment,
# accounting) and revalidating on those would POST to the frontend - a
# synchronous, post-commit POST - for changes no visitor can see.
STOREFRONT_FIELDS = frozenset({
    'name', 'seo_name', 'default_code', 'list_price', 'description_sale',
    'is_published', 'website_published', 'active', 'image_1920',
    'website_meta_title', 'website_meta_description', 'website_meta_og_img',
    'public_categ_ids',
})

# The listing and the sitemap enumerate every published product, so any product
# change can move them; a detail page only depends on its own record.
COLLECTION_TAGS = frozenset({'product-list', 'sitemap'})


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

    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'product:{self.id}'}

    def _revalidate_tags(self):
        return set(COLLECTION_TAGS) | {f'product:{product.id}' for product in self}

    @api.model_create_multi
    def create(self, vals_list):
        products = super().create(vals_list)
        # No per-product tag: nothing can be cached for a record that did not
        # exist a moment ago.
        revalidate._register_revalidate(self.env, COLLECTION_TAGS)
        return products

    def write(self, vals):
        result = super().write(vals)
        if STOREFRONT_FIELDS.intersection(vals):
            revalidate._register_revalidate(self.env, self._revalidate_tags())
        return result

    def unlink(self):
        # Capture before the rows are gone: the deleted product's own page must
        # be purged too, or it keeps serving a product that no longer exists.
        tags = self._revalidate_tags()
        result = super().unlink()
        revalidate._register_revalidate(self.env, tags)
        return result

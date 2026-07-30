from odoo import api, fields, models

from ..utils.revalidate import _register_revalidate


class BlockPage(models.Model):
    """A CMS page stored as an ordered array of typed blocks.

    Inherits website.published.multi.mixin so publishing and multi-website
    scoping come from the framework: it supplies is_published, website_id and
    the searchable website_published field.
    """

    _name = 'website_api.block_page'
    _inherit = ['website.published.multi.mixin']
    _description = 'Headless CMS Page'
    _order = 'name'

    name = fields.Char(required=True)
    slug = fields.Char(required=True, index=True, help="URL path segment, e.g. 'about-us'.")
    # No default= here, on purpose: fields.Json.convert_to_column returns None
    # for ANY falsy value, so an empty list is stored as SQL NULL and read back
    # as False - never [], never None. A default would be silently dead code.
    # Consumers must therefore write `page.content_json or []`.
    content_json = fields.Json(help="Published blocks: [{'type': ..., 'props': {...}}]")

    # Odoo 19 uses models.Constraint (the old _sql_constraints list is gone).
    _slug_website_uniq = models.Constraint(
        'unique(slug, website_id)',
        'A page with this slug already exists for this website.',
    )

    def _revalidate_tags(self):
        return {f'page:{page.slug}' for page in self if page.slug}

    @api.model_create_multi
    def create(self, vals_list):
        records = super().create(vals_list)
        _register_revalidate(self.env, records._revalidate_tags())
        return records

    def write(self, vals):
        # Capture the OLD slugs first: renaming must invalidate the old URL too,
        # otherwise its cached entry is served indefinitely.
        tags = self._revalidate_tags()
        result = super().write(vals)
        tags |= self._revalidate_tags()
        _register_revalidate(self.env, tags)
        return result

    def unlink(self):
        tags = self._revalidate_tags()
        result = super().unlink()
        _register_revalidate(self.env, tags)
        return result

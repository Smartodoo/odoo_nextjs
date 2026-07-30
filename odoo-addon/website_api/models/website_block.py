from odoo import fields, models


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
    content_json = fields.Json(default=list, help="Published blocks: [{'type': ..., 'props': {...}}]")

    # Odoo 19 uses models.Constraint (the old _sql_constraints list is gone).
    _slug_website_uniq = models.Constraint(
        'unique(slug, website_id)',
        'A page with this slug already exists for this website.',
    )

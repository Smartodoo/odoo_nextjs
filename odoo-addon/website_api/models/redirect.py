from odoo import api, fields, models

# Module attribute, not `from ... import _register_revalidate`: tests patch
# `revalidate._register_revalidate`, and a direct name binding here would keep
# calling the real function behind the mock's back.
from ..utils import revalidate


class Redirect(models.Model):
    """Editor-managed 301/302 store.

    Next.js redirects() in next.config is build-time only and cannot be edited
    without a redeploy, so it cannot serve editor-driven slug changes. This model
    is the source of truth; middleware serves it from a hydrated in-memory map.
    """

    _name = 'website_api.redirect'
    _description = 'Headless URL Redirect'
    _order = 'from_path'

    from_path = fields.Char(required=True, index=True)
    to_path = fields.Char(required=True)
    code = fields.Selection([('301', 'Permanent'), ('302', 'Temporary')],
                            default='301', required=True)
    active = fields.Boolean(default=True)

    _from_path_uniq = models.Constraint(
        'unique(from_path)', 'A redirect already exists for this path.')

    # The middleware serves this table from memory, so every mutation - editor
    # or mixin - has to tell the frontend its map is stale. Doing it on the model
    # rather than only at the call sites means a hand-edited row counts too.
    @api.model_create_multi
    def create(self, vals_list):
        records = super().create(vals_list)
        revalidate._register_revalidate(self.env, {'redirects'})
        return records

    def write(self, vals):
        result = super().write(vals)
        revalidate._register_revalidate(self.env, {'redirects'})
        return result

    def unlink(self):
        result = super().unlink()
        revalidate._register_revalidate(self.env, {'redirects'})
        return result


class SlugRedirectMixin(models.AbstractModel):
    """Records a 301 whenever a model's public slug changes.

    Without this, the first rename silently 404s a previously ranked URL - or,
    worse here, keeps answering 200 on two URLs at once - the single most
    invisible SEO regression in a headless migration.
    """

    _name = 'website_api.slug_redirect.mixin'
    _description = 'Slug Redirect Mixin'

    def _slug_trigger_fields(self):
        """Fields whose change can move the public URL. Override per model.

        Both are needed: Odoo slugs off seo_name when it is set and off the
        record name otherwise, so a plain rename moves the URL of every product
        that has no seo_name - which is most of them.
        """
        return ('seo_name', 'name')

    def _public_url(self):
        """Current public URL of this single record. Override per model."""
        raise NotImplementedError

    def _slug_redirect_extra_tags(self):
        """Model-specific cache tags to purge alongside the redirect map.

        The mixin is generic; each inheriting model knows which rendered
        surfaces its old URL was baked into.
        """
        self.ensure_one()
        return set()

    def write(self, vals):
        if not any(field in vals for field in self._slug_trigger_fields()):
            return super().write(vals)

        # Computed live from the stored fields rather than read off website_url:
        # that field has no @api.depends, so its cached value survives the write
        # and an after-value read from it would silently equal the before-value.
        previous = {record.id: record._public_url() for record in self}
        result = super().write(vals)

        Redirect = self.env['website_api.redirect'].sudo()
        for record in self:
            old, new = previous.get(record.id), record._public_url()
            if not old or not new or old == new:
                continue

            # Re-point anything that already targets the old URL, so a second
            # rename does not build an A -> B -> C chain: every hop costs the
            # crawler a request and bleeds link equity.
            Redirect.search([('to_path', '=', old)]).write({'to_path': new})

            existing = Redirect.search([('from_path', '=', old)], limit=1)
            if existing:
                existing.write({'to_path': new, 'active': True})
            else:
                Redirect.create({'from_path': old, 'to_path': new, 'code': '301'})

            # Renaming back would otherwise leave a row pointing at itself: the
            # retarget above rewrites the old "new -> old" row into "new -> new".
            Redirect.search([('from_path', '=', new), ('to_path', '=', new)]).unlink()

            revalidate._register_revalidate(
                self.env, {'redirects'} | record._slug_redirect_extra_tags())
        return result

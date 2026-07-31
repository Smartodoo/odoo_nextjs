from odoo import api, models

# Module attribute, not `from ... import _register_revalidate`: tests patch
# `revalidate._register_revalidate`, and a direct name binding here would keep
# calling the real function behind the mock's back.
from ..utils import revalidate


class EventEvent(models.Model):
    _name = 'event.event'
    _inherit = ['event.event', 'website_api.slug_redirect.mixin']

    def _slug_trigger_fields(self):
        return ('seo_name', 'name')

    def _public_url(self):
        self.ensure_one()
        return f"/events/{self.env['ir.http']._slug(self)}"

    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'event:{self.id}', 'event-list', 'sitemap'}

    def _event_revalidate_tags(self):
        return {'event-list', 'sitemap'} | {
            f'event:{event.id}' for event in self}

    @api.model_create_multi
    def create(self, vals_list):
        events = super().create(vals_list)
        published = events.filtered('website_published')
        if published:
            revalidate._register_revalidate(
                self.env, published._event_revalidate_tags())
        return events

    def write(self, vals):
        # Union of before/after tags: unpublishing has to purge the listing the
        # event is leaving. No field whitelist here (unlike product.template):
        # seats are NON-stored computes, so registrations do not write on the
        # event and there is no write storm to filter.
        tags = self._event_revalidate_tags()
        result = super().write(vals)
        revalidate._register_revalidate(
            self.env, tags | self._event_revalidate_tags())
        return result

    def unlink(self):
        tags = self._event_revalidate_tags()
        result = super().unlink()
        revalidate._register_revalidate(self.env, tags)
        return result

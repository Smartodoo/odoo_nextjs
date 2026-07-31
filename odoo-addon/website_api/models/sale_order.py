from odoo import models

from ..utils.checkout import serialize_summary


class SaleOrder(models.Model):
    _inherit = 'sale.order'

    def _website_api_checkout_summary(self):
        """The authoritative checkout snapshot. Read-only aggregation."""
        self.ensure_one()
        return serialize_summary(self)

from odoo import models


class DeliveryCarrier(models.Model):
    _inherit = 'delivery.carrier'

    def _website_api_candidates(self, order):
        """Carriers this order's website may offer at all.

        is_published mirrors Odoo's own storefront rule: website_sale's
        _get_delivery_methods only searches published carriers
        (website_sale/models/sale_order.py:815-820). The SELECTION route
        validates against this same set, so a shopper cannot pick a method the
        listing would never have shown them.
        """
        return self.search([
            ('is_published', '=', True),
            ('website_id', 'in', (False, order.website_id.id)),
            ('company_id', 'in', (False, order.company_id.id)),
        ])

    def _website_api_available_for(self, order):
        """Rate every candidate carrier for this order. Odoo's prices only.

        Two details from delivery/models/delivery_carrier.py that matter:

        - rate_shipment returns BOTH 'price' (what we charge, after free-over
          zeroing at :339-347) and 'carrier_price' (the pre-free-over amount).
          We surface both so the UI can render "Free (was 9.00)" without doing
          any arithmetic of its own.

        - free_over is a BOOLEAN and the threshold is the separate `amount`
          field; free-over is skipped entirely for delivery_type='base_on_rule'.
          We do not reimplement any of that - we just report what Odoo returned.
        """
        candidates = self._website_api_candidates(order)
        candidates.mapped('price_rule_ids')  # single prefetch before the rating loop

        methods = []
        for carrier in candidates:
            rate = carrier.rate_shipment(order)
            if not rate.get('success'):
                continue
            methods.append({
                'carrier_id': carrier.id,
                'name': carrier.name,
                'price': rate['price'],
                'undiscounted_price': rate.get('carrier_price', rate['price']),
                'free_applied': rate.get('carrier_price', rate['price']) != rate['price'],
                'currency': order.currency_id.name,
                'warning': rate.get('warning_message') or '',
            })
        return methods

"""Checkout projections.

Same rule as utils/cart.py: every money value here is READ from a field Odoo
computed. The single exception is the minor-units conversion, which is a
CURRENCY ENCODING, not a price computation - and even that is delegated to
Odoo's own payment.utils.to_minor_currency_units so that JPY (0 decimals) and
the CURRENCY_MINOR_UNITS overrides behave correctly. Nothing here adds,
multiplies or rounds a price.
"""

from odoo.addons.payment import utils as payment_utils

LINE_FIELDS = (
    'id', 'name', 'product_uom_qty', 'price_unit', 'price_subtotal',
    'price_total', 'is_delivery',
)


def _address_summary(partner):
    if not partner:
        return None
    return {
        'name': partner.name,
        'street': partner.street or '',
        'street2': partner.street2 or '',
        'city': partner.city or '',
        'zip': partner.zip or '',
        'state': partner.state_id.name or '',
        'country': partner.country_id.name or '',
        'country_id': partner.country_id.id or None,
        'phone': partner.phone or '',
    }


def _is_address_complete(partner):
    """The minimum Odoo needs to resolve taxes and rate a carrier."""
    return bool(partner and partner.street and partner.city and partner.country_id)


def serialize_summary(order_sudo):
    lines = order_sudo.order_line.filtered(lambda l: not l.display_type)
    lines.read(list(LINE_FIELDS), load=None)  # one prefetch, no N+1 in the loop

    delivery_line = lines.filtered('is_delivery')
    partner = order_sudo.partner_id
    shipping = order_sudo.partner_shipping_id or partner
    # website_id is always set on carts (_prepare_sale_order_values,
    # website_sale/models/website.py:691), so this comparison never degrades to
    # "empty recordset != partner" silently marking the step done.
    public_partner = order_sudo.website_id.user_id.partner_id

    contact_done = bool(partner) and partner != public_partner
    address_done = contact_done and _is_address_complete(shipping)
    # A cart of nothing but services needs no carrier; delivery's own
    # is_all_service field encodes that rule (delivery/models/sale_order.py:27-30).
    delivery_done = bool(order_sudo.carrier_id) or order_sudo.is_all_service

    return {
        'order_id': order_sudo.id,
        'order_ref': order_sudo.name,
        'state': order_sudo.state,
        'currency': order_sudo.currency_id.name,
        'amount_untaxed': order_sudo.amount_untaxed,
        'amount_tax': order_sudo.amount_tax,
        'amount_delivery': sum(delivery_line.mapped('price_total')) if delivery_line else 0.0,
        'amount_total': order_sudo.amount_total,
        'amount_total_minor': payment_utils.to_minor_currency_units(
            order_sudo.amount_total, order_sudo.currency_id),
        'lines': [{
            'id': line.id,
            'name': line.name,
            'qty': line.product_uom_qty,
            'price_unit': line.price_unit,
            'price_subtotal': line.price_subtotal,
            'price_total': line.price_total,
            'is_delivery': line.is_delivery,
        } for line in lines],
        'contact': {
            'set': contact_done,
            'email': (partner.email or '') if contact_done else '',
            'name': (partner.name or '') if contact_done else '',
        },
        'address': _address_summary(shipping) if address_done else None,
        'carrier': {
            'id': order_sudo.carrier_id.id,
            'name': order_sudo.carrier_id.name,
        } if order_sudo.carrier_id else None,
        'require_payment': order_sudo.require_payment,
        'steps': {
            'contact': contact_done,
            'address': address_done,
            'delivery': delivery_done,
            'ready_to_pay': bool(
                contact_done and address_done and delivery_done and lines
                and order_sudo.amount_total > 0),
        },
    }

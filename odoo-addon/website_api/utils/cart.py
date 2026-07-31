"""Cart and quote projections.

THE ONE RULE: every money value in here is READ from a field Odoo computed. No
addition, no multiplication, no rounding. That is what makes "Odoo is the
pricing oracle" a structural property rather than a code-review convention -
if this file has no arithmetic, the frontend has nothing to disagree with.

Field whitelists apply for the same reason they do in utils/catalog.py: a
sale.order carries cost and margin fields that must never reach a storefront.
"""

LINE_FIELDS = (
    'id', 'product_id', 'product_template_id', 'name', 'product_uom_qty',
    'product_uom_id', 'price_unit', 'discount', 'price_subtotal', 'price_tax',
    'price_total',
)


def _line(order_line):
    return {
        'id': order_line.id,
        'product_id': order_line.product_id.id,
        'product_template_id': order_line.product_id.product_tmpl_id.id,
        'name': order_line.name,
        'qty': order_line.product_uom_qty,
        'uom_id': order_line.product_uom_id.id,
        'price_unit': order_line.price_unit,
        'discount': order_line.discount,
        'price_subtotal': order_line.price_subtotal,
        'price_tax': order_line.price_tax,
        'price_total': order_line.price_total,
        'no_variant_attribute_value_ids': order_line.product_no_variant_attribute_value_ids.ids,
        'warning': order_line.shop_warning or '',
    }


def serialize_cart(order_sudo, warning=''):
    """Project the session's cart. An empty recordset yields an empty cart.

    We return a well-formed empty projection rather than null so the client has
    one shape to render and never branches on "no cart yet".
    """
    if not order_sudo:
        return {
            'id': None, 'state': None, 'currency': None, 'cart_quantity': 0,
            'lines': [], 'amount_untaxed': 0.0, 'amount_tax': 0.0,
            'amount_total': 0.0, 'warning': warning,
        }

    # website_order_line is the visible-lines subset (_show_in_cart); using
    # order_line would expose delivery and reward lines the shopper did not add.
    lines = order_sudo.website_order_line
    lines.read(list(LINE_FIELDS), load=None)  # single prefetch before the loop
    return {
        'id': order_sudo.id,
        'state': order_sudo.state,
        'currency': order_sudo.currency_id.name,
        'cart_quantity': order_sudo.cart_quantity,
        'lines': [_line(line) for line in lines],
        'amount_untaxed': order_sudo.amount_untaxed,
        'amount_tax': order_sudo.amount_tax,
        'amount_total': order_sudo.amount_total,
        'warning': warning,
    }


def serialize_quote(order_sudo):
    """Odoo's authoritative totals breakdown, for the checkout summary.

    tax_totals comes from account.tax._get_tax_totals_summary. We project its
    groups verbatim so the UI can show real tax lines; grand_total is Odoo's
    amount_total, never subtotal + tax added up here.
    """
    if not order_sudo:
        return {
            'currency': None, 'subtotal': 0.0, 'undiscounted_subtotal': 0.0,
            'tax_groups': [], 'tax_total': 0.0, 'delivery': None, 'grand_total': 0.0,
        }

    totals = order_sudo.tax_totals or {}
    groups = []
    for subtotal in totals.get('subtotals') or []:
        for group in subtotal.get('tax_groups') or []:
            groups.append({
                'name': group.get('group_name'),
                'base': group.get('base_amount_currency'),
                'amount': group.get('tax_amount_currency'),
            })

    return {
        'currency': order_sudo.currency_id.name,
        'subtotal': order_sudo.amount_untaxed,
        'undiscounted_subtotal': order_sudo.amount_undiscounted,
        'tax_groups': groups,
        'tax_total': order_sudo.amount_tax,
        'delivery': None,          # Slice 3 owns delivery
        'grand_total': order_sudo.amount_total,
    }

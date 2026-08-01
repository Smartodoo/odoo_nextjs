"""Portal read projections and the as-user access check.

NOTHING here calls sudo(), and nothing filters by partner. Tenancy is Odoo's
four portal record rules, verified verbatim against this workspace's Odoo 19:

  sale.sale_order_rule_portal              sale/security/ir_rules.xml:24
  sale.sale_order_line_rule_portal         sale/security/ir_rules.xml:36
  account.account_invoice_rule_portal      account/security/account_security.xml:247
  account.account_invoice_line_rule_portal account/security/account_security.xml:254

Writing a partner_id clause here would create a SECOND, weaker copy of that
boundary. It would read as defence in depth while actually being the thing a
future refactor trusts INSTEAD of the rule - and unlike the rule, it would not
cover a query someone adds later.

Note that sale_order_rule_portal carries perm_write=True and perm_unlink=True
(ir_rules.xml:29-31). A portal user is therefore ALREADY authorized to modify
their own orders through the ORM; the read-only guarantee is the absence of a
write route, not the rule.
"""

from odoo.exceptions import AccessError, MissingError

from .response import ApiError


def currency_code(currency):
    """ISO 4217 code (res.currency.name), never a symbol.

    The frontend formats with Intl.NumberFormat, which places the symbol and
    the separators per the reader's locale. The amounts themselves are Odoo's -
    nothing in TypeScript does arithmetic on them.
    """
    return currency.name or '' if currency else ''


def read_own(model, record_id):
    """Browse a record AS THE CALLER and collapse every denial to 404.

    Both AccessError ("exists, not yours") and MissingError ("gone") become the
    SAME 404. Answering 403 for the first would confirm the record exists;
    since sale.order names and ids are sequential, that turns the detail route
    into an enumeration oracle for the size of the customer base.

    check_access() is the Odoo 19 spelling (odoo/orm/models.py:4100); the
    check_access_rights/check_access_rule pair (:4162, :4176) is the deprecated
    18.0 API. The trailing field read is not redundant: check_access authorizes
    the ids, and reading a stored field is what proves the row is still there.
    """
    record = model.browse(record_id)
    try:
        record.check_access('read')
        record.mapped('display_name')
    except (AccessError, MissingError) as exc:
        raise ApiError(404, 'not_found',
                       'The requested record does not exist') from exc
    return record


def _date(value):
    """Date/Datetime -> ISO string, or None. Odoo stores an unset date as False."""
    return value.isoformat() if value else None


def serialize_order_list_item(order):
    return {
        'id': order.id,
        'name': order.name,
        'state': order.state,
        'date_order': _date(order.date_order),
        'amount_total': order.amount_total,
        'currency': currency_code(order.currency_id),
    }


def _order_line(line):
    """Line projection that reads NOTHING outside sale.order.line.

    line.name is the line's own stored description - the text printed on the
    order - so it needs no product.product read. product_id.display_name would
    look richer and would raise AccessError for a portal user whose product was
    later unpublished (website_sale scopes products to published ones for
    group_portal), and a many2one traversal RAISES rather than filtering. That
    would turn one unpublished product into a 403 on the whole order.
    """
    return {
        'id': line.id,
        'label': line.name,
        'display_type': line.display_type,
        'quantity': line.product_uom_qty,
        'price_unit': line.price_unit,
        'price_subtotal': line.price_subtotal,
        'price_total': line.price_total,
    }


def serialize_order_detail(order):
    return {
        **serialize_order_list_item(order),
        'amount_untaxed': order.amount_untaxed,
        'amount_tax': order.amount_tax,
        'lines': [_order_line(line) for line in order.order_line],
    }


def serialize_invoice_list_item(move):
    return {
        'id': move.id,
        'name': move.name,
        'move_type': move.move_type,
        'state': move.state,
        'payment_state': move.payment_state,
        'invoice_date': _date(move.invoice_date),
        'invoice_date_due': _date(move.invoice_date_due),
        'amount_total': move.amount_total,
        'amount_residual': move.amount_residual,
        'currency': currency_code(move.currency_id),
    }


def _invoice_line(line):
    return {
        'id': line.id,
        'label': line.name,
        'display_type': line.display_type,
        'quantity': line.quantity,
        'price_unit': line.price_unit,
        'price_subtotal': line.price_subtotal,
        'price_total': line.price_total,
    }


def serialize_invoice_detail(move):
    return {
        **serialize_invoice_list_item(move),
        'amount_untaxed': move.amount_untaxed,
        'amount_tax': move.amount_tax,
        # invoice_line_ids is an x2many, so rule-excluded rows are FILTERED, not
        # raised on - the opposite of the m2o behaviour described above.
        'lines': [_invoice_line(line) for line in move.invoice_line_ids],
    }

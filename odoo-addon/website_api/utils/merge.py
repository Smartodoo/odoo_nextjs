"""Guest -> user cart merge on login.

WHY THIS EXISTS: Odoo 19 has no line-level merge. _get_and_cache_current_cart
only REASSIGNS the session cart to the partner (website.py:808), and the
abandoned-cart branch (website.py:809-830) silently prefers one cart over the
other. A shopper who fills a cart anonymously and then signs in with an older
cart on their account loses one of the two. Nothing in Odoo fixes that for us.

THE RULE:
  - dedup by Odoo's own _cart_find_product_line identity (product + uom +
    no_variant attrs), quantities summed;
  - the target is the LOGGED-IN user's existing cart;
  - prices are re-evaluated under the user's pricelist - we never carry a
    guest price across, and we never add money ourselves; _cart_add reprices
    every line it touches;
  - the guest cart is CANCELLED, not deleted, so the record survives for
    support and analytics.
"""

import logging

from odoo.http import request

_logger = logging.getLogger(__name__)


def _find_user_cart(partner, website, exclude_id):
    return request.env['sale.order'].sudo().search([
        ('partner_id', '=', partner.id),
        ('website_id', '=', website.id),
        ('state', '=', 'draft'),
        ('id', '!=', exclude_id or 0),
    ], order='id desc', limit=1)


def _adopt(cart_sudo):
    """Make cart_sudo the session's cart for this and every later request."""
    request.session['sale_order_id'] = cart_sudo.id
    # request.cart is a lazy() bound at guard time; leaving it unresolved would
    # let a later reader re-derive a different cart within this same request.
    request.cart = cart_sudo
    return cart_sudo


def merge_guest_cart(guest_cart_id):
    """Reconcile the pre-login cart with the account's cart. Returns the winner.

    Call ONLY after the session is finalized and the request env has been
    rebound to the logged-in user.
    """
    website = request.website
    partner = request.env.user.partner_id
    SaleOrder = request.env['sale.order'].sudo()

    guest_cart = SaleOrder.browse(guest_cart_id).exists() if guest_cart_id else SaleOrder
    if guest_cart and guest_cart.state != 'draft':
        # A concurrent login in another tab already merged and cancelled it.
        # The second run must no-op rather than resurrect a cancelled cart.
        guest_cart = SaleOrder

    user_cart = _find_user_cart(partner, website, exclude_id=guest_cart.id)

    if not guest_cart:
        return _adopt(user_cart)

    if not user_cart:
        # Nothing to reconcile: adopt the guest cart. _update_address is Odoo's
        # own path and re-evaluates the pricelist and fiscal position for the
        # partner (sale_order.py:256-286).
        guest_cart._update_address(partner.id, ['partner_id'])
        return _adopt(guest_cart)

    for line in guest_cart.website_order_line:
        # _cart_add sums onto a matching line and creates one otherwise, and it
        # prices every line under the TARGET cart's pricelist. No arithmetic here.
        user_cart._cart_add(
            product_id=line.product_id.id,
            quantity=line.product_uom_qty,
            uom_id=line.product_uom_id.id,
            no_variant_attribute_value_ids=line.product_no_variant_attribute_value_ids.ids,
        )

    guest_cart.action_cancel()
    user_cart._verify_cart()
    _logger.info("website_api: merged guest cart %s into %s", guest_cart.id, user_cart.id)
    return _adopt(user_cart)

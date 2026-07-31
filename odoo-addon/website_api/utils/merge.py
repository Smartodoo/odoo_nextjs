"""Guest -> user cart merge on login. Filled in by Task 8."""

from odoo.http import request


def merge_guest_cart(guest_cart_id):
    return request.cart

"""Checkout endpoints.

Shape notes that are load-bearing:

- NO ROUTE HERE ACCEPTS AN ORDER ID, exactly as in cart.py. The order is always
  request.cart, resolved from request.session['sale_order_id']. The only
  exception is GET /checkout/order/<ref>, which authorizes against a session
  ledger and the logged-in partner - never against the ref alone, because order
  names are sequential and therefore guessable.

- NO save_session=False. The session IS the cart, and the transaction endpoint
  writes the order ref back into the session.

- Every response is private/no-store: totals are per-customer (pricelist) and
  per-address (tax).
"""

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.response import ApiError, success

NO_STORE = [('Cache-Control', 'private, no-store'), ('Vary', 'Cookie')]


def _require_cart():
    order_sudo = request.cart
    if not order_sudo:
        raise ApiError(404, 'no_cart', 'There is no active cart for this session')
    return order_sudo


def _summary_response(order_sudo, status=200):
    return success({'summary': order_sudo._website_api_checkout_summary()},
                   status=status, headers=NO_STORE)


class CheckoutController(http.Controller):

    @http.route('/api/v1/checkout/summary', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    def summary(self, **kwargs):
        return _summary_response(_require_cart())

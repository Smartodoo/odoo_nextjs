"""Cart endpoints.

Shape notes that are load-bearing:

- NO ROUTE HERE ACCEPTS AN ORDER ID. The cart is always request.cart, resolved
  from request.session['sale_order_id']. The only client-supplied id is a LINE
  id, and Odoo validates its membership in the session's own cart
  (website_sale/models/sale_order.py:413). That is the IDOR defence, and it is
  enforced by Odoo.

- NO save_session=False. The catalog routes set it because they are stateless;
  here the session IS the cart (sale_order_id). Setting it would make every
  add-to-cart create a fresh order.

- type='http', never type='json' - locked project decision.
"""

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.cart import serialize_cart, serialize_quote
from ..utils.response import success

# Per-customer pricing. Vary:Cookie is belt-and-braces behind Nginx's
# "never cache a response carrying the session cookie" rule.
NO_STORE = [('Cache-Control', 'private, no-store'), ('Vary', 'Cookie')]


def _cart_response(order_sudo, warning=''):
    return success({'cart': serialize_cart(order_sudo, warning=warning)}, headers=NO_STORE)


class CartController(http.Controller):

    @http.route('/api/v1/cart', type='http', auth='public', methods=['GET'], csrf=False)
    @api_endpoint()
    def get_cart(self, **kwargs):
        # request.cart may legitimately be an empty recordset: we do NOT create
        # a cart on read. Creation happens on the first add.
        return _cart_response(request.cart)

    @http.route('/api/v1/quote', type='http', auth='public', methods=['GET'], csrf=False)
    @api_endpoint()
    def get_quote(self, **kwargs):
        return success({'quote': serialize_quote(request.cart)}, headers=NO_STORE)

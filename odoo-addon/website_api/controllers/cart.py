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
from ..utils.body import json_body, require_id_list, require_int
from ..utils.cart import serialize_cart, serialize_quote
from ..utils.response import ApiError, success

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

    @http.route('/api/v1/cart/lines', type='http', auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    def add_line(self, **kwargs):
        body = json_body()
        product_id = require_int(body, 'product_id')
        quantity = require_int(body, 'quantity', default=1)
        if quantity <= 0:
            raise ApiError(422, 'invalid_quantity', 'Quantity must be a positive integer')

        # Validate BEFORE creating a cart, so a bad request never leaves an
        # empty sale.order behind. _is_add_to_cart_allowed is called on a
        # sudo()ed product because it reads publish state and sale_ok; the
        # authorization decision it encodes is Odoo's, not ours.
        product = request.env['product.product'].browse(product_id).exists()
        if not product or not product.sudo()._is_add_to_cart_allowed():
            raise ApiError(422, 'product_not_addable', 'This product cannot be added to the cart')

        order_sudo = request.cart or request.website._create_cart()
        # _cart_add dedups through _cart_find_product_line and already calls
        # _verify_cart_after_update (sale_order.py:343) - do not call it again.
        result = order_sudo._cart_add(
            product_id=product_id,
            quantity=quantity,
            uom_id=require_int(body, 'uom_id') if body.get('uom_id') else None,
            no_variant_attribute_value_ids=require_id_list(
                body, 'no_variant_attribute_value_ids'),
            product_custom_attribute_values=body.get('product_custom_attribute_values') or [],
        )
        return _cart_response(order_sudo, warning=result.get('warning') or '')

    @http.route('/api/v1/cart/lines/<int:line_id>', type='http', auth='public',
                methods=['PATCH'], csrf=False)
    @api_endpoint()
    def update_line(self, line_id, **kwargs):
        body = json_body()
        quantity = require_int(body, 'quantity')
        return self._set_line_quantity(line_id, quantity)

    @http.route('/api/v1/cart/lines/<int:line_id>', type='http', auth='public',
                methods=['DELETE'], csrf=False)
    @api_endpoint()
    def delete_line(self, line_id, **kwargs):
        return self._set_line_quantity(line_id, 0)

    def _set_line_quantity(self, line_id, quantity):
        """Set a line's absolute quantity; 0 unlinks it.

        A foreign or stale line_id deliberately returns 200 with a warning
        rather than 404. _cart_update_line_quantity validates membership in the
        session's own cart (sale_order.py:413), so no cross-cart write is
        possible; answering 404 only for ids that exist elsewhere would turn
        this endpoint into an oracle for other people's line ids.
        """
        order_sudo = request.cart
        if not order_sudo:
            return _cart_response(order_sudo, warning='Your cart is empty.')
        result = order_sudo._cart_update_line_quantity(line_id=line_id, quantity=quantity)
        return _cart_response(order_sudo, warning=result.get('warning') or '')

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
from ..utils.body import json_body, require_int
from ..utils.partner import (
    ADDRESS_FIELDS,
    resolve_guest_partner,
    validate_email,
    write_address,
)
from ..utils.response import ApiError, success

NO_STORE = [('Cache-Control', 'private, no-store'), ('Vary', 'Cookie')]

REQUIRED_ADDRESS_FIELDS = ('name', 'street', 'city', 'zip', 'country_id')


def _require_cart():
    order_sudo = request.cart
    if not order_sudo:
        raise ApiError(404, 'no_cart', 'There is no active cart for this session')
    return order_sudo


def _summary_response(order_sudo, status=200):
    return success({'summary': order_sudo._website_api_checkout_summary()},
                   status=status, headers=NO_STORE)


def _cancel_pending_transactions(order_sudo):
    """Cancel intents created for a total that no longer exists.

    Called whenever the address or the carrier changes. This is defence in
    depth, not the primary control: settle re-reads amount_total and refuses a
    mismatch anyway. But cancelling early turns a silent "customer pays the old
    price" race into an explicit, retryable failure at the payment step.

    'cancel' is the real state key in Odoo 19 - not 'canceled'
    (payment/models/payment_transaction.py:65-69).
    """
    stale = order_sudo.transaction_ids.filtered(lambda t: t.state in ('draft', 'pending'))
    if stale:
        stale._set_canceled("The order changed after this payment was started.")


class CheckoutController(http.Controller):

    @http.route('/api/v1/checkout/summary', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    def summary(self, **kwargs):
        return _summary_response(_require_cart())

    @http.route('/api/v1/checkout/contact', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    def contact(self, **kwargs):
        order_sudo = _require_cart()
        body = json_body()

        if not request.env.user._is_public():
            # The session decides who this is. The body is ignored on purpose.
            partner = request.env.user.partner_id
        else:
            partner = resolve_guest_partner(
                validate_email(body.get('email')), name=body.get('name'))

        order_sudo.write({
            'partner_id': partner.id,
            'partner_shipping_id': partner.id,
            'partner_invoice_id': partner.id,
        })
        return _summary_response(order_sudo)

    @http.route('/api/v1/checkout/address', type='http', auth='public',
                methods=['PUT'], csrf=False)
    @api_endpoint()
    def address(self, **kwargs):
        order_sudo = _require_cart()
        summary = order_sudo._website_api_checkout_summary()
        if not summary['steps']['contact']:
            raise ApiError(422, 'no_contact', 'Provide contact details before an address')

        body = json_body()
        missing = [f for f in REQUIRED_ADDRESS_FIELDS if not body.get(f)]
        if missing:
            raise ApiError(422, 'invalid_address',
                           'Missing required address fields: %s' % ', '.join(missing))

        values = {f: (body.get(f) or '') for f in ADDRESS_FIELDS}
        values['country_id'] = require_int(body, 'country_id')
        if body.get('state_id'):
            values['state_id'] = require_int(body, 'state_id')

        write_address(order_sudo, values)
        _cancel_pending_transactions(order_sudo)
        return _summary_response(order_sudo)

    @http.route('/api/v1/checkout/delivery-methods', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    def delivery_methods(self, **kwargs):
        order_sudo = _require_cart()
        if not order_sudo._website_api_checkout_summary()['steps']['address']:
            raise ApiError(422, 'no_address', 'Provide a delivery address first')
        methods = request.env['delivery.carrier'].sudo()._website_api_available_for(order_sudo)
        if not methods:
            raise ApiError(422, 'no_carrier_available',
                           'No delivery method is available for this address')
        return success({'methods': methods}, headers=NO_STORE)

    @http.route('/api/v1/checkout/delivery', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    def delivery(self, **kwargs):
        order_sudo = _require_cart()
        carrier_id = require_int(json_body(), 'carrier_id')
        # Validate against the same candidate set the listing shows: an
        # unpublished or foreign-website carrier is refused even if it exists.
        carrier = request.env['delivery.carrier'].sudo()._website_api_candidates(
            order_sudo).filtered(lambda c: c.id == carrier_id)
        if not carrier:
            raise ApiError(422, 'carrier_unavailable', 'This delivery method is not available')

        # RE-RATE. Any price in the request body is ignored: the only number
        # that reaches set_delivery_line is the one Odoo just computed.
        rate = carrier.rate_shipment(order_sudo)
        if not rate.get('success'):
            raise ApiError(422, 'carrier_unavailable',
                           rate.get('error_message') or 'This delivery method is not available')

        # set_delivery_line removes any existing delivery line before adding the
        # new one (delivery/models/sale_order.py:67-72), so re-selecting a
        # carrier replaces rather than stacks.
        order_sudo.set_delivery_line(carrier, rate['price'])
        _cancel_pending_transactions(order_sudo)
        return _summary_response(order_sudo)

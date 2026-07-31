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

SESSION_ORDER_REFS = 'website_api_order_refs'
PROVIDER_XMLID = 'website_api.payment_provider_stripe_api'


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


def _remember_order_ref(order_sudo):
    """Record that THIS session owns this order reference.

    Order names are sequential (S00042), so the reference alone authorizes
    nothing. After action_confirm the order is no longer the session cart, so
    request.cart cannot authorize it either. This ledger is what lets a guest
    read their own confirmation and nobody else's.
    """
    refs = list(request.session.get(SESSION_ORDER_REFS) or [])
    if order_sudo.name not in refs:
        refs.append(order_sudo.name)
        request.session[SESSION_ORDER_REFS] = refs


def _transaction_payload(tx):
    # provider_reference is deliberately NOT here: it is the Stripe intent id,
    # and the browser has no use for it that the client_secret does not
    # already cover.
    return {
        'reference': tx.reference,
        'amount': tx.amount,
        'currency': tx.currency_id.name,
    }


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

    @http.route('/api/v1/checkout/transaction', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    def transaction(self, **kwargs):
        # The order is browsed through request.cart, i.e. under the session env,
        # so Odoo's record rules have already decided the caller owns it. Only
        # AFTER that do we sudo, and only to write payment.transaction - which
        # the public user legitimately cannot create.
        order_sudo = _require_cart()
        summary = order_sudo._website_api_checkout_summary()
        if not summary['steps']['ready_to_pay']:
            raise ApiError(422, 'order_not_ready',
                           'Complete contact, address and delivery before paying')

        provider_reference = (json_body().get('provider_reference') or '').strip()
        if not provider_reference:
            raise ApiError(422, 'invalid_field', "'provider_reference' is required")

        Transaction = request.env['payment.transaction'].sudo()
        existing = Transaction.search([
            ('provider_reference', '=', provider_reference),
            ('provider_code', '=', 'stripe_api'),
        ], limit=1)
        if existing:
            _remember_order_ref(order_sudo)
            return success({'transaction': _transaction_payload(existing)},
                           headers=NO_STORE)

        provider = request.env.ref(PROVIDER_XMLID)
        values = {
            'provider_id': provider.id,
            'payment_method_id': request.env.ref('payment.payment_method_card').id,
            # AUTHORITATIVE. Re-read here, and re-read again at settle.
            'amount': order_sudo.amount_total,
            'currency_id': order_sudo.currency_id.id,
            'partner_id': order_sudo.partner_id.commercial_partner_id.id,
            'provider_reference': provider_reference,
            'operation': 'online_direct',
            'sale_order_ids': [(6, 0, order_sudo.ids)],
        }
        # create() computes `reference` from the whole vals dict, and sale's
        # _compute_reference_prefix reads sale_order_ids out of it
        # (sale/models/payment_transaction.py:220-241), so the reference comes
        # out as the order name. Do not pass `reference` ourselves.
        tx = Transaction.create(values)
        # The tx STAYS IN DRAFT until the webhook settles. _set_pending here
        # would make _get_and_cache_current_cart evict the session cart
        # (website_sale/models/website.py:789-796: sale_reset() whenever the
        # last tx is pending/authorized/done) and every subsequent checkout
        # call - including our own idempotency retry above - would 404. Draft
        # is also the honest state (intent created, nothing paid), _set_done
        # accepts it directly (payment/models/payment_transaction.py:931), and
        # amount_paid only counts authorized/done, so nothing over-reports.
        _remember_order_ref(order_sudo)
        return success({'transaction': _transaction_payload(tx)}, headers=NO_STORE)

    @http.route('/api/v1/checkout/order/<string:ref>', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    def order_state(self, ref, **kwargs):
        order_sudo = request.env['sale.order'].sudo().search([('name', '=', ref)], limit=1)
        if not order_sudo:
            raise ApiError(404, 'not_found', 'The requested order does not exist')

        owned_by_session = ref in (request.session.get(SESSION_ORDER_REFS) or [])
        user = request.env.user
        owned_by_user = (
            not user._is_public()
            and order_sudo.partner_id.commercial_partner_id == user.partner_id.commercial_partner_id
        )
        if not owned_by_session and not owned_by_user:
            # Same 404 as an unknown reference. A 403 here would confirm that a
            # guessed order number exists.
            raise ApiError(404, 'not_found', 'The requested order does not exist')

        return success({'order': {
            'ref': order_sudo.name,
            'state': order_sudo.state,
            'is_confirmed': order_sudo.state in ('sale', 'done'),
            'amount_total': order_sudo.amount_total,
            'currency': order_sudo.currency_id.name,
            'amount_paid': order_sudo.amount_paid,
            'is_paid': order_sudo._is_paid(),
        }}, headers=NO_STORE)

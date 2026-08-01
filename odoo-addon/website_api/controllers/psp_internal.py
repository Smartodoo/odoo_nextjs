"""The internal settle endpoint - the ONLY path that can confirm an order.

Deliberately NOT decorated with @api_endpoint: that guard enforces the browser
CSRF double-submit, which a webhook can never satisfy. We reproduce the two
things we still need (request context, error enveloping) explicitly, and
authenticate with the HMAC guard instead.

No browser-reachable route in this addon calls action_confirm. That property is
asserted by TestSettle.test_no_browser_route_can_confirm_an_order.
"""

import hashlib
import json
import logging

from odoo import http
from odoo.http import request

from ..utils.auth_guard import PG_RETRY_EXCEPTIONS
from ..utils.context import apply_request_context
from ..utils.hmac_guard import verify_settle_signature
from ..utils.response import ApiError, error, map_exception, success

_logger = logging.getLogger(__name__)

NO_STORE = [('Cache-Control', 'private, no-store')]


class PspInternalController(http.Controller):

    @http.route('/api/v1/internal/psp/settle', type='http', auth='public',
                methods=['POST'], csrf=False)
    def settle(self, **kwargs):
        try:
            apply_request_context()
            raw = verify_settle_signature()
            try:
                payload = json.loads(raw)
            except ValueError:
                payload = None
            if not isinstance(payload, dict):
                raise ApiError(422, 'invalid_body', 'The request body is not a JSON object')
            response = self._settle(payload, raw)
            request.env.cr.flush()
            return response
        except PG_RETRY_EXCEPTIONS:
            # NOT enveloped, same rule as @api_endpoint (utils/auth_guard.py):
            # Odoo retries exactly these three, and retrying() sits one frame
            # above this controller, so it only ever sees what escapes.
            # Wrapping one in a 500 consumes a conflict that would have
            # succeeded on retry. This hand-rolled boundary MISSED the rule
            # when the guard gained it; Slice 5b's every-minute cron raised the
            # concurrent write pressure until a settle 502'd on
            # `could not serialize access` against payment_transaction.
            raise
        except Exception as exc:  # noqa: BLE001 - deliberate boundary
            status, code, message = map_exception(exc)
            # An ApiError >= 500 (the fail-closed 503) is a DELIBERATE refusal
            # that the guard already logged; only a genuinely unhandled
            # exception deserves the "unhandled" traceback.
            if status >= 500 and not isinstance(exc, ApiError):
                _logger.exception("website_api: unhandled error in settle")
            return error(status, code, message)

    def _settle(self, payload, raw):
        provider_reference = payload.get('provider_reference')
        event_id = payload.get('event_id')
        if not provider_reference or not event_id:
            raise ApiError(422, 'invalid_field',
                           "'event_id' and 'provider_reference' are required")

        tx = request.env['payment.transaction'].sudo().search([
            ('provider_reference', '=', provider_reference),
            ('provider_code', '=', 'stripe_api'),
        ], limit=1)
        if not tx:
            # PAYMENT-WITHOUT-ORDER. Money was captured for an intent we have no
            # record of. 404 makes the Next handler return non-200 so the PSP
            # keeps retrying, which is the behaviour we want while the durable
            # reconciliation outbox (Slice 5) does not exist yet.
            _logger.error(
                "website_api: settle for unknown intent %s - captured money has no "
                "transaction. Manual reconciliation required.", provider_reference)
            raise ApiError(404, 'not_found', 'No transaction for this payment reference')

        claimed = request.env['website_api.psp_event']._claim(
            event_id, provider_reference,
            payload_digest=hashlib.sha256(raw).hexdigest())
        if not claimed:
            # Replay. Report the CURRENT truth rather than re-running anything,
            # so the caller gets a 200 and stops retrying. Re-running would be
            # observable damage: _post_process re-posts the "payment posted"
            # chatter and re-sends the payment-succeeded customer mail.
            return self._state_response(tx, settled=tx.state == 'done')

        status = payload.get('status')
        if status == 'succeeded' and not tx._website_api_check_order_amount():
            tx._set_error("The order total changed after this payment was started.")
            raise ApiError(422, 'amount_mismatch',
                           'The order total no longer matches the payment')

        # _process runs _validate_amount (which _set_error's on a mismatch and
        # leaves state != done) and then _apply_updates. For a non-succeeded
        # status the amount validation is skipped (_extract_amount_data returns
        # None): a failed payment legitimately captured nothing.
        tx._process('stripe_api', dict(payload, reference=tx.reference))

        if status == 'succeeded' and tx.state == 'error':
            # Money was captured but could not be validated against the tx.
            # This is the ONLY error path that gets a 422: a failed payment
            # also parks the tx in 'error', but that settle DID its job and
            # must return 200 (settled=false) so the PSP stops retrying.
            raise ApiError(422, 'amount_mismatch',
                           tx.state_message or 'The payment could not be validated')

        # _post_process fans out to sale (action_confirm) and account_payment
        # (_create_payment), both guarded against a second run.
        tx._post_process()
        return self._state_response(tx, settled=tx.state == 'done')

    def _state_response(self, tx, settled):
        order = tx.sale_order_ids[:1]
        return success({
            'settled': settled,
            'transaction_state': tx.state,
            'order_ref': order.name if order else None,
            'order_state': order.state if order else None,
        }, headers=NO_STORE)

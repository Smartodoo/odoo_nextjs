"""The HMAC-authenticated settle endpoint - the ONLY path that can confirm.

Every test here is part of the security core. Three controls are mutation-
tested (Task 11 step 7): the signature comparison, the psp_event claim, and
the live-order-amount guard - each must flip a named test red when removed.

Adaptations from the plan's draft (Task 9 kept transactions in DRAFT, not
pending, because a pending tx makes _get_and_cache_current_cart evict the
session cart):
- the helper is _order_with_tx and pins state 'draft';
- the wrong-signature test asserts the tx stays 'draft';
- the failed-status webhook carries captured_amount_minor=0 (what Stripe
  really sends for a failed intent) and must return 200, NOT 422 - the
  amount guard only applies to money that was actually captured;
- the replay test also pins that a replay does not re-run the pipeline
  (observable as duplicate chatter/customer mail), because Odoo's own
  idempotent guards keep the payment count at 1 even without _claim;
- after a successful settle the session cart is gone (the done tx evicts
  it) - desired post-payment behaviour, pinned here.
"""

import hashlib
import hmac
import json
import time

from unittest.mock import patch

from odoo.tests import TransactionCase, tagged
from odoo.tools import mute_logger

from .common import CheckoutCommon

SECRET = 'test-settle-secret'


class TestSettle(CheckoutCommon):

    def _order_with_tx(self, provider_reference='pi_settle'):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        self.api_write('/api/v1/checkout/transaction',
                       {'provider_reference': provider_reference})
        order = self.env['sale.order'].browse(cart['id']).sudo()
        tx = self.env['payment.transaction'].sudo().search(
            [('provider_reference', '=', provider_reference)])
        self.assertEqual(len(tx), 1)
        # DRAFT until settle - Task 9's design; pending would evict the cart.
        self.assertEqual(tx.state, 'draft')
        return order, tx

    def _settle(self, payload, secret=SECRET, timestamp=None):
        body = json.dumps(payload).encode()
        timestamp = str(timestamp if timestamp is not None else int(time.time()))
        signed = timestamp.encode() + b'.' + body
        signature = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
        return self.opener.post(
            self.base_url() + '/api/v1/internal/psp/settle',
            data=body,
            headers={
                'Content-Type': 'application/json',
                'X-WebsiteApi-Timestamp': timestamp,
                'X-WebsiteApi-Signature': signature,
            },
            timeout=30)

    def _minor(self, order):
        from odoo.addons.payment import utils as payment_utils
        return payment_utils.to_minor_currency_units(order.amount_total, order.currency_id)

    def _succeeded(self, order, event_id='evt_1', provider_reference='pi_settle'):
        return {
            'event_id': event_id,
            'provider_reference': provider_reference,
            'status': 'succeeded',
            'captured_amount_minor': self._minor(order),
            'captured_currency': order.currency_id.name,
        }

    def _order_messages(self, order):
        return self.env['mail.message'].sudo().search_count(
            [('model', '=', 'sale.order'), ('res_id', '=', order.id)])

    # ---- happy path ------------------------------------------------------

    def test_settle_confirms_the_order_and_posts_one_payment(self):
        order, tx = self._order_with_tx()
        response = self._settle(self._succeeded(order))
        self.assertEqual(response.status_code, 200, response.text)
        data = self.json_of(response)['data']
        self.assertTrue(data['settled'])
        self.assertEqual(data['order_state'], 'sale')

        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertEqual(tx.state, 'done')
        self.assertEqual(order.state, 'sale')
        self.assertTrue(tx.payment_id, "no account.payment was created")
        # action_post leaves the payment 'in_process' unless the outstanding
        # account is asset_cash (account/models/account_payment.py:1055-1058);
        # generic_coa's Outstanding Receipts is asset_current, and 'paid' only
        # arrives with bank reconciliation - out of scope for settle.
        self.assertEqual(tx.payment_id.state, 'in_process')

    def test_settle_evicts_the_session_cart(self):
        # Desired post-payment behaviour: the done tx makes
        # _get_and_cache_current_cart reset the session cart
        # (website_sale/models/website.py:789-796), so the shopper starts the
        # next visit with an empty basket instead of a paid one.
        order, _tx = self._order_with_tx()
        self.assertEqual(self._settle(self._succeeded(order)).status_code, 200)
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_cart')

    @mute_logger('odoo.sql_db')  # the replayed INSERT's IntegrityError is the design
    def test_settle_is_idempotent_under_webhook_replay(self):
        order, tx = self._order_with_tx()
        first = self._settle(self._succeeded(order))
        self.assertEqual(first.status_code, 200, first.text)
        messages_after_first = self._order_messages(order)

        second = self._settle(self._succeeded(order))          # same event_id
        self.assertEqual(second.status_code, 200, second.text)

        tx.invalidate_recordset()
        self.assertEqual(tx.state, 'done')
        self.assertEqual(
            len(self.env['account.payment'].sudo().search(
                [('payment_transaction_id', '=', tx.id)])), 1,
            "a replayed webhook posted a second payment")
        # Odoo's own guards keep the payment count at 1 even if the pipeline
        # re-runs, so the payment count alone cannot detect a missing _claim.
        # A re-run IS observable though: _post_process posts "payment has been
        # posted" chatter and re-sends the payment-succeeded customer mail
        # (sale/models/payment_transaction.py:86-90,138-141). A replay must
        # short-circuit before any of that.
        self.assertEqual(
            self._order_messages(order), messages_after_first,
            "a replayed webhook re-ran the pipeline (duplicate chatter/customer mail)")

    def test_a_distinct_event_for_the_same_intent_still_posts_only_one_payment(self):
        # Stripe can send payment_intent.succeeded twice with different event
        # ids. event_id de-dup does not cover that; Odoo's _update_state skip
        # and the `not tx.payment_id` guard do.
        order, tx = self._order_with_tx()
        self._settle(self._succeeded(order, event_id='evt_a'))
        self._settle(self._succeeded(order, event_id='evt_b'))
        tx.invalidate_recordset()
        self.assertEqual(
            len(self.env['account.payment'].sudo().search(
                [('payment_transaction_id', '=', tx.id)])), 1)

    # ---- denials ---------------------------------------------------------

    def test_a_wrong_signature_is_refused_and_confirms_nothing(self):
        order, tx = self._order_with_tx()
        response = self._settle(self._succeeded(order), secret='wrong-secret')
        self.assertEqual(response.status_code, 403)
        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertEqual(tx.state, 'draft')
        self.assertEqual(order.state, 'draft')

    def test_a_stale_timestamp_is_refused(self):
        order, _tx = self._order_with_tx()
        response = self._settle(self._succeeded(order), timestamp=int(time.time()) - 3600)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.json_of(response)['error']['code'], 'bad_signature')

    def test_an_unset_secret_fails_closed_with_503(self):
        # Fail CLOSED. An unset shared secret must never mean "accept
        # everything" - that would be a public endpoint that confirms orders.
        order, tx = self._order_with_tx()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.psp_shared_secret', False)
        response = self._settle(self._succeeded(order))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(self.json_of(response)['error']['code'], 'not_configured')
        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertEqual(tx.state, 'draft')
        self.assertEqual(order.state, 'draft')

    def test_an_amount_mismatch_errors_the_transaction_and_does_not_confirm(self):
        order, tx = self._order_with_tx()
        payload = self._succeeded(order)
        payload['captured_amount_minor'] = payload['captured_amount_minor'] - 500
        response = self._settle(payload)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'amount_mismatch')

        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertEqual(tx.state, 'error')
        self.assertEqual(order.state, 'draft')
        self.assertFalse(tx.payment_id)

    def test_an_order_edited_after_the_intent_is_refused(self):
        # The customer opened a second tab and added a line while the intent was
        # in flight. tx.amount no longer equals order.amount_total, so the
        # captured amount matches the TX but not the ORDER. Odoo's native
        # _validate_amount cannot see this; our own guard must. The edit goes
        # through the cart API - the same path a second tab would use.
        order, _tx = self._order_with_tx()
        payload = self._succeeded(order)  # snapshot BEFORE editing
        edit = self.api_write('/api/v1/cart/lines',
                              {'product_id': self.variant.id, 'quantity': 1})
        self.assertEqual(edit.status_code, 200, edit.text)
        order.invalidate_recordset()

        response = self._settle(payload)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'amount_mismatch')
        order.invalidate_recordset()
        self.assertEqual(order.state, 'draft')

    def test_an_unknown_intent_is_404(self):
        order, _tx = self._order_with_tx()
        payload = self._succeeded(order)
        payload['provider_reference'] = 'pi_never_created'
        response = self._settle(payload)
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.json_of(response)['error']['code'], 'not_found')

    def test_a_missing_event_id_is_422(self):
        order, _tx = self._order_with_tx()
        payload = self._succeeded(order)
        del payload['event_id']
        response = self._settle(payload)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'invalid_field')

    def test_a_failed_status_settles_with_200_without_confirming(self):
        # A failed payment is a SUCCESSFUL settle: the webhook did its job and
        # must get a 200 so the PSP stops retrying. It carries a captured
        # amount of 0 (nothing was captured), so it must NOT go through the
        # amount guard - only captured money is validated.
        order, tx = self._order_with_tx()
        payload = self._succeeded(order)
        payload['status'] = 'failed'
        payload['captured_amount_minor'] = 0
        response = self._settle(payload)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(self.json_of(response)['data']['settled'])
        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertIn(tx.state, ('cancel', 'error'))
        self.assertEqual(order.state, 'draft')
        self.assertFalse(tx.payment_id)

    def test_settle_does_not_require_the_csrf_token_or_a_cookie(self):
        # The webhook has no browser session. If this route were behind the
        # CSRF guard, no payment could ever settle.
        order, _tx = self._order_with_tx()
        self.opener.cookies.clear()
        self.assertEqual(self._settle(self._succeeded(order)).status_code, 200)

    def test_no_browser_route_can_confirm_an_order(self):
        # CONFIRM AUTHORITY. Exercise every mutating checkout route with a
        # ready-to-pay order and assert none of them reaches state 'sale'.
        order, _tx = self._order_with_tx('pi_authority')
        for path, payload, method in (
            ('/api/v1/checkout/contact', {'email': 'ada@example.com'}, 'POST'),
            ('/api/v1/checkout/address', dict(self.address_payload), 'PUT'),
            ('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id}, 'POST'),
            ('/api/v1/checkout/transaction', {'provider_reference': 'pi_authority'}, 'POST'),
        ):
            response = self.api_write(path, payload, method=method)
            self.assertEqual(response.status_code, 200,
                             "%s did not execute: %s" % (path, response.text))
            order.invalidate_recordset()
            self.assertEqual(order.state, 'draft',
                             "%s confirmed the order - only settle may do that" % path)


@tagged('post_install', '-at_install')
class TestSettleConcurrencyPassthrough(TransactionCase):
    """Postgres conflicts must ESCAPE the settle boundary so Odoo retries them.

    The guard's PG_RETRY_EXCEPTIONS re-raise (utils/auth_guard.py) was added
    after a payment settle 500'd on a conflict Odoo would have resolved on
    retry - but /internal/psp/settle deliberately does not use @api_endpoint,
    and its hand-rolled boundary never got the same fix. Found AGAIN in Slice
    5b: the outbox cron raised concurrent write pressure and the e2e suite
    started failing a different checkout test per run, with `could not
    serialize access due to concurrent update` against payment_transaction in
    the log and `unhandled error in settle` right above the 500.
    """

    def test_serialization_failure_escapes_the_settle_boundary(self):
        from psycopg2 import errors as pg_errors

        from ..controllers import psp_internal
        from ..utils import hmac_guard

        controller = psp_internal.PspInternalController()
        exc = pg_errors.SerializationFailure('could not serialize access')

        with patch.object(psp_internal, 'apply_request_context', lambda: None), \
                patch.object(hmac_guard, 'verify_settle_signature',
                             side_effect=exc), \
                patch.object(psp_internal, 'verify_settle_signature',
                             side_effect=exc):
            # Enveloping this into a 500 consumes the retry: retrying() sits a
            # frame above the controller and only sees what escapes.
            with self.assertRaises(pg_errors.SerializationFailure):
                controller.settle()

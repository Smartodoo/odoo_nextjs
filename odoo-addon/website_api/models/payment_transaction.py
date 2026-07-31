import logging

from odoo import api, models
from odoo.addons.payment import utils as payment_utils

_logger = logging.getLogger(__name__)


class PaymentTransaction(models.Model):
    _inherit = 'payment.transaction'

    # ---- Odoo 19 provider pipeline hooks --------------------------------
    #
    # Odoo 19 replaced the old _handle_notification_data flow with
    # _process(provider_code, payment_data) -> _validate_amount -> _apply_updates
    # (payment/models/payment_transaction.py:725-742). Overriding these three
    # hooks means the amount and currency comparison is ODOO'S native
    # _validate_amount (:780-825), not ours - including the _set_error call on
    # mismatch. We add exactly one thing Odoo cannot know about: that tx.amount
    # must still equal the LIVE order total.

    @api.model
    def _extract_reference(self, provider_code, payment_data):
        if provider_code != 'stripe_api':
            return super()._extract_reference(provider_code, payment_data)
        return payment_data.get('reference')

    def _extract_amount_data(self, payment_data):
        if self.provider_code != 'stripe_api':
            return super()._extract_amount_data(payment_data)
        if payment_data.get('status') != 'succeeded':
            # A failed or canceled payment legitimately reports 0 captured -
            # there is nothing to validate because nothing was taken. Returning
            # None makes _validate_amount skip entirely (payment/models/
            # payment_transaction.py:794-796); without it the `if not amount`
            # branch there would _set_error the tx for the wrong reason and the
            # controller could no longer tell "the payment failed" (200,
            # settled=false) apart from "captured money does not match" (422).
            return None
        # The PSP speaks minor units. Converting here - with Odoo's own helper,
        # against this transaction's currency - is what keeps the conversion out
        # of TypeScript and correct for zero-decimal currencies.
        return {
            'amount': payment_utils.to_major_currency_units(
                payment_data['captured_amount_minor'], self.currency_id),
            'currency_code': payment_data['captured_currency'],
        }

    def _apply_updates(self, payment_data):
        if self.provider_code != 'stripe_api':
            return super()._apply_updates(payment_data)

        status = payment_data.get('status')
        if status == 'succeeded':
            self._set_done()
        elif status == 'failed':
            self._set_error(payment_data.get('message') or "The payment was declined.")
        else:
            self._set_canceled(payment_data.get('message') or "The payment was canceled.")

    # ---- our own guard ---------------------------------------------------

    def _website_api_check_order_amount(self):
        """Refuse to settle against an order whose total has moved.

        Odoo's _validate_amount compares the captured amount to tx.amount, which
        was frozen when the intent was created. If the customer edited the cart
        in another tab after that, tx.amount and order.amount_total have
        diverged and confirming would ship goods that were not paid for.
        """
        self.ensure_one()
        order = self.sale_order_ids
        if len(order) != 1:
            return True
        if order.currency_id.compare_amounts(self.amount, order.amount_total) != 0:
            _logger.warning(
                "website_api: refusing to settle %s - tx amount %s but order total %s",
                self.reference, self.amount, order.amount_total)
            return False
        return True

from odoo.tests import TransactionCase, tagged


@tagged('post_install', '-at_install')
class TestStripeApiProvider(TransactionCase):
    """The provider record is the anchor for the tx + accounting ledger.

    It renders nothing: Odoo never shows a payment form in this architecture,
    Next.js does. The record exists so payment.transaction and account.payment
    have a provider to hang off, and so account_payment can resolve a journal.
    """

    def test_code_is_in_the_selection(self):
        codes = dict(self.env['payment.provider']._fields['code']._description_selection(self.env))
        self.assertIn('stripe_api', codes)

    def test_seed_record_exists_and_is_test_state(self):
        provider = self.env.ref('website_api.payment_provider_stripe_api')
        self.assertEqual(provider.code, 'stripe_api')
        self.assertEqual(provider.state, 'test')

    def test_account_payment_method_was_created_by_the_post_init_hook(self):
        # _setup_payment_method creates one for every code except none/custom
        # (account_payment/models/payment_provider.py:123-131). Without it
        # _ensure_payment_method_line returns early at :29-30 WITHOUT raising, so
        # the breakage only surfaces much later as "You can't create a new payment
        # without an outstanding payments/receipts account".
        method = self.env['account.payment.method'].search(
            [('code', '=', 'stripe_api'), ('payment_type', '=', 'inbound')])
        self.assertEqual(len(method), 1)

    def test_journal_and_payment_method_line_resolve(self):
        provider = self.env.ref('website_api.payment_provider_stripe_api')
        self.assertTrue(provider.journal_id, "no bank journal - run tools/load_chart_of_accounts.py")
        self.assertEqual(provider.journal_id.type, 'bank')
        line = provider.journal_id.inbound_payment_method_line_ids.filtered(
            lambda l: l.payment_provider_id == provider)
        self.assertEqual(len(line), 1)
        self.assertTrue(
            line.payment_account_id,
            "outstanding receipts account missing - account.payment.action_post would raise")

    def test_card_payment_method_is_active_and_linked(self):
        provider = self.env.ref('website_api.payment_provider_stripe_api')
        card = self.env.ref('payment.payment_method_card')
        self.assertTrue(card.active, "shipped payment.method records are active=False by default")
        self.assertIn(provider, card.provider_ids)

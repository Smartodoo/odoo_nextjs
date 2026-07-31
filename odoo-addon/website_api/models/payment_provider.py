from odoo import api, fields, models


class PaymentProvider(models.Model):
    _inherit = 'payment.provider'

    # The provider is HEADLESS: Odoo renders no inline form and no redirect
    # form for it, because Next.js owns the payment UI and the Stripe secret.
    # Adding the code to the selection is what makes account_payment's
    # _setup_payment_method create the matching account.payment.method
    # (it skips only 'none' and 'custom'), which is the link the accounting
    # chain needs. ondelete='set default' mirrors every core provider module.
    code = fields.Selection(
        selection_add=[('stripe_api', "Stripe (website_api)")],
        ondelete={'stripe_api': 'set default'},
    )

    def _get_default_payment_method_codes(self):
        """Codes of payment.method records to activate when this provider is enabled.

        payment/models/payment_provider.py:427-447 (`_activate_default_pms`)
        flips active=True on the matching records. Every shipped payment.method
        is active=False, so without this the card method stays archived and no
        transaction could reference it.
        """
        self.ensure_one()
        if self.code != 'stripe_api':
            return super()._get_default_payment_method_codes()
        return {'card'}

    @api.model
    def _website_api_setup_stripe_api(self):
        """Create the accounting plumbing the seeded provider needs. Idempotent.

        Three steps, in this order:

        1. `_setup_provider` -> `_setup_payment_method('stripe_api')` creates the
           `account.payment.method` whose code matches the provider code
           (account_payment/models/payment_provider.py:116-131). Without that
           record `_ensure_payment_method_line` returns early at :29-30 WITHOUT
           raising, so the breakage only surfaces much later as "You can't
           create a new payment without an outstanding payments/receipts
           account" (account/models/account_payment.py:285-288).

        2. `_activate_default_pms` flips `payment.method` `card` to active.
           Odoo only calls it from `write()` when a provider leaves the
           'disabled' state (payment/models/payment_provider.py:344-356); our
           record is *created* by XML already in state='test', so `create()`
           never fires it and the card would stay archived.

        3. `_compute_journal_id` is a non-stored compute whose side effect is
           `_ensure_payment_method_line()` — that is what materialises the
           `account.payment.method.line` carrying the outstanding-receipts
           account. It needs step 1 to have run first.

        4. Backfill that line's `payment_account_id` if it is still empty.

        Called from `post_init_hook` on a fresh install and from a `<function>`
        in `data/payment_provider.xml` on every module upgrade — the hook alone
        is not enough, because `odoo/modules/loading.py:227-230` only runs
        `post_init_hook` when the update operation is 'install'.
        """
        self.env['payment.provider']._setup_provider('stripe_api')
        provider = self.env.ref(
            'website_api.payment_provider_stripe_api', raise_if_not_found=False)
        if not provider:
            return
        provider._activate_default_pms()
        provider._compute_journal_id()

        # Step 4. _ensure_payment_method_line sets payment_account_id ONLY on the
        # branch that creates the line (account_payment/models/payment_provider.py:62);
        # every later call finds the existing line and leaves the field untouched.
        # On a fresh install that ordering loses: this function runs while
        # website_api is still loading, but Odoo auto-loads the chart of accounts
        # only after the whole install finishes (account/models/ir_module.py:64-84),
        # so no outstanding account exists yet and the line is born pointing at
        # nothing. The damage surfaces much later, as action_post() raising "You
        # can't create a new payment without an outstanding payments/receipts
        # account" (account/models/account_payment.py:285-288) — i.e. checkout
        # settles fine until the moment it has to touch the ledger.
        #
        # Healing it here rather than in a migration keeps the whole setup
        # re-runnable: `-u website_api` fixes a database that installed before its
        # chart existed. Guarded on `not payment_account_id` so a deliberate
        # accounting choice is never overwritten.
        line = provider.journal_id.inbound_payment_method_line_ids.filtered(
            lambda l: l.payment_provider_id == provider)
        if line and not line.payment_account_id:
            account_id = provider._get_payment_method_outstanding_account_id(
                line.payment_method_id)
            if account_id:
                line.payment_account_id = account_id

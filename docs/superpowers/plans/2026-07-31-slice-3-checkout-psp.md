# Slice 3 — Checkout + Custom PSP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shopper takes a Slice 2 cart through a Next.js-rendered checkout (contact → address → delivery → payment → confirmation) and ends with a confirmed Odoo `sale.order` carrying a posted `account.payment`, where the *only* thing that can confirm the order is a signature-verified, idempotent webhook.

**Architecture:** Odoo owns money, authorization and the ledger; Next.js owns rendering and the PSP secret. The cart is the same draft `sale.order` from Slice 2 — checkout mutates *that* order through native Odoo methods (`set_delivery_line`, `action_confirm`, `payment.transaction._process`). Payment runs Browser → Stripe → Stripe webhook → Next.js route (Stripe signature) → Odoo settle route (shared-secret HMAC) → `payment.transaction._process()`. No browser-reachable route can call `action_confirm`.

**Tech Stack:** Odoo 19 (`delivery`, `payment`, `account_payment`, `payment_custom` — all already installed transitively), Next 16 App Router, node `crypto` (no new npm dependencies), Playwright.

---

## 0. Verified Odoo 19 facts (do NOT re-derive; do NOT "fix" these back)

Every row below was read from `/Users/hacenemeziani/Documents/github/odoo19/server/addons` during planning. Trust these over memory of Odoo 16/17/18.

| Claim | Verdict | Real fact + citation |
|---|---|---|
| `sale.order.set_delivery_line(carrier, amount)` | ✅ | `delivery/models/sale_order.py:67-72`. Calls `_remove_delivery_line()` **once for the whole recordset**, then per-order `carrier_id = carrier.id` + `_create_delivery_line(carrier, amount)`. Returns literal `True`, *not* a recordset. |
| `_create_delivery_line` line vals | — | Built by `_prepare_delivery_line_vals` `delivery/models/sale_order.py:196-230`: `product_id = carrier.product_id`, `is_delivery: True`, `product_uom_qty: 1`, taxes mapped through the fiscal position. Created with `.sudo()`. |
| `rate_shipment(order)` return keys | ⚠️ 5 keys | `delivery/models/delivery_carrier.py:306-355` → `{'success','price','error_message','warning_message','carrier_price'}`. `carrier_price` is the **pre-free-over** price; `price` is what is charged (`:337`). |
| `free_over` is a threshold amount | ❌ | `free_over` is a **Boolean** (`delivery_carrier.py:90`); the threshold is the separate `amount` field (`:92`, default 1000). Free-over is applied in `rate_shipment` (`:339-347`) and is **explicitly skipped for `delivery_type='base_on_rule'`**. |
| `delivery_type` selection | ✅ | `[('base_on_rule','Based on Rules'),('fixed','Fixed Price')]`, `delivery_carrier.py:42-47`, `required`, default `'fixed'`. |
| `delivery.carrier.product_id` | ⚠️ | `required=True`, no default (`delivery_carrier.py:56`). A carrier cannot be created without a delivery product. `invoice_policy` is also `required` with default `'estimated'` (`:60-66`). |
| `_match_address(partner)` | ✅ | `delivery_carrier.py:192-202`. Zip matching is **prefix regex**, not numeric range. Public entry points are `available_carriers(partner, source)` (`:179`) and `_is_available_for_order(order)` (`:168`). |
| `delivery.carrier.website_id` / `is_published` | ⚠️ source | Provided by **`website_sale`** (`website_sale/models/delivery_carrier.py:6-14` adds `website.published.multi.mixin`). Module `website_sale_delivery` **does not exist in 19**. We already depend on `website_sale`, so the fields are present. |
| `delivery` pulls in `stock` | ❌ | `delivery/__manifest__.py:11` → `['sale', 'payment_custom']`. `stock` arrives via `sale_stock`/`stock_delivery` (both already installed here). |
| `payment.transaction.payment_method_id` | ⚠️ **required** | `payment/models/payment_transaction.py:41-43` — `required=True`. **The spec never mentions this.** A tx cannot be created without a `payment.method`. |
| `payment.transaction.state` values | ⚠️ | `('draft','pending','authorized','done','cancel','error')` — `payment_transaction.py:65-69`. The cancelled key is **`'cancel'`**, not `'canceled'`. |
| `reference` uniqueness | ✅ | `_reference_uniq = models.Constraint('unique(reference)', ...)` at `payment_transaction.py:135-138` (Odoo 19 style, no `_sql_constraints`). |
| `_set_done` / `_set_error` signatures | ⚠️ | `_set_done(self, *, state_message=None, extra_allowed_states=())` **keyword-only** (`:931`). `_set_error(self, state_message, extra_allowed_states=())` — message is **positional and required** (`:967`). `_set_canceled(self, state_message=None, ...)` is not keyword-only (`:949`). |
| `_update_state` is idempotent | ✅ | `payment_transaction.py:1011-1040`. Already-in-target-state records are **silently skipped with an info log**; wrong-state records get a **warning and no write**. Neither raises. It returns only the records it actually transitioned, so a second `_set_done()` returns an **empty recordset**. |
| The post-processing hook | ✅ `_post_process` | `payment_transaction.py:1092-1102`. `_finalize_post_processing`, `_handle_notification_data` and `_get_tx_from_notification_data` **do not exist in 19** (0 hits repo-wide). |
| **Odoo 19 has a new provider pipeline** | ⚠️ **use it** | `_process(self, provider_code, payment_data)` (`:725-742`) → `_validate_amount` (`:780`) → `_apply_updates` (`:840`). Providers override `_extract_reference` (`:767`), `_extract_amount_data` (`:827`) and `_apply_updates`. `_validate_amount` does the amount/currency comparison and calls `_set_error` itself. **We use this instead of hand-rolling the amount check.** |
| `sale` confirms via `_post_process` | ✅ | `sale/models/payment_transaction.py:40-107`; `_check_amount_and_confirm_order()` (`:109-128`) takes **no arguments**, only acts on orders in state `draft`/`sent`, requires `len(tx.sale_order_ids) == 1`, and calls the **public** `action_confirm()` with `send_email=True` in context. |
| `_is_confirmation_amount_reached` | ✅ | `sale/models/sale_order.py:2085-2097`, compares `_get_prepayment_required_amount()` (`:2070`) against `amount_paid` (`:666-671`, sum of tx in `authorized`/`done`). |
| `payment_id` lives on `payment.transaction` | ⚠️ module | Added by **`account_payment`** (`account_payment/models/payment_transaction.py:9-10`), not by `payment`. |
| Double-payment guard | ⚠️ location | **Not inside `_create_payment`.** It is at the call site `account_payment/models/payment_transaction.py:106-121`: `operation != 'validation'` AND `not tx.payment_id` AND no child tx in `done`/`cancel`. |
| `payment.provider.journal_id` required | ❌ | Not required, not stored — it is a `compute='_compute_journal_id'` / `inverse` pair (`account_payment/models/payment_provider.py:10-19`). The compute **auto-picks the first `type='bank'` journal** when `state in ('enabled','test')` and then calls `_ensure_payment_method_line()`. |
| `_setup_payment_method(code)` | ✅ | `account_payment/models/payment_provider.py:123-131` creates the `account.payment.method` automatically **for any code except `'none'` and `'custom'`**. Called from `_setup_provider(code)` (`:116-121`), which our `post_init_hook` invokes. |
| `payment.utils.to_minor_currency_units` | ✅ | `payment/utils.py:146-169` (and `to_major_currency_units` at `:124`). Honours `CURRENCY_MINOR_UNITS` overrides. **This is how we cross the major/minor boundary — never in TypeScript.** |
| `payment_stripe` exists in core addons | ⚠️ **do not depend on it** | It exists at `server/addons/payment_stripe`, but it stores the Stripe secret key on the `payment.provider` record and ships its **own** `/payment/stripe/webhook` controller. Depending on it would install a second, uncontrolled settle path and put PSP credentials in Odoo — both directly contradict the locked architecture. We reuse only `payment/utils.py`. |
| `action_confirm` needs accounting | ❌ | Nothing in `action_confirm` / `_action_confirm` touches `account.*` (`sale/models/sale_order.py:1137-1206`; `sale._action_confirm` is an empty hook). |
| `action_confirm` needs a warehouse | ✅ | `sale_stock/models/sale_order.py:130-152` — `UserError("You must set a warehouse on your sale order to proceed.")`. This DB has warehouse id 1. **No stock quantity is required**; `consu` products confirm with zero on hand. |
| `_create_payment` needs a chart of accounts | ✅ | Needs a bank journal + an `account.payment.method.line` with a non-empty `payment_account_id`, else `UserError("You can't create a new payment without an outstanding payments/receipts account…")` at `account/models/account_payment.py:285-288`. |
| Chart-of-accounts loader | ✅ | `env['account.chart.template'].try_loading('generic_coa', company, install_demo=False)` — `account/models/chart_template.py:139`. `generic_coa` is shipped **by the `account` module itself** (`account/models/template_generic_coa.py:7`); there is no `l10n_generic_coa` in 19. It creates the bank journal (`chart_template.py:1155-1160`) and the Outstanding Receipts/Payments accounts (`:894-917`), and sets `company.chart_template`. |
| `payment.method` records | ⚠️ | All 214 shipped records are `active=False` (`payment/data/payment_method_data.xml`). We reuse `payment.payment_method_card` (code `card`, xmlid at `:842`) and activate it. |

### Live state of this machine's DB (`odoo_nextjs`), verified during planning

```
account, account_payment, payment, payment_custom, delivery,
sale, sale_stock, stock, stock_delivery, website_sale, website_api  → all installed
stock_warehouse                     → 1 row (id 1, "My Company")     ✅
account_account                     → 0 rows                          ❌ NO CHART OF ACCOUNTS
account_journal                     → 0 rows                          ❌
res_company.chart_template          → NULL                            ❌
delivery_carrier                    → 1 row: "Standard delivery", fixed, published, no website_id
payment_provider                    → 10 rows, all code='none', state='disabled'
payment_method                      → 214 rows, all active=False
```

**Task 1 fixes the chart of accounts.** Until it runs, `_create_payment` cannot succeed and Slice 3 cannot reach its definition of done.

---

## 1. Decisions this plan makes (and why)

These are engineering decisions taken during planning. They refine the spec; where they contradict it, this plan wins and the reason is stated.

**D1 — No `stripe` npm package.** We call the Stripe REST API with `fetch` (form-encoded, exactly what the SDK does) and verify webhook signatures with node `crypto` implementing Stripe's documented `t=…,v1=…` scheme. Rationale: zero new dependencies, no install-time network risk, and — critically — the signature verifier becomes *our* code that a test can exercise offline. With the SDK, `constructEvent` would still work offline, but intent creation could not be tested without a live key.

**D2 — A PSP driver seam, selected by `PSP_DRIVER`.** `lib/psp/stripe.ts` (real REST calls, real publishable-key Payment Element) and `lib/psp/fake.ts` (no network; a local "confirm" endpoint that emits a webhook **signed with the same verifier**). Rationale: the exit gate must run on a machine with no Stripe account. Because the fake signs with the production signature routine, the e2e signature-denial test exercises the real code path rather than a stub. Default is `fake`; `PSP_DRIVER=stripe` plus `STRIPE_SECRET_KEY` selects production. Both drivers share one interface, so the route handlers are driver-agnostic.

**D3 — The replay/idempotency store lives in Odoo, not Next.js.** Spec §5 puts Stripe `event.id` de-dup in the Next webhook; reconciliation §4 then requires the store to be shared across processes. Next.js has no database. One model, `website_api.psp_event`, with `models.Constraint('unique(event_id)')`, satisfies both: it de-dups Stripe events *and* is the HMAC nonce store. The Next webhook stays stateless and horizontally scalable.

**D4 — Settle goes through Odoo 19's `_process()` pipeline.** We override `_extract_reference`, `_extract_amount_data` and `_apply_updates` on `payment.transaction` for `provider_code == 'stripe_api'`, then call `tx._process('stripe_api', payment_data)`. Amount and currency validation is then Odoo's native `_validate_amount`, not ours. We add one guard Odoo does not have: **`tx.amount` must still equal the live `order.amount_total`**, which catches an order edited after the intent was created.

**D5 — Money crosses the major/minor-unit boundary only in Python.** `GET /checkout/summary` returns `amount_total` (major, for display) *and* `amount_total_minor` (integer, via `payment.utils.to_minor_currency_units`). Next.js passes the integer to Stripe verbatim and passes Stripe's `amount_received` back to Odoo verbatim. TypeScript never multiplies, divides or rounds a monetary value.

**D6 — Confirmation authorization is by session ledger, not by order reference.** Order names (`S00042`) are sequential and guessable, and after `action_confirm` the order is no longer the session cart, so `request.cart` cannot authorize it. `POST /checkout/transaction` appends the order ref to `request.session['website_api_order_refs']`; `GET /checkout/order/<ref>` authorizes on that list, or on commercial-partner match for a logged-in user. Nothing else.

**D7 — `state='test'` for the seeded provider.** `_compute_journal_id` only auto-resolves a journal when `state in ('enabled','test')`. `test` is correct for a dev/staging deploy; production flips it to `enabled`. Documented in the deploy notes.

---

## 2. File structure

```
odoo-addon/website_api/
  __manifest__.py                     MODIFY  depends += delivery, payment, account_payment; data += psp XML
  __init__.py                         MODIFY  post_init_hook
  models/
    payment_provider.py               FILL    _inherit: code selection += stripe_api
    payment_transaction.py            FILL    _inherit: _extract_reference/_extract_amount_data/
                                              _apply_updates/_website_api_settle
    sale_order.py                     FILL    _inherit: _website_api_checkout_summary()
    delivery_carrier.py               FILL    _inherit: _website_api_available_for(order)
    psp_event.py                      CREATE  website_api.psp_event — shared replay + dedup store
  data/
    payment_provider.xml              CREATE  noupdate seed of the stripe_api provider
  utils/
    checkout.py                       CREATE  summary/carrier projections (no arithmetic)
    partner.py                        CREATE  guest binding rule + address write
    hmac_guard.py                     CREATE  settle signature verification + replay window
  controllers/
    checkout.py                       CREATE  /api/v1/checkout/*
    psp_internal.py                   CREATE  /api/v1/internal/psp/settle
  tests/
    common.py                         CREATE  CheckoutCommon (CoA + provider + carrier fixtures)
    test_checkout.py                  CREATE
    test_delivery.py                  CREATE
    test_settle.py                    CREATE
  tools/load_chart_of_accounts.py     CREATE  idempotent deploy prerequisite script

nextjs-app/
  lib/psp/types.ts                    CREATE  PspDriver interface
  lib/psp/signature.ts                CREATE  Stripe-scheme sign + verify (node crypto)
  lib/psp/stripe.ts                   CREATE  REST driver
  lib/psp/fake.ts                     CREATE  offline driver
  lib/psp/index.ts                    CREATE  driver selection
  lib/checkout.ts                     CREATE  typed client for /api/v1/checkout/*
  lib/odooSettle.ts                   CREATE  HMAC-signed server-to-server call to Odoo
  app/api/psp/create-intent/route.ts  CREATE
  app/api/psp/webhook/route.ts        CREATE
  app/api/psp/fake-confirm/route.ts   CREATE  fake driver only; 404s when PSP_DRIVER=stripe
  app/checkout/page.tsx               CREATE
  app/checkout/confirmation/page.tsx  CREATE
  components/checkout/*.tsx           CREATE  ContactStep, AddressStep, DeliveryStep,
                                              PaymentStep, CheckoutSummary, ConfirmationPoller
  e2e/checkout.spec.ts                CREATE
  e2e/odoo.ts                         MODIFY  carrier + address fixtures, teardown

deploy/nginx.conf.example             MODIFY  /api/psp/ carve-out, /api/v1/internal/ deny
CLAUDE.md                             MODIFY  Slice 3 gotchas
```

---

## Task 1: Chart of accounts — the deployment prerequisite

Nothing else in this slice can post an `account.payment` until this lands.

**Files:**
- Create: `odoo-addon/website_api/tools/load_chart_of_accounts.py`
- Modify: `CLAUDE.md` (deploy notes section)

- [ ] **Step 1: Write the script**

```python
"""Load a chart of accounts so account_payment can post payments.

Run once per database, BEFORE the Slice 3 test suite:

    cd /Users/hacenemeziani/Documents/github/odoo19
    python3 server/odoo-bin shell -c odoo.conf --no-http \
        < "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/odoo-addon/website_api/tools/load_chart_of_accounts.py"

Why this is not automatic: Odoo DOES try to auto-load a chart when a module
carrying one is installed (account/models/ir_module.py:64-84), but the hook is
guarded by `len(self) == 1` on the ir.module.module write. Installing several
modules in one -i batch writes a multi-record recordset, the hook never arms,
and you end up with `account` installed and zero account.account rows - exactly
the state this database was in.

Without a chart there is no bank journal, so payment.provider._compute_journal_id
resolves nothing, _ensure_payment_method_line creates no
account.payment.method.line, and account.payment.action_post() raises
"You can't create a new payment without an outstanding payments/receipts
account" (account/models/account_payment.py:285-288).

Side effect worth knowing: generic_coa sets account_fiscal_country_id to base.us
(account/models/template_generic_coa.py:37) and _pre_load_data then aligns the
company currency to the fiscal country's (chart_template.py:505-509), i.e. USD.
"""

company = env['res.company'].browse(1)
if company.chart_template:
    print(f"chart template already loaded: {company.chart_template!r} - nothing to do")
else:
    env['account.chart.template'].try_loading('generic_coa', company, install_demo=False)
    print(f"loaded generic_coa into {company.name!r}")

bank = env['account.journal'].search(
    [('company_id', '=', company.id), ('type', '=', 'bank')], limit=1)
print(f"bank journal: {bank.name if bank else 'MISSING - payments will fail'}")
env.cr.commit()
```

- [ ] **Step 2: Run it**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin shell -c odoo.conf --no-http < "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/odoo-addon/website_api/tools/load_chart_of_accounts.py"
```

Expected output ends with `bank journal: Bank`.

- [ ] **Step 3: Verify the accounting objects exist**

```bash
psql -d odoo_nextjs -tAc "select (select count(*) from account_account) accounts, (select count(*) from account_journal where type='bank') bank_journals, (select chart_template from res_company where id=1) chart;"
```

Expected: a non-zero account count, `1` bank journal, `generic_coa`.

- [ ] **Step 4: Commit**

```bash
git add odoo-addon/website_api/tools/load_chart_of_accounts.py && git commit -m "chore: idempotent chart-of-accounts loader for the payment ledger"
```

---

## Task 2: Manifest, provider model, provider seed, post-init hook

**Files:**
- Modify: `odoo-addon/website_api/__manifest__.py`, `odoo-addon/website_api/__init__.py`, `odoo-addon/website_api/models/__init__.py`
- Create: `odoo-addon/website_api/models/payment_provider.py`, `odoo-addon/website_api/data/payment_provider.xml`
- Test: `odoo-addon/website_api/tests/test_provider.py`

- [ ] **Step 1: Write the failing test**

`odoo-addon/website_api/tests/test_provider.py`:

```python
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
        # _ensure_payment_method_line returns early and _create_payment later
        # dies with "no outstanding account".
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
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestStripeApiProvider --stop-after-init
```
Expected: FAIL — `ValueError: External ID not found: website_api.payment_provider_stripe_api`.

- [ ] **Step 3: Write the model**

`odoo-addon/website_api/models/payment_provider.py`:

```python
from odoo import fields, models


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

        payment/models/payment_provider.py:428-448 flips active=True on the
        matching records. Every shipped payment.method is active=False, so
        without this the card method stays archived and no transaction could
        reference it.
        """
        self.ensure_one()
        if self.code != 'stripe_api':
            return super()._get_default_payment_method_codes()
        return {'card'}
```

- [ ] **Step 4: Write the seed data**

`odoo-addon/website_api/data/payment_provider.xml`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<odoo>
    <!-- noupdate: an operator who switches this to 'enabled' in production
         must not have that reverted by the next module upgrade. -->
    <data noupdate="1">
        <record id="payment_provider_stripe_api" model="payment.provider">
            <field name="name">Stripe (website_api)</field>
            <field name="code">stripe_api</field>
            <!-- 'test' (not 'enabled') so a fresh deploy cannot take live money
                 by accident. _compute_journal_id auto-resolves the bank journal
                 for both 'test' and 'enabled'
                 (account_payment/models/payment_provider.py:97-103), so the
                 accounting chain is complete either way. -->
            <field name="state">test</field>
            <field name="allow_tokenization" eval="False"/>
            <field name="is_published" eval="False"/>
            <field name="payment_method_ids"
                   eval="[(6, 0, [ref('payment.payment_method_card')])]"/>
        </record>
    </data>
</odoo>
```

- [ ] **Step 5: Wire the post-init hook**

`odoo-addon/website_api/__init__.py` — append:

```python
from . import controllers
from . import models
from . import utils


def post_init_hook(env):
    """Create the accounting plumbing the seeded provider needs.

    _setup_provider -> _setup_payment_method(code) creates the
    account.payment.method whose code matches the provider code
    (account_payment/models/payment_provider.py:116-131). Without that record
    _ensure_payment_method_line returns early at :29-30 WITHOUT raising, so the
    breakage only surfaces much later as "You can't create a new payment
    without an outstanding payments/receipts account". Doing it here makes the
    failure impossible rather than deferred.
    """
    env['payment.provider']._setup_provider('stripe_api')
    provider = env.ref('website_api.payment_provider_stripe_api', raise_if_not_found=False)
    if provider:
        # Touching state re-triggers _compute_journal_id -> _ensure_payment_method_line.
        provider._compute_journal_id()
```

`odoo-addon/website_api/models/__init__.py` — append `from . import payment_provider`.

`odoo-addon/website_api/__manifest__.py` — set `depends` and `data`, and register the hook:

```python
    'depends': [
        'website_sale', 'website_sale_stock', 'website_event', 'website_blog',
        'auth_totp',
        # Slice 3. All three are already pulled in transitively (sale ->
        # account_payment -> account/payment; website_sale -> delivery), but we
        # declare them because we _inherit their models and seed their data:
        # an implicit dependency would let a future manifest edit silently
        # break the load order.
        # NOT payment_stripe: it stores the Stripe secret key on the provider
        # record and ships its own /payment/stripe/webhook controller, i.e. a
        # second uncontrolled path that can confirm an order. The locked
        # architecture keeps PSP credentials in Next.js and allows exactly one
        # settle path.
        'delivery', 'payment', 'account_payment',
    ],
    'data': [
        'security/website_api_security.xml',
        'security/ir.model.access.csv',
        'views/block_page_views.xml',
        'data/payment_provider.xml',
    ],
    'post_init_hook': 'post_init_hook',
```

- [ ] **Step 6: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestStripeApiProvider --stop-after-init
```
Expected: 6 tests, 0 failures.

- [ ] **Step 7: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: headless stripe_api payment provider and its accounting plumbing"
```

---

## Task 3: `website_api.psp_event` — the shared idempotency + replay store

**Files:**
- Create: `odoo-addon/website_api/models/psp_event.py`
- Modify: `odoo-addon/website_api/models/__init__.py`, `odoo-addon/website_api/security/ir.model.access.csv`
- Test: `odoo-addon/website_api/tests/test_psp_event.py`

- [ ] **Step 1: Write the failing test**

```python
from psycopg2 import IntegrityError

from odoo.tests import TransactionCase, tagged
from odoo.tools import mute_logger


@tagged('post_install', '-at_install')
class TestPspEvent(TransactionCase):

    def test_claim_returns_true_the_first_time(self):
        self.assertTrue(self.env['website_api.psp_event']._claim('evt_1', 'pi_1'))

    def test_claim_returns_false_for_a_replay(self):
        Event = self.env['website_api.psp_event']
        self.assertTrue(Event._claim('evt_2', 'pi_2'))
        self.assertFalse(Event._claim('evt_2', 'pi_2'),
                         "a replayed Stripe event must not be processed twice")

    @mute_logger('odoo.sql_db')
    def test_the_constraint_is_enforced_in_the_database(self):
        # The guard must survive two concurrent workers, so it has to be a DB
        # constraint, not a Python search. Slice 5 sets workers >= 2 and a
        # process-local set would silently stop working there.
        Event = self.env['website_api.psp_event']
        Event.create({'event_id': 'evt_3', 'provider_reference': 'pi_3'})
        with self.assertRaises(IntegrityError):
            with self.env.cr.savepoint():
                Event.create({'event_id': 'evt_3', 'provider_reference': 'pi_3'})

    def test_public_user_has_no_access(self):
        from odoo.exceptions import AccessError
        public = self.env.ref('base.public_user')
        with self.assertRaises(AccessError):
            self.env['website_api.psp_event'].with_user(public).search([])
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestPspEvent --stop-after-init
```
Expected: FAIL — `KeyError: 'website_api.psp_event'`.

- [ ] **Step 3: Write the model**

`odoo-addon/website_api/models/psp_event.py`:

```python
import logging

from psycopg2 import IntegrityError

from odoo import fields, models

_logger = logging.getLogger(__name__)


class PspEvent(models.Model):
    """One row per PSP event we have already acted on.

    This is the shared replay store the reconciliation resolution requires.
    Stripe delivers at least once, so the same event id will arrive again; a
    process-local set would work on one worker and silently fail on two, which
    is exactly the configuration Slice 5 ships.

    It also doubles as the HMAC nonce store: the settle guard requires a fresh
    timestamp AND an event id that has not been claimed, so replaying a
    captured request inside the timestamp window is refused here.
    """

    _name = 'website_api.psp_event'
    _description = 'Processed PSP webhook event'
    _order = 'id desc'

    event_id = fields.Char(required=True, index=True,
                           help="The PSP's own event identifier (Stripe: evt_...).")
    provider_reference = fields.Char(required=True, index=True,
                                     help="The PSP payment intent id this event concerns.")
    payload_digest = fields.Char(help="SHA-256 of the raw settle body, for forensics.")

    _event_id_uniq = models.Constraint(
        'unique(event_id)',
        'This PSP event has already been recorded.',
    )

    def _claim(self, event_id, provider_reference, payload_digest=None):
        """Atomically claim an event id. True = ours to process, False = replay.

        We INSERT and catch the unique violation rather than SELECT-then-INSERT:
        the check-then-act version has a window in which two workers both see
        "not processed" and both settle. The savepoint keeps the outer
        transaction usable after the violation - without it the whole cursor
        would be poisoned and the caller could not return a 200.
        """
        try:
            with self.env.cr.savepoint():
                self.sudo().create({
                    'event_id': event_id,
                    'provider_reference': provider_reference,
                    'payload_digest': payload_digest,
                })
        except IntegrityError:
            _logger.info("website_api: PSP event %s already processed; ignoring replay", event_id)
            return False
        return True
```

`models/__init__.py` — append `from . import psp_event`.

- [ ] **Step 4: Add the ACL**

Append to `odoo-addon/website_api/security/ir.model.access.csv`:

```
access_website_api_psp_event_system,website_api.psp_event system,model_website_api_psp_event,base.group_system,1,1,1,0
```

No public and no portal row: the settle controller writes through `sudo()`, and a customer must never be able to enumerate payment events.

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestPspEvent --stop-after-init
```
Expected: 4 tests, 0 failures.

- [ ] **Step 6: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: shared PSP event store for webhook idempotency and replay defence"
```

---

## Task 4: Test fixtures — `CheckoutCommon`

Every later Odoo task depends on this. Build it once, correctly.

**Files:**
- Create: `odoo-addon/website_api/tests/common.py`
- Modify: `odoo-addon/website_api/tests/__init__.py`

- [ ] **Step 1: Write the fixture base class**

```python
"""Shared fixtures for the checkout suite.

Three things here are load-bearing and were learned the hard way:

1. The chart of accounts. account.payment cannot post without one, and this
   development database has none. We load generic_coa inside the test
   transaction when it is missing, so the suite is deterministic whether or not
   tools/load_chart_of_accounts.py has been run - rather than skipping, which
   would hide a real failure.

2. Origin + CSRF. _check_csrf rejects a missing Origin once the allowlist is
   non-empty, and a browser always sends one on a state-changing request. Tests
   that omit it 403 for the wrong reason. We pin the allowlist here instead of
   trusting whatever this machine has stored.

3. A two-variant decoy product. In this database a single-variant product's
   product.product id EQUALS its product.template id because both sequences
   advanced together, so a route that confuses them passes here and breaks on a
   real catalogue. The decoy desynchronises the sequences.
"""

import json

from odoo.tests import HttpCase, tagged


@tagged('post_install', '-at_install')
class CheckoutCommon(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.company = cls.env.company
        if not cls.company.chart_template:
            cls.env['account.chart.template'].try_loading(
                'generic_coa', cls.company, install_demo=False)

        cls.provider = cls.env.ref('website_api.payment_provider_stripe_api')
        cls.payment_method = cls.env.ref('payment.payment_method_card')
        cls.payment_method.active = True

        cls.website = cls.env['website'].search([], limit=1)

        # Decoy first: two variants, so template ids and variant ids diverge.
        colour = cls.env['product.attribute'].create({
            'name': 'Checkout decoy colour',
            'create_variant': 'always',
            'value_ids': [
                (0, 0, {'name': 'Decoy red'}),
                (0, 0, {'name': 'Decoy blue'}),
            ],
        })
        cls.decoy = cls.env['product.template'].create({
            'name': 'Checkout decoy',
            'is_published': True,
            'sale_ok': True,
            'list_price': 5.0,
            'attribute_line_ids': [(0, 0, {
                'attribute_id': colour.id,
                'value_ids': [(6, 0, colour.value_ids.ids)],
            })],
        })

        cls.product = cls.env['product.template'].create({
            'name': 'Checkout widget',
            'is_published': True,
            'sale_ok': True,
            'type': 'consu',
            'list_price': 100.0,
            'weight': 2.0,
        })
        cls.variant = cls.product.product_variant_id
        assert cls.variant.id != cls.product.id, \
            "template and variant ids still coincide - the decoy did not desynchronise them"

        cls.delivery_product = cls.env['product.product'].create({
            'name': 'Checkout delivery charge',
            'type': 'service',
            'invoice_policy': 'order',
            'sale_ok': False,
            'purchase_ok': False,
            'list_price': 0.0,
        })
        cls.carrier_fixed = cls.env['delivery.carrier'].create({
            'name': 'Flat rate',
            'delivery_type': 'fixed',
            'fixed_price': 9.0,
            'product_id': cls.delivery_product.id,
            'is_published': True,
        })
        cls.carrier_rule = cls.env['delivery.carrier'].create({
            'name': 'By weight',
            'delivery_type': 'base_on_rule',
            'product_id': cls.delivery_product.id,
            'is_published': True,
            'price_rule_ids': [
                (0, 0, {'variable': 'weight', 'operator': '<=', 'max_value': 5.0,
                        'list_base_price': 4.0, 'list_price': 0.0, 'variable_factor': 'weight'}),
                (0, 0, {'variable': 'weight', 'operator': '<=', 'max_value': 1000.0,
                        'list_base_price': 4.0, 'list_price': 2.0, 'variable_factor': 'weight'}),
            ],
        })

        cls.country = cls.env.ref('base.us')
        cls.address_payload = {
            'name': 'Grace Hopper',
            'street': '1 Navy Yard',
            'city': 'Arlington',
            'zip': '22202',
            'country_id': cls.country.id,
            'phone': '+1 555 0100',
        }

    def setUp(self):
        super().setUp()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', self.base_url())
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.psp_shared_secret', 'test-settle-secret')

    # ---- request helpers -------------------------------------------------

    def api_get(self, path):
        return self.url_open(path, headers={'Origin': self.base_url()})

    def api_write(self, path, payload, method='POST', csrf=True):
        """Send a mutation the way a browser would: Origin + double-submit token.

        The CSRF guard answers the same 403 csrf_failed for a MISSING cookie as
        for a mismatched token, so a test that fires a mutation before the
        cookie has been seeded goes green without exercising the comparison.
        We always do a safe GET first and assert the cookie landed.
        """
        headers = {'Content-Type': 'application/json', 'Origin': self.base_url()}
        if csrf:
            self.api_get('/api/v1/cart')
            token = self.opener.cookies.get('csrf_token')
            self.assertTrue(token, "the CSRF cookie was never seeded")
            headers['X-CSRF-Token'] = token
        return self.opener.request(
            method, self.base_url() + path,
            data=json.dumps(payload), headers=headers, timeout=30)

    def json_of(self, response):
        return response.json()

    def seed_cart(self, qty=1):
        """Add the widget to the session cart and return the parsed cart."""
        response = self.api_write(
            '/api/v1/cart/lines', {'product_id': self.variant.id, 'quantity': qty})
        self.assertEqual(response.status_code, 200, response.text)
        return self.json_of(response)['data']['cart']
```

`tests/__init__.py` — append `from . import common` **before** the test modules that import it.

- [ ] **Step 2: Smoke-run the existing suite to prove nothing regressed**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -20
```
Expected: the Slice 2 baseline of **128 tests + the 10 added in Tasks 2–3 = 138**, 0 failures.

- [ ] **Step 3: Commit**

```bash
git add odoo-addon/website_api/tests && git commit -m "test: checkout fixture base with chart-of-accounts and carrier setup"
```

---

## Task 5: `GET /api/v1/checkout/summary` — the authoritative snapshot

**Files:**
- Create: `odoo-addon/website_api/models/sale_order.py`, `odoo-addon/website_api/utils/checkout.py`, `odoo-addon/website_api/controllers/checkout.py`
- Modify: `models/__init__.py`, `utils/__init__.py` (**before** `auth_guard`), `controllers/__init__.py`
- Test: `odoo-addon/website_api/tests/test_checkout.py`

- [ ] **Step 1: Write the failing test**

```python
from .common import CheckoutCommon


class TestCheckoutSummary(CheckoutCommon):

    def test_summary_totals_are_odoos_own(self):
        self.seed_cart(qty=2)
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.status_code, 200, response.text)
        data = self.json_of(response)['data']['summary']

        order = self.env['sale.order'].search(
            [('id', '=', data['order_id'])], limit=1).sudo()
        self.assertEqual(data['amount_untaxed'], order.amount_untaxed)
        self.assertEqual(data['amount_tax'], order.amount_tax)
        self.assertEqual(data['amount_total'], order.amount_total)
        self.assertEqual(data['currency'], order.currency_id.name)

    def test_summary_exposes_minor_units_computed_by_odoo(self):
        # The PSP charges in minor units. If TypeScript did the *100 it would be
        # doing money arithmetic, and it would be wrong for JPY (0 decimals) and
        # for the currencies in payment.utils.CURRENCY_MINOR_UNITS.
        self.seed_cart()
        data = self.json_of(self.api_get('/api/v1/checkout/summary'))['data']['summary']
        order = self.env['sale.order'].browse(data['order_id']).sudo()
        from odoo.addons.payment import utils as payment_utils
        self.assertEqual(
            data['amount_total_minor'],
            payment_utils.to_minor_currency_units(order.amount_total, order.currency_id))
        self.assertIsInstance(data['amount_total_minor'], int)

    def test_summary_is_never_cached(self):
        self.seed_cart()
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.headers.get('Cache-Control'), 'private, no-store')
        self.assertEqual(response.headers.get('Vary'), 'Cookie')

    def test_summary_without_a_cart_is_404(self):
        response = self.api_get('/api/v1/checkout/summary')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_cart')

    def test_steps_start_incomplete(self):
        self.seed_cart()
        steps = self.json_of(self.api_get('/api/v1/checkout/summary'))['data']['summary']['steps']
        self.assertFalse(steps['contact'])
        self.assertFalse(steps['address'])
        self.assertFalse(steps['delivery'])
        self.assertFalse(steps['ready_to_pay'])

    def test_summary_never_leaks_cost_or_margin_fields(self):
        self.seed_cart()
        data = self.json_of(self.api_get('/api/v1/checkout/summary'))['data']['summary']
        blob = str(data)
        for leaked in ('margin', 'purchase_price', 'standard_price'):
            self.assertNotIn(leaked, blob)
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutSummary --stop-after-init
```
Expected: FAIL — all six 404 with Odoo's own "not found" page because the route does not exist.

- [ ] **Step 3: Write the projection helper**

`odoo-addon/website_api/utils/checkout.py`:

```python
"""Checkout projections.

Same rule as utils/cart.py: every money value here is READ from a field Odoo
computed. The single exception is the minor-units conversion, which is a
CURRENCY ENCODING, not a price computation - and even that is delegated to
Odoo's own payment.utils.to_minor_currency_units so that JPY (0 decimals) and
the CURRENCY_MINOR_UNITS overrides behave correctly. Nothing here adds,
multiplies or rounds a price.
"""

from odoo.addons.payment import utils as payment_utils

LINE_FIELDS = (
    'id', 'name', 'product_uom_qty', 'price_unit', 'price_subtotal',
    'price_total', 'is_delivery',
)


def _address_summary(partner):
    if not partner:
        return None
    return {
        'name': partner.name,
        'street': partner.street or '',
        'street2': partner.street2 or '',
        'city': partner.city or '',
        'zip': partner.zip or '',
        'state': partner.state_id.name or '',
        'country': partner.country_id.name or '',
        'country_id': partner.country_id.id or None,
        'phone': partner.phone or '',
    }


def _is_address_complete(partner):
    """The minimum Odoo needs to resolve taxes and rate a carrier."""
    return bool(partner and partner.street and partner.city and partner.country_id)


def serialize_summary(order_sudo):
    lines = order_sudo.order_line.filtered(lambda l: not l.display_type)
    lines.read(list(LINE_FIELDS), load=None)  # one prefetch, no N+1 in the loop

    delivery_line = lines.filtered('is_delivery')
    partner = order_sudo.partner_id
    shipping = order_sudo.partner_shipping_id or partner
    public_partner = order_sudo.website_id.user_id.partner_id

    contact_done = bool(partner) and partner != public_partner
    address_done = contact_done and _is_address_complete(shipping)
    # A cart of nothing but services needs no carrier; delivery.carrier's own
    # is_all_service field encodes that rule (delivery/models/sale_order.py:27-30).
    delivery_done = bool(order_sudo.carrier_id) or order_sudo.is_all_service

    return {
        'order_id': order_sudo.id,
        'order_ref': order_sudo.name,
        'state': order_sudo.state,
        'currency': order_sudo.currency_id.name,
        'amount_untaxed': order_sudo.amount_untaxed,
        'amount_tax': order_sudo.amount_tax,
        'amount_delivery': sum(delivery_line.mapped('price_total')) if delivery_line else 0.0,
        'amount_total': order_sudo.amount_total,
        'amount_total_minor': payment_utils.to_minor_currency_units(
            order_sudo.amount_total, order_sudo.currency_id),
        'lines': [{
            'id': line.id,
            'name': line.name,
            'qty': line.product_uom_qty,
            'price_unit': line.price_unit,
            'price_subtotal': line.price_subtotal,
            'price_total': line.price_total,
            'is_delivery': line.is_delivery,
        } for line in lines],
        'contact': {
            'set': contact_done,
            'email': partner.email or '' if contact_done else '',
            'name': partner.name or '' if contact_done else '',
        },
        'address': _address_summary(shipping) if address_done else None,
        'carrier': {
            'id': order_sudo.carrier_id.id,
            'name': order_sudo.carrier_id.name,
        } if order_sudo.carrier_id else None,
        'require_payment': order_sudo.require_payment,
        'steps': {
            'contact': contact_done,
            'address': address_done,
            'delivery': delivery_done,
            'ready_to_pay': bool(
                contact_done and address_done and delivery_done and lines
                and order_sudo.amount_total > 0),
        },
    }
```

Note `amount_delivery` sums a recordset of at most one delivery line's Odoo-computed `price_total`; it is a projection of Odoo values, not a price calculation.

- [ ] **Step 4: Write the model method**

`odoo-addon/website_api/models/sale_order.py`:

```python
from odoo import models

from ..utils.checkout import serialize_summary


class SaleOrder(models.Model):
    _inherit = 'sale.order'

    def _website_api_checkout_summary(self):
        """The authoritative checkout snapshot. Read-only aggregation."""
        self.ensure_one()
        return serialize_summary(self)
```

`models/__init__.py` — append `from . import sale_order`.
`utils/__init__.py` — insert `from . import checkout` **before** the `auth_guard` line (`auth_guard` imports `context` and `response` and must stay last).

- [ ] **Step 5: Write the controller**

`odoo-addon/website_api/controllers/checkout.py`:

```python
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
```

`controllers/__init__.py` — append `from . import checkout`.

- [ ] **Step 6: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutSummary --stop-after-init
```
Expected: 6 tests, 0 failures.

- [ ] **Step 7: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: authoritative GET /api/v1/checkout/summary"
```

---

## Task 6: `POST /api/v1/checkout/contact` — guest binding with the anti-takeover rule

**Files:**
- Create: `odoo-addon/website_api/utils/partner.py`
- Modify: `odoo-addon/website_api/controllers/checkout.py`, `utils/__init__.py`
- Test: `odoo-addon/website_api/tests/test_checkout.py` (append)

- [ ] **Step 1: Write the failing test**

```python
class TestCheckoutContact(CheckoutCommon):

    def test_guest_contact_creates_a_partner_and_binds_the_order(self):
        cart = self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact',
                                  {'email': 'ada@example.com', 'name': 'Ada Lovelace'})
        self.assertEqual(response.status_code, 200, response.text)
        summary = self.json_of(response)['data']['summary']
        self.assertTrue(summary['steps']['contact'])
        self.assertEqual(summary['contact']['email'], 'ada@example.com')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_id.email, 'ada@example.com')
        self.assertFalse(order.partner_id.user_ids, "a guest partner must not gain a login")

    def test_guest_contact_reuses_a_prior_guest_partner(self):
        guest = self.env['res.partner'].create(
            {'name': 'Returning guest', 'email': 'guest@example.com'})
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'GUEST@example.com'})
        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_id, guest,
                         "email match must be case-insensitive and must reuse, not duplicate")

    def test_guest_contact_refuses_an_email_that_owns_a_user(self):
        # DENIAL. Silently binding an anonymous cart to a real account is an
        # account-takeover primitive: the attacker would then read that
        # partner's order through the confirmation endpoint.
        user = self.env['res.users'].create({
            'name': 'Real customer', 'login': 'real@example.com',
            'email': 'real@example.com',
            'groups_id': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self.addCleanup(lambda: (user.partner_id.unlink(), user.unlink()))
        cart = self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact', {'email': 'real@example.com'})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.json_of(response)['error']['code'], 'account_exists')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertNotEqual(order.partner_id, user.partner_id,
                            "the order must NOT have been bound to the account")

    def test_contact_rejects_an_invalid_email(self):
        self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact', {'email': 'not-an-email'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'invalid_email')

    def test_contact_without_csrf_is_refused(self):
        self.seed_cart()
        response = self.api_write(
            '/api/v1/checkout/contact', {'email': 'ada@example.com'}, csrf=False)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.json_of(response)['error']['code'], 'csrf_failed')

    def test_logged_in_contact_ignores_the_body_email(self):
        # A logged-in shopper's partner comes from the session, never from the
        # request. Otherwise anyone could re-point their own order at another
        # partner and then read that partner's details back out of the summary.
        user = self.env['res.users'].create({
            'name': 'Portal shopper', 'login': 'shopper@example.com',
            'email': 'shopper@example.com', 'password': 'shopper-password-1',
            'groups_id': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self.addCleanup(lambda: (user.partner_id.unlink(), user.unlink()))
        self.authenticate('shopper@example.com', 'shopper-password-1')
        cart = self.seed_cart()
        response = self.api_write('/api/v1/checkout/contact', {'email': 'victim@example.com'})
        self.assertEqual(response.status_code, 200, response.text)
        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_id, user.partner_id)
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutContact --stop-after-init
```
Expected: FAIL — the route does not exist.

- [ ] **Step 3: Write the partner helper**

`odoo-addon/website_api/utils/partner.py`:

```python
"""Guest partner binding and address writes.

The binding rule is a security control, not a convenience: an anonymous session
must never end up owning a res.partner that has a login user. If it did, the
guest could then read that account's order through the confirmation endpoint and
would appear in its order history.
"""

import re

from odoo.http import request

from .response import ApiError

# Deliberately permissive: this is a shape check to reject obvious typos before
# we create a partner, not an RFC 5322 parser. Deliverability is Odoo's problem.
_EMAIL_RE = re.compile(r'^[^@\s]+@[^@\s.]+\.[^@\s]+$')

ADDRESS_FIELDS = ('name', 'street', 'street2', 'city', 'zip', 'phone')


def validate_email(raw):
    email = (raw or '').strip()
    if not _EMAIL_RE.match(email):
        raise ApiError(422, 'invalid_email', 'A valid email address is required')
    return email


def resolve_guest_partner(email, name=None):
    """Find or create the res.partner for a guest checkout.

    Three outcomes, in order:
      - the email belongs to a partner that OWNS A LOGIN USER  -> refuse (409)
      - the email belongs to a partner with no user            -> reuse it
      - no match                                               -> create one

    The search is sudo because the public user cannot read res.partner; the
    DECISION it feeds is a refusal, so sudo here widens nothing a caller can
    exploit - it only lets us detect the collision we are refusing.
    """
    Partner = request.env['res.partner'].sudo()
    match = Partner.search([('email', '=ilike', email)], limit=1)
    if match:
        if match.user_ids:
            raise ApiError(
                409, 'account_exists',
                'An account already uses this email address. Please log in to continue.')
        return match
    return Partner.create({
        'name': name or email,
        'email': email,
        # A guest contact, never a portal member. Odoo grants portal access
        # through an explicit invite; we must not shortcut that.
        'company_id': request.website.company_id.id,
    })


def write_address(order_sudo, values):
    """Apply the single v1 address, and let Odoo recompute taxes.

    A logged-in shopper's own contact record is NOT overwritten - we keep a
    child delivery contact instead, so changing a shipping address for one order
    does not silently rewrite the customer's account details.
    """
    partner = order_sudo.partner_id
    Partner = request.env['res.partner'].sudo()

    if partner.user_ids:
        shipping = order_sudo.partner_shipping_id
        if not shipping or shipping == partner or shipping.parent_id != partner:
            shipping = Partner.create(dict(values, type='delivery', parent_id=partner.id))
        else:
            shipping.write(values)
    else:
        partner.write(values)
        shipping = partner

    # Writing partner_shipping_id triggers Odoo's fiscal-position recompute, so
    # amount_tax and amount_total in the very next summary read are already the
    # values for the new address. That is why the endpoint returns the summary.
    order_sudo.write({
        'partner_shipping_id': shipping.id,
        'partner_invoice_id': shipping.id,
    })
    return shipping
```

`utils/__init__.py` — insert `from . import partner` before `auth_guard`.

- [ ] **Step 4: Write the controller route**

Append to `odoo-addon/website_api/controllers/checkout.py` (and extend the imports with `json_body`, `require_int`, and the partner helpers):

```python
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
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutContact --stop-after-init
```
Expected: 6 tests, 0 failures.

- [ ] **Step 6: Mutation-test the takeover denial**

Temporarily delete the `if match.user_ids:` branch in `resolve_guest_partner` and re-run `test_guest_contact_refuses_an_email_that_owns_a_user`. It **must** fail. Restore the branch. A denial test that survives deleting the control is decoration — this is the same class of defect the Slice 2 IDOR and merge tests had.

- [ ] **Step 7: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: checkout contact step with guest anti-takeover binding"
```

---

## Task 7: `PUT /api/v1/checkout/address` — address, tax recompute, stale-intent cancel

**Files:**
- Modify: `odoo-addon/website_api/controllers/checkout.py`
- Test: `odoo-addon/website_api/tests/test_checkout.py` (append)

- [ ] **Step 1: Write the failing test**

```python
class TestCheckoutAddress(CheckoutCommon):

    def _with_contact(self):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        return cart

    def test_address_is_written_and_completes_the_step(self):
        cart = self._with_contact()
        response = self.api_write(
            '/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.assertEqual(response.status_code, 200, response.text)
        summary = self.json_of(response)['data']['summary']
        self.assertTrue(summary['steps']['address'])
        self.assertEqual(summary['address']['city'], 'Arlington')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(order.partner_shipping_id.zip, '22202')

    def test_address_requires_contact_first(self):
        self.seed_cart()
        response = self.api_write(
            '/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_contact')

    def test_address_rejects_a_missing_required_field(self):
        self._with_contact()
        payload = dict(self.address_payload)
        del payload['city']
        response = self.api_write('/api/v1/checkout/address', payload, method='PUT')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'invalid_address')

    def test_address_change_cancels_a_pending_transaction(self):
        # STALE INTENT GUARD. The address changes taxes, which changes
        # amount_total. An intent created for the old total must not be able to
        # confirm the order at the new one.
        cart = self._with_contact()
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        order = self.env['sale.order'].browse(cart['id']).sudo()
        tx = self.env['payment.transaction'].sudo().create({
            'provider_id': self.provider.id,
            'payment_method_id': self.payment_method.id,
            'amount': order.amount_total,
            'currency_id': order.currency_id.id,
            'partner_id': order.partner_id.id,
            'provider_reference': 'pi_stale',
            'sale_order_ids': [(6, 0, order.ids)],
        })
        tx._set_pending()
        self.assertEqual(tx.state, 'pending')

        changed = dict(self.address_payload, city='Boston', zip='02108')
        self.api_write('/api/v1/checkout/address', changed, method='PUT')
        self.assertEqual(tx.state, 'cancel',
                         "the pending intent survived an address change")

    def test_logged_in_shoppers_own_contact_is_not_overwritten(self):
        user = self.env['res.users'].create({
            'name': 'Portal shopper 2', 'login': 'shopper2@example.com',
            'email': 'shopper2@example.com', 'password': 'shopper-password-2',
            'street': 'Home street', 'city': 'Home city',
            'groups_id': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self.addCleanup(lambda: (user.partner_id.unlink(), user.unlink()))
        self.authenticate('shopper2@example.com', 'shopper-password-2')
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')

        order = self.env['sale.order'].browse(cart['id']).sudo()
        self.assertEqual(user.partner_id.city, 'Home city',
                         "the account's own address was rewritten by an order-level change")
        self.assertEqual(order.partner_shipping_id.city, 'Arlington')
        self.assertEqual(order.partner_shipping_id.parent_id, user.partner_id)
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutAddress --stop-after-init
```
Expected: FAIL — route missing.

- [ ] **Step 3: Add the shared stale-intent helper and the route**

Append to `odoo-addon/website_api/controllers/checkout.py`:

```python
REQUIRED_ADDRESS_FIELDS = ('name', 'street', 'city', 'zip', 'country_id')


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
    ...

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
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutAddress --stop-after-init
```
Expected: 5 tests, 0 failures.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: checkout address step with tax recompute and stale-intent cancel"
```

---

## Task 8: Delivery — rating and selection

**Files:**
- Create: `odoo-addon/website_api/models/delivery_carrier.py`
- Modify: `odoo-addon/website_api/controllers/checkout.py`, `models/__init__.py`
- Test: `odoo-addon/website_api/tests/test_delivery.py`

- [ ] **Step 1: Write the failing test**

```python
from .common import CheckoutCommon


class TestCheckoutDelivery(CheckoutCommon):

    def _ready_for_delivery(self, qty=1):
        cart = self.seed_cart(qty=qty)
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        return self.env['sale.order'].browse(cart['id']).sudo()

    def test_methods_are_rated_by_odoo(self):
        order = self._ready_for_delivery()
        response = self.api_get('/api/v1/checkout/delivery-methods')
        self.assertEqual(response.status_code, 200, response.text)
        methods = {m['carrier_id']: m for m in self.json_of(response)['data']['methods']}

        self.assertIn(self.carrier_fixed.id, methods)
        self.assertEqual(
            methods[self.carrier_fixed.id]['price'],
            self.carrier_fixed.rate_shipment(order)['price'])

    def test_base_on_rule_prices_by_weight_tier(self):
        light = self._ready_for_delivery(qty=1)        # 2.0 kg -> first tier
        light_price = self.carrier_rule.rate_shipment(light)['price']
        methods = {m['carrier_id']: m for m in
                   self.json_of(self.api_get('/api/v1/checkout/delivery-methods'))['data']['methods']}
        self.assertEqual(methods[self.carrier_rule.id]['price'], light_price)
        self.assertGreater(light_price, 0.0)

    def test_delivery_methods_require_an_address(self):
        self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        response = self.api_get('/api/v1/checkout/delivery-methods')
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'no_address')

    def test_selecting_a_carrier_adds_the_delivery_line_and_raises_the_total(self):
        order = self._ready_for_delivery()
        before = order.amount_total
        response = self.api_write('/api/v1/checkout/delivery',
                                  {'carrier_id': self.carrier_fixed.id})
        self.assertEqual(response.status_code, 200, response.text)

        order.invalidate_recordset()
        self.assertEqual(order.carrier_id, self.carrier_fixed)
        self.assertTrue(order.order_line.filtered('is_delivery'))
        self.assertGreater(order.amount_total, before)

        summary = self.json_of(response)['data']['summary']
        self.assertEqual(summary['carrier']['id'], self.carrier_fixed.id)
        self.assertTrue(summary['steps']['delivery'])
        self.assertEqual(summary['amount_total'], order.amount_total)

    def test_a_client_supplied_price_is_ignored(self):
        # DENIAL. The server re-rates. If the body's price were trusted, a
        # shopper could ship for free - or for a negative amount.
        order = self._ready_for_delivery()
        self.api_write('/api/v1/checkout/delivery',
                       {'carrier_id': self.carrier_fixed.id, 'price': 0.0, 'amount': -50})
        order.invalidate_recordset()
        line = order.order_line.filtered('is_delivery')
        self.assertEqual(line.price_unit, self.carrier_fixed.rate_shipment(order)['price'])
        self.assertGreater(line.price_unit, 0.0)

    def test_an_unavailable_carrier_is_refused(self):
        # DENIAL. _match_address fails -> rate_shipment success=False.
        restricted = self.carrier_fixed.copy({
            'name': 'Belgium only',
            'country_ids': [(6, 0, [self.env.ref('base.be').id])],
        })
        self._ready_for_delivery()
        response = self.api_write('/api/v1/checkout/delivery', {'carrier_id': restricted.id})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'carrier_unavailable')

    def test_changing_the_carrier_cancels_a_pending_transaction(self):
        order = self._ready_for_delivery()
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        order.invalidate_recordset()
        tx = self.env['payment.transaction'].sudo().create({
            'provider_id': self.provider.id,
            'payment_method_id': self.payment_method.id,
            'amount': order.amount_total,
            'currency_id': order.currency_id.id,
            'partner_id': order.partner_id.id,
            'provider_reference': 'pi_carrier_stale',
            'sale_order_ids': [(6, 0, order.ids)],
        })
        tx._set_pending()
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_rule.id})
        self.assertEqual(tx.state, 'cancel')

    def test_reselecting_does_not_stack_delivery_lines(self):
        order = self._ready_for_delivery()
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_rule.id})
        order.invalidate_recordset()
        self.assertEqual(len(order.order_line.filtered('is_delivery')), 1,
                         "set_delivery_line must replace, not append")
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutDelivery --stop-after-init
```
Expected: FAIL — routes missing.

- [ ] **Step 3: Write the carrier model method**

`odoo-addon/website_api/models/delivery_carrier.py`:

```python
from odoo import models


class DeliveryCarrier(models.Model):
    _inherit = 'delivery.carrier'

    def _website_api_available_for(self, order):
        """Rate every candidate carrier for this order. Odoo's prices only.

        Two details from delivery/models/delivery_carrier.py that matter:

        - rate_shipment returns BOTH 'price' (what we charge, after free-over
          zeroing at :339-347) and 'carrier_price' (the pre-free-over amount).
          We surface both so the UI can render "Free (was 9.00)" without doing
          any arithmetic of its own.

        - free_over is a BOOLEAN and the threshold is the separate `amount`
          field; free-over is skipped entirely for delivery_type='base_on_rule'.
          We do not reimplement any of that - we just report what Odoo returned.
        """
        candidates = self.search([
            ('website_id', 'in', (False, order.website_id.id)),
            ('company_id', 'in', (False, order.company_id.id)),
        ])
        candidates.mapped('price_rule_ids')  # single prefetch before the rating loop

        methods = []
        for carrier in candidates:
            rate = carrier.rate_shipment(order)
            if not rate.get('success'):
                continue
            methods.append({
                'carrier_id': carrier.id,
                'name': carrier.name,
                'price': rate['price'],
                'undiscounted_price': rate.get('carrier_price', rate['price']),
                'free_applied': rate.get('carrier_price', rate['price']) != rate['price'],
                'currency': order.currency_id.name,
                'warning': rate.get('warning_message') or '',
            })
        return methods
```

`models/__init__.py` — append `from . import delivery_carrier`.

- [ ] **Step 4: Add the routes**

Append to `controllers/checkout.py`:

```python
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
        carrier = request.env['delivery.carrier'].sudo().browse(carrier_id).exists()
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
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutDelivery --stop-after-init
```
Expected: 8 tests, 0 failures.

- [ ] **Step 6: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: Odoo-rated delivery methods and carrier selection"
```

---

## Task 9: `POST /api/v1/checkout/transaction` — idempotent tx creation

**Files:**
- Modify: `odoo-addon/website_api/controllers/checkout.py`
- Test: `odoo-addon/website_api/tests/test_checkout.py` (append)

- [ ] **Step 1: Write the failing test**

```python
class TestCheckoutTransaction(CheckoutCommon):

    def _ready_to_pay(self):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        return self.env['sale.order'].browse(cart['id']).sudo()

    def test_transaction_amount_is_re_read_from_the_order(self):
        order = self._ready_to_pay()
        response = self.api_write('/api/v1/checkout/transaction',
                                  {'provider_reference': 'pi_1', 'amount': 1})
        self.assertEqual(response.status_code, 200, response.text)
        data = self.json_of(response)['data']['transaction']

        tx = self.env['payment.transaction'].sudo().search(
            [('provider_reference', '=', 'pi_1')])
        self.assertEqual(len(tx), 1)
        order.invalidate_recordset()
        self.assertEqual(tx.amount, order.amount_total,
                         "the client-sent amount of 1 must have been ignored")
        self.assertEqual(data['amount'], order.amount_total)
        self.assertEqual(tx.state, 'pending')

    def test_provider_reference_is_never_returned_to_the_browser(self):
        self._ready_to_pay()
        response = self.api_write('/api/v1/checkout/transaction',
                                  {'provider_reference': 'pi_secret'})
        self.assertNotIn('pi_secret', response.text)

    def test_creating_twice_with_the_same_reference_is_idempotent(self):
        self._ready_to_pay()
        first = self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_dup'})
        second = self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_dup'})
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(
            self.json_of(first)['data']['transaction']['reference'],
            self.json_of(second)['data']['transaction']['reference'])
        self.assertEqual(
            len(self.env['payment.transaction'].sudo().search(
                [('provider_reference', '=', 'pi_dup')])), 1)

    def test_transaction_is_refused_when_the_order_is_not_ready(self):
        self.seed_cart()  # no contact, no address, no carrier
        response = self.api_write('/api/v1/checkout/transaction',
                                  {'provider_reference': 'pi_early'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'order_not_ready')

    def test_transaction_records_the_ref_in_the_session_ledger(self):
        order = self._ready_to_pay()
        self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_ledger'})
        # The confirmation endpoint authorizes on this ledger, not on the ref.
        response = self.api_get('/api/v1/checkout/order/%s' % order.name)
        self.assertEqual(response.status_code, 200, response.text)
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutTransaction --stop-after-init
```
Expected: FAIL — route missing.

- [ ] **Step 3: Write the route**

Append to `controllers/checkout.py`:

```python
SESSION_ORDER_REFS = 'website_api_order_refs'
PROVIDER_XMLID = 'website_api.payment_provider_stripe_api'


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


class CheckoutController(http.Controller):
    ...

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
            return success({'transaction': {
                'reference': existing.reference,
                'amount': existing.amount,
                'currency': existing.currency_id.name,
            }}, headers=NO_STORE)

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
        tx._set_pending()
        _remember_order_ref(order_sudo)

        # provider_reference is deliberately NOT in the response: it is the
        # Stripe intent id, and the browser has no use for it that the
        # client_secret does not already cover.
        return success({'transaction': {
            'reference': tx.reference,
            'amount': tx.amount,
            'currency': tx.currency_id.name,
        }}, headers=NO_STORE)
```

- [ ] **Step 4: Run the test to verify it passes**

The last test also needs Task 10's route; run the first four now and the fifth after Task 10.

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutTransaction --stop-after-init
```
Expected: 4 pass, `test_transaction_records_the_ref_in_the_session_ledger` fails until Task 10.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: idempotent payment transaction creation with server-side amount"
```

---

## Task 10: `GET /api/v1/checkout/order/<ref>` — confirmation truth

**Files:**
- Modify: `odoo-addon/website_api/controllers/checkout.py`
- Test: `odoo-addon/website_api/tests/test_checkout.py` (append)

- [ ] **Step 1: Write the failing test**

```python
class TestCheckoutOrderRead(CheckoutCommon):

    def _paid_ready_order(self):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        self.api_write('/api/v1/checkout/transaction', {'provider_reference': 'pi_read'})
        return self.env['sale.order'].browse(cart['id']).sudo()

    def test_order_read_reports_odoo_state(self):
        order = self._paid_ready_order()
        data = self.json_of(self.api_get('/api/v1/checkout/order/%s' % order.name))['data']['order']
        self.assertEqual(data['state'], 'draft')
        self.assertFalse(data['is_confirmed'])
        self.assertEqual(data['amount_total'], order.amount_total)

    def test_order_read_is_never_cached(self):
        order = self._paid_ready_order()
        response = self.api_get('/api/v1/checkout/order/%s' % order.name)
        self.assertEqual(response.headers.get('Cache-Control'), 'private, no-store')

    def test_a_foreign_reference_is_404_not_another_partners_totals(self):
        # DENIAL. Order names are sequential, so guessing one is trivial. The
        # session ledger, not the ref, is the authorization.
        other = self.env['sale.order'].sudo().create({
            'partner_id': self.env['res.partner'].sudo().create(
                {'name': 'Someone else', 'email': 'else@example.com'}).id,
        })
        self.addCleanup(other.unlink)
        self.seed_cart()
        response = self.api_get('/api/v1/checkout/order/%s' % other.name)
        self.assertEqual(response.status_code, 404)
        self.assertNotIn(str(other.amount_total), response.text)

    def test_an_unknown_reference_is_404(self):
        self.assertEqual(self.api_get('/api/v1/checkout/order/S99999999').status_code, 404)

    def test_a_logged_in_partner_can_read_their_own_order_without_the_ledger(self):
        user = self.env['res.users'].create({
            'name': 'Portal reader', 'login': 'reader@example.com',
            'email': 'reader@example.com', 'password': 'reader-password-1',
            'groups_id': [(6, 0, [self.env.ref('base.group_portal').id])],
        })
        self.addCleanup(lambda: (user.partner_id.unlink(), user.unlink()))
        order = self.env['sale.order'].sudo().create({'partner_id': user.partner_id.id})
        self.addCleanup(order.unlink)
        self.authenticate('reader@example.com', 'reader-password-1')
        response = self.api_get('/api/v1/checkout/order/%s' % order.name)
        self.assertEqual(response.status_code, 200, response.text)
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutOrderRead --stop-after-init
```
Expected: FAIL — route missing.

- [ ] **Step 3: Write the route**

Append to `controllers/checkout.py`:

```python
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
```

- [ ] **Step 4: Run both suites to verify they pass**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCheckoutOrderRead,/website_api:TestCheckoutTransaction --stop-after-init
```
Expected: 10 tests, 0 failures.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: session-scoped order confirmation read"
```

---

## Task 11: HMAC guard + settle endpoint — the only path that can confirm

This is the security core of the slice. Read the whole task before writing code.

**Files:**
- Create: `odoo-addon/website_api/utils/hmac_guard.py`, `odoo-addon/website_api/controllers/psp_internal.py`, `odoo-addon/website_api/models/payment_transaction.py`
- Modify: `utils/__init__.py`, `controllers/__init__.py`, `models/__init__.py`
- Test: `odoo-addon/website_api/tests/test_settle.py`

- [ ] **Step 1: Write the failing test**

```python
import hashlib
import hmac
import json
import time

from .common import CheckoutCommon

SECRET = 'test-settle-secret'


class TestSettle(CheckoutCommon):

    def _order_with_pending_tx(self, provider_reference='pi_settle'):
        cart = self.seed_cart()
        self.api_write('/api/v1/checkout/contact', {'email': 'ada@example.com'})
        self.api_write('/api/v1/checkout/address', dict(self.address_payload), method='PUT')
        self.api_write('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id})
        self.api_write('/api/v1/checkout/transaction',
                       {'provider_reference': provider_reference})
        order = self.env['sale.order'].browse(cart['id']).sudo()
        tx = self.env['payment.transaction'].sudo().search(
            [('provider_reference', '=', provider_reference)])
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

    # ---- happy path ------------------------------------------------------

    def test_settle_confirms_the_order_and_posts_one_payment(self):
        order, tx = self._order_with_pending_tx()
        response = self._settle(self._succeeded(order))
        self.assertEqual(response.status_code, 200, response.text)

        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertEqual(tx.state, 'done')
        self.assertEqual(order.state, 'sale')
        self.assertTrue(tx.payment_id, "no account.payment was created")
        self.assertEqual(tx.payment_id.state, 'paid')

    def test_settle_is_idempotent_under_webhook_replay(self):
        order, tx = self._order_with_pending_tx()
        self._settle(self._succeeded(order))
        second = self._settle(self._succeeded(order))          # same event_id
        self.assertEqual(second.status_code, 200, second.text)

        tx.invalidate_recordset()
        self.assertEqual(tx.state, 'done')
        self.assertEqual(
            len(self.env['account.payment'].sudo().search(
                [('payment_transaction_id', '=', tx.id)])), 1,
            "a replayed webhook posted a second payment")

    def test_a_distinct_event_for_the_same_intent_still_posts_only_one_payment(self):
        # Stripe can send payment_intent.succeeded twice with different event
        # ids. event_id de-dup does not cover that; Odoo's _update_state skip
        # and the `not tx.payment_id` guard do.
        order, tx = self._order_with_pending_tx()
        self._settle(self._succeeded(order, event_id='evt_a'))
        self._settle(self._succeeded(order, event_id='evt_b'))
        tx.invalidate_recordset()
        self.assertEqual(
            len(self.env['account.payment'].sudo().search(
                [('payment_transaction_id', '=', tx.id)])), 1)

    # ---- denials ---------------------------------------------------------

    def test_a_wrong_signature_is_refused_and_confirms_nothing(self):
        order, tx = self._order_with_pending_tx()
        response = self._settle(self._succeeded(order), secret='wrong-secret')
        self.assertEqual(response.status_code, 403)
        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertEqual(tx.state, 'pending')
        self.assertEqual(order.state, 'draft')

    def test_a_stale_timestamp_is_refused(self):
        order, _tx = self._order_with_pending_tx()
        response = self._settle(self._succeeded(order), timestamp=int(time.time()) - 3600)
        self.assertEqual(response.status_code, 403)

    def test_an_amount_mismatch_errors_the_transaction_and_does_not_confirm(self):
        order, tx = self._order_with_pending_tx()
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
        # _validate_amount cannot see this; our own guard must.
        order, tx = self._order_with_pending_tx()
        payload = self._succeeded(order)  # snapshot BEFORE editing
        order._cart_add(product_id=self.variant.id, quantity=1)
        order.invalidate_recordset()

        response = self._settle(payload)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.json_of(response)['error']['code'], 'amount_mismatch')
        order.invalidate_recordset()
        self.assertEqual(order.state, 'draft')

    def test_an_unknown_intent_is_404(self):
        order, _tx = self._order_with_pending_tx()
        payload = self._succeeded(order)
        payload['provider_reference'] = 'pi_never_created'
        self.assertEqual(self._settle(payload).status_code, 404)

    def test_a_failed_status_cancels_without_confirming(self):
        order, tx = self._order_with_pending_tx()
        payload = self._succeeded(order)
        payload['status'] = 'failed'
        response = self._settle(payload)
        self.assertEqual(response.status_code, 200, response.text)
        tx.invalidate_recordset()
        order.invalidate_recordset()
        self.assertIn(tx.state, ('cancel', 'error'))
        self.assertEqual(order.state, 'draft')

    def test_settle_does_not_require_the_csrf_token_or_a_cookie(self):
        # The webhook has no browser session. If this route were behind the CSRF
        # guard, no payment could ever settle.
        order, _tx = self._order_with_pending_tx()
        self.opener.cookies.clear()
        self.assertEqual(self._settle(self._succeeded(order)).status_code, 200)

    def test_no_browser_route_can_confirm_an_order(self):
        # CONFIRM AUTHORITY. Exercise every mutating checkout route with a
        # ready-to-pay order and assert none of them reaches state 'sale'.
        order, _tx = self._order_with_pending_tx('pi_authority')
        for path, payload, method in (
            ('/api/v1/checkout/contact', {'email': 'ada@example.com'}, 'POST'),
            ('/api/v1/checkout/address', dict(self.address_payload), 'PUT'),
            ('/api/v1/checkout/delivery', {'carrier_id': self.carrier_fixed.id}, 'POST'),
            ('/api/v1/checkout/transaction', {'provider_reference': 'pi_authority'}, 'POST'),
        ):
            self.api_write(path, payload, method=method)
            order.invalidate_recordset()
            self.assertEqual(order.state, 'draft',
                             "%s confirmed the order - only settle may do that" % path)
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestSettle --stop-after-init
```
Expected: FAIL — the settle route does not exist.

- [ ] **Step 3: Write the HMAC guard**

`odoo-addon/website_api/utils/hmac_guard.py`:

```python
"""Shared-secret authentication for the server-to-server settle route.

This route is deliberately exempt from the cookie/CSRF guard: the caller is the
Next.js webhook handler, which has no browser session and no CSRF cookie. The
exemption is safe ONLY because the signature check below is strictly stronger
than the thing it replaces.

Three independent conditions must hold:
  1. the signature matches HMAC-SHA256(secret, "<timestamp>.<raw body>")
  2. the timestamp is inside a short window
  3. the event id has not been claimed before (website_api.psp_event)

(1) alone is replayable forever. (1)+(2) is replayable inside the window.
(3) closes it, and lives in the database because Slice 5 runs multiple workers
and a process-local set would silently stop working there.

The signed payload includes the timestamp, not just the body: signing the body
alone would let an attacker who captured one request replace the timestamp
header and slide the window forward indefinitely.
"""

import hashlib
import hmac
import logging
import time

from odoo.http import request

from .response import ApiError

_logger = logging.getLogger(__name__)

SECRET_PARAM = 'website_api.psp_shared_secret'
SIGNATURE_HEADER = 'X-WebsiteApi-Signature'
TIMESTAMP_HEADER = 'X-WebsiteApi-Timestamp'

# Generous enough for clock skew between two processes, short enough that a
# captured request is useless by the time it could be replayed manually.
TOLERANCE_SECONDS = 300


def verify_settle_signature():
    """Authenticate the caller and return the raw body. Raises ApiError on failure."""
    raw = request.httprequest.get_data()
    secret = request.env['ir.config_parameter'].sudo().get_param(SECRET_PARAM)
    if not secret:
        # Fail CLOSED. An unset secret must never mean "accept everything" -
        # that would leave a misconfigured deployment with a public endpoint
        # that confirms orders.
        _logger.error("website_api: %s is not configured; refusing settle", SECRET_PARAM)
        raise ApiError(503, 'not_configured', 'Settlement is not configured')

    signature = request.httprequest.headers.get(SIGNATURE_HEADER) or ''
    timestamp = request.httprequest.headers.get(TIMESTAMP_HEADER) or ''
    try:
        age = abs(time.time() - int(timestamp))
    except (TypeError, ValueError):
        raise ApiError(403, 'bad_signature', 'Invalid signature')
    if age > TOLERANCE_SECONDS:
        raise ApiError(403, 'bad_signature', 'Invalid signature')

    expected = hmac.new(
        secret.encode(), timestamp.encode() + b'.' + raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        # One message for every failure mode, so the endpoint cannot be used as
        # an oracle for which part of the credential was wrong.
        raise ApiError(403, 'bad_signature', 'Invalid signature')
    return raw
```

`utils/__init__.py` — insert `from . import hmac_guard` before `auth_guard`.

- [ ] **Step 4: Write the transaction model extension**

`odoo-addon/website_api/models/payment_transaction.py`:

```python
import logging

from odoo import models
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

    def _extract_reference(self, provider_code, payment_data):
        if provider_code != 'stripe_api':
            return super()._extract_reference(provider_code, payment_data)
        return payment_data.get('reference')

    def _extract_amount_data(self, payment_data):
        if self.provider_code != 'stripe_api':
            return super()._extract_amount_data(payment_data)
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
```

`models/__init__.py` — append `from . import payment_transaction`.

- [ ] **Step 5: Write the settle controller**

`odoo-addon/website_api/controllers/psp_internal.py`:

```python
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
            payload = json.loads(raw)
            response = self._settle(payload, raw)
            request.env.cr.flush()
            return response
        except Exception as exc:  # noqa: BLE001 - deliberate boundary
            status, code, message = map_exception(exc)
            if status >= 500:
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
            # so the caller gets a 200 and stops retrying.
            return self._state_response(tx, settled=tx.state == 'done')

        if payload.get('status') == 'succeeded' and not tx._website_api_check_order_amount():
            tx._set_error("The order total changed after this payment was started.")
            raise ApiError(422, 'amount_mismatch',
                           'The order total no longer matches the payment')

        # _process runs _validate_amount (which _set_error's on a mismatch and
        # leaves state != done) and then _apply_updates.
        tx._process('stripe_api', dict(payload, reference=tx.reference))

        if tx.state == 'error':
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
```

`controllers/__init__.py` — append `from . import psp_internal`.

- [ ] **Step 6: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestSettle --stop-after-init
```
Expected: 11 tests, 0 failures.

- [ ] **Step 7: Mutation-test the three security controls**

Each of these must turn a green test red. Restore the code after each.

1. Replace `hmac.compare_digest(expected, signature)` with `True` → `test_a_wrong_signature_is_refused_and_confirms_nothing` must fail.
2. Make `_claim` always return `True` → `test_settle_is_idempotent_under_webhook_replay` must fail.
3. Make `_website_api_check_order_amount` always return `True` → `test_an_order_edited_after_the_intent_is_refused` must fail.

If any of them stays green, the test is asserting something other than what it claims — fix the test, not the assertion.

- [ ] **Step 8: Commit**

```bash
git add odoo-addon/website_api && git commit -m "feat: HMAC-authenticated settle endpoint as the sole confirm authority"
```

---

## Task 12: PSP driver seam and signature verification (Next.js)

**Files:**
- Create: `nextjs-app/lib/psp/types.ts`, `signature.ts`, `stripe.ts`, `fake.ts`, `index.ts`
- Test: `nextjs-app/lib/psp/signature.test.ts` (run with `node --test`)

- [ ] **Step 1: Write the failing test**

`nextjs-app/lib/psp/signature.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

import { signPayload, verifySignature } from './signature';

const SECRET = 'whsec_test';

test('a payload signed with the secret verifies', () => {
  const body = '{"id":"evt_1"}';
  const header = signPayload(body, SECRET, 1_700_000_000);
  assert.equal(verifySignature(body, header, SECRET, 1_700_000_000), true);
});

test('a tampered body does not verify', () => {
  const header = signPayload('{"amount":100}', SECRET, 1_700_000_000);
  assert.equal(verifySignature('{"amount":999}', header, SECRET, 1_700_000_000), false);
});

test('a wrong secret does not verify', () => {
  const body = '{"id":"evt_1"}';
  const header = signPayload(body, SECRET, 1_700_000_000);
  assert.equal(verifySignature(body, header, 'whsec_other', 1_700_000_000), false);
});

test('a stale timestamp does not verify', () => {
  const body = '{"id":"evt_1"}';
  const header = signPayload(body, SECRET, 1_700_000_000);
  // 10 minutes later, tolerance is 5.
  assert.equal(verifySignature(body, header, SECRET, 1_700_000_600), false);
});

test('a malformed header does not verify', () => {
  for (const header of ['', 'garbage', 't=abc,v1=', 'v1=deadbeef']) {
    assert.equal(verifySignature('{}', header, SECRET, 1_700_000_000), false, header);
  }
});
```

- [ ] **Step 2: Run it to verify it fails**

```bash
cd nextjs-app && npx tsx --test lib/psp/signature.test.ts
```
Expected: FAIL — cannot resolve `./signature`.

- [ ] **Step 3: Write the signature module**

`nextjs-app/lib/psp/signature.ts`:

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Stripe's webhook signature scheme, implemented directly.
 *
 * Header shape: `t=<unix seconds>,v1=<hex hmac sha256>` where the signed
 * payload is `${timestamp}.${rawBody}`. This is Stripe's documented format, so
 * a real Stripe webhook verifies against this code unchanged.
 *
 * Why not the `stripe` npm package: taking the dependency buys us
 * `constructEvent` and nothing else we need, while the fake driver has to
 * produce signatures the same verifier accepts. Owning ~30 lines here means the
 * offline test suite exercises the SAME verifier that runs in production,
 * rather than a stub that could drift from it.
 */

const TOLERANCE_SECONDS = 300;

export function signPayload(body: string, secret: string, timestamp: number): string {
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

export function verifySignature(
  body: string,
  header: string,
  secret: string,
  now: number = Math.floor(Date.now() / 1000),
): boolean {
  const parts = new Map(
    (header ?? '')
      .split(',')
      .map((part) => part.split('=', 2))
      .filter((pair): pair is [string, string] => pair.length === 2),
  );

  const timestamp = Number(parts.get('t'));
  const provided = parts.get('v1');
  if (!Number.isInteger(timestamp) || !provided) return false;
  if (Math.abs(now - timestamp) > TOLERANCE_SECONDS) return false;

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');

  // Both are fixed-length hex, so a length check before timingSafeEqual cannot
  // leak anything the caller does not already control.
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
```

- [ ] **Step 4: Write the driver interface and drivers**

`nextjs-app/lib/psp/types.ts`:

```ts
export interface CreatedIntent {
  /** Opaque handle the browser needs to complete the payment. */
  clientSecret: string;
  /** The PSP's own identifier for this intent. NEVER sent to the browser. */
  providerReference: string;
}

export interface PspEvent {
  id: string;
  type: 'payment_intent.succeeded' | 'payment_intent.payment_failed' | 'payment_intent.canceled';
  providerReference: string;
  capturedAmountMinor: number;
  capturedCurrency: string;
}

export interface PspDriver {
  readonly name: 'stripe' | 'fake';
  /**
   * @param amountMinor integer minor units, computed by ODOO. Never derived here.
   */
  createIntent(args: {
    amountMinor: number;
    currency: string;
    orderRef: string;
    txReference: string;
  }): Promise<CreatedIntent>;
  /** Verify and parse a webhook delivery. Returns null when the signature fails. */
  parseWebhook(rawBody: string, signatureHeader: string): PspEvent | null;
  /** Public config the browser needs to render the payment UI. */
  publicConfig(): Record<string, string>;
}
```

`nextjs-app/lib/psp/stripe.ts`:

```ts
import { verifySignature } from './signature';
import type { CreatedIntent, PspDriver, PspEvent } from './types';

const API = 'https://api.stripe.com/v1';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required when PSP_DRIVER=stripe`);
  return value;
}

export const stripeDriver: PspDriver = {
  name: 'stripe',

  async createIntent({ amountMinor, currency, orderRef, txReference }): Promise<CreatedIntent> {
    // Form-encoded is what Stripe's own SDK sends; using fetch directly avoids
    // the dependency without changing a byte on the wire.
    const body = new URLSearchParams({
      amount: String(amountMinor),
      currency: currency.toLowerCase(),
      'automatic_payment_methods[enabled]': 'true',
      'metadata[order_ref]': orderRef,
      'metadata[tx_reference]': txReference,
    });

    const response = await fetch(`${API}/payment_intents`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${requiredEnv('STRIPE_SECRET_KEY')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        // Stripe de-duplicates retries on this key. The tx reference is unique
        // per order attempt, so a retried create cannot double-charge.
        'Idempotency-Key': txReference,
      },
      body,
    });

    if (!response.ok) {
      throw new Error(`stripe: create intent failed (${response.status})`);
    }
    const intent = (await response.json()) as { id: string; client_secret: string };
    return { clientSecret: intent.client_secret, providerReference: intent.id };
  },

  parseWebhook(rawBody, signatureHeader) {
    if (!verifySignature(rawBody, signatureHeader, requiredEnv('STRIPE_WEBHOOK_SECRET'))) {
      return null;
    }
    const event = JSON.parse(rawBody) as {
      id: string;
      type: PspEvent['type'];
      data: { object: { id: string; amount_received?: number; amount?: number; currency: string } };
    };
    const intent = event.data.object;
    return {
      id: event.id,
      type: event.type,
      providerReference: intent.id,
      // amount_received is what actually settled; amount is the requested
      // figure and is only a fallback for the failure events.
      capturedAmountMinor: intent.amount_received ?? intent.amount ?? 0,
      capturedCurrency: intent.currency.toUpperCase(),
    };
  },

  publicConfig() {
    return { publishableKey: requiredEnv('STRIPE_PUBLISHABLE_KEY') };
  },
};
```

`nextjs-app/lib/psp/fake.ts`:

```ts
import { randomUUID } from 'node:crypto';

import { verifySignature } from './signature';
import type { CreatedIntent, PspDriver, PspEvent } from './types';

/**
 * Offline driver for development and the e2e gate.
 *
 * It is NOT a stub of the verification path: it signs its events with the same
 * signPayload/verifySignature pair the Stripe driver uses, so the webhook route
 * runs its real signature check in tests. What it fakes is only the network
 * round-trip to the PSP and the hosted card form.
 *
 * Enabled by default; PSP_DRIVER=stripe selects the real one.
 */
export const fakeDriver: PspDriver = {
  name: 'fake',

  async createIntent({ orderRef }): Promise<CreatedIntent> {
    const id = `pi_fake_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    return { clientSecret: `${id}_secret_${orderRef}`, providerReference: id };
  },

  parseWebhook(rawBody, signatureHeader) {
    const secret = process.env.PSP_WEBHOOK_SECRET ?? 'whsec_fake';
    if (!verifySignature(rawBody, signatureHeader, secret)) return null;
    return JSON.parse(rawBody) as PspEvent;
  },

  publicConfig() {
    return { driver: 'fake' };
  },
};
```

`nextjs-app/lib/psp/index.ts`:

```ts
import { fakeDriver } from './fake';
import { stripeDriver } from './stripe';
import type { PspDriver } from './types';

export function psp(): PspDriver {
  return process.env.PSP_DRIVER === 'stripe' ? stripeDriver : fakeDriver;
}

export * from './types';
```

- [ ] **Step 5: Run the test to verify it passes**

```bash
cd nextjs-app && npx tsx --test lib/psp/signature.test.ts
```
Expected: 5 tests, 0 failures.

- [ ] **Step 6: Commit**

```bash
git add nextjs-app/lib/psp && git commit -m "feat: PSP driver seam with a real Stripe-scheme signature verifier"
```

---

## Task 13: `create-intent` and `webhook` route handlers

**Files:**
- Create: `nextjs-app/lib/odooSettle.ts`, `nextjs-app/app/api/psp/create-intent/route.ts`, `nextjs-app/app/api/psp/webhook/route.ts`, `nextjs-app/app/api/psp/fake-confirm/route.ts`
- Modify: `nextjs-app/.env.example`

- [ ] **Step 1: Write the settle client**

`nextjs-app/lib/odooSettle.ts`:

```ts
import { createHmac } from 'node:crypto';

import type { PspEvent } from './psp';

const STATUS_BY_EVENT: Record<PspEvent['type'], 'succeeded' | 'failed' | 'canceled'> = {
  'payment_intent.succeeded': 'succeeded',
  'payment_intent.payment_failed': 'failed',
  'payment_intent.canceled': 'canceled',
};

/**
 * Call Odoo's settle endpoint server-to-server.
 *
 * A SECOND, independent secret: Stripe's signing secret proves the event came
 * from the PSP, this one proves the settle call came from our own tier. One
 * compromised secret must not be enough to confirm an order.
 *
 * The signed payload is `${timestamp}.${body}`, matching utils/hmac_guard.py.
 */
export async function settle(event: PspEvent): Promise<{ ok: boolean; status: number }> {
  const secret = process.env.PSP_SHARED_SECRET;
  const base = process.env.ODOO_BASE_URL;
  if (!secret || !base) throw new Error('PSP_SHARED_SECRET and ODOO_BASE_URL are required');

  const body = JSON.stringify({
    event_id: event.id,
    provider_reference: event.providerReference,
    status: STATUS_BY_EVENT[event.type],
    // Passed through verbatim. Odoo converts minor -> major with its own
    // currency helper; doing it here would be money arithmetic in TypeScript.
    captured_amount_minor: event.capturedAmountMinor,
    captured_currency: event.capturedCurrency,
  });

  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

  const response = await fetch(`${base}/api/v1/internal/psp/settle`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-WebsiteApi-Timestamp': timestamp,
      'X-WebsiteApi-Signature': signature,
    },
    body,
    cache: 'no-store',
  });

  return { ok: response.ok, status: response.status };
}
```

- [ ] **Step 2: Write the create-intent route**

`nextjs-app/app/api/psp/create-intent/route.ts`:

```ts
import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';

import { psp } from '@/lib/psp';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

/**
 * The amount authority.
 *
 * The browser posts NOTHING that influences the charge. We read the total from
 * Odoo with the caller's own session cookie (so record rules apply and the
 * total is theirs), create the intent for that amount, and register the
 * transaction in Odoo - which re-reads amount_total a second time.
 */
export async function POST(): Promise<NextResponse> {
  const base = process.env.ODOO_BASE_URL;
  if (!base) return NextResponse.json({ error: 'not_configured' }, { status: 503 });

  // Forward the session cookie AND the CSRF token: the transaction endpoint is
  // a normal mutating route behind the double-submit guard, and this request
  // originates from the allowlisted Next origin, so the guard passes normally.
  // It is satisfied, not exempted.
  const jar = await cookies();
  const cookieHeader = jar.getAll().map((c) => `${c.name}=${c.value}`).join('; ');
  const csrf = jar.get('csrf_token')?.value ?? '';
  const origin = (await headers()).get('origin') ?? '';

  const summaryResponse = await fetch(`${base}/api/v1/checkout/summary`, {
    headers: { cookie: cookieHeader, origin },
    cache: 'no-store',
  });
  if (!summaryResponse.ok) {
    return NextResponse.json({ error: 'no_cart' }, { status: summaryResponse.status });
  }
  const { data } = await summaryResponse.json();
  const summary = data.summary;
  if (!summary.steps.ready_to_pay) {
    return NextResponse.json({ error: 'order_not_ready' }, { status: 422 });
  }

  const intent = await psp().createIntent({
    amountMinor: summary.amount_total_minor,
    currency: summary.currency,
    orderRef: summary.order_ref,
    txReference: summary.order_ref,
  });

  const txResponse = await fetch(`${base}/api/v1/checkout/transaction`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      cookie: cookieHeader,
      origin,
      'X-CSRF-Token': csrf,
    },
    body: JSON.stringify({ provider_reference: intent.providerReference }),
    cache: 'no-store',
  });
  if (!txResponse.ok) {
    return NextResponse.json({ error: 'transaction_failed' }, { status: txResponse.status });
  }

  // providerReference stays server-side.
  return NextResponse.json(
    { clientSecret: intent.clientSecret, orderRef: summary.order_ref, config: psp().publicConfig() },
    { headers: NO_STORE },
  );
}
```

- [ ] **Step 3: Write the webhook route**

`nextjs-app/app/api/psp/webhook/route.ts`:

```ts
import { NextResponse } from 'next/server';

import { psp } from '@/lib/psp';
import { settle } from '@/lib/odooSettle';

// No cookie, no CSRF, no session. Authenticated solely by the PSP signature.
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  // MUST be the raw text. Parsing to JSON and re-serialising would reorder keys
  // and change whitespace, and the signature covers the exact bytes.
  const rawBody = await request.text();
  const signature =
    request.headers.get('stripe-signature') ?? request.headers.get('psp-signature') ?? '';

  const event = psp().parseWebhook(rawBody, signature);
  if (!event) {
    // 400, and nothing else happens. A forged event must not reach Odoo.
    return NextResponse.json({ error: 'bad_signature' }, { status: 400 });
  }

  const result = await settle(event);
  if (!result.ok) {
    // Non-200 on purpose: the PSP retries, which is our only recovery path
    // until Slice 5 lands the durable reconciliation outbox. Returning 200 here
    // would silently drop a captured payment.
    return NextResponse.json({ error: 'settle_failed' }, { status: 502 });
  }
  return NextResponse.json({ received: true });
}
```

- [ ] **Step 4: Write the fake-confirm route**

`nextjs-app/app/api/psp/fake-confirm/route.ts`:

```ts
import { NextResponse } from 'next/server';

import { signPayload } from '@/lib/psp/signature';

/**
 * Stands in for "the customer completed payment at the PSP".
 *
 * Only reachable when PSP_DRIVER is not `stripe`. It emits a properly signed
 * webhook to our own /api/psp/webhook, so the e2e flow exercises the real
 * signature verification, the real settle HMAC and the real Odoo confirm path -
 * everything except the card form and the network hop to Stripe.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (process.env.PSP_DRIVER === 'stripe') {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const { providerReference, amountMinor, currency, outcome } = await request.json();
  const body = JSON.stringify({
    id: `evt_fake_${Date.now()}_${providerReference}`,
    type:
      outcome === 'fail' ? 'payment_intent.payment_failed' : 'payment_intent.succeeded',
    providerReference,
    capturedAmountMinor: amountMinor,
    capturedCurrency: currency,
  });

  const secret = process.env.PSP_WEBHOOK_SECRET ?? 'whsec_fake';
  const signature = signPayload(body, secret, Math.floor(Date.now() / 1000));

  const origin = new URL(request.url).origin;
  const response = await fetch(`${origin}/api/psp/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'psp-signature': signature },
    body,
    cache: 'no-store',
  });

  return NextResponse.json({ delivered: response.ok }, { status: response.ok ? 200 : 502 });
}
```

- [ ] **Step 5: Document the environment**

Append to `nextjs-app/.env.example`:

```
# --- PSP (Slice 3) ---
# `fake` (default) runs entirely offline and is what the e2e suite uses.
# `stripe` requires the three STRIPE_* values below.
PSP_DRIVER=fake
# Shared secret for the Next -> Odoo settle call. Must equal the Odoo config
# parameter website_api.psp_shared_secret.
PSP_SHARED_SECRET=change-me
# Signing secret for the fake driver's webhooks. Ignored when PSP_DRIVER=stripe.
PSP_WEBHOOK_SECRET=whsec_fake
# STRIPE_SECRET_KEY=sk_test_...
# STRIPE_PUBLISHABLE_KEY=pk_test_...
# STRIPE_WEBHOOK_SECRET=whsec_...
```

- [ ] **Step 6: Type-check and lint**

```bash
cd nextjs-app && npx tsc --noEmit && npm run lint
```
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add nextjs-app && git commit -m "feat: create-intent and signature-verified webhook route handlers"
```

---

## Task 14: Checkout UI

**Files:**
- Create: `nextjs-app/lib/checkout.ts`, `nextjs-app/app/checkout/page.tsx`, `nextjs-app/app/checkout/confirmation/page.tsx`, `nextjs-app/components/checkout/{CheckoutFlow,ContactStep,AddressStep,DeliveryStep,PaymentStep,CheckoutSummary,ConfirmationPoller}.tsx`

- [ ] **Step 1: Write the typed client**

`nextjs-app/lib/checkout.ts` — mirror the shape of `lib/cart.ts` (same `csrfToken()`, `cache: 'no-store'`, `credentials: 'same-origin'` conventions). Types:

```ts
export interface CheckoutSummary {
  order_id: number;
  order_ref: string;
  state: string;
  currency: string;
  amount_untaxed: number;
  amount_tax: number;
  amount_delivery: number;
  amount_total: number;
  amount_total_minor: number;
  lines: Array<{
    id: number; name: string; qty: number;
    price_unit: number; price_subtotal: number; price_total: number; is_delivery: boolean;
  }>;
  contact: { set: boolean; email: string; name: string };
  address: null | {
    name: string; street: string; street2: string; city: string;
    zip: string; state: string; country: string; country_id: number | null; phone: string;
  };
  carrier: null | { id: number; name: string };
  require_payment: boolean;
  steps: { contact: boolean; address: boolean; delivery: boolean; ready_to_pay: boolean };
}

export interface DeliveryMethod {
  carrier_id: number; name: string; price: number;
  undiscounted_price: number; free_applied: boolean; currency: string; warning: string;
}

export interface OrderState {
  ref: string; state: string; is_confirmed: boolean;
  amount_total: number; currency: string; amount_paid: number; is_paid: boolean;
}
```

Functions: `getSummary()`, `setContact(body)`, `setAddress(body)`, `getDeliveryMethods()`, `setDelivery(carrierId)`, `createIntent()`, `getOrderState(ref)`. Every mutating call sends `X-CSRF-Token` and returns the new `CheckoutSummary`, which **replaces** local state — the same authoritative-response pattern `CartProvider` uses.

- [ ] **Step 2: Write the step components**

`CheckoutFlow.tsx` holds the summary in state and renders the four steps plus `CheckoutSummary`. Rules every component must follow:

- **Every rendered money value comes from the summary the server just returned.** No `price * qty`, no `subtotal + tax`, no `toFixed` arithmetic on a computed value. Formatting a number Odoo returned is fine; deriving one is not.
- Inputs may be optimistic; **totals may not**.
- After every mutation, re-render from the returned summary.
- The login field pattern from Slice 2 applies to any free-form identifier: do not put `type="email"` on a field whose value need not be an email. The contact email field genuinely is an email, so `type="email"` is correct there.

`PaymentStep.tsx` branches on `config.driver`:

```tsx
// When PSP_DRIVER=stripe, load Stripe.js from js.stripe.com and mount the
// Payment Element - hosted fields, so the PAN never touches our origin
// (PCI SAQ-A). When the driver is `fake`, render a plain "Pay now" button that
// posts to /api/psp/fake-confirm. Both paths go through the same
// /api/psp/create-intent call, so the amount authority is identical.
```

`ConfirmationPoller.tsx`:

```tsx
'use client';

// Truth comes from Odoo, never from the PSP redirect. `?redirect_status=succeeded`
// in the URL is a UX hint we deliberately ignore: a spoofed redirect must not be
// able to render a success page for an unpaid order.
// Poll /api/v1/checkout/order/<ref> with backoff for ~60s, then show
// "we're still confirming your payment" rather than an error - the webhook may
// simply be slow, and telling a customer who has paid that something failed is
// worse than telling them to wait.
```

- [ ] **Step 3: Write the pages**

`app/checkout/page.tsx` and `app/checkout/confirmation/page.tsx` are thin shells rendering the client islands. Both set:

```ts
export const dynamic = 'force-dynamic';   // never ISR: fully per-customer
```

- [ ] **Step 4: Verify by hand**

Start Odoo and Next, walk the flow in a browser, and confirm the confirmation page shows "processing" until the fake confirm fires.

```bash
cd nextjs-app && npm run dev
```

- [ ] **Step 5: Type-check, lint, commit**

```bash
cd nextjs-app && npx tsc --noEmit && npm run lint
```

```bash
git add nextjs-app && git commit -m "feat: checkout flow, payment step and Odoo-truth confirmation page"
```

---

## Task 15: Nginx carve-outs

**Files:**
- Modify: `deploy/nginx.conf.example`

- [ ] **Step 1: Add the locations**

Insert **before** the generic `/api/` → Odoo location. Order is load-bearing: `^~` wins over a prefix match, but only if it is present.

```nginx
    # Slice 3. Next.js owns the PSP routes; the project rule already sends any
    # non-/api/v1/ path here, but the webhook needs its own settings and being
    # explicit stops a future edit from silently handing it to Odoo.
    location ^~ /api/psp/ {
        proxy_pass http://127.0.0.1:3100;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # The PSP signature covers the exact request bytes, so nothing may
        # rewrite or chunk the body on the way in.
        proxy_request_buffering off;
        proxy_http_version 1.1;

        # A settle round-trip confirms an order and posts a payment.
        proxy_read_timeout 30s;

        # Never cached, never rate-limited: dropping a webhook loses a payment.
        add_header Cache-Control "private, no-store" always;
    }

    # Defence in depth. The HMAC is the primary control, but nothing outside
    # this host has any business calling the settle endpoint directly.
    location ^~ /api/v1/internal/ {
        allow 127.0.0.1;
        deny all;
        proxy_pass http://127.0.0.1:8069;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
```

- [ ] **Step 2: Validate the syntax**

```bash
nginx -t -c "$(pwd)/deploy/nginx.conf.example" 2>&1 | tail -5
```
A missing `http {}` wrapper error is expected for a fragment; a *syntax* error is not.

- [ ] **Step 3: Commit**

```bash
git add deploy/nginx.conf.example && git commit -m "chore: nginx carve-outs for the PSP routes and internal settle"
```

---

## Task 16: Playwright e2e — the exit gate

**Files:**
- Create: `nextjs-app/e2e/checkout.spec.ts`
- Modify: `nextjs-app/e2e/odoo.ts`

- [ ] **Step 1: Extend the fixtures**

Add to `e2e/odoo.ts`: `createCarrier`, `deleteCarriers`, `getOrderState(ref)`, `deleteOrdersByPartnerEmail`, and a `setConfigParam` helper. Teardown order matters and is the same trap Slice 2 hit:

```ts
// Delete in this order or the database refuses the unlinks:
//   1. sale.order (order lines reference products; partner_id is required)
//   2. delivery.carrier (its product is referenced by delivery lines)
//   3. products
//   4. res.users, THEN res.partner - res.users _inherits res.partner and the
//      ORM's unlink does not follow the delegation, so dropping only the user
//      leaves one orphan contact per suite run.
// Confirmed orders cannot be unlinked at all: cancel them first
// (action_cancel), which is also what the settle path does to guest carts.
```

- [ ] **Step 2: Write the specs**

`nextjs-app/e2e/checkout.spec.ts`:

```ts
// 1.  Full guest path: cart -> contact -> address -> delivery -> pay ->
//     confirmation. Assert the confirmation shows PROCESSING before the
//     webhook, and only flips to confirmed after /api/psp/fake-confirm.
// 2.  Totals equal Odoo's: read /api/v1/checkout/summary through the API and
//     assert every number rendered on the page matches it exactly.
// 3.  Delivery changes the total: select the flat-rate carrier, assert the
//     grand total rose by the carrier price the API reported.
// 4.  DENIAL - redirect is not truth: navigate straight to
//     /checkout/confirmation?ref=<ref>&redirect_status=succeeded WITHOUT
//     firing the webhook. The page must show processing, never success.
// 5.  DENIAL - bad webhook signature: POST /api/psp/webhook with a garbage
//     signature -> 400, and the order is still `draft` afterwards.
// 6.  DENIAL - client cannot set the amount: POST /api/psp/create-intent with
//     {amount: 1} in the body; assert the created payment.transaction amount
//     equals the order total, not 1.
// 7.  Idempotency: fire the fake confirm twice; assert exactly one
//     account.payment exists for the transaction.
// 8.  DENIAL - CSRF: POST /api/v1/checkout/delivery with no token -> 403.
//     Positive control first: the same call WITH the token must succeed, or
//     the test proves nothing (a missing cookie yields the same 403).
// 9.  Routing: /api/psp/webhook reaches Next (not an Odoo 404) and
//     /api/v1/checkout/summary reaches Odoo, with no-store on both.
// 10. DENIAL - guest takeover: seed a portal user, then run the guest contact
//     step with that email; assert 409 and that the page asks the user to log in.
```

Follow the Slice 1b/2 conventions: **no `waitUntil: 'networkidle'`** (a `<Link>` in the root layout makes RSC prefetches that never settle), prefer explicit locator assertions, and pin `website_api.allowed_origins` / `website_api.psp_shared_secret` to the port Playwright actually started, restoring both in `afterAll`.

- [ ] **Step 3: Run the e2e suite**

```bash
cd nextjs-app && npm run test:e2e
```
Expected: the Slice 2 baseline of **22** plus the 10 new specs = **32 passing, 0 failures**.

- [ ] **Step 4: Mutation-test the four denial specs**

Each must fail when its control is removed, then be restored:

| Spec | Break this | 
|---|---|
| 5 — bad signature | make `verifySignature` return `true` |
| 6 — amount tamper | read the amount from the request body in `create-intent` |
| 4 — redirect is not truth | render success from `redirect_status` |
| 10 — guest takeover | remove the `user_ids` check |

A spec that stays green is testing something other than what its name claims.

- [ ] **Step 5: Commit**

```bash
git add nextjs-app/e2e && git commit -m "test: e2e checkout, payment and denial coverage"
```

---

## Task 17: Full-suite exit gate and documentation

- [ ] **Step 1: Run the whole Odoo suite with the server stopped**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init 2>&1 | tail -30
```
Expected: **128 (Slice 2 baseline) + ~50 new = ~178 tests, 0 failures.** Any failure is a bug to fix now, not a known issue to carry.

- [ ] **Step 2: Run the full e2e suite**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo.conf &
```
```bash
cd nextjs-app && npm run test:e2e
```
Expected: 32 passing.

- [ ] **Step 3: Update `CLAUDE.md`**

Add a "Checkout and payment (Slice 3)" section under the Odoo 19 gotchas recording, at minimum:

- `payment.transaction.payment_method_id` is **required** — seed and activate a `payment.method`.
- `_create_payment` needs a **chart of accounts**; this DB had none, and Odoo's auto-load hook silently does not arm when several modules are installed in one batch (`account/models/ir_module.py:64-84`, guarded by `len(self) == 1`).
- Odoo 19's provider pipeline is `_process(provider_code, payment_data)` → `_validate_amount` → `_apply_updates`; `_handle_notification_data` and `_finalize_post_processing` no longer exist.
- `_set_error(message)` is positional; `_set_done(*, state_message=…)` is keyword-only; the cancelled state key is `'cancel'`.
- `_update_state` is idempotent by design and returns only the records it transitioned, so a second `_set_done()` returns an **empty recordset** — never assert on its truthiness.
- The double-payment guard is at the **call site** (`account_payment/…:106-121`), not inside `_create_payment`.
- `delivery.carrier.free_over` is a **Boolean**; the threshold is the separate `amount` field, and free-over is skipped for `base_on_rule`.
- `rate_shipment` returns both `price` (charged) and `carrier_price` (pre-free-over).
- **Do not depend on `payment_stripe`** — it puts the PSP secret in Odoo and ships a second webhook controller that can confirm orders.
- Order names are sequential, so `GET /checkout/order/<ref>` authorizes on the session ledger, never the ref.

- [ ] **Step 4: Update the project memory**

Append a Slice 3 block to `memory/project_odoo_nextjs.md` in the style of the existing slice entries.

- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md && git commit -m "docs: record the Odoo 19 payment, delivery and accounting gotchas"
```

---

## Definition of done

- [ ] A guest and a logged-in customer both complete checkout end-to-end and land on a confirmed order with one posted `account.payment`.
- [ ] Delivery price comes from `rate_shipment` and reaches `amount_total` through `set_delivery_line`; both `fixed` and `base_on_rule` are covered.
- [ ] All five payment non-negotiables hold and are each covered by a test that fails when the control is removed:
  - amount from Odoo (re-read at summary, at tx creation, and at settle);
  - hosted fields / SAQ-A (Stripe driver) with the PAN never crossing our origin;
  - webhook-as-truth on a signature-authenticated, cookie/CSRF-exempt route;
  - Odoo records the payment idempotently on the intent id;
  - order state derived from Odoo, never from the PSP redirect.
- [ ] No browser-reachable route can call `action_confirm` — asserted, not assumed.
- [ ] Odoo suite green (~178) and Playwright green (32).
- [ ] Every denial test has been mutation-tested.

## Carried forward into Slice 5

- **Settle failure after capture** — money is captured but Odoo refuses (amount mismatch, deleted cart, DB error). v1 sets the tx to `error` and returns non-200 so the PSP retries; the durable reconciliation outbox + retry cron is Slice 5's.
- **Revalidation is still best-effort.** Per reconciliation §1 this slice fires **no** `order:<ref>` tag: the confirmation surface is `no-store` and polled, so there is no ISR entry to invalidate. If order confirmation is later made to reserve stock and change a cached PLP badge, that Slice 1 tag is what should fire.
- **Refunds, cancellations, partial captures and saved cards are v1.1.** No `payment.token`, no reversal path.
- **Invoices are not produced here** (reconciliation §3): checkout confirms the order and records the payment; `account.move` comes from standard Odoo back-office invoicing. Slice 5's `/portal/invoices` reads what that produces.
- **Multi-address, live carrier rates and pickup points** remain deferred; a live carrier API's `rate_shipment` can be slow or fail, which the synchronous rule-based path here does not have to handle.

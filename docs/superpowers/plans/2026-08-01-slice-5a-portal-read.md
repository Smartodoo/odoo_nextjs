# Slice 5a — Portal READ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A logged-in customer can view their own orders, quotations and invoices — and download the PDFs — through the Next.js frontend, with tenancy enforced entirely by Odoo's portal record rules.

**Architecture:** Five `@require_user` GET endpoints under `/api/v1/portal/*` that write **no** partner clause: `search()` runs as the authenticated user and Odoo's four portal `ir.rule`s AND themselves in. Detail and PDF routes collapse every denial to `404` so sequential document ids cannot be enumerated. The PDF route is the one place `sudo()` appears, confined to the *render* step and reached only after an as-user access check on that exact id. Next.js renders `/account/*` as force-dynamic server components forwarding the session cookie; nothing portal-related touches the ISR cache.

**Tech Stack:** Odoo 19 Community (`sale`, `account`, `ir.actions.report`), Next.js 16 App Router, Playwright.

---

## Scope note: why this is "5a" and not "Slice 5"

The Slice 5 spec (`docs/superpowers/specs/2026-07-31-slice-5-portal-productionize-design.md`) covers two independent subsystems: **portal read** (a feature) and **productionize** (ops: `odoo.conf` hardening, systemd, Redis `cacheHandler`, the durable revalidation outbox, `X-Request-Id` observability, deploy/CI/OpenAPI, secret-rotation runbooks).

Per `superpowers:writing-plans`' scope check, these get separate plans. Each must produce working, testable software on its own — and 5a does: the portal endpoints ship and pass the exit gate without a single ops change. Splitting also keeps the *testable* work from being blocked behind Redis and CI infrastructure that cannot be exercised on this development machine at all.

**Slice 5b (productionize) is NOT in this plan** and gets its own document. It covers spec §2 ops bullets, §3's outbox, §5's `/api/health`, §7's multi-worker audit, and §9's deploy/rotation runbooks.

## Corrections to the spec, applied here

These override the spec body. Each was verified against the Odoo 19 source in this workspace.

1. **Ordering and the cursor must agree.** Spec §5 says `order='date_order desc, id desc'` with a `?cursor=<last id>` keyset. That combination is **broken**: `id < cursor` does not mean "after the last row" under a `date_order`-first sort, so pages would silently drop and duplicate rows whenever two orders share a date. A compound cursor is the alternative and is more machinery than this volume justifies. **Resolution: order by `id desc` and cursor on `id`.** Document ids increase with creation, so `id desc` *is* newest-first for anything created in this system; the `date_order` value still ships in the payload for display.

2. **Line labels come from `line.name`, not `line.product_id.display_name`.** `website_sale/security/ir.model.access.csv:3` does grant `base.group_portal` read on `product.product`, but `website_sale` also carries `ir.rule`s scoping products to published ones. A customer who bought a product that was later unpublished would hit `AccessError` on the m2o traversal — and per the Slice 4 gotcha, **a many2one `.name` raises rather than filtering**, so that 403s the *entire* order detail. `line.name` is the line's own stored description, needs no cross-model read, and is exactly the text printed on the invoice. Task 6 tests this with an unpublished product.

3. **`check_access(operation)` is the Odoo 19 spelling** (`server/odoo/orm/models.py:4100`). `check_access_rights` / `check_access_rule` (`:4162`, `:4176`) are the deprecated 18.0 pair.

4. **Filenames are built from the whitelisted `name` field**, not `_get_report_base_filename()`. That method exists on both models (`sale_order.py:1952`, `account_move.py:6361`) but runs arbitrary field reads as whatever user calls it — a needless AccessError risk on a path whose whole point is to be predictable.

## Verified ground truth

Everything below was read from `/Users/hacenemeziani/Documents/github/odoo19` during planning. Do not "fix" these from memory.

| Fact | Location |
|---|---|
| `[('partner_id','child_of',[user.commercial_partner_id.id])]`, `perm_read=True`, `perm_create=False` — **and `perm_write=True`, `perm_unlink=True`** | `sale/security/ir_rules.xml:24-34` |
| `[('order_id.partner_id','child_of',[…])]` | `sale/security/ir_rules.xml:36-40` |
| `[('state','not in',('cancel','draft')), ('move_type','in',('out_invoice','out_refund','in_invoice','in_refund')), ('partner_id','child_of',[…])]` | `account/security/account_security.xml:247-252` |
| Invoice report action is group-gated to `account.group_account_invoice` / `group_account_readonly` | `account/views/account_report.xml:17` |
| Invoice report name `account.report_invoice_with_payments`; `attachment` field is **empty**, so rendering creates no `ir.attachment` | `account/views/account_report.xml:5-18` |
| Sale report name `sale.report_saleorder`; action has **no** `group_ids` | `sale/report/ir_actions_report.xml:4-13` |
| `_render_qweb_pdf(self, report_ref, res_ids=None, data=None)` | `base/models/ir_actions_report.py:1033` |
| `content_disposition(filename, disposition_type='attachment')` | `odoo/http.py:353` |
| `check_access(self, operation: str) -> None` | `odoo/orm/models.py:4100` |
| Portal read on `product.product` granted by `website_sale`, **not** by `product` | `website_sale/security/ir.model.access.csv:3` |

**Note the `perm_write=True` on `sale_order_rule_portal`.** Odoo's own rule lets a portal user write and unlink their own orders. Our "read-only portal" guarantee therefore comes from the *endpoint surface* — five GET routes and nothing else — not from the record rule. Do not add a portal write route casually; it would already be authorized.

## File structure

**Create:**
- `odoo-addon/website_api/utils/portal.py` — the as-user access check + four serializers. No `sudo()`, no partner clause.
- `odoo-addon/website_api/controllers/portal.py` — the five routes.
- `odoo-addon/website_api/tests/test_portal.py` — the denial matrix.
- `nextjs-app/lib/portal.ts` — typed client for the five endpoints.
- `nextjs-app/app/account/layout.tsx` — shared nav + 401 → login redirect.
- `nextjs-app/app/account/orders/page.tsx`, `nextjs-app/app/account/orders/[id]/page.tsx`
- `nextjs-app/app/account/quotations/page.tsx`
- `nextjs-app/app/account/invoices/page.tsx`, `nextjs-app/app/account/invoices/[id]/page.tsx`
- `nextjs-app/components/portal/DocumentTable.tsx` — the one table both lists render.
- `nextjs-app/e2e/portal.spec.ts`

**Modify:**
- `odoo-addon/website_api/utils/__init__.py` — import `portal` (before `auth_guard`, which must stay last).
- `odoo-addon/website_api/controllers/__init__.py` — import `portal`.
- `odoo-addon/website_api/tests/__init__.py` — import `test_portal`.
- `nextjs-app/e2e/odoo.ts` — fixture helpers for orders/invoices.
- `nextjs-app/components/SiteFooter.tsx` — an `/account/orders` link (`prefetch={false}`, per the layout-prefetch gotcha).
- `CLAUDE.md` and the roadmap — Task 9.

---

### Task 1: The as-user read helper

**Files:**
- Create: `odoo-addon/website_api/utils/portal.py`
- Modify: `odoo-addon/website_api/utils/__init__.py`
- Test: `odoo-addon/website_api/tests/test_portal.py`

- [ ] **Step 1: Write the failing test**

Create `odoo-addon/website_api/tests/test_portal.py`:

```python
"""Portal read endpoints — the tenancy boundary.

Every denial test here is paired with its POSITIVE twin against the same route.
A 404 that fires because the route is broken looks identical to a 404 that
fires because the record rule did its job; the pair is what tells them apart.

self.env.invalidate_all() before each request is load-bearing, not hygiene.
HttpCase shares ONE transaction and ONE ORM cache with the request under test,
so a record this class created is already cached and the route can read it
WITHOUT consulting record rules — which makes a denial test pass even with the
rule bypassed.
"""

from odoo.exceptions import AccessError
from odoo.tests import HttpCase, tagged

from ..utils.portal import read_own
from ..utils.response import ApiError


@tagged('post_install', '-at_install')
class TestPortalReadHelper(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.partner_a = cls.env['res.partner'].create({
            'name': 'Portal Read A', 'email': 'portal-read-a@example.com'})
        cls.partner_b = cls.env['res.partner'].create({
            'name': 'Portal Read B', 'email': 'portal-read-b@example.com'})
        portal_group = cls.env.ref('base.group_portal')
        cls.user_a = cls.env['res.users'].create({
            'name': 'Portal Read A', 'login': 'portal-read-a@example.com',
            'email': 'portal-read-a@example.com',
            'partner_id': cls.partner_a.id, 'group_ids': [(6, 0, [portal_group.id])]})
        cls.order_b = cls.env['sale.order'].create({'partner_id': cls.partner_b.id})

    def test_read_own_rejects_another_partners_record_as_404(self):
        model = self.env['sale.order'].with_user(self.user_a)
        with self.assertRaises(ApiError) as caught:
            read_own(model, self.order_b.id)
        self.assertEqual(caught.exception.status, 404)
        self.assertEqual(caught.exception.code, 'not_found')

    def test_read_own_reports_a_missing_id_identically(self):
        # Same answer for "does not exist" as for "not yours". Order names are
        # sequential (S00042), so any difference between the two is an oracle
        # for how many orders the business has.
        model = self.env['sale.order'].with_user(self.user_a)
        missing = self.order_b.id + 10_000_000
        with self.assertRaises(ApiError) as caught:
            read_own(model, missing)
        self.assertEqual(caught.exception.status, 404)
        self.assertEqual(caught.exception.code, 'not_found')

    def test_read_own_returns_an_owned_record(self):
        order_a = self.env['sale.order'].create({'partner_id': self.partner_a.id})
        model = self.env['sale.order'].with_user(self.user_a)
        self.assertEqual(read_own(model, order_a.id), order_a)

    def test_the_denial_is_not_vacuous(self):
        # Prove the rule is what refuses, by showing the raw ORM refuses too.
        # If this ever stops raising, the two tests above are measuring nothing.
        with self.assertRaises(AccessError):
            self.order_b.with_user(self.user_a).check_access('read')
```

Register it — append to `odoo-addon/website_api/tests/__init__.py`:

```python
from . import test_portal
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalReadHelper --stop-after-init
```

Expected: FAIL — `ImportError: cannot import name 'read_own' from '...utils.portal'` (the module does not exist).

- [ ] **Step 3: Write the implementation**

Create `odoo-addon/website_api/utils/portal.py`:

```python
"""Portal read projections and the as-user access check.

NOTHING here calls sudo(), and nothing filters by partner. Tenancy is Odoo's
four portal record rules, verified verbatim against this workspace's Odoo 19:

  sale.sale_order_rule_portal              sale/security/ir_rules.xml:24
  sale.sale_order_line_rule_portal         sale/security/ir_rules.xml:36
  account.account_invoice_rule_portal      account/security/account_security.xml:247
  account.account_invoice_line_rule_portal account/security/account_security.xml:254

Writing a partner_id clause here would create a SECOND, weaker copy of that
boundary. It would read as defence in depth while actually being the thing a
future refactor trusts INSTEAD of the rule - and unlike the rule, it would not
cover a query someone adds later.
"""

from odoo.exceptions import AccessError, MissingError

from .response import ApiError


def currency_code(currency):
    """ISO 4217 code (res.currency.name), never a symbol.

    The frontend formats with Intl.NumberFormat, which places the symbol and
    the separators per the reader's locale. Amounts themselves are Odoo's -
    nothing in TypeScript does arithmetic on them.
    """
    return currency.name or '' if currency else ''


def read_own(model, record_id):
    """Browse a record AS THE CALLER and collapse every denial to 404.

    Both AccessError ("exists, not yours") and MissingError ("gone") become the
    SAME 404. Answering 403 for the first would confirm the record exists;
    since sale.order names and ids are sequential, that turns the detail route
    into an enumeration oracle for the size of the customer base.

    check_access() is the Odoo 19 spelling (odoo/orm/models.py:4100). The
    trailing field read is not redundant: check_access authorizes the ids, and
    reading a stored field is what proves the row is still there.
    """
    record = model.browse(record_id)
    try:
        record.check_access('read')
        record.mapped('display_name')
    except (AccessError, MissingError) as exc:
        raise ApiError(404, 'not_found',
                       'The requested record does not exist') from exc
    return record
```

Add the import to `odoo-addon/website_api/utils/__init__.py`, **above** the `auth_guard` line (that one must stay last — it imports `context` and `response`):

```python
from . import portal
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalReadHelper --stop-after-init
```

Expected: `4 tests, 0 failed, 0 error(s)`.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/portal.py odoo-addon/website_api/utils/__init__.py odoo-addon/website_api/tests/test_portal.py odoo-addon/website_api/tests/__init__.py && git commit -m "feat: as-user portal read helper that hides existence behind 404"
```

---

### Task 2: Order and invoice serializers

**Files:**
- Modify: `odoo-addon/website_api/utils/portal.py`
- Test: `odoo-addon/website_api/tests/test_portal.py`

- [ ] **Step 1: Write the failing test**

Append to `odoo-addon/website_api/tests/test_portal.py`:

```python
from ..utils.portal import (
    serialize_invoice_detail,
    serialize_invoice_list_item,
    serialize_order_detail,
    serialize_order_list_item,
)


@tagged('post_install', '-at_install')
class TestPortalSerializers(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.partner = cls.env['res.partner'].create({
            'name': 'Serializer Partner', 'email': 'serializer@example.com'})
        cls.product = cls.env['product.product'].create({
            'name': 'Serializer Widget', 'list_price': 25.0})
        cls.order = cls.env['sale.order'].create({
            'partner_id': cls.partner.id,
            'order_line': [(0, 0, {
                'product_id': cls.product.id, 'product_uom_qty': 2})],
        })

    def test_order_list_item_carries_its_own_currency_code(self):
        payload = serialize_order_list_item(self.order)
        self.assertEqual(payload['currency'], self.order.currency_id.name)
        self.assertEqual(payload['amount_total'], self.order.amount_total)
        self.assertEqual(
            set(payload),
            {'id', 'name', 'state', 'date_order', 'amount_total', 'currency'})

    def test_order_detail_labels_lines_without_touching_the_product(self):
        # line.name, not product_id.display_name: the m2o traversal RAISES
        # AccessError for a portal user whose product was later unpublished,
        # which would 403 the whole order. See Task 6 for the end-to-end proof.
        payload = serialize_order_detail(self.order)
        line = payload['lines'][0]
        self.assertEqual(line['label'], self.order.order_line.name)
        self.assertNotIn('product_id', line)

    def test_order_detail_marks_section_and_note_lines(self):
        self.order.write({'order_line': [(0, 0, {
            'display_type': 'line_section', 'name': 'Phase one'})]})
        payload = serialize_order_detail(self.order)
        kinds = {line['display_type'] for line in payload['lines']}
        self.assertIn('line_section', kinds)
        self.assertIn(False, kinds)

    def test_invoice_list_item_reports_payment_state_and_residual(self):
        move = self.env['account.move'].create({
            'move_type': 'out_invoice', 'partner_id': self.partner.id})
        payload = serialize_invoice_list_item(move)
        self.assertEqual(payload['payment_state'], move.payment_state)
        self.assertEqual(payload['amount_residual'], move.amount_residual)
        self.assertEqual(payload['currency'], move.currency_id.name)

    def test_invoice_detail_serializes_a_null_date_as_none(self):
        # invoice_date is unset on a draft. .isoformat() on False raises, and
        # that would 500 the endpoint rather than render an empty cell.
        move = self.env['account.move'].create({
            'move_type': 'out_invoice', 'partner_id': self.partner.id})
        move.invoice_date = False
        self.assertIsNone(serialize_invoice_detail(move)['invoice_date'])
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalSerializers --stop-after-init
```

Expected: FAIL — `ImportError: cannot import name 'serialize_order_list_item'`.

- [ ] **Step 3: Write the implementation**

Append to `odoo-addon/website_api/utils/portal.py`:

```python
def _date(value):
    """Date/Datetime -> ISO string, or None. Odoo stores an unset date as False."""
    return value.isoformat() if value else None


def serialize_order_list_item(order):
    return {
        'id': order.id,
        'name': order.name,
        'state': order.state,
        'date_order': _date(order.date_order),
        'amount_total': order.amount_total,
        'currency': currency_code(order.currency_id),
    }


def _order_line(line):
    """Line projection that reads NOTHING outside sale.order.line.

    line.name is the line's own stored description - the text printed on the
    order - so it needs no product.product read. product_id.display_name would
    look richer and would raise AccessError for a portal user whose product was
    later unpublished (website_sale scopes products to published ones for
    group_portal), and a many2one traversal RAISES rather than filtering. That
    would turn one unpublished product into a 403 on the whole order.
    """
    return {
        'id': line.id,
        'label': line.name,
        'display_type': line.display_type,
        'quantity': line.product_uom_qty,
        'price_unit': line.price_unit,
        'price_subtotal': line.price_subtotal,
        'price_total': line.price_total,
    }


def serialize_order_detail(order):
    return {
        **serialize_order_list_item(order),
        'amount_untaxed': order.amount_untaxed,
        'amount_tax': order.amount_tax,
        'lines': [_order_line(line) for line in order.order_line],
    }


def serialize_invoice_list_item(move):
    return {
        'id': move.id,
        'name': move.name,
        'move_type': move.move_type,
        'state': move.state,
        'payment_state': move.payment_state,
        'invoice_date': _date(move.invoice_date),
        'invoice_date_due': _date(move.invoice_date_due),
        'amount_total': move.amount_total,
        'amount_residual': move.amount_residual,
        'currency': currency_code(move.currency_id),
    }


def _invoice_line(line):
    return {
        'id': line.id,
        'label': line.name,
        'display_type': line.display_type,
        'quantity': line.quantity,
        'price_unit': line.price_unit,
        'price_subtotal': line.price_subtotal,
        'price_total': line.price_total,
    }


def serialize_invoice_detail(move):
    return {
        **serialize_invoice_list_item(move),
        'amount_untaxed': move.amount_untaxed,
        'amount_tax': move.amount_tax,
        # invoice_line_ids is an x2many, so rule-excluded rows are FILTERED, not
        # raised on - the opposite of the m2o behaviour above.
        'lines': [_invoice_line(line) for line in move.invoice_line_ids],
    }
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalSerializers --stop-after-init
```

Expected: `5 tests, 0 failed, 0 error(s)`.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/portal.py odoo-addon/website_api/tests/test_portal.py && git commit -m "feat: portal document serializers that never traverse to product"
```

---

### Task 3: List endpoints — orders, quotations, invoices

**Files:**
- Create: `odoo-addon/website_api/controllers/portal.py`
- Modify: `odoo-addon/website_api/controllers/__init__.py`
- Test: `odoo-addon/website_api/tests/test_portal.py`

- [ ] **Step 1: Write the failing test**

Append to `odoo-addon/website_api/tests/test_portal.py`. This class is the fixture base for Tasks 3–5, so write it in full:

```python
import json


@tagged('post_install', '-at_install')
class TestPortalEndpoints(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        # account.payment/posted moves need a chart of accounts, and this
        # development database shipped without one (see CLAUDE.md). Load it
        # inside the test transaction when missing rather than skipping - a
        # skip would hide a real failure.
        cls.company = cls.env.company
        if not cls.company.chart_template:
            cls.env['account.chart.template'].try_loading(
                'generic_coa', cls.company, install_demo=False)

        portal_group = cls.env.ref('base.group_portal')

        def make_customer(tag):
            partner = cls.env['res.partner'].create({
                'name': f'Portal {tag}', 'email': f'portal-{tag}@example.com'})
            user = cls.env['res.users'].create({
                'name': f'Portal {tag}',
                'login': f'portal-{tag}@example.com',
                'email': f'portal-{tag}@example.com',
                'password': f'portal-{tag}-pw',
                'partner_id': partner.id,
                'group_ids': [(6, 0, [portal_group.id])],
            })
            return partner, user

        cls.partner_a, cls.user_a = make_customer('alpha')
        cls.partner_b, cls.user_b = make_customer('bravo')
        # A third customer with NO documents at all. If a list endpoint ever
        # sudo()s, this one starts seeing everybody's rows - which is the only
        # cheap way to catch that from the outside.
        cls.partner_c, cls.user_c = make_customer('charlie')

        cls.product = cls.env['product.product'].create({
            'name': 'Portal Widget', 'list_price': 40.0,
            'is_published': True, 'sale_ok': True})

        def make_order(partner, confirm):
            order = cls.env['sale.order'].create({
                'partner_id': partner.id,
                'order_line': [(0, 0, {
                    'product_id': cls.product.id, 'product_uom_qty': 3})],
            })
            if confirm:
                order.action_confirm()
            return order

        cls.order_a = make_order(cls.partner_a, confirm=True)
        cls.order_b = make_order(cls.partner_b, confirm=True)
        cls.quote_a = make_order(cls.partner_a, confirm=False)

        def make_invoice(partner, post):
            move = cls.env['account.move'].create({
                'move_type': 'out_invoice',
                'partner_id': partner.id,
                'invoice_date': '2026-07-01',
                'invoice_line_ids': [(0, 0, {
                    'name': 'Portal Widget',
                    'quantity': 1, 'price_unit': 40.0})],
            })
            if post:
                move.action_post()
            return move

        cls.invoice_a = make_invoice(cls.partner_a, post=True)
        cls.invoice_b = make_invoice(cls.partner_b, post=True)
        cls.draft_invoice_a = make_invoice(cls.partner_a, post=False)

    def get_as(self, login, password, path):
        """Authenticate, then GET. invalidate_all() before the request is what
        forces the route to consult record rules instead of this class's cache."""
        self.authenticate(login, password)
        self.env.invalidate_all()
        response = self.url_open(path)
        return response

    def json_as(self, login, password, path):
        response = self.get_as(login, password, path)
        return response.status_code, json.loads(response.content)

    # ---- positives (the twins that make the denials meaningful) ----

    def test_orders_list_returns_the_callers_confirmed_order(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw', '/api/v1/portal/orders')
        self.assertEqual(status, 200)
        ids = [item['id'] for item in body['data']['items']]
        self.assertIn(self.order_a.id, ids)

    def test_quotations_list_is_separate_from_orders(self):
        login, password = 'portal-alpha@example.com', 'portal-alpha-pw'
        _, orders = self.json_as(login, password, '/api/v1/portal/orders')
        _, quotes = self.json_as(login, password, '/api/v1/portal/quotations')
        order_ids = {item['id'] for item in orders['data']['items']}
        quote_ids = {item['id'] for item in quotes['data']['items']}
        self.assertIn(self.quote_a.id, quote_ids)
        self.assertNotIn(self.quote_a.id, order_ids)
        self.assertNotIn(self.order_a.id, quote_ids)

    def test_invoices_list_returns_the_callers_posted_invoice(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw', '/api/v1/portal/invoices')
        self.assertEqual(status, 200)
        ids = [item['id'] for item in body['data']['items']]
        self.assertIn(self.invoice_a.id, ids)

    # ---- denials ----

    def test_orders_list_omits_another_partners_order(self):
        _, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw', '/api/v1/portal/orders')
        ids = {item['id'] for item in body['data']['items']}
        self.assertNotIn(self.order_b.id, ids)

    def test_invoices_list_omits_another_partners_invoice(self):
        _, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw', '/api/v1/portal/invoices')
        ids = {item['id'] for item in body['data']['items']}
        self.assertNotIn(self.invoice_b.id, ids)

    def test_a_draft_invoice_is_invisible_to_its_own_owner(self):
        # account_invoice_rule_portal excludes draft/cancel. We deliberately do
        # NOT repeat that filter in our domain - this asserts the RULE is doing
        # it, so the test fails if someone "helpfully" adds our own copy and
        # then the rule changes.
        _, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw', '/api/v1/portal/invoices')
        ids = {item['id'] for item in body['data']['items']}
        self.assertNotIn(self.draft_invoice_a.id, ids)

    def test_a_customer_with_no_documents_sees_nothing(self):
        # The no-sudo canary. sudo() anywhere in the list path makes this fail
        # loudly with everyone else's rows.
        login, password = 'portal-charlie@example.com', 'portal-charlie-pw'
        for path in ('/api/v1/portal/orders', '/api/v1/portal/quotations',
                     '/api/v1/portal/invoices'):
            _, body = self.json_as(login, password, path)
            self.assertEqual(body['data']['items'], [], path)

    def test_every_portal_route_rejects_the_public_user(self):
        for path in ('/api/v1/portal/orders', '/api/v1/portal/quotations',
                     '/api/v1/portal/invoices',
                     f'/api/v1/portal/orders/{self.order_a.id}',
                     f'/api/v1/portal/invoices/{self.invoice_a.id}'):
            self.env.invalidate_all()
            response = self.url_open(path)
            self.assertEqual(response.status_code, 401, path)
            self.assertEqual(
                json.loads(response.content)['error']['code'], 'unauthorized', path)

    def test_portal_responses_are_never_cacheable(self):
        # A shared cache holding one of these is a cross-customer leak.
        response = self.get_as(
            'portal-alpha@example.com', 'portal-alpha-pw', '/api/v1/portal/orders')
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))

    def test_an_unknown_query_parameter_is_rejected(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            '/api/v1/portal/orders?partner_id=1')
        self.assertEqual(status, 422)
        self.assertEqual(body['error']['code'], 'invalid_filter')
        # partner_id in particular: accepting it would let the client name the
        # tenant, which is the whole thing the record rule exists to decide.
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints --stop-after-init
```

Expected: FAIL — every list assertion gets a 404 HTML page because the routes do not exist.

- [ ] **Step 3: Write the implementation**

Create `odoo-addon/website_api/controllers/portal.py`:

```python
"""Portal read endpoints.

Five GET routes and nothing else. Note that Odoo's own
sale.sale_order_rule_portal carries perm_write=True and perm_unlink=True
(sale/security/ir_rules.xml:29-31), so a portal user is ALREADY authorized to
modify their own orders through the ORM - the read-only guarantee here is the
absence of a write route, not the rule. Adding one is a bigger decision than it
looks.

save_session=False on every route: these are stateless reads, like the catalog.
It suppresses only the session WRITE, never the session read, so
request.env.user is still the real portal user and the record rules still
apply.
"""

from odoo import http
from odoo.http import content_disposition, request

from ..utils.auth_guard import api_endpoint, require_user
from ..utils.portal import (
    read_own,
    serialize_invoice_detail,
    serialize_invoice_list_item,
    serialize_order_detail,
    serialize_order_list_item,
)
from ..utils.query import PAGINATION_PARAMS, parse_pagination
from ..utils.response import ApiError, success

# Portal payloads are per-customer by definition. Vary: Cookie keeps a
# well-behaved shared cache from keying two customers to one entry even if
# no-store is ever relaxed.
NO_STORE = [('Cache-Control', 'private, no-store'), ('Vary', 'Cookie')]

CONFIRMED = [('state', '=', 'sale')]
QUOTATIONS = [('state', 'in', ('draft', 'sent'))]
CUSTOMER_MOVES = [('move_type', 'in', ('out_invoice', 'out_refund'))]

REPORTS = {
    'sale.order': 'sale.report_saleorder',
    'account.move': 'account.report_invoice_with_payments',
}


def _paginate(model, domain, serialize, params):
    """Keyset page, newest first.

    Ordered by id desc and cursored on id, NOT on date_order. The spec's
    date_order ordering with an id cursor silently drops and duplicates rows
    whenever two documents share a date, because `id < cursor` does not mean
    "after the last row" under that sort. Document ids increase with creation,
    so id desc IS newest-first here; date_order still ships for display.
    """
    unknown = sorted(set(params) - set(PAGINATION_PARAMS))
    if unknown:
        raise ApiError(422, 'invalid_filter', f"Unknown filter '{unknown[0]}'")

    limit, cursor = parse_pagination(params)
    if cursor:
        domain = domain + [('id', '<', cursor)]

    # No partner clause. The portal ir.rule is ANDed in by the ORM.
    records = model.search(domain, order='id desc', limit=limit)
    items = [serialize(record) for record in records]
    return success({
        'items': items,
        'next_cursor': items[-1]['id'] if len(items) == limit else None,
    }, headers=NO_STORE)


def _pdf(model_name, record_id, prefix):
    record = read_own(request.env[model_name], record_id)

    # sudo() appears ONCE in this slice, here, and only AFTER read_own has
    # authorized this exact id as this exact user. The invoice report action is
    # group-gated to account.group_account_invoice / group_account_readonly
    # (account/views/account_report.xml:17), which no portal user holds, so an
    # as-user render would refuse every legitimate download.
    #
    # Reordering these two statements re-opens cross-partner PDF leakage. The
    # foreign-id 404 test in test_portal.py is the only thing that would catch
    # it; do not delete that test.
    pdf, _ = request.env['ir.actions.report'].sudo()._render_qweb_pdf(
        REPORTS[model_name], res_ids=record.ids)

    # Built from the whitelisted name, not _get_report_base_filename(), which
    # reads arbitrary fields. account.move names contain '/' (INV/2026/0001).
    filename = f'{prefix}-{record.name or record.id}.pdf'.replace('/', '-')
    return request.make_response(pdf, headers=[
        ('Content-Type', 'application/pdf'),
        ('Content-Length', str(len(pdf))),
        ('Content-Disposition', content_disposition(filename)),
        ('Cache-Control', 'private, no-store'),
        ('Vary', 'Cookie'),
    ])


class PortalController(http.Controller):

    @http.route('/api/v1/portal/orders', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def orders(self, **params):
        return _paginate(request.env['sale.order'], CONFIRMED,
                         serialize_order_list_item, params)

    @http.route('/api/v1/portal/quotations', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def quotations(self, **params):
        return _paginate(request.env['sale.order'], QUOTATIONS,
                         serialize_order_list_item, params)

    @http.route('/api/v1/portal/invoices', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def invoices(self, **params):
        # No state filter: account_invoice_rule_portal already excludes
        # draft and cancel (account/security/account_security.xml:250).
        # Repeating it here would make the rule look optional.
        return _paginate(request.env['account.move'], CUSTOMER_MOVES,
                         serialize_invoice_list_item, params)
```

Append to `odoo-addon/website_api/controllers/__init__.py`:

```python
from . import portal
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints --stop-after-init
```

Expected: the ten list/denial tests pass. The five detail/PDF paths inside `test_every_portal_route_rejects_the_public_user` will still 404 rather than 401 — that is Task 4. If you want a green bar before then, comment the two detail paths out of that loop and restore them in Task 4 Step 1.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/controllers/portal.py odoo-addon/website_api/controllers/__init__.py odoo-addon/website_api/tests/test_portal.py && git commit -m "feat: portal list endpoints scoped by record rule, not by our domain"
```

---

### Task 4: Detail endpoints

**Files:**
- Modify: `odoo-addon/website_api/controllers/portal.py`
- Test: `odoo-addon/website_api/tests/test_portal.py`

- [ ] **Step 1: Write the failing test**

Append to `TestPortalEndpoints` in `odoo-addon/website_api/tests/test_portal.py`:

```python
    def test_order_detail_returns_the_callers_own_order(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/orders/{self.order_a.id}')
        self.assertEqual(status, 200)
        self.assertEqual(body['data']['id'], self.order_a.id)
        self.assertTrue(body['data']['lines'])

    def test_order_detail_404s_on_another_partners_order(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/orders/{self.order_b.id}')
        self.assertEqual(status, 404)
        self.assertEqual(body['error']['code'], 'not_found')

    def test_invoice_detail_returns_the_callers_own_invoice(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/invoices/{self.invoice_a.id}')
        self.assertEqual(status, 200)
        self.assertEqual(body['data']['id'], self.invoice_a.id)

    def test_invoice_detail_404s_on_another_partners_invoice(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/invoices/{self.invoice_b.id}')
        self.assertEqual(status, 404)
        self.assertEqual(body['error']['code'], 'not_found')

    def test_invoice_detail_404s_on_the_callers_OWN_draft(self):
        # Owned, but excluded by the rule. Proves the 404 tracks the rule and
        # not a partner comparison we wrote.
        status, _ = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/invoices/{self.draft_invoice_a.id}')
        self.assertEqual(status, 404)

    def test_order_detail_survives_the_product_being_unpublished(self):
        # website_sale scopes product.product to published records for
        # group_portal. A many2one traversal RAISES on an excluded row, so
        # reading product_id.display_name here would 403 the whole order for a
        # customer who did nothing wrong. line.name must keep working.
        self.product.is_published = False
        try:
            status, body = self.json_as(
                'portal-alpha@example.com', 'portal-alpha-pw',
                f'/api/v1/portal/orders/{self.order_a.id}')
        finally:
            self.product.is_published = True
        self.assertEqual(status, 200)
        self.assertTrue(body['data']['lines'][0]['label'])
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints --stop-after-init
```

Expected: the six new tests fail — the detail routes return Odoo's HTML 404 page, so `json.loads` raises or the status is wrong.

- [ ] **Step 3: Write the implementation**

Append to `class PortalController` in `odoo-addon/website_api/controllers/portal.py`:

```python
    @http.route('/api/v1/portal/orders/<int:order_id>', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def order_detail(self, order_id, **kwargs):
        order = read_own(request.env['sale.order'], order_id)
        return success(serialize_order_detail(order), headers=NO_STORE)

    @http.route('/api/v1/portal/invoices/<int:move_id>', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def invoice_detail(self, move_id, **kwargs):
        move = read_own(request.env['account.move'], move_id)
        return success(serialize_invoice_detail(move), headers=NO_STORE)
```

Restore the two detail paths in `test_every_portal_route_rejects_the_public_user` if you commented them out in Task 3.

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints --stop-after-init
```

Expected: `16 tests, 0 failed, 0 error(s)`.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/controllers/portal.py odoo-addon/website_api/tests/test_portal.py && git commit -m "feat: portal detail endpoints that answer 404 for foreign and draft ids"
```

---

### Task 5: PDF endpoints

**Files:**
- Modify: `odoo-addon/website_api/controllers/portal.py`
- Test: `odoo-addon/website_api/tests/test_portal.py`

- [ ] **Step 1: Write the failing test**

Append to `TestPortalEndpoints`:

```python
    def test_invoice_pdf_downloads_for_its_owner(self):
        response = self.get_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/invoices/{self.invoice_a.id}/pdf')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['Content-Type'], 'application/pdf')
        self.assertTrue(response.content.startswith(b'%PDF'))
        self.assertIn('attachment', response.headers['Content-Disposition'])
        self.assertIn('no-store', response.headers['Cache-Control'])

    def test_order_pdf_downloads_for_its_owner(self):
        response = self.get_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/orders/{self.order_a.id}/pdf')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.content.startswith(b'%PDF'))

    def test_invoice_pdf_404s_on_another_partners_invoice(self):
        # THE test. It is the only thing standing between a refactor that
        # reorders read_own/sudo and a cross-customer PDF leak. If it ever
        # returns bytes starting with %PDF, stop and revert.
        response = self.get_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/invoices/{self.invoice_b.id}/pdf')
        self.assertEqual(response.status_code, 404)
        self.assertFalse(response.content.startswith(b'%PDF'))
        self.assertEqual(
            json.loads(response.content)['error']['code'], 'not_found')

    def test_order_pdf_404s_on_another_partners_order(self):
        response = self.get_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/orders/{self.order_b.id}/pdf')
        self.assertEqual(response.status_code, 404)
        self.assertFalse(response.content.startswith(b'%PDF'))

    def test_pdf_routes_reject_the_public_user(self):
        for path in (f'/api/v1/portal/orders/{self.order_a.id}/pdf',
                     f'/api/v1/portal/invoices/{self.invoice_a.id}/pdf'):
            self.env.invalidate_all()
            response = self.url_open(path)
            self.assertEqual(response.status_code, 401, path)

    def test_pdf_filename_has_no_path_separators(self):
        # account.move names look like INV/2026/0001. An unescaped '/' in
        # Content-Disposition makes the browser save a differently-named file
        # and is a classic header-injection surface.
        response = self.get_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/invoices/{self.invoice_a.id}/pdf')
        disposition = response.headers['Content-Disposition']
        self.assertIn('/', self.invoice_a.name)   # the fixture really is risky
        self.assertNotIn('/', disposition.split('filename')[-1])
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints --stop-after-init
```

Expected: the six new tests fail with 404 HTML (routes absent).

- [ ] **Step 3: Write the implementation**

Append to `class PortalController` (the `_pdf` helper was already written in Task 3):

```python
    @http.route('/api/v1/portal/orders/<int:order_id>/pdf', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def order_pdf(self, order_id, **kwargs):
        return _pdf('sale.order', order_id, 'order')

    @http.route('/api/v1/portal/invoices/<int:move_id>/pdf', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def invoice_pdf(self, move_id, **kwargs):
        return _pdf('account.move', move_id, 'invoice')
```

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints --stop-after-init
```

Expected: `22 tests, 0 failed, 0 error(s)`.

If PDF rendering fails with a wkhtmltopdf error, the report falls back to HTML and `Content-Type` will not be `application/pdf`. That is an environment problem, not a code problem — record it and check `python3 server/odoo-bin --version` plus `which wkhtmltopdf` before changing any code.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/controllers/portal.py odoo-addon/website_api/tests/test_portal.py && git commit -m "feat: portal PDF downloads with the access check ahead of the sudo render"
```

---

### Task 6: Mutation-check the denial matrix

This task writes no production code. It establishes that the guards from Tasks 1–5 could ever have failed — the standard recorded in `feedback-verify-guards-are-non-vacuous`.

**Files:**
- Temporarily modify (and revert): `odoo-addon/website_api/utils/portal.py`, `odoo-addon/website_api/controllers/portal.py`

- [ ] **Step 1: Mutate `read_own` to skip the access check**

In `utils/portal.py`, comment out the `record.check_access('read')` line only.

- [ ] **Step 2: Run the suite and confirm the denials FAIL**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints --stop-after-init
```

Expected: `test_order_detail_404s_on_another_partners_order`, `test_invoice_detail_404s_on_another_partners_invoice`, `test_invoice_pdf_404s_on_another_partners_invoice` and `test_order_pdf_404s_on_another_partners_order` **fail**.

If any of them still passes, the record rule is being enforced somewhere else and that test is measuring nothing — write down which one and why before continuing.

- [ ] **Step 3: Revert the mutation**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git checkout -- odoo-addon/website_api/utils/portal.py
```

- [ ] **Step 4: Mutate the list path to `sudo()`**

In `controllers/portal.py` `_paginate`, change `model.search(...)` to `model.sudo().search(...)`.

- [ ] **Step 5: Run and confirm the canary FAILS**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestPortalEndpoints.test_a_customer_with_no_documents_sees_nothing --stop-after-init
```

Expected: FAIL — charlie now sees every customer's rows.

- [ ] **Step 6: Revert and re-run clean**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && git checkout -- odoo-addon/website_api/controllers/portal.py
```
```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```

Expected: the full suite green — 289 pre-existing plus the new portal tests, 0 failures.

- [ ] **Step 7: Record the result**

Add the observed outcome as a comment at the top of `TestPortalEndpoints`, naming which mutation killed which test. State what was measured, not what is assumed.

---

### Task 7: Next.js portal client and account pages

**Files:**
- Create: `nextjs-app/lib/portal.ts`, `nextjs-app/components/portal/DocumentTable.tsx`, `nextjs-app/app/account/layout.tsx`, `nextjs-app/app/account/orders/page.tsx`, `nextjs-app/app/account/orders/[id]/page.tsx`, `nextjs-app/app/account/quotations/page.tsx`, `nextjs-app/app/account/invoices/page.tsx`, `nextjs-app/app/account/invoices/[id]/page.tsx`
- Modify: `nextjs-app/components/SiteFooter.tsx`

- [ ] **Step 1: Write the client module**

Create `nextjs-app/lib/portal.ts`:

```ts
import { odooFetch } from './odoo';

/**
 * Portal reads. Every call forwards the session cookie and is uncached —
 * `forwardSession: true` sets `cache: 'no-store'` in lib/odoo.ts. Never add a
 * `tags` option here: one cached entry would be served to a second customer.
 */

export type DocumentState = string;

export type OrderListItem = {
  id: number;
  name: string;
  state: DocumentState;
  date_order: string | null;
  amount_total: number;
  currency: string;
};

export type DocumentLine = {
  id: number;
  label: string;
  display_type: string | false;
  quantity: number;
  price_unit: number;
  price_subtotal: number;
  price_total: number;
};

export type OrderDetail = OrderListItem & {
  amount_untaxed: number;
  amount_tax: number;
  lines: DocumentLine[];
};

export type InvoiceListItem = {
  id: number;
  name: string;
  move_type: string;
  state: DocumentState;
  payment_state: string;
  invoice_date: string | null;
  invoice_date_due: string | null;
  amount_total: number;
  amount_residual: number;
  currency: string;
};

export type InvoiceDetail = InvoiceListItem & {
  amount_untaxed: number;
  amount_tax: number;
  lines: DocumentLine[];
};

export type Page<T> = { items: T[]; next_cursor: number | null };

function withCursor(path: string, cursor?: number) {
  return cursor ? `${path}?cursor=${cursor}` : path;
}

export function fetchOrders(cursor?: number) {
  return odooFetch<Page<OrderListItem>>(
    withCursor('/api/v1/portal/orders', cursor), { forwardSession: true });
}

export function fetchQuotations(cursor?: number) {
  return odooFetch<Page<OrderListItem>>(
    withCursor('/api/v1/portal/quotations', cursor), { forwardSession: true });
}

export function fetchInvoices(cursor?: number) {
  return odooFetch<Page<InvoiceListItem>>(
    withCursor('/api/v1/portal/invoices', cursor), { forwardSession: true });
}

export function fetchOrder(id: number) {
  return odooFetch<OrderDetail>(`/api/v1/portal/orders/${id}`, { forwardSession: true });
}

export function fetchInvoice(id: number) {
  return odooFetch<InvoiceDetail>(`/api/v1/portal/invoices/${id}`, { forwardSession: true });
}
```

- [ ] **Step 2: Write the shared layout**

Create `nextjs-app/app/account/layout.tsx`:

```tsx
import Link from 'next/link';

/**
 * force-dynamic on the whole /account subtree.
 *
 * `forwardSession: true` already sets cache: 'no-store' on each fetch, which
 * opts these routes out of static generation. This is the belt to that
 * braces: a future page that renders without fetching (an empty state, an
 * error boundary) would otherwise be prerendered once and served to every
 * customer.
 */
export const dynamic = 'force-dynamic';

const TABS = [
  { href: '/account/orders', label: 'Orders' },
  { href: '/account/quotations', label: 'Quotations' },
  { href: '/account/invoices', label: 'Invoices' },
];

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <main data-testid="account-shell" style={{ maxWidth: 960, margin: '0 auto', padding: '2rem 1rem' }}>
      <h1>Your account</h1>
      <nav style={{ display: 'flex', gap: '1rem', margin: '1rem 0 2rem' }}>
        {TABS.map((tab) => (
          // prefetch={false}: these links sit in persistent chrome, and a
          // prefetching <Link> there makes RSC requests that never settle,
          // which hangs any Playwright wait on networkidle.
          <Link key={tab.href} href={tab.href} prefetch={false}>
            {tab.label}
          </Link>
        ))}
      </nav>
      {children}
    </main>
  );
}
```

- [ ] **Step 3: Write the shared table**

Create `nextjs-app/components/portal/DocumentTable.tsx`:

```tsx
import Link from 'next/link';

import { formatMoney } from '../../lib/money';

export type DocumentRow = {
  id: number;
  name: string;
  href: string;
  pdfHref: string;
  date: string | null;
  status: string;
  amount: number;
  currency: string;
};

export function DocumentTable({ rows, emptyMessage }: {
  rows: DocumentRow[];
  emptyMessage: string;
}) {
  if (!rows.length) {
    return <p data-testid="document-empty">{emptyMessage}</p>;
  }
  return (
    <table data-testid="document-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr>
          <th style={{ textAlign: 'left' }}>Reference</th>
          <th style={{ textAlign: 'left' }}>Date</th>
          <th style={{ textAlign: 'left' }}>Status</th>
          <th style={{ textAlign: 'right' }}>Total</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id} data-testid="document-row" data-document-id={row.id}>
            <td>
              <Link href={row.href} prefetch={false} data-testid="document-link">
                {row.name}
              </Link>
            </td>
            <td>{row.date ?? '—'}</td>
            <td data-testid="document-status">{row.status}</td>
            {/* formatMoney FORMATS a number Odoo produced, with a code Odoo
                produced. No arithmetic happens in TypeScript. */}
            <td style={{ textAlign: 'right' }}>{formatMoney(row.amount, row.currency)}</td>
            <td>
              <a href={row.pdfHref} data-testid="document-pdf">PDF</a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

- [ ] **Step 4: Write the three list pages**

Create `nextjs-app/app/account/orders/page.tsx`:

```tsx
import { redirect } from 'next/navigation';

import { DocumentTable, type DocumentRow } from '../../../components/portal/DocumentTable';
import { OdooApiError } from '../../../lib/odoo';
import { fetchOrders } from '../../../lib/portal';

export default async function OrdersPage() {
  let page;
  try {
    page = await fetchOrders();
  } catch (error) {
    // 401 means "no session", not "no orders". Redirect rather than render an
    // empty list, which would read as "you have never ordered anything".
    if (error instanceof OdooApiError && error.status === 401) {
      redirect('/login?next=/account/orders');
    }
    throw error;
  }

  const rows: DocumentRow[] = page.items.map((order) => ({
    id: order.id,
    name: order.name,
    href: `/account/orders/${order.id}`,
    pdfHref: `/api/v1/portal/orders/${order.id}/pdf`,
    date: order.date_order,
    status: order.state,
    amount: order.amount_total,
    currency: order.currency,
  }));

  return (
    <section data-testid="orders-page">
      <h2>Orders</h2>
      <DocumentTable rows={rows} emptyMessage="You have no confirmed orders yet." />
    </section>
  );
}
```

Create `nextjs-app/app/account/quotations/page.tsx` — identical apart from the four marked values:

```tsx
import { redirect } from 'next/navigation';

import { DocumentTable, type DocumentRow } from '../../../components/portal/DocumentTable';
import { OdooApiError } from '../../../lib/odoo';
import { fetchQuotations } from '../../../lib/portal';

export default async function QuotationsPage() {
  let page;
  try {
    page = await fetchQuotations();
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect('/login?next=/account/quotations');
    }
    throw error;
  }

  const rows: DocumentRow[] = page.items.map((quote) => ({
    id: quote.id,
    name: quote.name,
    href: `/account/orders/${quote.id}`,
    pdfHref: `/api/v1/portal/orders/${quote.id}/pdf`,
    date: quote.date_order,
    status: quote.state,
    amount: quote.amount_total,
    currency: quote.currency,
  }));

  return (
    <section data-testid="quotations-page">
      <h2>Quotations</h2>
      <DocumentTable rows={rows} emptyMessage="You have no open quotations." />
    </section>
  );
}
```

Create `nextjs-app/app/account/invoices/page.tsx`:

```tsx
import { redirect } from 'next/navigation';

import { DocumentTable, type DocumentRow } from '../../../components/portal/DocumentTable';
import { OdooApiError } from '../../../lib/odoo';
import { fetchInvoices } from '../../../lib/portal';

export default async function InvoicesPage() {
  let page;
  try {
    page = await fetchInvoices();
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect('/login?next=/account/invoices');
    }
    throw error;
  }

  const rows: DocumentRow[] = page.items.map((invoice) => ({
    id: invoice.id,
    name: invoice.name,
    href: `/account/invoices/${invoice.id}`,
    pdfHref: `/api/v1/portal/invoices/${invoice.id}/pdf`,
    date: invoice.invoice_date,
    status: invoice.payment_state,
    amount: invoice.amount_total,
    currency: invoice.currency,
  }));

  return (
    <section data-testid="invoices-page">
      <h2>Invoices</h2>
      <DocumentTable rows={rows} emptyMessage="You have no invoices yet." />
    </section>
  );
}
```

- [ ] **Step 5: Write the two detail pages**

Create `nextjs-app/app/account/orders/[id]/page.tsx`:

```tsx
import { notFound, redirect } from 'next/navigation';

import { formatMoney } from '../../../../lib/money';
import { OdooApiError } from '../../../../lib/odoo';
import { fetchOrder } from '../../../../lib/portal';

// params is async in Next 16.
export default async function OrderDetailPage({
  params,
}: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  let order;
  try {
    order = await fetchOrder(Number(id));
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect(`/login?next=/account/orders/${id}`);
    }
    // Odoo already answers 404 for "not yours" and "does not exist" alike.
    // Passing that straight through keeps the frontend from inventing a
    // distinction the API deliberately refuses to make.
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <section data-testid="order-detail">
      <h2 data-testid="document-name">{order.name}</h2>
      <p data-testid="document-status">{order.state}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {order.lines.map((line) => (
            <tr key={line.id} data-testid="document-line">
              <td>{line.label}</td>
              <td style={{ textAlign: 'right' }}>
                {line.display_type ? '' : line.quantity}
              </td>
              <td style={{ textAlign: 'right' }}>
                {line.display_type ? '' : formatMoney(line.price_subtotal, order.currency)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td>Untaxed</td><td /><td style={{ textAlign: 'right' }}>
            {formatMoney(order.amount_untaxed, order.currency)}</td></tr>
          <tr><td>Tax</td><td /><td style={{ textAlign: 'right' }}>
            {formatMoney(order.amount_tax, order.currency)}</td></tr>
          <tr><td><strong>Total</strong></td><td /><td style={{ textAlign: 'right' }}>
            <strong data-testid="document-total">
              {formatMoney(order.amount_total, order.currency)}</strong></td></tr>
        </tfoot>
      </table>
      <p><a href={`/api/v1/portal/orders/${order.id}/pdf`} data-testid="document-pdf">
        Download PDF</a></p>
    </section>
  );
}
```

Create `nextjs-app/app/account/invoices/[id]/page.tsx` — same shape against `fetchInvoice`:

```tsx
import { notFound, redirect } from 'next/navigation';

import { formatMoney } from '../../../../lib/money';
import { OdooApiError } from '../../../../lib/odoo';
import { fetchInvoice } from '../../../../lib/portal';

export default async function InvoiceDetailPage({
  params,
}: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  let invoice;
  try {
    invoice = await fetchInvoice(Number(id));
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect(`/login?next=/account/invoices/${id}`);
    }
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <section data-testid="invoice-detail">
      <h2 data-testid="document-name">{invoice.name}</h2>
      <p data-testid="document-status">{invoice.payment_state}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {invoice.lines.map((line) => (
            <tr key={line.id} data-testid="document-line">
              <td>{line.label}</td>
              <td style={{ textAlign: 'right' }}>
                {line.display_type ? '' : line.quantity}
              </td>
              <td style={{ textAlign: 'right' }}>
                {line.display_type ? '' : formatMoney(line.price_subtotal, invoice.currency)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td><strong>Total</strong></td><td /><td style={{ textAlign: 'right' }}>
            <strong data-testid="document-total">
              {formatMoney(invoice.amount_total, invoice.currency)}</strong></td></tr>
          <tr><td>Amount due</td><td /><td style={{ textAlign: 'right' }}>
            <span data-testid="document-residual">
              {formatMoney(invoice.amount_residual, invoice.currency)}</span></td></tr>
        </tfoot>
      </table>
      <p><a href={`/api/v1/portal/invoices/${invoice.id}/pdf`} data-testid="document-pdf">
        Download PDF</a></p>
    </section>
  );
}
```

- [ ] **Step 6: Add the footer link**

In `nextjs-app/components/SiteFooter.tsx`, add alongside the existing links (keep `prefetch={false}` — the footer is in every viewport):

```tsx
<Link href="/account/orders" prefetch={false}>Your account</Link>
```

- [ ] **Step 7: Type-check and build**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit && npm run build
```

Expected: no type errors; the build lists `/account/orders`, `/account/quotations`, `/account/invoices`, `/account/orders/[id]` and `/account/invoices/[id]` as **dynamic (ƒ)**, never static (○). A static marker on any of them is a cross-customer leak — stop and fix `dynamic = 'force-dynamic'` before continuing.

- [ ] **Step 8: Commit**

```bash
git add nextjs-app/lib/portal.ts nextjs-app/components/portal nextjs-app/app/account nextjs-app/components/SiteFooter.tsx && git commit -m "feat: /account portal pages rendered per-request from the session cookie"
```

---

### Task 8: Playwright e2e — two customers, disjoint documents

**Files:**
- Create: `nextjs-app/e2e/portal.spec.ts`
- Modify: `nextjs-app/e2e/odoo.ts`

- [ ] **Step 1: Add the fixture helpers**

Append to `nextjs-app/e2e/odoo.ts` (match the existing `callKw` / `createPortalUser` idiom already in that file):

```ts
export async function createConfirmedOrder(
  odoo: APIRequestContext,
  partnerId: number,
  productId: number,
): Promise<number> {
  const [orderId] = await callKw<number[]>(odoo, 'sale.order', 'create', [[{
    partner_id: partnerId,
    order_line: [[0, 0, { product_id: productId, product_uom_qty: 2 }]],
  }]]);
  await callKw(odoo, 'sale.order', 'action_confirm', [[orderId]]);
  return orderId;
}

export async function deleteOrders(odoo: APIRequestContext, ids: number[]) {
  if (!ids.length) return;
  // Cancel before unlink: Odoo refuses to delete a confirmed sale.order.
  await callKw(odoo, 'sale.order', 'action_cancel', [ids]);
  await callKw(odoo, 'sale.order', 'unlink', [ids]);
}
```

- [ ] **Step 2: Write the spec**

Create `nextjs-app/e2e/portal.spec.ts`:

```ts
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  authenticatedOdoo,
  callKw,
  createConfirmedOrder,
  createPortalUser,
  deleteOrders,
  deleteUsersByLogin,
  getConfigParam,
  setConfigParam,
} from './odoo';
import { BASE_URL } from '../playwright.config';

/**
 * Two customers, two browser contexts, one assertion that matters: neither
 * sees the other's documents.
 *
 * The load-bearing test is `a foreign order id is a 404, not someone else's
 * order`. Everything above it is the positive twin that proves the route
 * works at all — without which a 404 from a broken route would read as a
 * passing security test.
 */

const ALPHA_LOGIN = 'e2e-portal-alpha@example.com';
const BRAVO_LOGIN = 'e2e-portal-bravo@example.com';
const PASSWORD = 'e2e-portal-pw-1';
const ORIGINS_PARAM = 'website_api.allowed_origins';

let odoo: APIRequestContext;
let originalOrigins: string | false;
let alphaOrderId: number;
let bravoOrderId: number;
let productId: number;

async function signIn(page: Page, login: string) {
  await page.goto('/login');
  await page.getByTestId('login-input').fill(login);
  await page.getByTestId('password-input').fill(PASSWORD);
  await page.getByTestId('login-submit').click();
  // Wait for the SESSION, not the click: navigating to /account before Odoo
  // has minted the cookie redirects to /login and would pass the disjointness
  // assertions for entirely the wrong reason.
  await expect
    .poll(() => page.evaluate(async () => {
      const response = await fetch('/api/v1/me', {
        cache: 'no-store', credentials: 'same-origin',
      });
      return Boolean((await response.json())?.data?.authenticated);
    }), { timeout: 15_000 })
    .toBe(true);
}

test.beforeAll(async () => {
  odoo = await authenticatedOdoo();
  originalOrigins = await getConfigParam(odoo, ORIGINS_PARAM);
  await setConfigParam(odoo, ORIGINS_PARAM, BASE_URL);

  await deleteUsersByLogin(odoo, ALPHA_LOGIN);
  await deleteUsersByLogin(odoo, BRAVO_LOGIN);

  const [alpha] = await createPortalUser(odoo, {
    name: 'E2E Portal Alpha', login: ALPHA_LOGIN, email: ALPHA_LOGIN, password: PASSWORD,
  });
  const [bravo] = await createPortalUser(odoo, {
    name: 'E2E Portal Bravo', login: BRAVO_LOGIN, email: BRAVO_LOGIN, password: PASSWORD,
  });

  [productId] = await callKw<number[]>(odoo, 'product.product', 'create', [[{
    name: 'E2E Portal Widget', list_price: 30, is_published: true, sale_ok: true,
  }]]);

  alphaOrderId = await createConfirmedOrder(odoo, alpha.partner_id, productId);
  bravoOrderId = await createConfirmedOrder(odoo, bravo.partner_id, productId);
});

test.afterAll(async () => {
  // Orders BEFORE the product and the users: sale.order.line.product_id and
  // the required sale.order.partner_id make Postgres refuse both unlinks while
  // an order survives, and the teardown then fails silently.
  await deleteOrders(odoo, [alphaOrderId, bravoOrderId]);
  await callKw(odoo, 'product.product', 'unlink', [[productId]]);
  await deleteUsersByLogin(odoo, ALPHA_LOGIN);
  await deleteUsersByLogin(odoo, BRAVO_LOGIN);
  await setConfigParam(odoo, ORIGINS_PARAM,
    originalOrigins === false ? null : originalOrigins);
  await odoo.dispose();
});

test('a customer sees their own order and not the other customer\'s', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);
  await page.goto('/account/orders');
  await expect(page.getByTestId('document-table')).toBeVisible();

  await expect(page.locator(`[data-document-id="${alphaOrderId}"]`)).toBeVisible();
  await expect(page.locator(`[data-document-id="${bravoOrderId}"]`)).toHaveCount(0);
});

test('two customers in two contexts see disjoint sets', async ({ browser }) => {
  const alphaContext = await browser.newContext();
  const bravoContext = await browser.newContext();
  try {
    const alphaPage = await alphaContext.newPage();
    const bravoPage = await bravoContext.newPage();

    await signIn(alphaPage, ALPHA_LOGIN);
    await signIn(bravoPage, BRAVO_LOGIN);
    await alphaPage.goto('/account/orders');
    await bravoPage.goto('/account/orders');

    await expect(alphaPage.locator(`[data-document-id="${alphaOrderId}"]`)).toBeVisible();
    await expect(alphaPage.locator(`[data-document-id="${bravoOrderId}"]`)).toHaveCount(0);
    await expect(bravoPage.locator(`[data-document-id="${bravoOrderId}"]`)).toBeVisible();
    await expect(bravoPage.locator(`[data-document-id="${alphaOrderId}"]`)).toHaveCount(0);
  } finally {
    await alphaContext.close();
    await bravoContext.close();
  }
});

test('a foreign order id is a 404, not someone else\'s order', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);

  const api = await page.request.get(`/api/v1/portal/orders/${bravoOrderId}`);
  expect(api.status()).toBe(404);
  expect((await api.json())?.error?.code).toBe('not_found');

  const pdf = await page.request.get(`/api/v1/portal/orders/${bravoOrderId}/pdf`);
  expect(pdf.status()).toBe(404);
  // Not merely "not 200": assert it is not a PDF, because a leak would arrive
  // as bytes with a 200 and this is the assertion that would catch it.
  expect((await pdf.body()).subarray(0, 4).toString()).not.toBe('%PDF');
});

test('a customer can download their own order PDF', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);
  const response = await page.request.get(`/api/v1/portal/orders/${alphaOrderId}/pdf`);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/pdf');
  expect((await response.body()).subarray(0, 4).toString()).toBe('%PDF');
});

test('portal responses are marked uncacheable', async ({ page }) => {
  await signIn(page, ALPHA_LOGIN);
  const response = await page.request.get('/api/v1/portal/orders');
  expect(response.headers()['cache-control']).toContain('no-store');
});

test('an anonymous visitor is sent to the login page', async ({ page }) => {
  await page.goto('/account/orders');
  await expect(page).toHaveURL(/\/login/);
});
```

- [ ] **Step 3: Run the new spec**

Odoo must already be running (Playwright starts only Next):

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx playwright test e2e/portal.spec.ts
```

Expected: 6 passed.

If `createPortalUser`'s return shape does not include `partner_id`, extend the `search_read` field list in that helper rather than adding a second lookup at the call site.

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/e2e/portal.spec.ts nextjs-app/e2e/odoo.ts && git commit -m "test: e2e proof that two customers see disjoint portal documents"
```

---

### Task 9: Exit gate and documentation

**Files:**
- Modify: `CLAUDE.md`, `docs/superpowers/specs/2026-07-31-roadmap.md`

- [ ] **Step 1: Run the full Odoo suite**

The server must be stopped — it contends for the database.

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```

Expected: 0 failed, 0 error(s). Record the test count.

- [ ] **Step 2: Rebuild the frontend from a cold cache**

The API gained new shapes, so a warm Data Cache would re-prerender from stale responses.

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && rm -rf .next/cache && npm run build
```

- [ ] **Step 3: Run the full e2e suite**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run test:e2e
```

Expected: every spec green. **Fix anything that fails before this slice is considered done** — the exit gate is per-slice and not negotiable.

- [ ] **Step 4: Verify the database is clean**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin shell -c odoo-ce.conf --no-http 2>/dev/null <<'PY'
print('leftover users :', env['res.users'].search_count([('login', 'like', 'e2e-portal-%')]))
print('leftover orders:', env['sale.order'].search_count([('partner_id.email', 'like', 'e2e-portal-%')]))
print('leftover products:', env['product.product'].search_count([('name', '=', 'E2E Portal Widget')]))
PY
```

Expected: all zero. A non-zero count means the teardown ordering in Task 8 is wrong — fix it rather than deleting by hand, or the next run leaves more.

- [ ] **Step 5: Record the gotchas in CLAUDE.md**

Add a `### Portal read (Slice 5a)` subsection under the Odoo gotchas, covering at minimum:

- `sale.sale_order_rule_portal` carries `perm_write=True`/`perm_unlink=True` — read-only is the endpoint surface, not the rule.
- A many2one traversal to `product.product` 403s the whole order once the product is unpublished; `line.name` is the safe label.
- `check_access(operation)` is the Odoo 19 spelling; `check_access_rights`/`check_access_rule` are the deprecated pair.
- The keyset cursor must be on the same column the query orders by — the spec's `date_order desc` + id cursor was wrong.
- The invoice report action is group-gated, so the sudo render is required; the access check must stay ahead of it.
- The invoice report's `attachment` field is empty, so rendering creates no `ir.attachment` — do not "optimize" by enabling attachment caching, which would store a customer PDF under a sudo-created record.

- [ ] **Step 6: Update the roadmap**

Mark Slice 5 as split into 5a (done) and 5b (productionize, not started), link this plan, and record the two spec corrections (cursor column, line label) in that slice's reconciliation section so the next reader does not "fix" them back.

- [ ] **Step 7: Commit**

```bash
git add CLAUDE.md docs/superpowers && git commit -m "docs: record the Slice 5a portal gotchas and the 5a/5b split"
```

---

## Self-review

**Spec coverage.** Spec §5's five endpoints → Tasks 3–5. §4's field whitelist → Task 2 (`product_id.display_name` deliberately replaced; recorded above). §6's frontend table → Task 7. §8's Odoo test matrix — positives, cross-partner 404s, PDF 404, draft invisibility, public 401, no-sudo canary → Tasks 3–5 plus the mutation check in Task 6. §8's Playwright items — disjoint sets, `no-store`, PDF download, foreign-id 404 → Task 8.

**Deliberately deferred to 5b, with nothing silently dropped:** `/api/health` and `/web/health`, the revalidation outbox, Redis `cacheHandler`, `X-Request-Id` structured logging, `odoo.conf` hardening, systemd, Nginx cache-bypass config and the `/web/database/*` block, CI, OpenAPI, deploy and secret-rotation runbooks, and the `workers ≥ 2` in-memory-state audit. The spec's Nginx cache-correctness invariant (§6) is partially covered here — the endpoints emit `private, no-store` and Task 3 asserts it — but the Nginx-side `proxy_no_cache` config is 5b.

**Placeholders:** none. Every code step carries the code; every command carries its expected output.

**Type consistency:** `DocumentRow` in `components/portal/DocumentTable.tsx` is consumed by all three list pages with the same eight keys. `DocumentLine.display_type` is `string | false` on both sides, matching Odoo's `fields.Selection` falsy read. `Page<T>` matches the `{items, next_cursor}` envelope emitted by `_paginate`. `read_own`, `currency_code` and the four serializers are defined in Tasks 1–2 and imported by name in Tasks 3–5.

# Slice 2 — Cart + Quote Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shopper (anonymous or logged in) can build a cart that *is* a real Odoo draft `sale.order`, read back Odoo-computed line and order money, and log in with Odoo's own credential + TOTP machinery — with the guest cart merged into theirs on login.

**Architecture:** No new `website_api.*` model. Cart = Odoo's `sale.order`, reached only through the session-bound `request.cart` lazy that Slice 1a's `utils/context.py` already installs. Every mutation writes through Odoo's native cart methods, then re-reads Odoo's numbers. No money arithmetic exists anywhere in TypeScript.

**Tech Stack:** Odoo 19 (`website_sale`, `auth_totp`), `type='http'` controllers, Next 16 App Router client islands, Playwright.

---

## Verified Odoo 19 facts this plan is built on

Every line reference below was read from `/Users/hacenemeziani/Documents/github/odoo19/server` during planning. Do not "fix" these back to older Odoo idioms.

| Fact | Location |
|---|---|
| `sale.order._cart_add(product_id, quantity=1.0, *, uom_id=None, **kwargs) -> dict` | `addons/website_sale/models/sale_order.py:305` |
| `_cart_add` dedups via `_cart_find_product_line` and delegates to `_cart_update_line_quantity(existing.id, existing.qty + quantity)` | `sale_order.py:318-324` |
| `_cart_add` returns `{'added_qty', 'line_id', 'quantity', 'warning'}` | `sale_order.py:346-351` |
| `_cart_update_line_quantity(line_id, quantity, **kwargs) -> dict` — validates line membership, returns a benign `{'warning': ...}` for a foreign/stale id | `sale_order.py:400`, `:413-423` |
| `quantity <= 0` unlinks the line | `sale_order.py:461-464` |
| `_cart_find_product_line` dedup domain: `product_id`, `product_uom_id`, empty custom attrs, `linked_line_id`, `combo_item_id`; plus `no_variant_attribute_value_ids` equality | `sale_order.py:380-397` |
| `website._create_cart()` reads `request.pricelist.id` and `request.fiscal_position.id` | `website.py:661`, `:687-688` |
| `website._get_and_cache_current_cart()` — session key `sale_order_id` | `website.py:773`, `:24` |
| **`_get_and_cache_current_cart` reassigns a session cart to the logged-in partner via `_update_address`** | `website.py:802-808` |
| **…and, when the session has no cart key, searches for an abandoned draft cart for the partner** | `website.py:809-830` |
| `session.authenticate(env, credential)` sets `pre_uid`, and finalizes immediately **only** when `auth_info.get('mfa') == 'skip' or not user._mfa_url()` | `odoo/http.py:1192`, `:1222-1223` |
| `session.finalize(env)` pops `pre_login`/`pre_uid`, sets `uid` + `session_token`, `should_rotate = True` | `odoo/http.py:1233-1250` |
| `session.logout(keep_db=True)` clears and sets `should_rotate` | `odoo/http.py:1253` |
| `res.users._is_internal()` | `odoo/addons/base/models/res_users.py:1162` |
| `_assert_can_auth(user=...)` context manager, per-IP linear cooldown, registry-local `_login_failures` | `res_users.py:1212`, `:1245-1278` |
| TOTP check shape: `user._check_credentials({'type': user._mfa_type(), 'token': int(...)}, {'interactive': True})` | `addons/auth_totp/controllers/home.py:43-51` |
| Route `readonly` defaults to `auth == 'none'` ⇒ **`auth='public'` routes get a read/write cursor by default** | `odoo/http.py:924` |

### Two integration traps not stated in the spec

**Trap 1 — `save_session=False`.** `controllers/me.py` and every catalog route pass `save_session=False`. Cart state lives in `request.session['sale_order_id']`; auth lives in `request.session['uid']`. **No route in this slice may pass `save_session=False`** — the cart would be recreated on every request and login would never stick. Omit the argument entirely (the default is `True`).

**Trap 2 — stale lazies after login.** `apply_request_context()` binds `request.pricelist` / `request.fiscal_position` / `request.cart` as `lazy()` objects over the *public* user's env. After `session.authenticate`/`finalize` the request is a different user, but those lazies (and the session's cached pricelist ids) still point at the anonymous evaluation. Every auth controller MUST, immediately after the session becomes authenticated:

```python
request.update_env(user=request.session.uid)
request.website.sale_reset()      # drops sale_order_id/pricelist/fiscal_position session cache keys
apply_request_context()           # rebind the lazies over the new user's env
```

…but `sale_reset()` also drops the guest cart id, so **capture the guest cart id from the session *before* calling it** (Task 8 does exactly this).

---

## File structure

| File | Responsibility |
|---|---|
| `odoo-addon/website_api/utils/body.py` | **Create.** Parse+validate a JSON request body on a `type='http'` route. |
| `odoo-addon/website_api/utils/cart.py` | **Create.** `serialize_cart()` / `serialize_quote()` — the only place cart money is read. |
| `odoo-addon/website_api/utils/throttle.py` | **Create.** Per-account best-effort login attempt counter. |
| `odoo-addon/website_api/controllers/cart.py` | **Create.** GET cart, POST/PATCH/DELETE lines, GET quote. |
| `odoo-addon/website_api/controllers/auth.py` | **Create.** login / mfa / logout + guest→user merge. |
| `odoo-addon/website_api/utils/merge.py` | **Create.** `merge_guest_cart()` — the §4.4 rule, unit-testable without HTTP. |
| `odoo-addon/website_api/tests/test_cart.py` | **Create.** Cart lifecycle, dedup, variants, pricelist, quote, denials. |
| `odoo-addon/website_api/tests/test_auth.py` | **Create.** Login, MFA, logout, internal rejection, throttle, merge. |
| `nextjs-app/lib/cart.ts` | **Create.** Browser-side cart client: CSRF header, no-store, typed envelope. |
| `nextjs-app/components/CartProvider.tsx` | **Create.** Client context holding the authoritative cart. |
| `nextjs-app/components/AddToCartIsland.tsx` | **Create.** PDP add button, optimistic + reconcile. |
| `nextjs-app/components/MiniCart.tsx` | **Create.** Header count from `cart_quantity`. |
| `nextjs-app/app/cart/page.tsx` | **Create.** Static shell + cart contents island. |
| `nextjs-app/components/CartContents.tsx` | **Create.** Lines + totals, rendered from Odoo's numbers. |
| `nextjs-app/components/LoginIsland.tsx` | **Create.** Login + MFA forms. |
| `nextjs-app/app/login/page.tsx` | **Create.** Login page shell. |
| `nextjs-app/e2e/cart.spec.ts` | **Create.** Playwright gate for this slice. |
| `deploy/nginx.conf.example` | **Modify.** Add a `limit_req` zone for `/api/v1/auth/`. |
| `odoo-addon/website_api/utils/__init__.py` | **Modify.** Import order — `auth_guard` stays last. |
| `odoo-addon/website_api/controllers/__init__.py` | **Modify.** Add `cart`, `auth`. |
| `odoo-addon/website_api/tests/__init__.py` | **Modify.** Add `test_cart`, `test_auth`. |

---

## Task 1: JSON body parsing helper

**Files:**
- Create: `odoo-addon/website_api/utils/body.py`
- Modify: `odoo-addon/website_api/utils/__init__.py`
- Test: `odoo-addon/website_api/tests/test_body.py`

Context: our routes are `type='http'` (locked decision — `type='json'` re-imposes a JSON-RPC envelope). Odoo therefore does not parse the body for us; `request.get_json_data()` exists but raises werkzeug `BadRequest`, which our error map turns into a 500. We need a parser whose failures land as clean 422s.

- [ ] **Step 1: Write the failing test**

```python
# odoo-addon/website_api/tests/test_body.py
import json
from unittest.mock import patch

from odoo.tests import TransactionCase, tagged

from ..utils.body import json_body, require_int
from ..utils.response import ApiError


class _FakeHttpRequest:
    def __init__(self, raw):
        self.data = raw


class _FakeRequest:
    def __init__(self, raw):
        self.httprequest = _FakeHttpRequest(raw)


@tagged('post_install', '-at_install')
class TestJsonBody(TransactionCase):

    def _with_body(self, raw):
        return patch('odoo.addons.website_api.utils.body.request', _FakeRequest(raw))

    def test_parses_a_json_object(self):
        with self._with_body(json.dumps({'product_id': 5}).encode()):
            self.assertEqual(json_body(), {'product_id': 5})

    def test_empty_body_is_an_empty_dict(self):
        with self._with_body(b''):
            self.assertEqual(json_body(), {})

    def test_malformed_json_is_422_not_500(self):
        # A client typo must not look like a server fault, and must not escape
        # as werkzeug's HTML BadRequest page.
        with self._with_body(b'{nope'):
            with self.assertRaises(ApiError) as caught:
                json_body()
        self.assertEqual(caught.exception.status, 422)
        self.assertEqual(caught.exception.code, 'invalid_json')

    def test_a_json_array_is_rejected(self):
        # Every endpoint in this API takes an object; accepting a list would let
        # a caller smuggle positional data into **kwargs downstream.
        with self._with_body(b'[1,2]'):
            with self.assertRaises(ApiError) as caught:
                json_body()
        self.assertEqual(caught.exception.status, 422)

    def test_require_int_coerces_numeric_strings(self):
        self.assertEqual(require_int({'quantity': '3'}, 'quantity'), 3)

    def test_require_int_rejects_non_numeric(self):
        with self.assertRaises(ApiError) as caught:
            require_int({'quantity': 'lots'}, 'quantity')
        self.assertEqual(caught.exception.status, 422)

    def test_require_int_rejects_a_missing_key(self):
        with self.assertRaises(ApiError) as caught:
            require_int({}, 'product_id')
        self.assertEqual(caught.exception.status, 422)

    def test_require_int_rejects_a_float_string(self):
        # "2.7" silently truncating to 2 would be a quantity bug the shopper
        # only discovers on the invoice.
        with self.assertRaises(ApiError):
            require_int({'quantity': '2.7'}, 'quantity')
```

- [ ] **Step 2: Run it to make sure it fails**

Run from `/Users/hacenemeziani/Documents/github/odoo19`:
```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestJsonBody --stop-after-init
```
Expected: FAIL — `ModuleNotFoundError`/`ImportError: cannot import name 'json_body'`.

- [ ] **Step 3: Write the implementation**

```python
# odoo-addon/website_api/utils/body.py
"""Request-body parsing for type='http' routes.

We deliberately stay on type='http' (type='json' would wrap everything in a
JSON-RPC envelope and defeat our own), so Odoo hands us the raw bytes and every
parse failure is ours to translate. Werkzeug's own BadRequest would escape the
guard as an HTML 400/500; these helpers raise ApiError instead so a client typo
reads as 422 with a machine-readable code.
"""

import json

from odoo.http import request

from .response import ApiError


def json_body():
    """Parse the request body as a JSON object. Empty body -> {}."""
    raw = request.httprequest.data
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        raise ApiError(422, 'invalid_json', 'Request body is not valid JSON') from exc
    if not isinstance(parsed, dict):
        raise ApiError(422, 'invalid_json', 'Request body must be a JSON object')
    return parsed


def require_int(body, key, default=None):
    """Read an integer field, or raise 422.

    Quantities are integers on purpose: Odoo's own ecommerce cart coerces to int
    (website_sale/controllers/cart.py), and a float quantity that silently
    truncates is a defect the customer only finds on the invoice. A float STRING
    is rejected rather than truncated for the same reason.
    """
    if key not in body or body[key] is None:
        if default is not None:
            return default
        raise ApiError(422, 'invalid_field', f"'{key}' is required")
    value = body[key]
    if isinstance(value, bool):  # bool is an int subclass; never a valid id/qty
        raise ApiError(422, 'invalid_field', f"'{key}' must be an integer")
    try:
        return int(str(value))
    except (TypeError, ValueError) as exc:
        raise ApiError(422, 'invalid_field', f"'{key}' must be an integer") from exc


def require_id_list(body, key):
    """Read an optional list of database ids, or raise 422."""
    value = body.get(key) or []
    if not isinstance(value, list):
        raise ApiError(422, 'invalid_field', f"'{key}' must be a list of ids")
    try:
        return [int(item) for item in value]
    except (TypeError, ValueError) as exc:
        raise ApiError(422, 'invalid_field', f"'{key}' must be a list of ids") from exc
```

Add to `utils/__init__.py` **before** the `auth_guard` line (that file's ordering is load-bearing — `auth_guard` imports `context` and `response`):

```python
from . import body
```

- [ ] **Step 4: Run the tests and make sure they pass**

Same command as Step 2. Expected: 8 tests, all PASS.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/body.py odoo-addon/website_api/utils/__init__.py odoo-addon/website_api/tests/test_body.py odoo-addon/website_api/tests/__init__.py && git commit -m "feat: parse JSON request bodies on type='http' routes"
```

---

## Task 2: Cart and quote serializers

**Files:**
- Create: `odoo-addon/website_api/utils/cart.py`
- Modify: `odoo-addon/website_api/utils/__init__.py`
- Test: `odoo-addon/website_api/tests/test_cart.py` (created here, extended by later tasks)

Context: this file is the **only** place cart money is read, and there is no arithmetic in it — every number is a field Odoo computed. That is what makes "Odoo is the pricing oracle" structurally true rather than a convention.

- [ ] **Step 1: Write the failing test**

```python
# odoo-addon/website_api/tests/test_cart.py
from odoo.tests import HttpCase, TransactionCase, tagged

from ..utils.cart import serialize_cart, serialize_quote


class CartFixtures:
    """Shared seed. website_sale needs a published, sellable, storable product."""

    @classmethod
    def _seed(cls, env):
        cls.website = env['website'].search([], limit=1)
        cls.product = env['product.product'].create({
            'name': 'Cart Probe',
            'list_price': 100.0,
            'sale_ok': True,
            'is_published': True,
            'type': 'consu',
        })
        cls.tax = env['account.tax'].create({
            'name': 'Probe VAT 5%',
            'amount': 5.0,
            'amount_type': 'percent',
            'type_tax_use': 'sale',
        })
        cls.product.taxes_id = [(6, 0, cls.tax.ids)]


@tagged('post_install', '-at_install')
class TestCartSerializer(TransactionCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)
        cls.order = cls.env['sale.order'].create({
            'partner_id': cls.env.ref('base.public_partner').id,
            'website_id': cls.website.id,
        })
        cls.env['sale.order.line'].create({
            'order_id': cls.order.id,
            'product_id': cls.product.id,
            'product_uom_qty': 2,
        })

    def test_empty_cart_projection_has_zero_totals_and_no_lines(self):
        empty = self.env['sale.order']
        payload = serialize_cart(empty)
        self.assertIsNone(payload['id'])
        self.assertEqual(payload['lines'], [])
        self.assertEqual(payload['cart_quantity'], 0)
        self.assertEqual(payload['amount_total'], 0.0)

    def test_every_money_field_equals_the_orm_value(self):
        # The oracle assertion. If serialize_cart ever computes instead of
        # reads, these stop matching.
        payload = serialize_cart(self.order)
        self.assertEqual(payload['amount_untaxed'], self.order.amount_untaxed)
        self.assertEqual(payload['amount_tax'], self.order.amount_tax)
        self.assertEqual(payload['amount_total'], self.order.amount_total)
        line = payload['lines'][0]
        orm_line = self.order.order_line[0]
        self.assertEqual(line['price_unit'], orm_line.price_unit)
        self.assertEqual(line['price_subtotal'], orm_line.price_subtotal)
        self.assertEqual(line['price_tax'], orm_line.price_tax)
        self.assertEqual(line['price_total'], orm_line.price_total)

    def test_the_projection_never_leaks_cost_or_margin_fields(self):
        # A whitelist regression guard: standard_price/margin reaching a
        # storefront payload would publish the company's cost base.
        payload = serialize_cart(self.order)
        flat = repr(payload)
        for leaked in ('standard_price', 'margin', 'purchase_price'):
            self.assertNotIn(leaked, flat)

    def test_quote_tax_groups_sum_to_the_orm_tax_amount(self):
        quote = serialize_quote(self.order)
        self.assertEqual(quote['grand_total'], self.order.amount_total)
        self.assertEqual(quote['subtotal'], self.order.amount_untaxed)
        summed = sum(group['amount'] for group in quote['tax_groups'])
        self.assertAlmostEqual(summed, self.order.amount_tax, places=2)

    def test_quote_of_an_empty_cart_is_all_zero(self):
        quote = serialize_quote(self.env['sale.order'])
        self.assertEqual(quote['grand_total'], 0.0)
        self.assertEqual(quote['tax_groups'], [])
```

- [ ] **Step 2: Run it to make sure it fails**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCartSerializer --stop-after-init
```
Expected: FAIL — `ImportError: cannot import name 'serialize_cart'`.

- [ ] **Step 3: Write the implementation**

```python
# odoo-addon/website_api/utils/cart.py
"""Cart and quote projections.

THE ONE RULE: every money value in here is READ from a field Odoo computed. No
addition, no multiplication, no rounding. That is what makes "Odoo is the
pricing oracle" a structural property rather than a code-review convention -
if this file has no arithmetic, the frontend has nothing to disagree with.

Field whitelists apply for the same reason they do in utils/catalog.py: a
sale.order carries cost and margin fields that must never reach a storefront.
"""

LINE_FIELDS = (
    'id', 'product_id', 'product_template_id', 'name', 'product_uom_qty',
    'product_uom_id', 'price_unit', 'discount', 'price_subtotal', 'price_tax',
    'price_total',
)


def _line(order_line):
    return {
        'id': order_line.id,
        'product_id': order_line.product_id.id,
        'product_template_id': order_line.product_id.product_tmpl_id.id,
        'name': order_line.name,
        'qty': order_line.product_uom_qty,
        'uom_id': order_line.product_uom_id.id,
        'price_unit': order_line.price_unit,
        'discount': order_line.discount,
        'price_subtotal': order_line.price_subtotal,
        'price_tax': order_line.price_tax,
        'price_total': order_line.price_total,
        'no_variant_attribute_value_ids': order_line.product_no_variant_attribute_value_ids.ids,
        'warning': order_line.shop_warning or '',
    }


def serialize_cart(order_sudo, warning=''):
    """Project the session's cart. An empty recordset yields an empty cart.

    We return a well-formed empty projection rather than null so the client has
    one shape to render and never branches on "no cart yet".
    """
    if not order_sudo:
        return {
            'id': None, 'state': None, 'currency': None, 'cart_quantity': 0,
            'lines': [], 'amount_untaxed': 0.0, 'amount_tax': 0.0,
            'amount_total': 0.0, 'warning': warning,
        }

    # website_order_line is the visible-lines subset (_show_in_cart); using
    # order_line would expose delivery and reward lines the shopper did not add.
    lines = order_sudo.website_order_line
    lines.read(list(LINE_FIELDS), load=None)  # single prefetch before the loop
    return {
        'id': order_sudo.id,
        'state': order_sudo.state,
        'currency': order_sudo.currency_id.name,
        'cart_quantity': order_sudo.cart_quantity,
        'lines': [_line(line) for line in lines],
        'amount_untaxed': order_sudo.amount_untaxed,
        'amount_tax': order_sudo.amount_tax,
        'amount_total': order_sudo.amount_total,
        'warning': warning,
    }


def serialize_quote(order_sudo):
    """Odoo's authoritative totals breakdown, for the checkout summary.

    tax_totals comes from account.tax._get_tax_totals_summary. We project its
    groups verbatim so the UI can show real tax lines; grand_total is Odoo's
    amount_total, never subtotal + tax added up here.
    """
    if not order_sudo:
        return {
            'currency': None, 'subtotal': 0.0, 'undiscounted_subtotal': 0.0,
            'tax_groups': [], 'tax_total': 0.0, 'delivery': None, 'grand_total': 0.0,
        }

    totals = order_sudo.tax_totals or {}
    groups = []
    for subtotal in totals.get('subtotals') or []:
        for group in subtotal.get('tax_groups') or []:
            groups.append({
                'name': group.get('group_name'),
                'base': group.get('base_amount_currency'),
                'amount': group.get('tax_amount_currency'),
            })

    return {
        'currency': order_sudo.currency_id.name,
        'subtotal': order_sudo.amount_untaxed,
        'undiscounted_subtotal': order_sudo.amount_undiscounted,
        'tax_groups': groups,
        'tax_total': order_sudo.amount_tax,
        'delivery': None,          # Slice 3 owns delivery
        'grand_total': order_sudo.amount_total,
    }
```

Add `from . import cart` to `utils/__init__.py` before `auth_guard`. Add `from . import test_cart` to `tests/__init__.py`.

- [ ] **Step 4: Run the tests and make sure they pass**

Same command as Step 2. Expected: 5 tests PASS.

If `tax_totals` keys differ from the spec's, read `addons/account/models/account_tax.py::_get_tax_totals_summary` and adapt the projection — **do not** compute the groups yourself.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/cart.py odoo-addon/website_api/utils/__init__.py odoo-addon/website_api/tests/ && git commit -m "feat: project Odoo-computed cart and quote totals"
```

---

## Task 3: GET /api/v1/cart and GET /api/v1/quote

**Files:**
- Create: `odoo-addon/website_api/controllers/cart.py`
- Modify: `odoo-addon/website_api/controllers/__init__.py`
- Test: `odoo-addon/website_api/tests/test_cart.py`

- [ ] **Step 1: Write the failing test**

Append to `tests/test_cart.py`:

```python
@tagged('post_install', '-at_install')
class TestCartRead(HttpCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)

    def test_anonymous_cart_is_empty_and_not_created_on_read(self):
        # A GET must never create a sale.order. Otherwise every crawler hit
        # leaves an abandoned cart behind and the ERP fills with junk.
        before = self.env['sale.order'].search_count([])
        body = self.url_open('/api/v1/cart').json()
        self.env.invalidate_all()
        self.assertIsNone(body['data']['cart']['id'])
        self.assertEqual(body['data']['cart']['lines'], [])
        self.assertEqual(self.env['sale.order'].search_count([]), before)

    def test_cart_response_is_never_shared_cache(self):
        response = self.url_open('/api/v1/cart')
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))
        self.assertIn('Cookie', response.headers.get('Vary', ''))

    def test_quote_of_an_empty_cart_is_zero(self):
        body = self.url_open('/api/v1/quote').json()
        self.assertEqual(body['data']['quote']['grand_total'], 0.0)
```

- [ ] **Step 2: Run it to make sure it fails**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCartRead --stop-after-init
```
Expected: FAIL — 404, so `body['data']` raises `KeyError`.

- [ ] **Step 3: Write the implementation**

```python
# odoo-addon/website_api/controllers/cart.py
"""Cart endpoints.

Shape notes that are load-bearing:

- NO ROUTE HERE ACCEPTS AN ORDER ID. The cart is always request.cart, resolved
  from request.session['sale_order_id']. The only client-supplied id is a LINE
  id, and Odoo validates its membership in the session's own cart
  (sale_order.py:413). That is the IDOR defence, and it is enforced by Odoo.

- NO save_session=False. The catalog routes set it because they are stateless;
  here the session IS the cart (sale_order_id) and the login. Setting it would
  make every add-to-cart create a fresh order.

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
        # a cart on read (see the test). Creation happens on first add.
        return _cart_response(request.cart)

    @http.route('/api/v1/quote', type='http', auth='public', methods=['GET'], csrf=False)
    @api_endpoint()
    def get_quote(self, **kwargs):
        return success({'quote': serialize_quote(request.cart)}, headers=NO_STORE)
```

Add to `controllers/__init__.py`:
```python
from . import cart
```

- [ ] **Step 4: Run the tests and make sure they pass**

Same command as Step 2. Expected: 3 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/controllers/ odoo-addon/website_api/tests/test_cart.py && git commit -m "feat: read the session cart and its authoritative quote"
```

---

## Task 4: POST /api/v1/cart/lines

**Files:**
- Modify: `odoo-addon/website_api/controllers/cart.py`
- Test: `odoo-addon/website_api/tests/test_cart.py`

Context: this is the first write. `_cart_add` handles dedup itself; our job is validation, cart creation on first add, and returning Odoo's numbers.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_cart.py`:

```python
@tagged('post_install', '-at_install')
class TestCartWrite(HttpCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)

    def _post(self, path, payload, method='POST'):
        """Post JSON with a valid double-submit CSRF pair.

        The token is seeded by the Slice 0 guard on any safe GET, so we make one
        first and echo the cookie back in the header - exactly what the browser
        client does.
        """
        self.url_open('/api/v1/me')                      # seeds the csrf_token cookie
        token = self.opener.cookies.get('csrf_token')
        return self.url_open(
            path,
            data=json.dumps(payload).encode(),
            headers={'Content-Type': 'application/json', 'X-CSRF-Token': token},
            method=method,
        )

    def test_adding_a_line_creates_a_draft_order_with_odoo_money(self):
        body = self._post('/api/v1/cart/lines',
                          {'product_id': self.product.id, 'quantity': 2}).json()
        cart = body['data']['cart']
        self.assertEqual(cart['cart_quantity'], 2)

        order = self.env['sale.order'].browse(cart['id'])
        self.assertEqual(order.state, 'draft')
        # THE ORACLE ASSERTION: the wire numbers are the ORM's numbers.
        self.assertEqual(cart['amount_total'], order.amount_total)
        self.assertEqual(cart['amount_tax'], order.amount_tax)
        self.assertEqual(cart['lines'][0]['price_subtotal'], order.order_line[0].price_subtotal)

    def test_adding_the_same_variant_twice_sums_one_line(self):
        # Guards the _cart_find_product_line dedup path (sale_order.py:318).
        self._post('/api/v1/cart/lines', {'product_id': self.product.id, 'quantity': 2})
        body = self._post('/api/v1/cart/lines',
                          {'product_id': self.product.id, 'quantity': 3}).json()
        cart = body['data']['cart']
        self.assertEqual(len(cart['lines']), 1, 'dedup failed: a second line was created')
        self.assertEqual(cart['lines'][0]['qty'], 5)

    def test_unknown_product_is_422(self):
        response = self._post('/api/v1/cart/lines', {'product_id': 99999999, 'quantity': 1})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'product_not_addable')

    def test_unpublished_product_cannot_be_added(self):
        # _is_add_to_cart_allowed is the gate; an unpublished product must not
        # be purchasable just because the caller guessed its id.
        hidden = self.env['product.product'].create({
            'name': 'Hidden Probe', 'list_price': 10.0, 'sale_ok': True,
            'is_published': False, 'type': 'consu',
        })
        response = self._post('/api/v1/cart/lines', {'product_id': hidden.id, 'quantity': 1})
        self.assertEqual(response.status_code, 422)

    def test_zero_or_negative_quantity_is_rejected_on_add(self):
        for bad in (0, -3):
            response = self._post('/api/v1/cart/lines',
                                  {'product_id': self.product.id, 'quantity': bad})
            self.assertEqual(response.status_code, 422, f'quantity={bad} was accepted')

    def test_missing_product_id_is_422(self):
        response = self._post('/api/v1/cart/lines', {'quantity': 1})
        self.assertEqual(response.status_code, 422)
```

Add `import json` at the top of the test module.

- [ ] **Step 2: Run it to make sure it fails**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCartWrite --stop-after-init
```
Expected: FAIL — 404 on `/api/v1/cart/lines`.

- [ ] **Step 3: Write the implementation**

Append to `controllers/cart.py`, inside `CartController`:

```python
    @http.route('/api/v1/cart/lines', type='http', auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    def add_line(self, **kwargs):
        body = json_body()
        product_id = require_int(body, 'product_id')
        quantity = require_int(body, 'quantity', default=1)
        if quantity <= 0:
            raise ApiError(422, 'invalid_quantity', 'Quantity must be a positive integer')

        # Validate BEFORE creating a cart, so a bad request never leaves an
        # empty sale.order behind.
        product = request.env['product.product'].browse(product_id).exists()
        if not product or not product.sudo()._is_add_to_cart_allowed():
            raise ApiError(422, 'product_not_addable', 'This product cannot be added to the cart')

        order_sudo = request.cart or request.website._create_cart()
        result = order_sudo._cart_add(
            product_id=product_id,
            quantity=quantity,
            uom_id=body.get('uom_id') and require_int(body, 'uom_id') or None,
            no_variant_attribute_value_ids=require_id_list(
                body, 'no_variant_attribute_value_ids'),
            product_custom_attribute_values=body.get('product_custom_attribute_values') or [],
        )
        return _cart_response(order_sudo, warning=result.get('warning') or '')
```

Notes for the implementer:
- `_is_add_to_cart_allowed` is called on a `sudo()` product because it reads publish state and `sale_ok`; the *authorization* decision it encodes is Odoo's, not ours.
- `_cart_add` already calls `_verify_cart_after_update()` unless `skip_cart_verification` is in context (`sale_order.py:343`), so do **not** call it again.

- [ ] **Step 4: Run the tests and make sure they pass**

Same command as Step 2. Expected: 6 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/controllers/cart.py odoo-addon/website_api/tests/test_cart.py && git commit -m "feat: add cart lines through Odoo's native cart methods"
```

---

## Task 5: PATCH and DELETE /api/v1/cart/lines/<id>, with the cross-cart denial

**Files:**
- Modify: `odoo-addon/website_api/controllers/cart.py`
- Test: `odoo-addon/website_api/tests/test_cart.py`

- [ ] **Step 1: Write the failing test**

Append to `TestCartWrite`:

```python
    def test_patching_a_line_sets_an_absolute_quantity(self):
        added = self._post('/api/v1/cart/lines',
                           {'product_id': self.product.id, 'quantity': 2}).json()
        line_id = added['data']['cart']['lines'][0]['id']

        body = self._post(f'/api/v1/cart/lines/{line_id}', {'quantity': 5},
                          method='PATCH').json()
        self.assertEqual(body['data']['cart']['lines'][0]['qty'], 5)

    def test_deleting_a_line_empties_the_cart(self):
        added = self._post('/api/v1/cart/lines',
                           {'product_id': self.product.id, 'quantity': 2}).json()
        line_id = added['data']['cart']['lines'][0]['id']

        body = self._post(f'/api/v1/cart/lines/{line_id}', {}, method='DELETE').json()
        self.assertEqual(body['data']['cart']['lines'], [])
        self.assertEqual(body['data']['cart']['cart_quantity'], 0)

    def test_patch_to_zero_removes_the_line(self):
        added = self._post('/api/v1/cart/lines',
                           {'product_id': self.product.id, 'quantity': 2}).json()
        line_id = added['data']['cart']['lines'][0]['id']
        body = self._post(f'/api/v1/cart/lines/{line_id}', {'quantity': 0},
                          method='PATCH').json()
        self.assertEqual(body['data']['cart']['lines'], [])

    def test_a_foreign_line_id_cannot_be_mutated(self):
        # THE IDOR TEST. Session A owns a line; session B (this one) tries to
        # change it. Odoo validates line membership in request.cart.order_line,
        # so the write must not land - and we must NOT 404, because that would
        # confirm the id exists in someone else's cart.
        victim_order = self.env['sale.order'].create({
            'partner_id': self.env.ref('base.public_partner').id,
            'website_id': self.website.id,
        })
        victim_line = self.env['sale.order.line'].create({
            'order_id': victim_order.id,
            'product_id': self.product.id,
            'product_uom_qty': 7,
        })

        response = self._post(f'/api/v1/cart/lines/{victim_line.id}', {'quantity': 99},
                              method='PATCH')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['cart']['warning'],
                        'a foreign line id should return a warning, not silence')

        victim_line.invalidate_recordset(['product_uom_qty'])
        self.assertEqual(victim_line.product_uom_qty, 7,
                         'IDOR: another session\'s line was modified')

    def test_a_nonexistent_line_id_does_not_leak_existence(self):
        response = self._post('/api/v1/cart/lines/99999999', {'quantity': 2}, method='PATCH')
        self.assertEqual(response.status_code, 200)
```

- [ ] **Step 2: Run it to make sure it fails**

Same command as Task 4 Step 2. Expected: FAIL — 404/405 on the PATCH route.

- [ ] **Step 3: Write the implementation**

Append to `CartController`:

```python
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
```

- [ ] **Step 4: Run the tests and make sure they pass**

Expected: 11 tests in `TestCartWrite` PASS.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/controllers/cart.py odoo-addon/website_api/tests/test_cart.py && git commit -m "feat: update and remove cart lines, rejecting foreign line ids"
```

---

## Task 6: CSRF denial tests and the no-order-id contract test

**Files:**
- Test: `odoo-addon/website_api/tests/test_cart.py`

Context: Slice 0 built the CSRF guard but had no mutation to point it at. This is where it earns its keep. These are **pure test tasks** — if they need production changes, the guard is wrong and the fix belongs in `utils/auth_guard.py`.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_cart.py`:

```python
@tagged('post_install', '-at_install')
class TestCartCsrf(HttpCase, CartFixtures):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._seed(cls.env)

    def setUp(self):
        super().setUp()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', 'http://localhost:3100')
        self.url_open('/api/v1/me')  # seed the csrf_token cookie
        self.token = self.opener.cookies.get('csrf_token')

    def _lines_count(self):
        return self.env['sale.order.line'].search_count(
            [('product_id', '=', self.product.id)])

    def _add(self, headers):
        return self.url_open(
            '/api/v1/cart/lines',
            data=json.dumps({'product_id': self.product.id, 'quantity': 1}).encode(),
            headers={'Content-Type': 'application/json', **headers},
        )

    def test_a_forged_origin_is_rejected_and_writes_nothing(self):
        before = self._lines_count()
        response = self._add({'X-CSRF-Token': self.token, 'Origin': 'https://evil.example'})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'origin_rejected')
        self.env.invalidate_all()
        self.assertEqual(self._lines_count(), before, 'a forged-origin request wrote a line')

    def test_a_missing_csrf_token_is_rejected(self):
        before = self._lines_count()
        response = self._add({'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'csrf_failed')
        self.env.invalidate_all()
        self.assertEqual(self._lines_count(), before)

    def test_a_mismatched_csrf_token_is_rejected(self):
        response = self._add({'X-CSRF-Token': 'not-the-cookie-value',
                              'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)

    def test_a_matching_token_and_allowed_origin_succeeds(self):
        # The positive control. Without it the three tests above would still
        # pass if the endpoint were simply broken.
        response = self._add({'X-CSRF-Token': self.token, 'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 200)


@tagged('post_install', '-at_install')
class TestCartUrlSurface(HttpCase):

    def test_no_cart_route_accepts_an_order_id(self):
        """Contract test against a future IDOR regression.

        The cart is session-bound. If someone ever adds /api/v1/cart/<int:id>,
        authorization silently moves from "the session owns this cart" to
        "the caller knows the number", and that is exactly the mistake this
        project's locked decisions exist to prevent.
        """
        cart_rules = [
            rule for rule in self.env['ir.http'].routing_map().iter_rules()
            if rule.rule.startswith('/api/v1/cart') or rule.rule.startswith('/api/v1/quote')
        ]
        self.assertTrue(cart_rules, 'cart routes are not registered at all')
        for rule in cart_rules:
            self.assertNotIn(
                'order_id', rule.arguments,
                f'{rule.rule} accepts an order id; the cart must come from the session')
            for argument in rule.arguments:
                self.assertEqual(
                    argument, 'line_id',
                    f'{rule.rule} takes an unexpected path argument {argument!r}')
```

- [ ] **Step 2: Run it**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCartCsrf,/website_api:TestCartUrlSurface --stop-after-init
```
Expected: these should PASS against the Slice 0 guard. **If any fail, fix `utils/auth_guard.py`, not the test** — a failure here means cookie-authenticated mutations are forgeable cross-site. Report what you changed.

- [ ] **Step 3: Commit**

```bash
git add odoo-addon/website_api/tests/test_cart.py && git commit -m "test: prove CSRF denial blocks cart writes and no route takes an order id"
```

---

## Task 7: POST /api/v1/auth/login

**Files:**
- Create: `odoo-addon/website_api/controllers/auth.py`
- Create: `odoo-addon/website_api/utils/throttle.py`
- Modify: `odoo-addon/website_api/controllers/__init__.py`, `utils/__init__.py`
- Test: `odoo-addon/website_api/tests/test_auth.py`

- [ ] **Step 1: Write the failing test**

```python
# odoo-addon/website_api/tests/test_auth.py
import json

from odoo.tests import HttpCase, tagged


@tagged('post_install', '-at_install')
class AuthCase(HttpCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.portal_user = cls.env['res.users'].create({
            'name': 'Portal Probe',
            'login': 'portal.probe@example.com',
            'password': 'portal-probe-pw-1',
            'group_ids': [(6, 0, [cls.env.ref('base.group_portal').id])],
        })
        cls.internal_user = cls.env['res.users'].create({
            'name': 'Internal Probe',
            'login': 'internal.probe@example.com',
            'password': 'internal-probe-pw-1',
            'group_ids': [(6, 0, [cls.env.ref('base.group_user').id])],
        })

    def setUp(self):
        super().setUp()
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.allowed_origins', 'http://localhost:3100')
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')

    def post(self, path, payload):
        return self.url_open(
            path,
            data=json.dumps(payload).encode(),
            headers={
                'Content-Type': 'application/json',
                'X-CSRF-Token': self.token,
                'Origin': 'http://localhost:3100',
            },
        )


@tagged('post_install', '-at_install')
class TestLogin(AuthCase):

    def test_a_portal_user_logs_in_and_the_session_sticks(self):
        body = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        }).json()
        self.assertFalse(body['data']['mfa_required'])
        self.assertEqual(body['data']['user']['id'], self.portal_user.id)

        # The session must survive the response, or the cart is anonymous again
        # on the very next request. This is what save_session=False would break.
        me = self.url_open('/api/v1/me').json()
        self.assertTrue(me['data']['authenticated'])

    def test_an_internal_user_is_refused_and_left_logged_out(self):
        # No employee session may ever be minted through the storefront API.
        # Correct credentials, and still 403.
        response = self.post('/api/v1/auth/login', {
            'login': 'internal.probe@example.com', 'password': 'internal-probe-pw-1',
        })
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'internal_login_forbidden')

        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'],
                         'an internal session survived a rejected login')

    def test_a_wrong_password_is_401_with_a_generic_message(self):
        response = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'wrong',
        })
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()['error']['code'], 'invalid_credentials')

    def test_an_unknown_login_is_indistinguishable_from_a_wrong_password(self):
        # User enumeration guard: same status, same code, same message.
        unknown = self.post('/api/v1/auth/login', {
            'login': 'nobody@example.com', 'password': 'wrong',
        })
        wrong = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'also-wrong',
        })
        self.assertEqual(unknown.status_code, wrong.status_code)
        self.assertEqual(unknown.json()['error'], wrong.json()['error'])

    def test_login_without_a_csrf_token_is_refused(self):
        response = self.url_open(
            '/api/v1/auth/login',
            data=json.dumps({'login': 'portal.probe@example.com',
                             'password': 'portal-probe-pw-1'}).encode(),
            headers={'Content-Type': 'application/json'},
        )
        self.assertEqual(response.status_code, 403)

    def test_repeated_failures_trip_the_account_throttle(self):
        for _ in range(6):
            self.post('/api/v1/auth/login',
                      {'login': 'portal.probe@example.com', 'password': 'wrong'})
        # The correct password is now refused during the cooldown window, and
        # the response must not reveal that the password was right.
        response = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        })
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'login_throttled')

    def test_logging_out_clears_the_session(self):
        self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        })
        self.url_open('/api/v1/me')
        self.token = self.opener.cookies.get('csrf_token')
        response = self.post('/api/v1/auth/logout', {})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['data']['logged_out'])

        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'])

    def test_logout_requires_a_session(self):
        response = self.post('/api/v1/auth/logout', {})
        self.assertEqual(response.status_code, 401)
```

- [ ] **Step 2: Run it to make sure it fails**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestLogin --stop-after-init
```
Expected: FAIL — 404 on `/api/v1/auth/login`.

- [ ] **Step 3: Write the throttle helper**

```python
# odoo-addon/website_api/utils/throttle.py
"""Best-effort per-account login throttle.

Odoo's own _assert_can_auth cools down per SOURCE IP (res_users.py:1212), which
an attacker defeats by rotating IPs against one account. This counter is keyed
on the login string instead, closing that gap.

It is DELIBERATELY best-effort and process-local, exactly like Odoo's own
_login_failures map (res_users.py:1245): with multiple workers each holds its
own counter. The real front line is the Nginx limit_req zone on /api/v1/auth/,
and Slice 5 moves this to a shared store. Do not mistake it for a hard lockout.
"""

import datetime
import threading

MAX_FAILURES = 5
COOLDOWN = datetime.timedelta(minutes=5)

_lock = threading.Lock()
_failures = {}


def _now():
    return datetime.datetime.now()


def is_locked(login):
    with _lock:
        count, last = _failures.get(login, (0, None))
    if count < MAX_FAILURES or last is None:
        return False
    if _now() - last > COOLDOWN:
        clear(login)
        return False
    return True


def record_failure(login):
    with _lock:
        count, _last = _failures.get(login, (0, None))
        _failures[login] = (count + 1, _now())


def clear(login):
    with _lock:
        _failures.pop(login, None)
```

- [ ] **Step 4: Write the controller**

```python
# odoo-addon/website_api/controllers/auth.py
"""Headless login backed by Odoo's own credential machinery.

We call res.users.authenticate through request.session.authenticate rather than
checking passwords ourselves, so password hashing, auth_totp, the per-IP
cooldown and any auth addon the customer installs all keep working. This is the
whole point of the "no custom JWT, forward Odoo's native session" decision.

TWO THINGS THAT WILL BITE A FUTURE EDITOR:

1. No save_session=False anywhere here. The session IS the login.

2. After the session becomes authenticated, request.env and the request.pricelist
   / request.cart lazies still describe the PUBLIC user - apply_request_context()
   ran at the top of the guard, before the credentials were checked. Every path
   that finalizes a session must re-bind them (see _after_login), or the shopper
   gets the anonymous pricelist on their first authenticated response.
"""

import logging

from odoo import http
from odoo.exceptions import AccessDenied
from odoo.http import request

from ..utils.auth_guard import api_endpoint, require_user
from ..utils.body import json_body
from ..utils.cart import serialize_cart
from ..utils.context import apply_request_context
from ..utils.merge import merge_guest_cart
from ..utils.response import ApiError, success
from ..utils import throttle

_logger = logging.getLogger(__name__)

NO_STORE = [('Cache-Control', 'private, no-store'), ('Vary', 'Cookie')]

# One message for "no such account" and "wrong password" alike. Distinguishing
# them turns the endpoint into a free account-existence oracle.
_INVALID = ('invalid_credentials', 'Login or password is incorrect')


def _reject_internal_user(uid):
    """Refuse employee logins through the storefront API, and burn the session.

    _is_internal() is membership of base.group_user (res_users.py:1162). An
    employee session minted here would carry backend record-rule reach into a
    surface designed for customers.
    """
    user = request.env['res.users'].sudo().browse(uid)
    if user._is_internal():
        request.session.logout(keep_db=True)
        raise ApiError(403, 'internal_login_forbidden',
                       'This account cannot sign in here')


def _after_login(guest_cart_id):
    """Rebind the request to the now-authenticated user, then merge the cart."""
    request.update_env(user=request.session.uid)
    apply_request_context()
    cart_sudo = merge_guest_cart(guest_cart_id)
    user = request.env.user
    return success({
        'mfa_required': False,
        'user': {'id': user.id, 'name': user.name, 'email': user.email},
        'cart': serialize_cart(cart_sudo),
    }, headers=NO_STORE)


class AuthController(http.Controller):

    @http.route('/api/v1/auth/login', type='http', auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    def login(self, **kwargs):
        body = json_body()
        login = (body.get('login') or '').strip()
        password = body.get('password') or ''
        if not login or not password:
            raise ApiError(422, 'invalid_field', 'login and password are required')

        if throttle.is_locked(login):
            raise ApiError(403, 'login_throttled',
                           'Too many attempts. Try again in a few minutes.')

        # Read the guest cart id BEFORE authenticating: session.authenticate ->
        # finalize rewrites the session, and _get_and_cache_current_cart would
        # then reassign the guest cart to the partner behind our back
        # (website.py:802-808), destroying the information the merge needs.
        guest_cart_id = request.session.get('sale_order_id')

        try:
            request.session.authenticate(
                request.env,
                {'type': 'password', 'login': login, 'password': password},
            )
        except AccessDenied as exc:
            throttle.record_failure(login)
            _logger.info("website_api: failed login for %r", login)
            raise ApiError(401, *_INVALID) from exc

        # Runs whether or not MFA is pending: a partial session for an employee
        # must not survive either.
        _reject_internal_user(request.session.uid or request.session.get('pre_uid'))

        if not request.session.uid:
            # Partial session: Odoo withheld finalize because TOTP is enabled
            # (http.py:1222). Do NOT merge yet - the user is not authenticated.
            return success({'mfa_required': True}, headers=NO_STORE)

        throttle.clear(login)
        return _after_login(guest_cart_id)

    @http.route('/api/v1/auth/mfa', type='http', auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    def mfa(self, **kwargs):
        body = json_body()
        pre_uid = request.session.get('pre_uid')
        if not pre_uid:
            raise ApiError(409, 'no_pending_mfa', 'No login is awaiting a second factor')

        raw_token = str(body.get('totp_token') or '').strip()
        user = request.env['res.users'].sudo().browse(pre_uid)
        guest_cart_id = request.session.get('sale_order_id')

        try:
            token = int(''.join(raw_token.split()))
        except ValueError as exc:
            raise ApiError(422, 'invalid_totp_format', 'Invalid authentication code format') from exc

        try:
            # _assert_can_auth applies the same per-IP cooldown to TOTP guesses
            # as to passwords, which is what keeps the second factor from being
            # brute-forceable in six digits.
            with user._assert_can_auth(user=user.id):
                user._check_credentials(
                    {'type': user._mfa_type(), 'token': token},
                    {'interactive': True},
                )
        except AccessDenied as exc:
            raise ApiError(401, 'invalid_totp', 'Invalid authentication code') from exc

        request.session.finalize(request.env)
        _reject_internal_user(request.session.uid)   # defence in depth
        return _after_login(guest_cart_id)

    @http.route('/api/v1/auth/logout', type='http', auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    @require_user
    def logout(self, **kwargs):
        request.session.logout(keep_db=True)
        return success({'logged_out': True}, headers=NO_STORE)
```

Add `from . import auth` to `controllers/__init__.py` and `from . import throttle` to `utils/__init__.py` (before `auth_guard`). Add `from . import test_auth` to `tests/__init__.py`.

`utils/merge.py` does not exist yet — Task 8 writes it. To keep this task's import chain valid (a missing module makes the whole addon unimportable — see CLAUDE.md), create `utils/merge.py` **now** with the final signature and a temporary body:

```python
# odoo-addon/website_api/utils/merge.py  (filled in by Task 8)
from odoo.http import request


def merge_guest_cart(guest_cart_id):
    return request.cart
```

- [ ] **Step 5: Run the tests and make sure they pass**

Same command as Step 2. Expected: 8 tests in `TestLogin` PASS.

- [ ] **Step 6: Commit**

```bash
git add odoo-addon/website_api/controllers/auth.py odoo-addon/website_api/utils/throttle.py odoo-addon/website_api/utils/merge.py odoo-addon/website_api/controllers/__init__.py odoo-addon/website_api/utils/__init__.py odoo-addon/website_api/tests/ && git commit -m "feat: headless login and logout via Odoo's own credential machinery"
```

---

## Task 8: Guest → user cart merge

**Files:**
- Modify: `odoo-addon/website_api/utils/merge.py`
- Test: `odoo-addon/website_api/tests/test_auth.py`

Context: Odoo 19 has **no line-level dedup merge**. `_get_and_cache_current_cart` merely reparents the session cart (`website.py:808`), and the abandoned-cart path silently prefers one cart over the other. A shopper who fills a cart anonymously and then logs in with an older cart on their account would lose one of them.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_auth.py`:

```python
@tagged('post_install', '-at_install')
class TestCartMergeOnLogin(AuthCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.website = cls.env['website'].search([], limit=1)
        cls.product_a, cls.product_b, cls.product_c = [
            cls.env['product.product'].create({
                'name': f'Merge Probe {suffix}', 'list_price': 10.0,
                'sale_ok': True, 'is_published': True, 'type': 'consu',
            })
            for suffix in ('A', 'B', 'C')
        ]

    def _add(self, product, quantity):
        return self.post('/api/v1/cart/lines',
                         {'product_id': product.id, 'quantity': quantity})

    def _user_cart(self):
        return self.env['sale.order'].search([
            ('partner_id', '=', self.portal_user.partner_id.id),
            ('website_id', '=', self.website.id),
            ('state', '=', 'draft'),
        ], limit=1)

    def test_guest_lines_merge_into_the_users_existing_cart(self):
        # Pre-existing cart on the account: A(3), C(1).
        user_cart = self.env['sale.order'].create({
            'partner_id': self.portal_user.partner_id.id,
            'website_id': self.website.id,
        })
        for product, qty in ((self.product_a, 3), (self.product_c, 1)):
            self.env['sale.order.line'].create({
                'order_id': user_cart.id, 'product_id': product.id,
                'product_uom_qty': qty,
            })

        # Anonymous cart in this session: A(2), B(1).
        self._add(self.product_a, 2)
        self._add(self.product_b, 1)
        guest_cart_id = self.post('/api/v1/cart/lines',
                                  {'product_id': self.product_b.id,
                                   'quantity': 0}).json()['data']['cart']['id']

        body = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        }).json()

        merged = {line['product_id']: line['qty'] for line in body['data']['cart']['lines']}
        self.assertEqual(merged.get(self.product_a.id), 5, 'quantities were not summed')
        self.assertEqual(merged.get(self.product_b.id), 1, 'a guest-only line was lost')
        self.assertEqual(merged.get(self.product_c.id), 1, 'a user-only line was lost')
        self.assertEqual(body['data']['cart']['id'], user_cart.id,
                         'the merge target must be the user\'s own cart')

        guest_cart = self.env['sale.order'].browse(guest_cart_id)
        guest_cart.invalidate_recordset(['state'])
        self.assertEqual(guest_cart.state, 'cancel',
                         'the guest cart must be cancelled, never deleted')

    def test_a_guest_cart_with_no_user_cart_is_simply_adopted(self):
        self._add(self.product_a, 2)
        body = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        }).json()
        cart = body['data']['cart']
        self.assertEqual(len(cart['lines']), 1)
        self.assertEqual(cart['lines'][0]['qty'], 2)
        self.assertEqual(
            self.env['sale.order'].browse(cart['id']).partner_id,
            self.portal_user.partner_id,
            'an adopted guest cart must be reassigned to the partner')

    def test_logging_in_with_no_guest_cart_keeps_the_user_cart(self):
        user_cart = self.env['sale.order'].create({
            'partner_id': self.portal_user.partner_id.id,
            'website_id': self.website.id,
        })
        self.env['sale.order.line'].create({
            'order_id': user_cart.id, 'product_id': self.product_c.id,
            'product_uom_qty': 4,
        })
        body = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        }).json()
        self.assertEqual(body['data']['cart']['lines'][0]['qty'], 4)

    def test_merging_re_evaluates_prices_under_the_users_pricelist(self):
        # Prices belong to Odoo even across a merge: the guest may have been on
        # a geo/anonymous pricelist that the account does not get.
        self._add(self.product_a, 1)
        body = self.post('/api/v1/auth/login', {
            'login': 'portal.probe@example.com', 'password': 'portal-probe-pw-1',
        }).json()
        cart = self.env['sale.order'].browse(body['data']['cart']['id'])
        self.assertEqual(cart.pricelist_id,
                         self.portal_user.partner_id.property_product_pricelist)
        self.assertEqual(body['data']['cart']['lines'][0]['price_unit'],
                         cart.order_line[0].price_unit)
```

- [ ] **Step 2: Run it to make sure it fails**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestCartMergeOnLogin --stop-after-init
```
Expected: FAIL — the stub returns `request.cart` without merging, so `product_c` is missing (or the merge target is the guest cart).

- [ ] **Step 3: Write the implementation**

```python
# odoo-addon/website_api/utils/merge.py
"""Guest -> user cart merge on login.

WHY THIS EXISTS: Odoo 19 has no line-level merge. _get_and_cache_current_cart
only REASSIGNS the session cart to the partner (website.py:808), and the
abandoned-cart branch (website.py:819-830) silently prefers one cart over the
other. A shopper who fills a cart anonymously and then signs in with an older
cart on their account loses one of the two. Nothing in Odoo fixes that for us.

THE RULE:
  - dedup by Odoo's own _cart_find_product_line identity (product + uom +
    no_variant attrs), quantities summed;
  - the target is the LOGGED-IN user's existing cart;
  - prices are re-evaluated under the user's pricelist - we never carry a
    guest price across, and we never add money ourselves; _cart_add recomputes
    every line;
  - the guest cart is CANCELLED, not deleted, so the record survives for
    support and analytics.
"""

import logging

from odoo.http import request

_logger = logging.getLogger(__name__)


def _find_user_cart(partner, website, exclude_id):
    return request.env['sale.order'].sudo().search([
        ('partner_id', '=', partner.id),
        ('website_id', '=', website.id),
        ('state', '=', 'draft'),
        ('id', '!=', exclude_id or 0),
    ], order='id desc', limit=1)


def merge_guest_cart(guest_cart_id):
    """Reconcile the pre-login cart with the account's cart. Returns the winner.

    Call ONLY after the session is finalized and the request env has been
    rebound to the logged-in user.
    """
    website = request.website
    partner = request.env.user.partner_id
    SaleOrder = request.env['sale.order'].sudo()

    guest_cart = SaleOrder.browse(guest_cart_id).exists() if guest_cart_id else SaleOrder
    if guest_cart and guest_cart.state != 'draft':
        # A concurrent login in another tab already merged and cancelled it.
        # Second run must no-op rather than resurrect a cancelled cart.
        guest_cart = SaleOrder

    user_cart = _find_user_cart(partner, website, exclude_id=guest_cart.id)

    if not guest_cart:
        if user_cart:
            request.session['sale_order_id'] = user_cart.id
        return user_cart

    if not user_cart:
        # Nothing to reconcile: adopt the guest cart. _update_address is Odoo's
        # own path and re-evaluates the pricelist and fiscal position for the
        # partner (website.py:808).
        guest_cart._update_address(partner.id, ['partner_id'])
        request.session['sale_order_id'] = guest_cart.id
        return guest_cart

    for line in guest_cart.website_order_line:
        # _cart_add sums onto a matching line and creates one otherwise, and it
        # prices every line under the TARGET cart's pricelist. No arithmetic here.
        user_cart._cart_add(
            product_id=line.product_id.id,
            quantity=line.product_uom_qty,
            uom_id=line.product_uom_id.id,
            no_variant_attribute_value_ids=line.product_no_variant_attribute_value_ids.ids,
        )

    guest_cart.action_cancel()
    request.session['sale_order_id'] = user_cart.id
    user_cart._verify_cart()
    _logger.info("website_api: merged guest cart %s into %s", guest_cart.id, user_cart.id)

    # request.cart is a lazy that may already have resolved to the guest cart.
    request.cart = user_cart
    return user_cart
```

- [ ] **Step 4: Run the tests and make sure they pass**

Same command as Step 2. Expected: 4 tests PASS.

If `_verify_cart` raises on a cart with no deliverable products, guard it — read `sale_order.py:637` first and only skip it for a documented reason.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/merge.py odoo-addon/website_api/tests/test_auth.py && git commit -m "feat: merge the guest cart into the user's cart on login"
```

---

## Task 9: TOTP second factor

**Files:**
- Test: `odoo-addon/website_api/tests/test_auth.py`
- Modify: `odoo-addon/website_api/controllers/auth.py` (only if the tests expose a defect)

Context: the controller was written in Task 7; this task proves it. `auth_totp` must be installed — check `__manifest__.py` and add it to `depends` if absent, then reinstall.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_auth.py`:

```python
@tagged('post_install', '-at_install')
class TestMfa(AuthCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.totp_user = cls.env['res.users'].create({
            'name': 'Totp Probe',
            'login': 'totp.probe@example.com',
            'password': 'totp-probe-pw-1',
            'group_ids': [(6, 0, [cls.env.ref('base.group_portal').id])],
        })
        cls.totp_secret = cls.env['auth_totp.wizard']._generate_secret() \
            if hasattr(cls.env['auth_totp.wizard'], '_generate_secret') else None
        # Enable TOTP the way Odoo's own tests do; read
        # addons/auth_totp/tests/test_totp.py for the current helper and mirror it.
        cls.totp_user.sudo().write({'totp_secret': cls._make_secret()})

    @classmethod
    def _make_secret(cls):
        import base64
        import os
        return base64.b32encode(os.urandom(20)).decode()

    def _current_code(self):
        # Derive the code from the user's own secret rather than mocking the
        # check: mocking would prove only that our controller calls a stub.
        from odoo.addons.auth_totp.models.totp import TOTP
        secret = self.totp_user.sudo().totp_secret
        import base64
        return TOTP(base64.b32decode(secret, casefold=True)).generate().zfill(6)

    def test_a_password_alone_does_not_finalize_a_totp_session(self):
        body = self.post('/api/v1/auth/login', {
            'login': 'totp.probe@example.com', 'password': 'totp-probe-pw-1',
        }).json()
        self.assertTrue(body['data']['mfa_required'])
        self.assertNotIn('user', body['data'],
                         'a partial session must not expose the user')

        # The critical assertion: the session is NOT usable yet.
        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'],
                         'a TOTP user got a usable session from a password alone')

    def test_a_valid_code_finalizes_the_session(self):
        self.post('/api/v1/auth/login', {
            'login': 'totp.probe@example.com', 'password': 'totp-probe-pw-1',
        })
        body = self.post('/api/v1/auth/mfa', {'totp_token': self._current_code()}).json()
        self.assertFalse(body['data']['mfa_required'])
        self.assertEqual(body['data']['user']['id'], self.totp_user.id)

        me = self.url_open('/api/v1/me').json()
        self.assertTrue(me['data']['authenticated'])

    def test_a_wrong_code_is_401_and_leaves_the_session_partial(self):
        self.post('/api/v1/auth/login', {
            'login': 'totp.probe@example.com', 'password': 'totp-probe-pw-1',
        })
        response = self.post('/api/v1/auth/mfa', {'totp_token': '000000'})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()['error']['code'], 'invalid_totp')

        me = self.url_open('/api/v1/me').json()
        self.assertFalse(me['data']['authenticated'])

    def test_a_malformed_code_is_422(self):
        self.post('/api/v1/auth/login', {
            'login': 'totp.probe@example.com', 'password': 'totp-probe-pw-1',
        })
        response = self.post('/api/v1/auth/mfa', {'totp_token': 'not-a-code'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'invalid_totp_format')

    def test_mfa_without_a_pending_login_is_409(self):
        response = self.post('/api/v1/auth/mfa', {'totp_token': '123456'})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()['error']['code'], 'no_pending_mfa')
```

- [ ] **Step 2: Run it**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api:TestMfa --stop-after-init
```

The TOTP-secret and code-generation helpers above are a best guess at Odoo 19's API. **Read `/Users/hacenemeziani/Documents/github/odoo19/server/addons/auth_totp/tests/test_totp.py` and mirror whatever it actually does** — do not invent a helper. If `auth_totp` is not in `website_api`'s `depends`, add it and reinstall with `-u website_api`.

- [ ] **Step 3: Fix any defect the tests expose, in the controller**

- [ ] **Step 4: Re-run until green**

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/ && git commit -m "test: honour TOTP through the partial-session protocol"
```

---

## Task 10: Next.js cart client and islands

**Files:**
- Create: `nextjs-app/lib/cart.ts`, `components/CartProvider.tsx`, `components/AddToCartIsland.tsx`, `components/MiniCart.tsx`, `components/CartContents.tsx`, `app/cart/page.tsx`
- Modify: `nextjs-app/app/shop/[slug]/page.tsx` (mount the add button), `nextjs-app/app/layout.tsx` (mount the provider + mini-cart)

Context: **no price arithmetic may exist in any of these files.** Every displayed money value is a field from the response. The islands may reorder and format, never compute. A `toFixed()` on an Odoo-supplied number is formatting and is fine; `qty * price` is not.

- [ ] **Step 1: Write `lib/cart.ts`**

```ts
// nextjs-app/lib/cart.ts
'use client';

/**
 * Browser-side cart client.
 *
 * Everything here is `no-store` and same-origin: the cart is per-customer, so a
 * shared cache entry would serve one shopper's lines to another. The CSRF token
 * is the double-submit cookie the Odoo guard seeds on any safe GET — we read it
 * and echo it in a header, which a cross-site form cannot do.
 *
 * There is deliberately NO money arithmetic in this module or its consumers.
 * Odoo computes every amount; we render what it returns.
 */

export type CartLine = {
  id: number;
  product_id: number;
  product_template_id: number;
  name: string;
  qty: number;
  uom_id: number;
  price_unit: number;
  discount: number;
  price_subtotal: number;
  price_tax: number;
  price_total: number;
  no_variant_attribute_value_ids: number[];
  warning: string;
};

export type Cart = {
  id: number | null;
  state: string | null;
  currency: string | null;
  cart_quantity: number;
  lines: CartLine[];
  amount_untaxed: number;
  amount_tax: number;
  amount_total: number;
  warning: string;
};

export type Quote = {
  currency: string | null;
  subtotal: number;
  undiscounted_subtotal: number;
  tax_groups: { name: string; base: number; amount: number }[];
  tax_total: number;
  delivery: null;
  grand_total: number;
};

export const EMPTY_CART: Cart = {
  id: null, state: null, currency: null, cart_quantity: 0, lines: [],
  amount_untaxed: 0, amount_tax: 0, amount_total: 0, warning: '',
};

function csrfToken(): string {
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : '';
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken(),
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body?.error?.message ?? 'Request failed');
  }
  return body.data as T;
}

/** Ensure the double-submit cookie exists before the first mutation. */
export async function primeCsrf(): Promise<void> {
  if (!csrfToken()) await fetch('/api/v1/me', { cache: 'no-store', credentials: 'same-origin' });
}

export async function getCart(): Promise<Cart> {
  return (await call<{ cart: Cart }>('/api/v1/cart', { method: 'GET' })).cart;
}

export async function getQuote(): Promise<Quote> {
  return (await call<{ quote: Quote }>('/api/v1/quote', { method: 'GET' })).quote;
}

export async function addLine(productId: number, quantity: number): Promise<Cart> {
  await primeCsrf();
  return (await call<{ cart: Cart }>('/api/v1/cart/lines', {
    method: 'POST',
    body: JSON.stringify({ product_id: productId, quantity }),
  })).cart;
}

export async function setLineQuantity(lineId: number, quantity: number): Promise<Cart> {
  await primeCsrf();
  return (await call<{ cart: Cart }>(`/api/v1/cart/lines/${lineId}`, {
    method: 'PATCH',
    body: JSON.stringify({ quantity }),
  })).cart;
}

export async function removeLine(lineId: number): Promise<Cart> {
  await primeCsrf();
  return (await call<{ cart: Cart }>(`/api/v1/cart/lines/${lineId}`, {
    method: 'DELETE',
  })).cart;
}
```

- [ ] **Step 2: Write `components/CartProvider.tsx`**

```tsx
// nextjs-app/components/CartProvider.tsx
'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';

import { EMPTY_CART, getCart, type Cart } from '@/lib/cart';

/**
 * Holds the authoritative cart.
 *
 * "Authoritative" is the whole contract: islands may show an optimistic count
 * while a request is in flight, but every response REPLACES local state. If
 * Odoo caps a quantity for stock, crosses a pricelist tier, or merges lines,
 * the UI corrects itself rather than arguing.
 */
type CartContextValue = {
  cart: Cart;
  pending: boolean;
  apply: (next: Cart) => void;
  refresh: () => Promise<void>;
};

const CartContext = createContext<CartContextValue | null>(null);

export function useCart(): CartContextValue {
  const value = useContext(CartContext);
  if (!value) throw new Error('useCart must be used inside CartProvider');
  return value;
}

export default function CartProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<Cart>(EMPTY_CART);
  const [pending, setPending] = useState(false);

  const refresh = useCallback(async () => {
    setPending(true);
    try {
      setCart(await getCart());
    } catch {
      /* leave the last known cart on a transient failure */
    } finally {
      setPending(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return (
    <CartContext.Provider value={{ cart, pending, apply: setCart, refresh }}>
      {children}
    </CartContext.Provider>
  );
}
```

- [ ] **Step 3: Write `components/AddToCartIsland.tsx`**

```tsx
// nextjs-app/components/AddToCartIsland.tsx
'use client';

import { useState } from 'react';

import { useCart } from '@/components/CartProvider';
import { addLine } from '@/lib/cart';

export default function AddToCartIsland({ productId }: { productId: number }) {
  const { apply } = useCart();
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');

  async function submit() {
    setBusy(true);
    setWarning('');
    try {
      // Odoo's response is the new truth, including any quantity it capped.
      const next = await addLine(productId, quantity);
      apply(next);
      if (next.warning) setWarning(next.warning);
    } catch (error) {
      setWarning(error instanceof Error ? error.message : 'Could not add to cart');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3" data-testid="add-to-cart">
      <input
        type="number"
        min={1}
        value={quantity}
        onChange={(event) => setQuantity(Math.max(1, Number(event.target.value) || 1))}
        className="w-16 rounded border px-2 py-1"
        aria-label="Quantity"
        data-testid="add-qty"
      />
      <button
        type="button"
        onClick={submit}
        disabled={busy}
        className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
        data-testid="add-button"
      >
        {busy ? 'Adding…' : 'Add to cart'}
      </button>
      {warning ? <p className="text-sm text-amber-700" data-testid="cart-warning">{warning}</p> : null}
    </div>
  );
}
```

- [ ] **Step 4: Write `components/MiniCart.tsx`**

```tsx
// nextjs-app/components/MiniCart.tsx
'use client';

import Link from 'next/link';

import { useCart } from '@/components/CartProvider';

export default function MiniCart() {
  const { cart } = useCart();
  return (
    <Link href="/cart" className="text-sm" data-testid="mini-cart">
      Cart (<span data-testid="mini-cart-count">{cart.cart_quantity}</span>)
    </Link>
  );
}
```

- [ ] **Step 5: Write `components/CartContents.tsx`**

```tsx
// nextjs-app/components/CartContents.tsx
'use client';

import { useEffect, useState } from 'react';

import { useCart } from '@/components/CartProvider';
import { getQuote, removeLine, setLineQuantity, type Quote } from '@/lib/cart';

/**
 * Lines and totals, rendered straight from Odoo's numbers.
 *
 * Note what is absent: no `qty * price_unit`, no `subtotal + tax`. Every figure
 * below is a field Odoo computed. That is the locked "Odoo is the pricing
 * oracle" decision expressed as code — a grep for arithmetic in this file
 * should come back empty.
 */
export default function CartContents() {
  const { cart, apply } = useCart();
  const [quote, setQuote] = useState<Quote | null>(null);

  useEffect(() => {
    getQuote().then(setQuote).catch(() => setQuote(null));
  }, [cart.id, cart.cart_quantity, cart.amount_total]);

  if (!cart.lines.length) {
    return <p data-testid="cart-empty">Your cart is empty.</p>;
  }

  return (
    <div data-testid="cart-contents">
      <ul>
        {cart.lines.map((line) => (
          <li key={line.id} className="flex items-center gap-4 border-b py-3" data-testid="cart-line">
            <span className="flex-1" data-testid="cart-line-name">{line.name}</span>
            <input
              type="number"
              min={0}
              value={line.qty}
              onChange={async (event) => {
                apply(await setLineQuantity(line.id, Number(event.target.value)));
              }}
              className="w-16 rounded border px-2 py-1"
              aria-label={`Quantity for ${line.name}`}
              data-testid="cart-line-qty"
            />
            <span data-testid="cart-line-subtotal">{line.price_subtotal}</span>
            <button
              type="button"
              onClick={async () => apply(await removeLine(line.id))}
              data-testid="cart-line-remove"
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      <dl className="mt-6 space-y-1" data-testid="cart-totals">
        <div className="flex justify-between">
          <dt>Subtotal</dt><dd data-testid="cart-subtotal">{cart.amount_untaxed}</dd>
        </div>
        {quote?.tax_groups.map((group) => (
          <div className="flex justify-between" key={group.name}>
            <dt>{group.name}</dt><dd>{group.amount}</dd>
          </div>
        ))}
        <div className="flex justify-between font-semibold">
          <dt>Total</dt><dd data-testid="cart-total">{cart.amount_total}</dd>
        </div>
      </dl>
    </div>
  );
}
```

- [ ] **Step 6: Write `app/cart/page.tsx`**

```tsx
// nextjs-app/app/cart/page.tsx
import CartContents from '@/components/CartContents';

/**
 * Static shell + client island. The chrome has no per-user data so it can be
 * prerendered; the contents are personal and must never be baked in.
 */
export const metadata = { title: 'Your cart' };

export default function CartPage() {
  return (
    <main className="mx-auto max-w-3xl p-8">
      <h1 className="mb-6 text-2xl font-semibold">Your cart</h1>
      <CartContents />
    </main>
  );
}
```

- [ ] **Step 7: Mount the provider and mini-cart in `app/layout.tsx`, and `AddToCartIsland` on the PDP**

Wrap the layout body in `<CartProvider>` and render `<MiniCart />` in the header. In `app/shop/[slug]/page.tsx`, render `<AddToCartIsland productId={product.default_combination.product_id} />` beside the price island.

- [ ] **Step 8: Verify no money arithmetic exists**

```bash
cd nextjs-app && grep -rnE '(price|amount|subtotal|total)[a-z_]*\s*[*+/-]|[*+/-]\s*(price|amount|qty)' lib components app --include=*.ts --include=*.tsx
```
Expected: **no output.** Any hit is a violation of the locked pricing-oracle decision — remove it and read the number from the response instead.

- [ ] **Step 9: Build and commit**

```bash
cd nextjs-app && npm run build
```
```bash
git add nextjs-app && git commit -m "feat: cart islands rendering Odoo's authoritative totals"
```

---

## Task 11: Login and MFA islands

**Files:**
- Create: `nextjs-app/components/LoginIsland.tsx`, `nextjs-app/app/login/page.tsx`

- [ ] **Step 1: Write `components/LoginIsland.tsx`**

```tsx
// nextjs-app/components/LoginIsland.tsx
'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useCart } from '@/components/CartProvider';
import { primeCsrf } from '@/lib/cart';

/**
 * Credentials go straight from the browser to Odoo. Nothing is proxied through
 * a server component, nothing is stored, and the response body carries the
 * merged cart so the header count is right the moment the page changes.
 */
export default function LoginIsland() {
  const router = useRouter();
  const { apply, refresh } = useCart();
  const [step, setStep] = useState<'credentials' | 'mfa'>('credentials');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function post(path: string, payload: Record<string, unknown>) {
    await primeCsrf();
    const token = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/)?.[1] ?? '';
    const response = await fetch(path, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': decodeURIComponent(token) },
      body: JSON.stringify(payload),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error?.message ?? 'Sign-in failed');
    return body.data;
  }

  async function submitCredentials(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const data = await post('/api/v1/auth/login', {
        login: form.get('login'), password: form.get('password'),
      });
      if (data.mfa_required) { setStep('mfa'); return; }
      apply(data.cart);
      router.push('/cart');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  async function submitTotp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const data = await post('/api/v1/auth/mfa', { totp_token: form.get('totp_token') });
      apply(data.cart);
      await refresh();
      router.push('/cart');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Invalid code');
    } finally {
      setBusy(false);
    }
  }

  if (step === 'mfa') {
    return (
      <form onSubmit={submitTotp} className="space-y-3" data-testid="mfa-form">
        <label className="block">
          Authentication code
          <input name="totp_token" inputMode="numeric" autoComplete="one-time-code"
                 className="mt-1 w-full rounded border px-3 py-2" data-testid="totp-input" />
        </label>
        <button type="submit" disabled={busy}
                className="rounded bg-black px-4 py-2 text-white" data-testid="totp-submit">
          Verify
        </button>
        {error ? <p className="text-red-700" data-testid="login-error">{error}</p> : null}
      </form>
    );
  }

  return (
    <form onSubmit={submitCredentials} className="space-y-3" data-testid="login-form">
      <label className="block">
        Email
        <input name="login" type="email" autoComplete="username"
               className="mt-1 w-full rounded border px-3 py-2" data-testid="login-input" />
      </label>
      <label className="block">
        Password
        <input name="password" type="password" autoComplete="current-password"
               className="mt-1 w-full rounded border px-3 py-2" data-testid="password-input" />
      </label>
      <button type="submit" disabled={busy}
              className="rounded bg-black px-4 py-2 text-white" data-testid="login-submit">
        Sign in
      </button>
      {error ? <p className="text-red-700" data-testid="login-error">{error}</p> : null}
    </form>
  );
}
```

- [ ] **Step 2: Write `app/login/page.tsx`**

```tsx
// nextjs-app/app/login/page.tsx
import LoginIsland from '@/components/LoginIsland';

export const metadata = { title: 'Sign in' };

export default function LoginPage() {
  return (
    <main className="mx-auto max-w-sm p-8">
      <h1 className="mb-6 text-2xl font-semibold">Sign in</h1>
      <LoginIsland />
    </main>
  );
}
```

- [ ] **Step 3: Build and commit**

```bash
cd nextjs-app && npm run build
```
```bash
git add nextjs-app && git commit -m "feat: login and TOTP islands"
```

---

## Task 12: Nginx rate limit for the auth endpoints

**Files:**
- Modify: `deploy/nginx.conf.example`

Context: the spec makes the Nginx `limit_req` zone **mandatory**, because the in-app counter and Odoo's own map are per-process and therefore not a real lockout under multiple workers.

- [ ] **Step 1: Add the zone and location**

At the top of the file (http-context directive — note it in a comment since this example file is a `server` block):

```nginx
# Put this in the http{} context, not inside server{}:
#   limit_req_zone $binary_remote_addr zone=website_api_auth:10m rate=10r/m;
#
# The application-level throttles (Odoo's _login_failures and website_api's
# per-account counter) are BOTH process-local, so with multiple workers neither
# is a real lockout. This zone is the only shared front line until Slice 5 moves
# the counters to a shared store. Do not remove it as "belt and braces".
```

Inside the `server` block, **before** `location /api/v1/`:

```nginx
    location /api/v1/auth/ {
        limit_req zone=website_api_auth burst=5 nodelay;
        limit_req_status 429;

        proxy_pass http://127.0.0.1:8069;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Request-Id $request_id;
        proxy_no_cache $http_cookie;
        proxy_cache_bypass $http_cookie;
    }
```

- [ ] **Step 2: Verify the config parses (if nginx is available)**

```bash
nginx -t -c deploy/nginx.conf.example 2>&1 | head -5
```
A failure about a missing `http` block is expected for a fragment; a syntax error inside the location is not. Skip this step if nginx is not installed and say so.

- [ ] **Step 3: Commit**

```bash
git add deploy/nginx.conf.example && git commit -m "chore: rate-limit the auth endpoints at the edge"
```

---

## Task 13: Playwright e2e and the slice exit gate

**Files:**
- Create: `nextjs-app/e2e/cart.spec.ts`
- Modify: `nextjs-app/e2e/odoo.ts` (fixture helpers for a portal user)

- [ ] **Step 1: Add fixture helpers to `e2e/odoo.ts`**

```ts
const USER_MODEL = 'res.users';

export async function createPortalUser(
  context: APIRequestContext,
  values: { name: string; login: string; password: string },
): Promise<number> {
  const groupId = await callKw<number[]>(
    context, 'ir.model.data', 'check_object_reference', ['base', 'group_portal']);
  return callKw<number>(context, USER_MODEL, 'create', [{
    ...values,
    group_ids: [[6, 0, [groupId[1]]]],
  }]);
}

export async function deleteUsersByLogin(context: APIRequestContext, login: string) {
  const ids = await callKw<number[]>(context, USER_MODEL, 'search', [[['login', '=', login]]]);
  if (ids.length) await callKw(context, USER_MODEL, 'unlink', [ids]);
}
```

- [ ] **Step 2: Write `e2e/cart.spec.ts`**

```ts
// nextjs-app/e2e/cart.spec.ts
import { expect, test } from '@playwright/test';

import {
  authenticatedOdoo, callKw, createPortalUser, createProduct,
  deleteProductsByName, deleteUsersByLogin,
} from './odoo';

const PRODUCT_PREFIX = 'E2E Cart Probe';
const LOGIN = 'e2e.cart.probe@example.com';
const PASSWORD = 'e2e-cart-probe-pw-1';

let productId: number;
let variantId: number;
let slug: string;

test.beforeAll(async () => {
  const odoo = await authenticatedOdoo();
  await deleteProductsByName(odoo, PRODUCT_PREFIX);
  await deleteUsersByLogin(odoo, LOGIN);

  productId = await createProduct(odoo, {
    name: `${PRODUCT_PREFIX} Widget`,
    list_price: 100.0,
    sale_ok: true,
    is_published: true,
    type: 'consu',
  });
  const [template] = await callKw<{ website_url: string; product_variant_id: [number, string] }[]>(
    odoo, 'product.template', 'read', [[productId], ['website_url', 'product_variant_id']]);
  slug = template.website_url.replace('/shop/', '');
  variantId = template.product_variant_id[0];

  await createPortalUser(odoo, { name: 'E2E Cart Probe', login: LOGIN, password: PASSWORD });
});

test.afterAll(async () => {
  const odoo = await authenticatedOdoo();
  await deleteProductsByName(odoo, PRODUCT_PREFIX);
  await deleteUsersByLogin(odoo, LOGIN);
});

test('adding from the PDP updates the mini-cart and shows Odoo totals', async ({ page }) => {
  await page.goto(`/shop/${slug}`);
  await page.getByTestId('add-qty').fill('2');
  await page.getByTestId('add-button').click();

  await expect(page.getByTestId('mini-cart-count')).toHaveText('2');

  await page.goto('/cart');
  await expect(page.getByTestId('cart-line')).toHaveCount(1);

  // THE ORACLE ASSERTION, end to end: what the page shows must be exactly what
  // /api/v1/quote returns. Any TypeScript arithmetic would show up here as a
  // rounding difference.
  const quote = await page.request.get('/api/v1/quote').then((r) => r.json());
  await expect(page.getByTestId('cart-total'))
    .toHaveText(String(quote.data.quote.grand_total));
  await expect(page.getByTestId('cart-subtotal'))
    .toHaveText(String(quote.data.quote.subtotal));
});

test('cart responses are never shared-cacheable', async ({ page }) => {
  await page.goto('/cart');
  const response = await page.request.get('/api/v1/cart');
  expect(response.headers()['cache-control']).toContain('no-store');
});

test('a second browser session never sees the first cart', async ({ page, browser }) => {
  await page.goto(`/shop/${slug}`);
  await page.getByTestId('add-button').click();
  await expect(page.getByTestId('mini-cart-count')).toHaveText('1');

  const stranger = await browser.newContext();
  const strangerPage = await stranger.newPage();
  await strangerPage.goto('/cart');
  await expect(strangerPage.getByTestId('cart-empty')).toBeVisible();
  await stranger.close();
});

test('a forged-origin write from the page is rejected', async ({ page }) => {
  await page.goto('/cart');
  const status = await page.evaluate(async (id) => {
    const response = await fetch('/api/v1/cart/lines', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'forged' },
      body: JSON.stringify({ product_id: id, quantity: 1 }),
    });
    return response.status;
  }, variantId);
  expect(status).toBe(403);
});

test('logging in merges the guest cart and keeps the count', async ({ page }) => {
  await page.goto(`/shop/${slug}`);
  await page.getByTestId('add-qty').fill('3');
  await page.getByTestId('add-button').click();
  await expect(page.getByTestId('mini-cart-count')).toHaveText('3');

  await page.goto('/login');
  await page.getByTestId('login-input').fill(LOGIN);
  await page.getByTestId('password-input').fill(PASSWORD);
  await page.getByTestId('login-submit').click();

  await expect(page).toHaveURL(/\/cart$/);
  await expect(page.getByTestId('mini-cart-count')).toHaveText('3');
  await expect(page.getByTestId('cart-line')).toHaveCount(1);
});

test('an internal user cannot sign in through the storefront', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('login-input').fill('admin');
  await page.getByTestId('password-input').fill('admin');
  await page.getByTestId('login-submit').click();
  await expect(page.getByTestId('login-error')).toBeVisible();
  await expect(page).not.toHaveURL(/\/cart$/);
});
```

Note: the last test uses `admin`/`admin` from the dev DB. If `ODOO_LOGIN`/`ODOO_PASSWORD` env vars differ, read them from `process.env` as `e2e/odoo.ts` does.

- [ ] **Step 3: Run the full Odoo suite**

```bash
lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
Expected: the Slice 1 baseline of **75 tests** plus everything added here, **0 failures**. A drop below 75 means a regression — find it, do not adjust the baseline.

- [ ] **Step 4: Run the full Playwright suite**

Start Odoo first (Playwright manages its own Next server):
```bash
python3 server/odoo-bin -c odoo.conf
```
```bash
cd nextjs-app && npm run test:e2e
```
Expected: the Slice 1 baseline of **12 specs** plus the 6 added here, all passing.

- [ ] **Step 5: Fix every failure before proceeding**

This is the slice exit gate. Do not start Slice 3 with a red test.

- [ ] **Step 6: Commit**

```bash
git add nextjs-app/e2e && git commit -m "test: e2e cart, merge-on-login and CSRF denial coverage"
```

---

## Task 14: Update CLAUDE.md

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Record the current state and the new gotchas**

Update "Current state" to say Slice 2 is complete with the real test counts. Add to the Odoo 19 gotchas section:

- `sale.order._cart_update` does **not** exist in Odoo 19 — it was split into `_cart_add(product_id, quantity, *, uom_id, **kwargs)` and `_cart_update_line_quantity(line_id, quantity, **kwargs)`. `sale_get_order()` is likewise gone; the cart comes from `website._get_and_cache_current_cart()`.
- **Never pass `save_session=False` on a cart or auth route.** The catalog routes set it because they are stateless; the cart lives in `request.session['sale_order_id']` and the login in `request.session['uid']`, so suppressing the session save silently recreates the cart on every request.
- **After `session.authenticate`/`finalize`, re-run `apply_request_context()`** and `request.update_env(user=request.session.uid)`. The `pricelist`/`fiscal_position`/`cart` lazies were bound over the public user's env at guard time and would otherwise price the first authenticated response anonymously.
- `_get_and_cache_current_cart` **reassigns** a session cart to the logged-in partner (`website.py:802-808`) and searches for an abandoned cart when the session has none (`:809-830`). Capture the guest cart id from the session *before* touching `request.cart` after login, or the merge has nothing to merge.
- Route `readonly` defaults to `auth == 'none'` (`http.py:924`), so `auth='public'` routes get a read/write cursor — cart writes work without an explicit flag.

- [ ] **Step 2: Commit**

```bash
git add CLAUDE.md && git commit -m "docs: record the Odoo 19 cart and session gotchas"
```

---

## Self-review notes

**Spec coverage.** §5.1–5.8 → Tasks 3, 4, 5, 7, 9. §4.4 merge → Task 8. §6 frontend table → Tasks 10, 11. §7 security (CSRF, IDOR, internal rejection, throttle, no enumeration) → Tasks 5, 6, 7, 12. §8 tests 1–18 → Tasks 2–9, 13. §9 definition of done → all tasks, with the grep-clean check explicit in Task 10 Step 8.

**Deliberate deviations from the spec, and why:**
1. The spec's reconciliation §3 names the helper `_serialize_cart()`. It is a module-level function in `utils/`, not a model method, so the leading underscore would be misleading — it is `serialize_cart()`, matching `utils/catalog.py`'s existing `serialize_product_list`. Same helper, one name, used everywhere.
2. The spec's §5.1 example shows the cart under a `cart` key; kept.
3. `_verify_cart_after_update()` is **not** called by our controllers — `_cart_add` and `_cart_update_line_quantity` already call it internally (`sale_order.py:343`, `:440`). Calling it again would double the work.
4. Spec §5.6 says login has no `@require_user`; logout in §5.8 does. Kept exactly.

**Carried risk, restated for the implementer:** the per-account throttle is process-local, exactly like Odoo's own. It is defence in depth behind the Nginx zone, not a lockout. Slice 5 owns the shared implementation.

"""Portal read endpoints - the tenancy boundary.

Every denial test here is paired with its POSITIVE twin against the same route.
A 404 that fires because the route is broken looks identical to a 404 that
fires because the record rule did its job; the pair is what tells them apart.

self.env.invalidate_all() before each request is load-bearing, not hygiene.
HttpCase shares ONE transaction and ONE ORM cache with the request under test,
so a record this class created is already cached and the route can read it
WITHOUT consulting record rules - which makes a denial test pass even with the
rule bypassed.
"""

import json

from odoo.exceptions import AccessError
from odoo.tests import HttpCase, tagged

from ..utils.portal import (
    read_own,
    serialize_invoice_detail,
    serialize_invoice_list_item,
    serialize_order_detail,
    serialize_order_list_item,
)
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
            'partner_id': cls.partner_a.id,
            'group_ids': [(6, 0, [portal_group.id])]})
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
        # which would 403 the whole order. See TestPortalEndpoints for the
        # end-to-end proof.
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


@tagged('post_install', '-at_install')
class TestPortalEndpoints(HttpCase):
    """The denial matrix.

    MEASURED, not assumed. Two mutations were applied, run, and reverted:

    1. read_own reduced to `return model.browse(record_id)` (no access check).
       Killed 7 tests, and - the point of the exercise -
       test_invoice_pdf_404s_on_another_partners_invoice failed with
       "200 != 404", i.e. the route really did render and return partner B's
       invoice PDF to partner A. That test guards a live cross-customer leak,
       not a hypothetical one.

    2. _paginate's search changed to sudo().search. Killed the four list
       denials, including test_a_customer_with_no_documents_sees_nothing,
       which filled up with every other customer's rows.

    If either mutation ever stops killing its tests, those tests have become
    vacuous - fix them, do not delete them.
    """

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        # Posted moves need a chart of accounts, and this development database
        # shipped without one (see CLAUDE.md). Load it inside the test
        # transaction when missing rather than skipping - a skip would hide a
        # real failure.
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
        """Authenticate, then GET.

        invalidate_all() before the request is what forces the route to consult
        record rules instead of this class's ORM cache.
        """
        self.authenticate(login, password)
        self.env.invalidate_all()
        return self.url_open(path)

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

    def test_order_detail_returns_the_callers_own_order(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/orders/{self.order_a.id}')
        self.assertEqual(status, 200)
        self.assertEqual(body['data']['id'], self.order_a.id)
        self.assertTrue(body['data']['lines'])

    def test_invoice_detail_returns_the_callers_own_invoice(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/invoices/{self.invoice_a.id}')
        self.assertEqual(status, 200)
        self.assertEqual(body['data']['id'], self.invoice_a.id)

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

    def test_order_detail_404s_on_another_partners_order(self):
        status, body = self.json_as(
            'portal-alpha@example.com', 'portal-alpha-pw',
            f'/api/v1/portal/orders/{self.order_b.id}')
        self.assertEqual(status, 404)
        self.assertEqual(body['error']['code'], 'not_found')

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

    # ---- transport-level guarantees ----

    def test_every_portal_route_rejects_the_public_user(self):
        for path in ('/api/v1/portal/orders', '/api/v1/portal/quotations',
                     '/api/v1/portal/invoices',
                     f'/api/v1/portal/orders/{self.order_a.id}',
                     f'/api/v1/portal/invoices/{self.invoice_a.id}',
                     f'/api/v1/portal/orders/{self.order_a.id}/pdf',
                     f'/api/v1/portal/invoices/{self.invoice_a.id}/pdf'):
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

    # ---- PDF ----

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

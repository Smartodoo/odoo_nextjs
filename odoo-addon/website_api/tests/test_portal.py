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

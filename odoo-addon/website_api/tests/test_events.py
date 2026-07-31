from datetime import timedelta

from odoo import fields
from odoo.tests import tagged

from .test_content_common import ContentCase


@tagged('post_install', '-at_install')
class TestEventEndpoints(ContentCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        now = fields.Datetime.now()
        cls.event = cls.env['event.event'].create({
            'name': 'E2E Conference',
            'date_begin': now + timedelta(days=10),
            'date_end': now + timedelta(days=11),
            'website_published': True,
            'seats_limited': True,
            'seats_max': 2,
        })
        cls.free_ticket = cls.env['event.event.ticket'].create({
            'name': 'E2E Free', 'event_id': cls.event.id, 'price': 0})
        cls.paid_ticket = cls.env['event.event.ticket'].create({
            'name': 'E2E Paid', 'event_id': cls.event.id, 'price': 25.0})
        cls.hidden = cls.env['event.event'].create({
            'name': 'E2E Hidden Event',
            'date_begin': now + timedelta(days=5),
            'date_end': now + timedelta(days=6),
            'website_published': False,
        })
        cls.past = cls.env['event.event'].create({
            'name': 'E2E Past Event',
            'date_begin': now - timedelta(days=6),
            'date_end': now - timedelta(days=5),
            'website_published': True,
        })

    def _slug(self, event):
        return self.env['ir.http']._slug(event)

    # -- read ------------------------------------------------------------
    def test_list_upcoming_published_only(self):
        data = self.url_open('/api/v1/events?limit=50').json()['data']
        names = {item['name'] for item in data['items']}
        self.assertIn('E2E Conference', names)
        self.assertNotIn('E2E Hidden Event', names)
        self.assertNotIn('E2E Past Event', names)
        item = next(i for i in data['items'] if i['name'] == 'E2E Conference')
        self.assertNotIn('seats_available', item)  # live data is island-only

    def test_internal_tag_does_not_break_the_public_response(self):
        # Pins the CONTRACT, not an implementation: a tag hidden by
        # ir_rule_event_tag_public (colour 0 = Odoo's "internal tag") must
        # never surface publicly, and must not break the response either.
        # Measured while writing this: an x2many traversal FILTERS
        # rule-excluded rows rather than raising, so today both the batched
        # and the naive serializer pass — this test guards the outcome if
        # that ever changes, and documents why the batched form is used.
        category = self.env['event.tag.category'].create(
            {'name': 'E2E Internal Category'})
        hidden = self.env['event.tag'].create({
            'name': 'E2E Internal Tag', 'category_id': category.id, 'color': 0})
        self.event.write({'tag_ids': [(4, hidden.id)]})
        # Load-bearing: HttpCase shares ONE transaction (and therefore one
        # ORM cache) with the request, so the name written above is already
        # cached and the route would read it without ever consulting the
        # record rule. Without this line the test passes even with the guard
        # deleted — verified by mutation.
        self.env.invalidate_all()

        listing = self.url_open('/api/v1/events?limit=50')
        self.assertEqual(listing.status_code, 200)
        detail = self.url_open('/api/v1/events/%s' % self._slug(self.event))
        self.assertEqual(detail.status_code, 200)
        names = {tag['name'] for tag in detail.json()['data']['tags']}
        self.assertNotIn('E2E Internal Tag', names)

    def test_list_past_flag(self):
        data = self.url_open('/api/v1/events?past=1&limit=50').json()['data']
        self.assertIn('E2E Past Event',
                      {item['name'] for item in data['items']})

    def test_detail_serves_tickets_without_seats(self):
        data = self.url_open(
            f'/api/v1/events/{self._slug(self.event)}').json()['data']
        self.assertEqual(data['name'], 'E2E Conference')
        names = {ticket['name']: ticket for ticket in data['tickets']}
        self.assertEqual(set(names), {'E2E Free', 'E2E Paid'})
        self.assertEqual(names['E2E Paid']['price'], 25.0)
        self.assertNotIn('seats_available', names['E2E Free'])

    def test_unpublished_detail_and_availability_404(self):
        slug = self._slug(self.hidden)
        self.assertEqual(
            self.url_open(f'/api/v1/events/{slug}').status_code, 404)
        self.assertEqual(
            self.url_open(f'/api/v1/events/{slug}/availability').status_code,
            404)

    def test_availability_is_live_and_no_store(self):
        slug = self._slug(self.event)
        response = self.url_open(f'/api/v1/events/{slug}/availability')
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response.headers.get('Cache-Control', ''))
        data = response.json()['data']
        self.assertEqual(data['event']['seats_available'], 2)
        ticket = next(t for t in data['tickets']
                      if t['id'] == self.free_ticket.id)
        self.assertIn('sale_available', ticket)
        self.assertIn('is_sold_out', ticket)
        # A seat change is visible immediately (no redeploy, no cache):
        self.event.write({'seats_max': 5})
        data = self.url_open(
            f'/api/v1/events/{slug}/availability').json()['data']
        self.assertEqual(data['event']['seats_available'], 5)

    # -- registration ----------------------------------------------------
    def _register(self, ticket, event=None):
        event = event or self.event
        return self.api_json(
            f'/api/v1/events/{event.id}/register',
            {'ticket_id': ticket.id})

    def test_register_requires_auth_and_csrf(self):
        self.assertEqual(self._register(self.free_ticket).status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.url_open(
            f'/api/v1/events/{self.event.id}/register',
            data='{"ticket_id": %d}' % self.free_ticket.id,
            headers={'Content-Type': 'application/json',
                     'Origin': 'http://localhost:3100'})
        self.assertEqual(response.status_code, 403)  # no CSRF header

    def test_register_free_ticket_binds_session_partner(self):
        self.login('content-portal@example.com', 'portal123456')
        response = self._register(self.free_ticket)
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        registration = self.env['event.registration'].browse(
            data['registration_id'])
        self.assertEqual(registration.partner_id,
                         self.portal_user.partner_id)
        self.assertEqual(registration.state, 'open')
        self.assertEqual(registration.event_ticket_id, self.free_ticket)

    def test_register_ignores_client_identity_fields(self):
        self.login('content-portal@example.com', 'portal123456')
        response = self.api_json(
            f'/api/v1/events/{self.event.id}/register',
            {'ticket_id': self.free_ticket.id,
             'name': 'Impostor', 'email': 'victim@example.com',
             'partner_id': 1})
        self.assertEqual(response.status_code, 200)
        registration = self.env['event.registration'].browse(
            response.json()['data']['registration_id'])
        self.assertEqual(registration.partner_id,
                         self.portal_user.partner_id)
        self.assertNotEqual(registration.email, 'victim@example.com')
        # Assert the NAME too: without this the test survives a mutation
        # that reads name from the request body and only pins email.
        self.assertEqual(registration.name, self.portal_user.partner_id.name)
        self.assertNotEqual(registration.name, 'Impostor')

    def test_register_is_idempotent(self):
        self.login('content-portal@example.com', 'portal123456')
        first = self._register(self.free_ticket).json()['data']
        second = self._register(self.free_ticket).json()['data']
        self.assertEqual(first['registration_id'], second['registration_id'])
        count = self.env['event.registration'].search_count([
            ('event_id', '=', self.event.id),
            ('partner_id', '=', self.portal_user.partner_id.id),
            ('state', '!=', 'cancel')])
        self.assertEqual(count, 1)

    def test_register_paid_ticket_rejected_with_hint(self):
        self.login('content-portal@example.com', 'portal123456')
        response = self._register(self.paid_ticket)
        self.assertEqual(response.status_code, 422)
        body = response.json()['error']
        self.assertEqual(body['code'], 'paid_registration_unsupported')

    def test_register_foreign_ticket_404(self):
        other = self.env['event.event'].create({
            'name': 'E2E Other', 'website_published': True,
            'date_begin': fields.Datetime.now() + timedelta(days=3),
            'date_end': fields.Datetime.now() + timedelta(days=4)})
        foreign = self.env['event.event.ticket'].create({
            'name': 'E2E Foreign', 'event_id': other.id, 'price': 0})
        self.login('content-portal@example.com', 'portal123456')
        self.assertEqual(self._register(foreign).status_code, 404)

    def test_register_unpublished_event_404(self):
        ticket = self.env['event.event.ticket'].sudo().create({
            'name': 'E2E Hidden Ticket', 'event_id': self.hidden.id,
            'price': 0})
        self.login('content-portal@example.com', 'portal123456')
        self.assertEqual(
            self._register(ticket, event=self.hidden).status_code, 404)

    def test_register_sold_out_422(self):
        self.event.write({'seats_max': 1})
        stranger = self.env['res.partner'].create(
            {'name': 'E2E Seat Taker', 'email': 'taker@example.com'})
        self.env['event.registration'].sudo().create({
            'event_id': self.event.id,
            'event_ticket_id': self.free_ticket.id,
            'partner_id': stranger.id})
        self.login('content-portal@example.com', 'portal123456')
        response = self._register(self.free_ticket)
        self.assertEqual(response.status_code, 422)

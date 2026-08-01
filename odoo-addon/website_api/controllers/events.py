"""Events read API + free-ticket registration.

Visibility is Odoo's: event_event_public = [('website_published','=',True)] and
ir_rule_event_event_ticket_public = [('event_id.website_published','=',True)].
An unpublished event is therefore ABSENT from every search here and answers the
same 404 as a wrong id - never a 403, which would confirm it exists.

Cacheability is split on purpose: the shells (/events, /events/<slug>) are ISR
material, while seats move per registration and are served from the
/availability island with no-store. Registration itself fires NO revalidation:
publishing a seat count into a static page is what the island exists to avoid.
"""
from odoo import fields, http
from odoo.http import request
from odoo.tools.mail import html_sanitize

from ..utils.auth_guard import api_endpoint, require_user
from ..utils.body import json_body, require_int
from ..utils.query import parse_pagination
from ..utils.response import ApiError, success

NO_STORE = [('Cache-Control', 'private, no-store')]
SANITIZE = dict(silent=True, sanitize_tags=True, sanitize_attributes=True,
                sanitize_style=True, sanitize_form=True)


def _readable_partner_names(partners):
    """{id: name} for the partners the CURRENT user may actually read.

    base.res_partner_portal_public_rule limits public/portal reads to the
    visitor's own commercial partner, so `event.organizer_id.name` raises
    AccessError for an anonymous visitor and would 403 the whole endpoint.
    We ask the ORM which records are readable (one query, rules applied)
    rather than sudo()-ing around the rule: an organizer the visitor may not
    read is simply not published.
    """
    if not partners:
        return {}
    return {partner.id: partner.name or ''
            for partner in partners._filtered_access('read')}


def _readable_tags(tags):
    """Tag id -> name, for the tags this visitor may actually read.

    ir_rule_event_tag_public hides any tag whose category is unpublished or
    whose colour is 0 (Odoo's own "internal tag, keep it off the front end"
    convention). MEASURED, not assumed: unlike the many2one organizer above,
    an x2many read does NOT raise for a rule-excluded row — Odoo filters it
    out of the traversal — so this is defence in depth, not a live-bug fix.
    It is kept because it states the intent explicitly and pins the outcome
    if that traversal behaviour ever changes.
    """
    return {tag.id: tag.name for tag in tags._filtered_access('read')}


def _event_shell(event, organizer_names=None, tag_names=None):
    if organizer_names is None:
        organizer_names = _readable_partner_names(event.organizer_id)
    if tag_names is None:
        tag_names = _readable_tags(event.tag_ids)
    return {
        'id': event.id,
        'name': event.name,
        'slug': request.env['ir.http']._slug(event),
        'subtitle': event.subtitle or '',
        'date_begin': fields.Datetime.to_string(event.date_begin),
        'date_end': fields.Datetime.to_string(event.date_end),
        'date_tz': event.date_tz or 'UTC',
        # address_inline is compute_sudo on event.event - Odoo's own public
        # projection of the venue. Reading address_id.<field> directly would
        # hit the same partner rule as the organizer.
        'address': event.address_inline or '',
        'country': event.country_id.name or '' if event.country_id else '',
        'organizer': organizer_names.get(event.organizer_id.id, ''),
        'tags': [{'id': tag_id, 'name': tag_names[tag_id]}
                 for tag_id in event.tag_ids.ids if tag_id in tag_names],
        'is_multi_slots': event.is_multi_slots,
    }


def _published_event(slug_or_id):
    """Record-rule read: unpublished == absent == 404."""
    if isinstance(slug_or_id, int):
        event_id = slug_or_id
    else:
        _, event_id = request.env['ir.http']._unslug(slug_or_id)
    if not event_id:
        raise ApiError(404, 'not_found', 'Event not found')
    event = request.env['event.event'].search(
        [('id', '=', event_id)], limit=1)
    if not event:
        raise ApiError(404, 'not_found', 'Event not found')
    return event


class EventsController(http.Controller):

    @http.route('/api/v1/events', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_events(self, **params):
        limit, cursor = parse_pagination(params)
        now = fields.Datetime.now()
        domain = ([('date_end', '<', now)] if params.get('past')
                  else [('date_end', '>=', now)])
        if cursor:
            domain.append(('id', '>', cursor))
        # Order by id (monotonic) so the integer keyset cursor is correct;
        # the FRONT-END sorts the (small) page by date for display. The
        # native date_begin order would need a composite cursor for no
        # user-visible gain at this catalogue size.
        events = request.env['event.event'].search(
            domain, order='id asc', limit=limit)
        # Both lookups are batched once over the whole page: per-event calls
        # would be an N+1 in the access-rule layer, not just the ORM.
        organizer_names = _readable_partner_names(events.organizer_id)
        tag_names = _readable_tags(events.tag_ids)
        return success({
            'items': [_event_shell(event, organizer_names, tag_names)
                      for event in events],
            'next_cursor': events[-1].id if len(events) == limit else None,
        })

    @http.route('/api/v1/events/<string:slug>', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def event_detail(self, slug, **kwargs):
        event = _published_event(slug)
        shell = _event_shell(event)
        shell['description'] = html_sanitize(
            event.description or '', **SANITIZE) or ''
        if event.is_multi_slots:
            # OPEN slots only — Odoo's own filter (website_event's
            # _filter_open_slots): future start and some availability. A past
            # or sold-out slot is simply not offered, mirroring how an
            # unpublished event is absent rather than marked. The schedule is
            # ISR-safe; the LIVE seat counts live on /availability.
            shell['slots'] = [{
                'id': slot.id,
                'display_name': slot.display_name,
                'start_datetime': fields.Datetime.to_string(slot.start_datetime),
                'end_datetime': fields.Datetime.to_string(slot.end_datetime),
            } for slot in event.event_slot_ids._filter_open_slots()]
        shell['tickets'] = [{
            'id': ticket.id,
            'name': ticket.name,
            'description': ticket.description or '',
            # price exists via event_product (installed dependency chain);
            # guard anyway so a leaner deploy degrades to "free".
            'price': ticket.price if 'price' in ticket._fields else None,
            'start_sale_datetime': fields.Datetime.to_string(
                ticket.start_sale_datetime)
                if ticket.start_sale_datetime else None,
            'end_sale_datetime': fields.Datetime.to_string(
                ticket.end_sale_datetime)
                if ticket.end_sale_datetime else None,
        } for ticket in event.event_ticket_ids]
        return success(shell)

    @http.route('/api/v1/events/<string:slug>/availability', type='http',
                auth='public', methods=['GET'], csrf=False,
                save_session=False)
    @api_endpoint()
    def availability(self, slug, **kwargs):
        event = _published_event(slug)
        return success({
            'event': {
                'seats_limited': event.seats_limited,
                'seats_available': event.seats_available,
            },
            'tickets': [{
                'id': ticket.id,
                'sale_available': ticket.sale_available,
                'seats_available': ticket.seats_available,
                'is_sold_out': ticket.is_sold_out,
            } for ticket in event.event_ticket_ids],
            'slots': [{
                'id': slot.id,
                'seats_available': slot.seats_available,
                'is_sold_out': slot.is_sold_out,
            } for slot in (event.event_slot_ids if event.is_multi_slots
                           else event.event_slot_ids.browse())],
        }, headers=NO_STORE)

    # csrf=False disables ODOO's form-CSRF (which answers a bare 400 outside
    # our envelope); the double-submit check lives in api_endpoint(), exactly
    # like every other mutating route in this addon.
    @http.route('/api/v1/events/<int:event_id>/register', type='http',
                auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    @require_user
    def register(self, event_id, **kwargs):
        body = json_body()
        event = _published_event(event_id)
        ticket_id = require_int(body, 'ticket_id')
        ticket = request.env['event.event.ticket'].search(
            [('id', '=', ticket_id), ('event_id', '=', event.id)], limit=1)
        if not ticket:
            raise ApiError(404, 'not_found', 'Ticket not found')
        price = ticket.price if 'price' in ticket._fields else 0.0
        if price and price > 0:
            raise ApiError(
                422, 'paid_registration_unsupported',
                'Paid tickets go through checkout',
                details={'checkout_hint': '/shop'})
        slot = None
        if event.is_multi_slots:
            slot_id = require_int(body, 'slot_id', default=0)
            slot = request.env['event.slot'].search(
                [('id', '=', slot_id), ('event_id', '=', event.id)],
                limit=1)
            # _filter_open_slots, not bare existence: a past slot is a REAL
            # row on the event, and the old any-slot check would register
            # someone onto a session that already happened. Same error code
            # for missing, unknown and expired - all three mean "pick from
            # what the page now offers".
            if not slot or not slot._filter_open_slots():
                raise ApiError(422, 'slot_required',
                               'This event requires choosing a slot')
        partner = request.env.user.partner_id
        registrations = request.env['event.registration'].sudo()
        # Idempotency: a repeated submit returns the existing registration.
        # Scoped to THIS session's partner, so the sudo cannot leak anyone
        # else's attendance.
        existing = registrations.search([
            ('event_id', '=', event.id),
            ('event_ticket_id', '=', ticket.id),
            ('partner_id', '=', partner.id),
            ('state', '!=', 'cancel'),
        ] + ([('event_slot_id', '=', slot.id)] if slot else []), limit=1)
        if existing:
            return success({'registration_id': existing.id,
                            'state': existing.state}, headers=NO_STORE)
        # THE one sanctioned sudo of this slice (spec 5.2): base ACL gives
        # nobody create on event.registration; Odoo's own website flow
        # creates with sudo too. The safety envelope: published-event read
        # under the user's own rights (above), native field whitelist,
        # identity pinned to the session partner, and Odoo's own seat
        # constraint (_check_seats_availability) raising ValidationError
        # post-insert => 422 + rollback, race-free.
        allowed = request.env['event.registration'].sudo(
            )._get_website_registration_allowed_fields()
        vals = {
            'event_id': event.id,
            'event_ticket_id': ticket.id,
            'partner_id': partner.id,
            'name': partner.name,
            'email': partner.email,
            'phone': partner.phone,
        }
        if slot:
            vals['event_slot_id'] = slot.id
        vals = {key: value for key, value in vals.items() if key in allowed}
        registration = registrations.create(vals)
        return success({'registration_id': registration.id,
                        'state': registration.state}, headers=NO_STORE)

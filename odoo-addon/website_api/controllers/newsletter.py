"""Public newsletter subscription — the `newsletter` block's only endpoint.

This is the one PUBLIC write route in the addon, so the shape is deliberately
minimal: one validated address, exactly one (contact, list) pair, and the SAME
answer whether the address was already on the list or not. An endpoint that
replies "you are already subscribed" is a subscriber-enumeration oracle, which
leaks who reads this site to anyone with a wordlist.
"""
import re

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.body import json_body
from ..utils.response import ApiError, success

# Structural, not RFC 5322: the address is never trusted for anything beyond a
# mailing.contact row, and an over-clever regex rejects real addresses (Odoo's
# own escape_psql note: '%' and '_' are legal in local parts).
EMAIL_RE = re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]+$')
# RFC 5321 caps a path at 254 chars; anything longer is an attempt to store a
# payload, not to receive mail.
MAX_EMAIL_LEN = 254
NO_STORE = [('Cache-Control', 'private, no-store')]


class NewsletterController(http.Controller):

    # csrf=False is the addon-wide convention: Odoo's own form-CSRF answers a
    # bare 400 OUTSIDE our envelope. @api_endpoint() runs the real check
    # (double-submit cookie + X-CSRF-Token + Origin allowlist) and reports a
    # failure as 403 csrf_failed inside the envelope like every other route.
    @http.route('/api/v1/newsletter/subscribe', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    def subscribe(self, **kwargs):
        email = (json_body().get('email') or '')
        email = email.strip().lower() if isinstance(email, str) else ''
        if len(email) > MAX_EMAIL_LEN or not EMAIL_RE.match(email):
            raise ApiError(422, 'invalid_field', 'A valid email is required')

        # The default public list shipped by mass_mailing (data, not demo).
        mailing_list = request.env.ref('mass_mailing.mailing_list_data',
                                       raise_if_not_found=False)
        if not mailing_list:
            raise ApiError(503, 'newsletter_unconfigured',
                           'No mailing list is configured')

        # sudo() mirrors the native website_mass_mailing controller
        # (controllers/main.py:53-75): the public user has NO ACL on mailing.*,
        # and this writes exactly one (contact, list) pair with nothing
        # user-controlled beyond the validated address — no domain, no ids, no
        # field set from the body. That is the whole reason the sudo is safe.
        contacts = request.env['mailing.contact'].sudo()
        contact = contacts.search([('email', '=', email)], limit=1)
        if not contact:
            contact = contacts.create({'name': email, 'email': email})
        subscriptions = request.env['mailing.subscription'].sudo()
        existing = subscriptions.search([
            ('contact_id', '=', contact.id),
            ('list_id', '=', mailing_list.id)], limit=1)
        if not existing:
            subscriptions.create({'contact_id': contact.id,
                                  'list_id': mailing_list.id})
        elif existing.opt_out:
            # Re-subscribing must clear a previous unsubscribe, otherwise the
            # visitor gets a success answer and still receives nothing.
            existing.opt_out = False

        # One constant body for all three paths (new / known / re-subscribed).
        return success({'subscribed': True}, headers=NO_STORE)

"""Guest partner binding and address writes.

The binding rule is a security control, not a convenience: an anonymous session
must never end up owning a res.partner that has a login user. If it did, the
guest could then read that account's order through the confirmation endpoint and
would appear in its order history.
"""

import re

from odoo.http import request
from odoo.tools import escape_psql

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

    escape_psql is NOT optional: =ilike passes the value to SQL ILIKE verbatim,
    and % / _ are both legal in an email local part, so an unescaped pattern
    like a%b@example.com would match (and bind) some other partner entirely.
    """
    Partner = request.env['res.partner'].sudo()
    match = Partner.search([('email', '=ilike', escape_psql(email))], limit=1)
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

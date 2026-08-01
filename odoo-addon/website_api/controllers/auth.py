"""Headless login backed by Odoo's own credential machinery.

We call res.users.authenticate through request.session.authenticate rather than
checking passwords ourselves, so password hashing, auth_totp, the per-IP
cooldown and any auth addon the customer installs all keep working. This is the
whole point of the "no custom JWT, forward Odoo's native session" decision.

THREE THINGS THAT WILL BITE A FUTURE EDITOR:

1. No save_session=False anywhere here. The session IS the login.

2. After the session becomes authenticated, request.env and the request.pricelist
   / request.cart lazies still describe the PUBLIC user - apply_request_context()
   ran at the top of the guard, before the credentials were checked. Every path
   that finalizes a session must re-bind them (see _after_login), or the shopper
   gets the anonymous pricelist on their first authenticated response.

3. When MFA is pending, odoo/http.py:1226 still does
   `request.env = env(user=self.uid, ...)` with self.uid set to None, and
   Environment.__call__ reads None as "keep the current user" - which at that
   point is pre_uid. So request.env silently describes the half-authenticated
   user. Nothing below that line may read business data or echo the user back.
"""

import logging

from odoo import http
from odoo.exceptions import AccessDenied
from odoo.http import request

from ..utils import throttle
from ..utils.auth_guard import api_endpoint, require_user
from ..utils.body import json_body
from ..utils.cart import serialize_cart
from ..utils.context import apply_request_context
from ..utils.merge import merge_guest_cart
from ..utils.response import ApiError, success

_logger = logging.getLogger(__name__)

NO_STORE = [('Cache-Control', 'private, no-store'), ('Vary', 'Cookie')]

# One message for "no such account" and "wrong password" alike. Distinguishing
# them turns the endpoint into a free account-existence oracle.
_INVALID = ('invalid_credentials', 'Login or password is incorrect')


def _reject_internal_user(uid):
    """Refuse employee logins through the storefront API, and burn the session.

    _is_internal() is membership of base.group_user (res_users.py:1162). An
    employee session minted here would carry backend record-rule reach into a
    surface designed for customers. Called for partial sessions too: a pending
    pre_uid is one correct TOTP code away from being a full employee session.

    ONE sanctioned exception (Slice 4): content editors. The composer endpoints
    authorize on website_api.group_website_api_editor and are cookie-session
    bound like every other route here, so an editor who cannot log in cannot
    edit at all. Every other employee stays blocked, hence the group test
    rather than a blanket _is_internal() bypass.

    That editor group is the WHOLE exception - deliberately not
    `or base.group_system`. Admin already passes this test transitively
    (website.group_website_designer implies the editor group), so the extra
    arm let in nothing that was not already allowed, while widening the
    carve-out to any system administrator who had deliberately NOT been made
    a website designer. A security exception should be exactly as wide as the
    capability it exists to enable.
    """
    user = request.env['res.users'].sudo().browse(uid)
    if user._is_internal() and not user.has_group(
            'website_api.group_website_api_editor'):
        request.session.logout(keep_db=True)
        raise ApiError(403, 'internal_login_forbidden',
                       'This account cannot sign in here')


def _after_login(guest_cart_id):
    """Rebind the request to the now-authenticated user, then merge the cart."""
    request.update_env(user=request.session.uid)

    # sale_reset() drops the guest's cached pricelist, fiscal position and cart
    # id (website.py:843-848). Without it the shopper keeps the anonymous
    # pricelist for the rest of the session - the cache is keyed on nothing but
    # the session itself, and logging in does not invalidate it.
    request.website.sale_reset()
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

        if throttle.is_locked(request.env, login):
            raise ApiError(403, 'login_throttled',
                           'Too many attempts. Try again in a few minutes.')

        # Read the guest cart id BEFORE authenticating: _get_and_cache_current_cart
        # reassigns a session cart to the logged-in partner behind our back
        # (website.py:802-808), destroying the information the merge needs.
        guest_cart_id = request.session.get('sale_order_id')

        try:
            request.session.authenticate(
                request.env,
                {'type': 'password', 'login': login, 'password': password},
            )
        except AccessDenied as exc:
            throttle.record_failure(request.env, login)
            _logger.info("website_api: failed login for %r", login)
            raise ApiError(401, *_INVALID) from exc

        # Runs whether or not MFA is pending: a partial session for an employee
        # must not survive either.
        _reject_internal_user(request.session.uid or request.session.get('pre_uid'))

        if not request.session.uid:
            # Partial session: Odoo withheld finalize because TOTP is enabled
            # (http.py:1222). Do NOT merge, and do NOT echo the user back - the
            # caller has proved one factor, so anything we return here is
            # information a password-stuffer gets for free.
            throttle.clear(request.env, login)
            return success({'mfa_required': True}, headers=NO_STORE)

        throttle.clear(request.env, login)
        return _after_login(guest_cart_id)

    @http.route('/api/v1/auth/mfa', type='http', auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    def mfa(self, **kwargs):
        body = json_body()
        pre_uid = request.session.get('pre_uid')
        if not pre_uid:
            raise ApiError(409, 'no_pending_mfa', 'No login is awaiting a second factor')

        user = request.env['res.users'].sudo().browse(pre_uid)
        guest_cart_id = request.session.get('sale_order_id')

        raw_token = str(body.get('totp_token') or '')
        try:
            token = int(''.join(raw_token.split()))
        except ValueError as exc:
            raise ApiError(422, 'invalid_totp_format',
                           'Invalid authentication code format') from exc

        try:
            # _assert_can_auth applies the same per-IP cooldown to TOTP guesses
            # as to passwords, which is what keeps the second factor from being
            # brute-forceable in six digits. auth_totp adds its own per-account
            # limit of 5 checks/hour on top (auth_totp/models/res_users.py:118).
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

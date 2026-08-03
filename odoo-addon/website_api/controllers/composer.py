"""Editor-only draft/publish/preview endpoints for composed pages.

Three invariants this module exists to hold:

1. draft_json is NEVER reachable without the editor group. GET /pages/<slug>
   serves published_json only; the draft has its own guarded route.
2. Every mutation goes through @api_endpoint (CSRF double-submit + origin
   allowlist) and @require_editor, in that order — the guard must be OUTSIDE
   so an authorization failure still returns the JSON envelope.
3. Preview-token minting FAILS CLOSED: an unset website_api.preview_secret
   answers 503 instead of silently issuing unsigned tokens.
"""

import base64
import hmac
import json
import re
import time
from hashlib import sha256

from odoo import fields, http
from odoo.http import request

from ..utils.auth_guard import api_endpoint, require_editor
from ..utils.blocks import validate_content
from ..utils.body import json_body
from ..utils.response import ApiError, success

TOKEN_TTL_SECONDS = 15 * 60

NO_STORE = [('Cache-Control', 'private, no-store')]

# Page creation (real-CMS increment, spec 2026-08-03). Flat lowercase slugs
# only — the Next SAFE_SLUG check accepts more, but creation is where taste
# is enforced. RESERVED holds the Next app's own static routes: a page named
# 'shop' would be shadowed by app/shop and unreachable forever.
SLUG_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,63}$')
RESERVED_SLUGS = frozenset({
    'api', 'shop', 'cart', 'login', 'checkout', 'account', 'editor',
    'blog', 'events', '_next',
})


def _empty_content():
    # A factory, not a module constant: a shared 'blocks' list would be one
    # accidental in-place edit away from leaking between requests.
    return {'schema_version': 1, 'blocks': []}


def _editor_page(slug):
    """Resolve a page for an editor; same 404 for missing and for rows the
    editor cannot read, so slugs don't leak."""
    # Scope to the current website: slugs are unique per WEBSITE
    # (unique(slug, website_id)), so an unscoped search silently hands the
    # editor whichever site's page sorts first. The public route escapes this
    # only because website_published is website-aware by context.
    page = request.env['website_api.block_page'].search([
        ('slug', '=', slug),
        ('website_id', 'in', (False, request.website.id)),
    ], limit=1)
    if not page:
        raise ApiError(404, 'not_found', 'Page not found')
    return page


def _draft_content(page):
    """Read draft_json defensively: fields.Json reads a falsy value back as
    False, and migrated rows may still hold the legacy bare-list shape."""
    content = page.draft_json or _empty_content()
    if isinstance(content, list):
        content = {'schema_version': 1, 'blocks': content}
    return content


class ComposerController(http.Controller):

    # NOTE: no save_session=False on any route here — they are session-bound.
    @http.route('/api/v1/pages/<string:slug>/draft', type='http',
                auth='public', methods=['GET'], csrf=False)
    @api_endpoint()
    @require_editor
    def get_draft(self, slug, **kwargs):
        page = _editor_page(slug)
        return success({
            'slug': page.slug,
            'name': page.name,
            'draft': _draft_content(page),
            'draft_updated_at': fields.Datetime.to_string(page.draft_updated_at)
                if page.draft_updated_at else None,
            'published_version': page.published_version,
            'is_published': page.is_published,
        }, headers=NO_STORE)

    @http.route('/api/v1/pages/<string:slug>/draft', type='http',
                auth='public', methods=['PUT'], csrf=False)
    @api_endpoint()
    @require_editor
    def put_draft(self, slug, **kwargs):
        page = _editor_page(slug)
        # Strict validation: an unknown block type or a bad prop is a 422,
        # never a silently-dropped block, so the editor sees its own mistake.
        cleaned = validate_content(request.env, json_body())
        page.write({'draft_json': cleaned,
                    'draft_updated_at': fields.Datetime.now()})
        return success({
            'slug': page.slug,
            'draft_updated_at': fields.Datetime.to_string(page.draft_updated_at),
        }, headers=NO_STORE)

    @http.route('/api/v1/pages/<string:slug>/publish', type='http',
                auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def publish(self, slug, **kwargs):
        page = _editor_page(slug)
        # Re-validate at the publish boundary too: the draft was validated
        # on write, but publish is the moment content goes public.
        page.write({'draft_json': validate_content(
            request.env, _draft_content(page))})
        page.action_publish()
        return success({'slug': page.slug,
                        'published_version': page.published_version},
                       headers=NO_STORE)

    @http.route('/api/v1/pages/<string:slug>/preview-token', type='http',
                auth='public', methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def preview_token(self, slug, **kwargs):
        page = _editor_page(slug)
        secret = request.env['ir.config_parameter'].sudo().get_param(
            'website_api.preview_secret')
        if not secret:
            # FAIL CLOSED, mirroring utils/hmac_guard.py: an unset secret
            # must never silently disable the gate.
            raise ApiError(503, 'preview_unconfigured',
                           'website_api.preview_secret is not set')
        expires = int(time.time()) + TOKEN_TTL_SECONDS
        payload = base64.urlsafe_b64encode(json.dumps({
            'slug': page.slug,
            'uid': request.env.user.id,
            'exp': expires,
        }).encode()).decode().rstrip('=')
        signature = hmac.new(secret.encode(), payload.encode(), sha256).hexdigest()
        return success({
            'slug': page.slug,
            'token': f'{payload}.{signature}',
            'expires_at': expires,
        }, headers=NO_STORE)

    # -- pages list + create (real-CMS increment, spec 2026-08-03) --------

    @http.route('/api/v1/composer/pages', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    @require_editor
    def pages_list(self, **kwargs):
        """Every page of the current website, drafts included — the editor's
        pages screen. As-user: record rules still apply."""
        pages = request.env['website_api.block_page'].search([
            ('website_id', 'in', (False, request.website.id)),
        ], order='name')
        return success({'items': [{
            'slug': page.slug,
            'name': page.name,
            'is_published': page.is_published,
            'published_version': page.published_version,
            'draft_updated_at': fields.Datetime.to_string(page.draft_updated_at)
                if page.draft_updated_at else None,
        } for page in pages]}, headers=NO_STORE)

    @http.route('/api/v1/composer/pages', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def pages_create(self, **kwargs):
        body = json_body()
        name = (body.get('name') or '').strip()
        slug = (body.get('slug') or '').strip()
        if not name or len(name) > 120:
            raise ApiError(422, 'invalid_name',
                           'Page name is required (max 120 characters).')
        if not SLUG_RE.match(slug) or slug in RESERVED_SLUGS:
            raise ApiError(422, 'invalid_slug',
                           'Slug must be lowercase letters, digits and '
                           'hyphens, and not a reserved path.')
        existing = request.env['website_api.block_page'].search_count([
            ('slug', '=', slug),
            ('website_id', 'in', (False, request.website.id)),
        ])
        if existing:
            # Pre-check for the friendly 409; the unique(slug, website_id)
            # constraint stays the real guarantee under a race.
            raise ApiError(409, 'slug_taken',
                           'A page with this slug already exists.')
        page = request.env['website_api.block_page'].create({
            'name': name,
            'slug': slug,
            'website_id': request.website.id,
            'draft_json': _empty_content(),
        })
        return success({'slug': page.slug, 'name': page.name},
                       headers=NO_STORE)

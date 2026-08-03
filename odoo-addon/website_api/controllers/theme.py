"""Theme read + composer endpoints.

GET /api/v1/theme is ISR MATERIAL: cacheable, save_session=False, purged by
the 'theme' tag the model enqueues on publish. The composer routes are
no-store and editor-gated, exactly like controllers/composer.py.
"""

from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint, require_editor
from ..utils.body import json_body
from ..utils.response import success
from ..utils import theme_tokens

NO_STORE = [('Cache-Control', 'private, no-store')]


def _theme_record(*, public=False):
    website = request.env['website'].get_current_website()
    model = request.env['website_api.theme']
    if public:
        # The public has no ACL row; this route projects published tokens only.
        # Composer callers deliberately stay as-user so ACLs/rules remain the
        # authorization source for draft reads and all mutations.
        model = model.sudo()
    return model.search(
        [('website_id', '=', website.id)], limit=1), website


class ThemeController(http.Controller):

    @http.route('/api/v1/theme', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def theme(self, **kwargs):
        record, _website = _theme_record(public=True)
        return success({
            'tokens': theme_tokens.sanitize_published(
                record.published_json if record else None),
            'version': record.published_version if record else 0,
        })

    @http.route('/api/v1/composer/theme', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    @require_editor
    def composer_get(self, **kwargs):
        record, _website = _theme_record()
        presets = request.env['website_api.theme_preset'].search([])
        return success({
            'draft': (record.draft_json if record and record.draft_json
                      else theme_tokens.DEFAULT_THEME),
            'published': theme_tokens.sanitize_published(
                record.published_json if record else None),
            'version': record.published_version if record else 0,
            'presets': [{'name': preset.name, 'tokens': preset.tokens_json}
                        for preset in presets],
        }, headers=NO_STORE)

    @http.route('/api/v1/composer/theme', type='http', auth='public',
                methods=['PUT'], csrf=False)
    @api_endpoint()
    @require_editor
    def composer_put(self, **kwargs):
        body = json_body()
        tokens = body.get('tokens')
        record, website = _theme_record()
        # validate_tokens raises ValidationError -> the guard maps it to
        # 422 unprocessable; no manual handling needed.
        theme_tokens.validate_tokens(tokens)
        if record:
            record.write({'draft_json': tokens})
        else:
            request.env['website_api.theme']._create_for_website(
                website, {'draft_json': tokens})
        return success({'saved': True}, headers=NO_STORE)

    @http.route('/api/v1/composer/theme/publish', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def composer_publish(self, **kwargs):
        record, website = _theme_record()
        if not record:
            record = request.env['website_api.theme']._create_for_website(website)
        record.action_publish()
        return success({'version': record.published_version},
                       headers=NO_STORE)

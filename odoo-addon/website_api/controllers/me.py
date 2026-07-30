from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.response import success


class MeController(http.Controller):

    @http.route(
        '/api/v1/me',
        type='http', auth='public', methods=['GET'],
        csrf=False, save_session=False,
    )
    @api_endpoint()
    def me(self, **kwargs):
        """Report who Odoo resolved from the forwarded session cookie."""
        user = request.env.user
        if user._is_public():
            return success({'authenticated': False, 'partner': None})
        return success({
            'authenticated': True,
            'partner': {'id': user.partner_id.id, 'name': user.partner_id.name},
        })

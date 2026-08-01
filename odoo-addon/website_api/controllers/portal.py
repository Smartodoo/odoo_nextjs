"""Portal read endpoints.

Five GET routes and nothing else. Note that Odoo's own
sale.sale_order_rule_portal carries perm_write=True and perm_unlink=True
(sale/security/ir_rules.xml:29-31), so a portal user is ALREADY authorized to
modify their own orders through the ORM - the read-only guarantee here is the
absence of a write route, not the rule. Adding one is a bigger decision than it
looks.

save_session=False on every route: these are stateless reads, like the catalog.
It suppresses only the session WRITE, never the session read, so
request.env.user is still the real portal user and the record rules still
apply.
"""

from odoo import http
from odoo.http import content_disposition, request

from ..utils.auth_guard import api_endpoint, require_user
from ..utils.portal import (
    read_own,
    serialize_invoice_detail,
    serialize_invoice_list_item,
    serialize_order_detail,
    serialize_order_list_item,
)
from ..utils.query import PAGINATION_PARAMS, parse_pagination
from ..utils.response import ApiError, success

# Portal payloads are per-customer by definition. Vary: Cookie keeps a
# well-behaved shared cache from keying two customers to one entry even if
# no-store is ever relaxed.
NO_STORE = [('Cache-Control', 'private, no-store'), ('Vary', 'Cookie')]

CONFIRMED = [('state', '=', 'sale')]
QUOTATIONS = [('state', 'in', ('draft', 'sent'))]
CUSTOMER_MOVES = [('move_type', 'in', ('out_invoice', 'out_refund'))]

REPORTS = {
    'sale.order': 'sale.report_saleorder',
    'account.move': 'account.report_invoice_with_payments',
}


def _paginate(model, domain, serialize, params):
    """Keyset page, newest first.

    Ordered by id desc and cursored on id, NOT on date_order. The spec's
    date_order ordering with an id cursor silently drops and duplicates rows
    whenever two documents share a date, because `id < cursor` does not mean
    "after the last row" under that sort. Document ids increase with creation,
    so id desc IS newest-first here; date_order still ships for display.
    """
    unknown = sorted(set(params) - set(PAGINATION_PARAMS))
    if unknown:
        raise ApiError(422, 'invalid_filter', f"Unknown filter '{unknown[0]}'")

    limit, cursor = parse_pagination(params)
    if cursor:
        domain = domain + [('id', '<', cursor)]

    # No partner clause. The portal ir.rule is ANDed in by the ORM.
    records = model.search(domain, order='id desc', limit=limit)
    items = [serialize(record) for record in records]
    return success({
        'items': items,
        'next_cursor': items[-1]['id'] if len(items) == limit else None,
    }, headers=NO_STORE)


def _pdf(model_name, record_id, prefix):
    record = read_own(request.env[model_name], record_id)

    # sudo() appears ONCE in this slice, here, and only AFTER read_own has
    # authorized this exact id as this exact user. The invoice report action is
    # group-gated to account.group_account_invoice / group_account_readonly
    # (account/views/account_report.xml:17), which no portal user holds, so an
    # as-user render would refuse every legitimate download.
    #
    # Reordering these two statements re-opens cross-partner PDF leakage. The
    # foreign-id 404 tests in test_portal.py are the only thing that would
    # catch it; do not delete them.
    #
    # force_report_rendering is NOT a production flag - it is read only inside
    # the test-mode branch at ir_actions_report.py:1027, where Odoo silently
    # degrades _render_qweb_pdf to _render_qweb_html "in case of test
    # environment without enough workers". It is a no-op outside tests. We set
    # it because this route's entire contract is "a PDF": accepting the
    # degradation would mean the PDF tests never exercise the PDF path, and the
    # cross-partner leak test would then only prove we do not leak HTML.
    # A host without wkhtmltopdf now fails these tests loudly, which is right.
    report = request.env['ir.actions.report'].sudo().with_context(
        force_report_rendering=True)
    content, report_type = report._render_qweb_pdf(
        REPORTS[model_name], res_ids=record.ids)

    # Content-Type comes from what was RETURNED, never from what was asked for.
    # Odoo's own portal (_get_http_headers, portal/controllers/portal.py:1035)
    # labels the body from the requested type, so a fallback render ships HTML
    # announced as application/pdf - which a nosniff browser refuses to open
    # and a user sees as a corrupt download.
    is_pdf = report_type == 'pdf'

    # Built from the whitelisted name, not _get_report_base_filename(), which
    # reads arbitrary fields as whoever calls it. account.move names contain
    # '/' (INV/2026/0001).
    suffix = 'pdf' if is_pdf else 'html'
    filename = f'{prefix}-{record.name or record.id}.{suffix}'.replace('/', '-')
    return request.make_response(content, headers=[
        ('Content-Type', 'application/pdf' if is_pdf else 'text/html'),
        ('Content-Length', str(len(content))),
        ('Content-Disposition', content_disposition(filename)),
        ('Cache-Control', 'private, no-store'),
        ('Vary', 'Cookie'),
    ])


class PortalController(http.Controller):

    @http.route('/api/v1/portal/orders', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def orders(self, **params):
        return _paginate(request.env['sale.order'], CONFIRMED,
                         serialize_order_list_item, params)

    @http.route('/api/v1/portal/quotations', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def quotations(self, **params):
        return _paginate(request.env['sale.order'], QUOTATIONS,
                         serialize_order_list_item, params)

    @http.route('/api/v1/portal/invoices', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def invoices(self, **params):
        # No state filter: account_invoice_rule_portal already excludes draft
        # and cancel (account/security/account_security.xml:250). Repeating it
        # here would make the rule look optional.
        return _paginate(request.env['account.move'], CUSTOMER_MOVES,
                         serialize_invoice_list_item, params)

    @http.route('/api/v1/portal/orders/<int:order_id>', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def order_detail(self, order_id, **kwargs):
        order = read_own(request.env['sale.order'], order_id)
        return success(serialize_order_detail(order), headers=NO_STORE)

    @http.route('/api/v1/portal/invoices/<int:move_id>', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def invoice_detail(self, move_id, **kwargs):
        move = read_own(request.env['account.move'], move_id)
        return success(serialize_invoice_detail(move), headers=NO_STORE)

    @http.route('/api/v1/portal/orders/<int:order_id>/pdf', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def order_pdf(self, order_id, **kwargs):
        return _pdf('sale.order', order_id, 'order')

    @http.route('/api/v1/portal/invoices/<int:move_id>/pdf', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    @require_user
    def invoice_pdf(self, move_id, **kwargs):
        return _pdf('account.move', move_id, 'invoice')

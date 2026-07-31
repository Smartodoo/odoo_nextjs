from odoo import http
from odoo.http import request

from ..utils.auth_guard import api_endpoint
from ..utils.catalog import (
    DETAIL_FIELDS, _currency_code, serialize_category, serialize_product_detail,
    serialize_product_list,
)
from ..utils.query import build_domain, parse_pagination
from ..utils.response import ApiError, success

# Per-user data must never land in a shared cache.
NO_STORE = [('Cache-Control', 'private, no-store')]


def _published_product(product_id):
    """Fetch one published product or raise 404.

    website_published is scoped by the website_id context that the guard sets;
    the record rules remain the primary control.
    """
    template = request.env['product.template'].search(
        [('id', '=', product_id), ('website_published', '=', True)], limit=1)
    if not template:
        raise ApiError(404, 'not_found', 'Product not found')
    return template


class CatalogController(http.Controller):

    @http.route('/api/v1/catalog/products', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_products(self, **params):
        limit, cursor = parse_pagination(params)
        domain = [('website_published', '=', True)] + build_domain(params)
        if cursor:
            domain.append(('id', '>', cursor))

        templates = request.env['product.template'].search(
            domain, limit=limit, order='id asc')
        items = serialize_product_list(templates)
        return success({
            'items': items,
            'next_cursor': items[-1]['id'] if len(items) == limit else None,
        })

    @http.route('/api/v1/catalog/products/<int:product_id>', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def product_detail(self, product_id, **kwargs):
        template = _published_product(product_id)
        template.read(list(DETAIL_FIELDS), load=None)
        # Odoo owns pricing. NOT only_template here, unlike the list and offer
        # routes: only_template short-circuits before Odoo resolves a variant, so
        # it returns product_id=False (product_template.py:457). The PDP's add-to-
        # cart button needs the default combination's product.product id, because
        # _cart_add takes a VARIANT id, never a template id. Slice 1a's plan
        # flagged this as the gap Slice 2 would have to close.
        combination_info = template._get_combination_info()
        return success(serialize_product_detail(template, combination_info))

    @http.route('/api/v1/catalog/products/<int:product_id>/offer', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def product_offer(self, product_id, **kwargs):
        """Per-customer price island. Uncacheable by definition: the pricelist
        depends on who is asking."""
        template = _published_product(product_id)
        info = template._get_combination_info(only_template=True)
        return success({
            'product_id': template.id,
            'price': info.get('price'),
            'list_price': info.get('list_price'),
            'has_discounted_price': info.get('has_discounted_price'),
            # The customer's DISPLAYED currency: this route is pricelist-aware,
            # so it can differ from the anonymous catalogue currency. The price
            # island would otherwise relabel a converted amount with the shop
            # listing's code.
            'currency': _currency_code(info.get('currency')),
        }, headers=NO_STORE)

    @http.route('/api/v1/catalog/products/<int:product_id>/availability', type='http',
                auth='public', methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def product_availability(self, product_id, **kwargs):
        """Live stock island. Exact quantities are deliberately absent from the
        listing payload because qty_available aggregates stock.quant.

        free_qty is computed from stock.quant, which the public user cannot read
        - a plain mapped('free_qty') returns 403. Odoo's own storefront solves
        this with website._get_product_available_qty(product.sudo())
        (website_sale_stock/models/product_product.py:27,44), which also applies
        the website's warehouse. We reuse that helper rather than sudoing by
        hand: the sudo covers only the stock read of a product that
        _published_product already resolved under the caller's own record rules,
        so it cannot be used to reach an unpublished product.
        """
        template = _published_product(product_id)
        variants_sudo = template.product_variant_ids.sudo()
        free_qty = sum(
            request.website._get_product_available_qty(variant)
            for variant in variants_sudo
        ) if variants_sudo else 0.0
        return success({
            'product_id': template.id,
            'free_qty': free_qty,
            'in_stock': free_qty > 0,
        }, headers=NO_STORE)

    @http.route('/api/v1/catalog/categories', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_categories(self, **kwargs):
        categories = request.env['product.public.category'].search([])
        return success({'items': [serialize_category(c) for c in categories]})

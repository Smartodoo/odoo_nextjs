"""Serialisers for the catalog endpoints.

Two rules hold this file together:

1. Field whitelists. Never echo an arbitrary field: cost/margin fields
   (standard_price) must not reach the public, and unlisted computed fields can
   be very expensive.
2. Batch first, serialise second. Odoo prefetches across a whole recordset, so
   read the needed fields once for all records before looping. Exact stock is
   deliberately absent from list payloads - qty_available aggregates stock.quant
   and is far too heavy per row.
"""

# Cacheable, anonymous-safe fields only. The ANONYMOUS list price is included so
# the ISR shell and JSON-LD agree; per-customer pricing is an island endpoint.
LIST_FIELDS = ('id', 'name', 'default_code', 'list_price', 'website_url')
DETAIL_FIELDS = LIST_FIELDS + ('description_sale', 'website_meta_title',
                               'website_meta_description', 'website_meta_og_img', 'seo_name')


def _image_url(record, field='image_512'):
    """Odoo-served, cache-busted media URL. /web/image/ is carved out in Nginx."""
    checksum = record.write_date and record.write_date.timestamp()
    return f'/web/image/product.template/{record.id}/{field}?unique={int(checksum or 0)}'


def _currency_code(currency):
    """ISO 4217 code (res.currency.name), e.g. 'USD'.

    An ISO CODE, never a symbol: the frontend formats with Intl.NumberFormat,
    which places the symbol and the separators per the reader's locale. Odoo's
    own storefront does the same thing for analytics
    (website_sale/models/product_template.py:980 reads currency.name).

    Public read of res.currency is granted by base.group_public in
    odoo/addons/base/security/ir.model.access.csv:59, so this is safe on an
    anonymous endpoint - unlike res.partner, which 403s.
    """
    return currency.name or '' if currency else ''


def serialize_product_list(templates):
    """Serialise a product listing. One prefetch pass, no per-record method calls."""
    if not templates:
        return []
    # Force a single prefetch over the whole recordset before the loop.
    templates.read(list(LIST_FIELDS), load=None)
    return [
        {
            'id': template.id,
            'name': template.name,
            'sku': template.default_code or None,
            'slug': template.website_url.rsplit('/', 1)[-1] if template.website_url else str(template.id),
            'list_price': template.list_price,
            # The currency `list_price` is actually denominated in - the
            # COMPANY currency, because list_price is the raw catalogue field
            # (product_template.py:257 computes currency_id from company_id).
            # It is not necessarily the pricelist currency a logged-in
            # customer is quoted in; /offer carries that one separately.
            #
            # currency_id is a NON-STORED compute so it cannot join
            # LIST_FIELDS, but reading it here is still ~2 queries for the
            # whole page rather than an N+1: the compute only touches
            # company_id, which Odoo has already prefetched across the
            # recordset.
            'currency': _currency_code(template.currency_id),
            'image': _image_url(template),
        }
        for template in templates
    ]


def serialize_product_detail(template, combination_info):
    """Detail payload. Pricing comes from Odoo's _get_combination_info, never recomputed."""
    return {
        'id': template.id,
        'name': template.name,
        'sku': template.default_code or None,
        'description': template.description_sale or None,
        'list_price': template.list_price,
        # Denominates the top-level list_price (company currency), NOT the
        # default_combination prices below — those are pricelist-converted and
        # carry their own code.
        'currency': _currency_code(template.currency_id),
        'image': _image_url(template, 'image_1024'),
        'seo': {
            'title': template.website_meta_title or template.name,
            'description': template.website_meta_description or None,
            'og_image': template.website_meta_og_img or None,
        },
        'default_combination': {
            'product_id': combination_info.get('product_id'),
            'display_name': combination_info.get('display_name'),
            'price': combination_info.get('price'),
            'list_price': combination_info.get('list_price'),
            'has_discounted_price': combination_info.get('has_discounted_price'),
            # Odoo's own DISPLAYED currency for this combination
            # (website_sale/models/product_template.py:671 sets it, :980 reads
            # .name off it). It follows the pricelist, so it can differ from
            # the company currency above — labelling both with one code would
            # misreport the price whenever a pricelist converts.
            'currency': _currency_code(combination_info.get('currency')),
        },
    }


def serialize_category(category):
    return {'id': category.id, 'name': category.name,
            'parent_id': category.parent_id.id or None}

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
        },
    }


def serialize_category(category):
    return {'id': category.id, 'name': category.name,
            'parent_id': category.parent_id.id or None}

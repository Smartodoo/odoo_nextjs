{
    'name': 'Website API',
    'version': '19.0.1.0.0',
    'category': 'Website',
    'summary': 'REST API for Next.js frontend',
    # website_sale / website_event / website_blog pull in sale, event, website
    # and website_blog transitively. Depending on the website_* modules (not the
    # base ones) is deliberate: later slices reuse their cart/pricing flows
    # rather than reimplementing them.
    'depends': ['website_sale', 'website_sale_stock', 'website_event', 'website_blog'],
    'data': [
        'security/website_api_security.xml',
        'security/ir.model.access.csv',
        'views/block_page_views.xml',
    ],
    'installable': True,
    'license': 'LGPL-3',
}

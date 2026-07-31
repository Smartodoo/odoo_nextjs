{
    'name': 'Website API',
    'version': '19.0.1.0.0',
    'category': 'Website',
    'summary': 'REST API for Next.js frontend',
    # website_sale / website_event / website_blog pull in sale, event, website
    # and website_blog transitively. Depending on the website_* modules (not the
    # base ones) is deliberate: later slices reuse their cart/pricing flows
    # rather than reimplementing them.
    # auth_totp is declared explicitly: /api/v1/auth/mfa calls _mfa_type() and
    # _check_credentials({'type': 'totp'}), both of which only exist once it is
    # installed. Without the dependency a deployment could ship the MFA route
    # with no second factor behind it.
    'depends': [
        'website_sale', 'website_sale_stock', 'website_event', 'website_blog',
        'auth_totp',
    ],
    'data': [
        'security/website_api_security.xml',
        'security/ir.model.access.csv',
        'views/block_page_views.xml',
    ],
    'installable': True,
    'license': 'LGPL-3',
}

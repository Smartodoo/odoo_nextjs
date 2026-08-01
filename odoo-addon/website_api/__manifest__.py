{
    'name': 'Website API',
    'version': '19.0.2.0.0',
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
        # Slice 3. All three are already pulled in transitively (sale ->
        # account_payment -> account/payment; website_sale -> delivery), but we
        # declare them because we _inherit their models and seed their data:
        # an implicit dependency would let a future manifest edit silently
        # break the load order.
        # NOT payment_stripe: it stores the Stripe secret key on the provider
        # record and ships its own /payment/stripe/webhook controller, i.e. a
        # second uncontrolled path that can confirm an order. The locked
        # architecture keeps PSP credentials in Next.js and allows exactly one
        # settle path.
        'delivery', 'payment', 'account_payment',
        # Slice 4: the `newsletter` block posts to /api/v1/newsletter/subscribe,
        # which writes mailing.contact / mailing.subscription and reads the
        # default list xmlid mass_mailing.mailing_list_data. Declaring
        # website_mass_mailing (rather than bare mass_mailing) keeps us aligned
        # with the module whose own subscribe helper we mirror.
        'website_mass_mailing',
    ],
    'data': [
        'security/website_api_security.xml',
        'security/ir.model.access.csv',
        'data/ir_cron.xml',
        'data/theme_presets.xml',
        'views/block_page_views.xml',
        'data/payment_provider.xml',
        'data/pages.xml',
    ],
    'post_init_hook': 'post_init_hook',
    'installable': True,
    'license': 'LGPL-3',
}

{
    'name': 'Website API',
    'version': '19.0.1.0.0',
    'category': 'Website',
    'summary': 'REST API for Next.js frontend',
    'depends': ['website', 'sale', 'event', 'blog'],
    'data': [
        'security/website_api_security.xml',
        'security/ir.model.access.csv',
    ],
    'installable': True,
    'license': 'LGPL-3',
}

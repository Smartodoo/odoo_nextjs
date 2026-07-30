from odoo.http import request


def apply_request_context():
    """Resolve the current website and bind its company into the request env.

    Odoo's own storefront controllers get this from the frontend dispatch chain,
    which our /api/v1 routes deliberately bypass. Without website_id in the
    context, the website_published search on published mixins does not scope to
    the current website. Later slices extend this with pricelist/fiscal position.
    """
    website = request.env['website'].get_current_website()
    request.website = website
    company = website.company_id
    request.update_env(context=dict(
        request.env.context,
        website_id=website.id,
        allowed_company_ids=[company.id],
    ))
    return website

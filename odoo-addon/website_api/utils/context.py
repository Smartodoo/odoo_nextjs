from odoo.http import request
from odoo.tools import lazy

# Request attributes that Odoo's storefront sets in _frontend_pre_dispatch and
# that website_sale's pricing helpers read directly. Keep this list in sync with
# website_sale/models/ir_http.py:27-34.
REQUEST_LAZIES = ('pricelist', 'fiscal_position', 'cart')


def allowed_company_ids(website, user):
    """Companies to expose to this request, never a set the user cannot access.

    Forcing the website's company unconditionally is wrong: env.company and
    env.companies validate allowed_company_ids against the user's own companies
    and raise AccessError("Access to unauthorized or invalid companies.")
    LAZILY, so the failure surfaces deep inside unrelated code with a stack that
    points nowhere near this function. Any logged-in user who is not a member of
    the website's company would hit it.

    This mirrors website's own frontend dispatch (addons/website/models/ir_http.py
    _frontend_pre_dispatch) exactly, which is the behaviour our /api/v1 routes
    bypass and therefore have to reproduce:
      - the website's public user always gets the website company (checking
        membership would cost a read on res_company_user_rel for nothing);
      - a logged-in member of the website company gets it;
      - anyone else falls back to their own main company, so multi-company
        record rules evaluate against something they are actually allowed.
    """
    website_company_id = website._get_cached('company_id')
    if user.id == website._get_cached('user_id'):
        return [website_company_id]
    if website_company_id in user._get_company_ids():
        return [website_company_id]
    return list(user.company_id.ids)


def apply_request_context():
    """Resolve the current website and bind it, plus a safe company set, into env.

    Odoo's own storefront controllers get this from the frontend dispatch chain,
    which our /api/v1 routes deliberately bypass. Two things break without it:

    1. Without website_id in the context, the website_published search on
       published mixins does not scope to the current website.
    2. product.template._get_combination_info reads request.pricelist directly
       (via _get_additionnal_combination_info), so pricing raises AttributeError
       or silently uses the wrong pricelist.

    The lazies mirror website_sale/models/ir_http.py:27-34 exactly, including
    that they are sudoed and evaluated only when touched.
    """
    website = request.env['website'].get_current_website()
    request.website = website
    request.update_env(context=dict(
        request.env.context,
        website_id=website.id,
        allowed_company_ids=allowed_company_ids(website, request.env.user),
    ))

    # Re-read the website through the updated env so the lazies - and the
    # request.website that _get_combination_info reads - inherit the context.
    website = request.env['website'].browse(website.id)
    request.website = website
    request.pricelist = lazy(website._get_and_cache_current_pricelist)
    request.fiscal_position = lazy(website._get_and_cache_current_fiscal_position)
    request.cart = lazy(website._get_and_cache_current_cart)

    return website

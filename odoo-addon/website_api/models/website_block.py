from odoo import api, fields, models

# Module-level import (not `from ... import _register_revalidate`) on purpose:
# the model tests patch `revalidate._register_revalidate`, and a direct name
# binding here would keep pointing at the real function behind the mock's back.
from ..utils import blocks as block_schema
from ..utils import revalidate

# Writes to these fields change what an anonymous visitor can see; only they
# may trigger cache invalidation. draft_json/draft_updated_at deliberately
# excluded: editors save drafts constantly and none of it is public.
PUBLIC_FIELDS = frozenset({'published_json', 'is_published', 'slug', 'name',
                           'website_id'})


class BlockPage(models.Model):
    """A CMS page stored as an ordered array of typed blocks.

    Two copies of the content live side by side: draft_json is the composer's
    working copy, published_json is what GET /api/v1/pages/<slug> serves.
    action_publish copies draft over published and bumps published_version.

    Inherits website.published.multi.mixin so publishing and multi-website
    scoping come from the framework (is_published, website_id,
    website_published), website.seo.metadata for the meta-tag fields, and
    website_api.slug_redirect.mixin so a slug rename 301s the old URL.
    """

    _name = 'website_api.block_page'
    _description = 'Composable content page served by the Next.js frontend'
    _inherit = [
        'website.published.multi.mixin',
        'website.seo.metadata',
        'website_api.slug_redirect.mixin',
    ]
    _order = 'name'

    name = fields.Char(required=True)
    slug = fields.Char(required=True, index=True, help="URL path segment, e.g. 'about-us'.")
    # fields.Json stores falsy values as SQL NULL and reads them back as
    # False, never [] or {} — every consumer must guard with `or {}`.
    draft_json = fields.Json(
        help="Working copy the composer edits; never served to the public.")
    published_json = fields.Json(
        help="Live copy served by GET /api/v1/pages/<slug>.")
    draft_updated_at = fields.Datetime(readonly=True)
    published_version = fields.Integer(default=0, readonly=True,
        help="Bumped on every publish; a cache-key, not a version history.")

    # Odoo 19 uses models.Constraint (the old _sql_constraints list is gone).
    _slug_website_uniq = models.Constraint(
        'unique(slug, website_id)',
        'A page with this slug already exists for this website.',
    )

    # -- slug_redirect.mixin hooks --------------------------------------
    def _slug_trigger_fields(self):
        return ('slug',)

    def _public_url(self):
        self.ensure_one()
        # The Next.js catch-all maps '/' to the page whose slug is 'home'.
        return '/' if self.slug == 'home' else f'/{self.slug}'

    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'page:{self.slug}', 'sitemap'}

    # -- revalidation ----------------------------------------------------
    def _revalidate_tags(self):
        return {f'page:{page.slug}' for page in self if page.slug} | {'sitemap'}

    @api.model_create_multi
    def create(self, vals_list):
        pages = super().create(vals_list)
        published = pages.filtered('is_published')
        if published:
            revalidate._register_revalidate(self.env, published._revalidate_tags())
        return pages

    def write(self, vals):
        if not PUBLIC_FIELDS & vals.keys():
            return super().write(vals)  # draft-only write: no cache impact
        # A slug rename must purge the OLD tag too, or the stale page
        # lingers at its previous URL until the TTL expires.
        old_tags = self._revalidate_tags()
        result = super().write(vals)
        revalidate._register_revalidate(self.env, old_tags | self._revalidate_tags())
        return result

    def unlink(self):
        tags = self._revalidate_tags()
        result = super().unlink()
        revalidate._register_revalidate(self.env, tags)
        return result

    # -- publish ---------------------------------------------------------
    def action_publish(self):
        self.ensure_one()
        self.write({
            'published_json': self.draft_json,
            'is_published': True,
            'published_version': self.published_version + 1,
        })
        return True

    # -- seeding ---------------------------------------------------------
    @api.model
    def _seed_default_pages(self):
        """Create the default homepage once per database.

        Invoked from data/pages.xml on install AND upgrade (post_init_hook only
        fires on install, odoo/modules/loading.py:227-230). Never overwrites: an
        existing 'home' page — edited or not, published or not — is left alone,
        so an upgrade can never trample a live homepage.

        The content is pushed through the same strict validator the composer's
        PUT uses, so a seed that drifts from the schema fails the upgrade loudly
        instead of shipping a page the editor can no longer save.
        """
        if self.sudo().search_count([('slug', '=', 'home')]):
            return
        content = block_schema.validate_content(self.env, {
            'schema_version': 1,
            'blocks': _HOME_BLOCKS,
        })
        website = self.env['website'].get_current_website()
        self.sudo().create({
            'name': 'Home',
            'slug': 'home',
            'website_id': website.id,
            'draft_json': content,
            'published_json': content,
            'is_published': True,
            'published_version': 1,
            'website_meta_title': 'Your store, without limits',
            'website_meta_description':
                'A modern storefront powered by Odoo and Next.js — '
                'catalog, cart, checkout, content and events on one stack.',
        })


# The odoo.com-style default homepage. Module level (not a class attribute) so
# the composition reads as data; _seed_default_pages resolves it at call time.
# Every entry must satisfy utils/blocks.py REGISTRY — the seed is the canonical
# example of a valid page, and a test re-validates it.
_HOME_BLOCKS = [
    {'id': 'hero', 'type': 'hero', 'props': {
        'title': 'Your store, without limits',
        'subtitle': 'One platform for catalog, cart, checkout, content '
                    'and events — Odoo as the engine, a modern web '
                    'experience on top.',
        'primary_cta': {'label': 'Browse the shop', 'href': '/shop'},
        'secondary_cta': {'label': 'Read the blog', 'href': '/blog'},
        'align': 'center'}},
    {'id': 'logos', 'type': 'logo_strip', 'props': {
        'title': 'Trusted by teams that ship',
        'logos': [{'name': name} for name in
                  ('Acme', 'Globex', 'Initech', 'Umbrella', 'Stark',
                   'Wayne')]}},
    {'id': 'features', 'type': 'feature_grid', 'props': {
        'title': 'Everything a modern shop needs',
        'items': [
            {'icon': '🛒', 'title': 'Real carts, real prices',
             'text': 'Every price and tax comes from the ERP — the same '
                     'engine that runs invoicing and stock.'},
            {'icon': '⚡', 'title': 'Instant pages',
             'text': 'Statically rendered storefront with on-demand '
                     'refresh the second content changes.'},
            {'icon': '🔒', 'title': 'Secure checkout',
             'text': 'Card fields are provider-hosted; the order confirms '
                     'only on the signed webhook.'},
            {'icon': '📝', 'title': 'Composable content',
             'text': 'Marketing pages assembled from typed blocks — no '
                     'rogue markup, ever.'},
            {'icon': '📅', 'title': 'Events built in',
             'text': 'Publish an event, sell or give away tickets, track '
                     'attendance in the backoffice.'},
            {'icon': '📈', 'title': 'One source of truth',
             'text': 'Content, catalog, orders and customers live in one '
                     'database with real access rules.'}]}},
    {'id': 'stats', 'type': 'stats', 'props': {'items': [
        {'value': '195+', 'label': 'server-side tests'},
        {'value': '<100ms', 'label': 'cached page response'},
        {'value': '100%', 'label': 'prices from the ERP'},
        {'value': '0', 'label': 'secrets in the frontend'}]}},
    {'id': 'split-content', 'type': 'image_text', 'props': {
        'title': 'Write once, publish everywhere',
        'html': '<p>Draft in the composer, preview privately, publish '
                'with one click — the public page updates in seconds '
                'while drafts stay invisible to visitors and crawlers.'
                '</p>',
        'side': 'right'}},
    {'id': 'split-commerce', 'type': 'image_text', 'props': {
        'title': 'Commerce that trusts the ledger',
        'html': '<p>Carts, deliveries and payments round-trip the ERP on '
                'every step. The storefront never invents a number — it '
                'shows the one the accountant will see.</p>',
        'side': 'left'}},
    {'id': 'quotes', 'type': 'testimonials', 'props': {'items': [
        {'quote': 'We replaced three tools with one stack and stopped '
                  'reconciling spreadsheets.',
         'author': 'Amira K.', 'role': 'Operations lead'},
        {'quote': 'Content editors publish without touching code, and '
                  'nothing they do can break checkout.',
         'author': 'Jonas P.', 'role': 'Engineering manager'},
        {'quote': 'The shop feels instant. Our old theme never did.',
         'author': 'Leila B.', 'role': 'Store owner'}]}},
    {'id': 'pricing', 'type': 'pricing_table', 'props': {
        'title': 'Simple plans',
        'plans': [
            {'name': 'Starter', 'price': 'Free', 'period': 'forever',
             'features': ['Catalog & cart', 'Community support'],
             'cta': {'label': 'Start now', 'href': '/shop'}},
            {'name': 'Growth', 'price': '$49', 'period': 'per month',
             'features': ['Everything in Starter', 'Events & blog',
                          'Priority support'],
             'cta': {'label': 'Talk to us', 'href': '/shop'},
             'highlighted': True},
            {'name': 'Scale', 'price': 'Custom', 'period': 'annual',
             'features': ['Dedicated infrastructure', 'SLA', 'SSO'],
             'cta': {'label': 'Contact sales', 'href': '/shop'}}]}},
    {'id': 'faq', 'type': 'faq', 'props': {
        'title': 'Questions, answered',
        'items': [
            {'q': 'Where do prices come from?',
             'a': '<p>From the ERP, always. The frontend never computes '
                  'money.</p>'},
            {'q': 'Can editors break the site?',
             'a': '<p>No — pages are typed blocks with validated fields, '
                  'and drafts are invisible until published.</p>'},
            {'q': 'Is payment data stored here?',
             'a': '<p>Card fields are hosted by the payment provider; '
                  'this platform stores only the ledger.</p>'},
            {'q': 'Do events support paid tickets?',
             'a': '<p>Free tickets register instantly; paid tickets go '
                  'through the same checkout as products.</p>'}]}},
    {'id': 'products', 'type': 'product_grid', 'props': {
        'title': 'Fresh from the shop', 'limit': 8}},
    {'id': 'cta-final', 'type': 'cta', 'props': {
        'title': 'Ready to explore?',
        'text': 'Browse the catalog or read what we are building.',
        'button': {'label': 'Go to the shop', 'href': '/shop'}}},
    {'id': 'newsletter', 'type': 'newsletter', 'props': {
        'title': 'Stay in the loop',
        'text': 'Product news and articles, at most once a month.'}},
]

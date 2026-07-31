from odoo import api, models

# Module attribute, not `from ... import _register_revalidate`: tests patch
# `revalidate._register_revalidate`, and a direct name binding here would keep
# calling the real function behind the mock's back.
from ..utils import revalidate


class BlogPost(models.Model):
    _name = 'blog.post'
    _inherit = ['blog.post', 'website_api.slug_redirect.mixin']

    # -- slug_redirect.mixin hooks --------------------------------------
    def _slug_trigger_fields(self):
        # website's _slug prefers seo_name and falls back to name.
        return ('seo_name', 'name')

    def _public_url(self):
        """Flat headless URL: /blog/<seo-name-or-name>-<id>.

        Deliberately NOT Odoo's own "/blog/<blog>/<post>" nesting: the Next.js
        route is flat (plan decision #4), and a redirect pointing at a URL the
        frontend does not serve is worse than no redirect at all.
        """
        self.ensure_one()
        return f"/blog/{self.env['ir.http']._slug(self)}"

    def _slug_redirect_extra_tags(self):
        self.ensure_one()
        return {f'blog-post:{self.id}', 'blog-list', 'sitemap'}

    # -- lifecycle revalidation -----------------------------------------
    def _blog_revalidate_tags(self):
        tags = {'blog-list', 'sitemap'}
        for post in self:
            tags.add(f'blog-post:{post.id}')
            if post.blog_id:
                tags.add(f'blog:{post.blog_id.id}')
        return tags

    @api.model_create_multi
    def create(self, vals_list):
        posts = super().create(vals_list)
        published = posts.filtered('is_published')
        if published:
            revalidate._register_revalidate(
                self.env, published._blog_revalidate_tags())
        return posts

    def write(self, vals):
        # Capture BEFORE: unpublishing must purge the page that showed it, and
        # a blog move must purge the listing the post is leaving.
        tags = self._blog_revalidate_tags()
        result = super().write(vals)
        revalidate._register_revalidate(
            self.env, tags | self._blog_revalidate_tags())
        return result

    def unlink(self):
        tags = self._blog_revalidate_tags()
        result = super().unlink()
        revalidate._register_revalidate(self.env, tags)
        return result

"""Blog read API.

Visibility is decided by Odoo's own record rule (website_blog_post_public =
[('website_published','=',True)] for public and portal), so an unpublished post
is simply absent from every query here - never filtered in Python, never
sudo()-ed around. The ONE thing the rule does not cover is scheduling:
native Odoo applies `post_date <= now` in its controller, so we apply it here
too or a post scheduled for next month leaks the moment it is marked published.
"""
import json

from odoo import fields, http
from odoo.http import request
from odoo.tools.mail import html_sanitize

from ..utils.auth_guard import api_endpoint
from ..utils.query import parse_pagination
from ..utils.response import ApiError, success

LIST_FIELDS = ['id', 'name', 'subtitle', 'teaser', 'author_name',
               'post_date', 'blog_id', 'tag_ids', 'cover_properties']

# Blog HTML is authored in the Odoo backoffice (content is Html with
# sanitize=False upstream) - sanitize on the way OUT so the API never
# ships a script even if the backoffice let one in. React renders this with
# dangerouslySetInnerHTML, so this is the only line of defence.
SANITIZE = dict(silent=True, sanitize_tags=True, sanitize_attributes=True,
                sanitize_style=True, sanitize_form=True, strip_style=False,
                strip_classes=False)


def _cover_url(cover_properties):
    """cover_properties is a TEXT field holding JSON; the image lives in
    the 'background-image' key as url('/web/image/...').

    TOTAL by construction: this parses backoffice-authored JSON that nothing
    validates on write, so every branch returns a string rather than raising.
    A non-string 'background-image' used to reach .startswith() and 500 the
    whole post-detail endpoint - one malformed record took the article down.
    """
    try:
        value = json.loads(cover_properties or '{}')
    except ValueError:
        return ''
    if not isinstance(value, dict):
        return ''
    background = value.get('background-image')
    if not isinstance(background, str):
        return ''
    if background.startswith("url('") and background.endswith("')"):
        url = background[5:-2]
        # Any SITE-RELATIVE url, not just /web/image/. Odoo's own blog covers
        # are module assets ('/website_blog/static/src/img/cover_3.jpg'), so
        # the narrower prefix silently blanked every cover the demo data ships.
        #
        # The '//' and '/\' exclusions are load-bearing and match _href in
        # utils/blocks.py: a browser reads BOTH as "same scheme, NEW HOST", so
        # a bare startswith('/') test would let a backoffice author point a
        # cover at any origin.
        if url.startswith('/') and url[:2] not in ('//', '/\\'):
            return url
    return ''


def _serialize_list(posts, slugs, tags_by_id):
    items = []
    for post in posts:
        items.append({
            'id': post['id'],
            'name': post['name'],
            'slug': slugs.get(post['id'], ''),
            'subtitle': post['subtitle'] or '',
            'teaser': post['teaser'] or '',
            'author_name': post['author_name'] or '',
            'post_date': fields.Datetime.to_string(post['post_date'])
                if post['post_date'] else None,
            'blog': {'id': post['blog_id'][0], 'name': post['blog_id'][1]}
                if post['blog_id'] else None,
            'tags': [tags_by_id[tag_id] for tag_id in post['tag_ids']
                     if tag_id in tags_by_id],
            'cover_image': _cover_url(post['cover_properties']),
        })
    return items


class BlogController(http.Controller):

    @http.route('/api/v1/blog/posts', type='http', auth='public',
                methods=['GET'], csrf=False, save_session=False)
    @api_endpoint()
    def list_posts(self, **params):
        limit, cursor = parse_pagination(params)
        # Record rule enforces website_published for public/portal; we add
        # only the scheduling filter Odoo keeps controller-side upstream.
        domain = [('post_date', '<=', fields.Datetime.now())]
        blog = params.get('blog')
        if blog:
            try:
                domain.append(('blog_id', '=', int(blog)))
            except ValueError:
                raise ApiError(422, 'invalid_filter', "'blog' must be an id")
        tag = params.get('tag')
        if tag:
            try:
                domain.append(('tag_ids', 'in', [int(tag)]))
            except ValueError:
                raise ApiError(422, 'invalid_filter', "'tag' must be an id")
        if cursor:
            domain.append(('id', '<', cursor))  # _order is 'id DESC'
        posts = request.env['blog.post'].search_read(
            domain, LIST_FIELDS, limit=limit, order='id desc')
        # ONE batched browse for the slugs: website's _slug reads seo_name,
        # which search_read did not put in cache. Browsing per post inside the
        # loop would fetch it one record at a time - a textbook N+1 that the
        # query-count test in test_blog.py exists to catch.
        records = request.env['blog.post'].browse(
            [post['id'] for post in posts])
        slugs = {record.id: request.env['ir.http']._slug(record)
                 for record in records}
        tag_ids = {tag_id for post in posts for tag_id in post['tag_ids']}
        tags_by_id = {
            tag['id']: {'id': tag['id'], 'name': tag['name']}
            for tag in request.env['blog.tag'].search_read(
                [('id', 'in', list(tag_ids))], ['name'])
        } if tag_ids else {}
        return success({
            'items': _serialize_list(posts, slugs, tags_by_id),
            'next_cursor': posts[-1]['id'] if len(posts) == limit else None,
        })

    @http.route('/api/v1/blog/posts/<string:slug>', type='http',
                auth='public', methods=['GET'], csrf=False,
                save_session=False)
    @api_endpoint()
    def post_detail(self, slug, **kwargs):
        _, post_id = request.env['ir.http']._unslug(slug)
        if not post_id:
            raise ApiError(404, 'not_found', 'Post not found')
        post = request.env['blog.post'].search([
            ('id', '=', post_id),
            ('post_date', '<=', fields.Datetime.now()),
        ], limit=1)
        # search (not browse) so the record rule turns unpublished into
        # absent - indistinguishable from a wrong id.
        if not post:
            raise ApiError(404, 'not_found', 'Post not found')
        return success({
            'id': post.id,
            'name': post.name,
            'slug': request.env['ir.http']._slug(post),
            'subtitle': post.subtitle or '',
            'author_name': post.author_name or '',
            'post_date': fields.Datetime.to_string(post.post_date)
                if post.post_date else None,
            'content': html_sanitize(post.content or '', **SANITIZE) or '',
            # sudo() only for the parent blog's display name — the same thing
            # Odoo core does when it resolves a many2one for reading
            # (Many2one.convert_to_read uses value.sudo().display_name). The
            # blog rule is active-only, so an archived blog holding a still
            # published post would otherwise AccessError the whole detail
            # response. The post itself is read under the caller's rights.
            'blog': {'id': post.blog_id.id, 'name': post.blog_id.sudo().name},
            'tags': [{'id': tag.id, 'name': tag.name}
                     for tag in post.tag_ids],
            'cover_image': _cover_url(post.cover_properties),
            'seo': {
                'title': post.website_meta_title or post.name,
                'description': post.website_meta_description or '',
                'og_image': post.website_meta_og_img or '',
            },
        })

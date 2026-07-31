"""Media library over ir.attachment, editor-gated.

res_model is pinned to the pseudo-model 'website_api.media' (there is no such
Odoo model — it is a library key). utils/blocks.py::_image only accepts
attachments carrying exactly that res_model, so this controller is the ONLY
door through which an image can enter a page. Keep the two constants in sync.

res_id stays 0 on purpose: ir_attachment._check_access only consults the
referenced record when BOTH res_model and res_id are set, and it forbids any
attachment whose res_model is not a real model (ir_attachment.py:600-604). A
non-zero res_id here would make every attachment unreadable to its own author.
"""

from urllib.parse import quote

from odoo import http
from odoo.http import request
from odoo.tools.image import ImageProcess
from odoo.tools.mimetypes import guess_mimetype

from ..utils.auth_guard import api_endpoint, require_editor
from ..utils.query import parse_pagination
from ..utils.response import ApiError, success

# SVG deliberately absent: it is a stored-XSS vector (spec §7). Revisit
# only with a hardened sanitizer.
ALLOWED_MIMETYPES = {'image/png', 'image/jpeg', 'image/webp', 'image/gif'}
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MEDIA_MODEL_TAG = 'website_api.media'  # a library key, not a real model
NO_STORE = [('Cache-Control', 'private, no-store')]


def _serialize(attachment):
    return {
        'id': attachment.id,
        'name': attachment.name,
        'mimetype': attachment.mimetype,
        'checksum': attachment.checksum,
        # /web/image/<id>-<unique> answers immutable + long max-age; a
        # content change yields a new checksum, hence a new URL. The filename
        # is client-supplied, so quote it or a name holding '/' or '?' builds
        # a URL that routes somewhere else entirely.
        'url': '/web/image/%s-%s/%s' % (
            attachment.id, attachment.checksum,
            quote(attachment.name or '', safe='')),
    }


def _reject_undecodable_image(payload):
    """Answer 422, not 500, for bytes PIL cannot read.

    ir.attachment.create hands the bytes to PIL inside _postprocess_contents
    and catches ONLY UserError, so a truncated upload escapes as whatever PIL
    raised — observed as BOTH OSError ('image file is truncated') and
    SyntaxError ('broken PNG file') depending on where the decode gives up.
    Catching a named exception class is therefore a coin flip; decode here
    instead, before any row exists, and let the class stop mattering.
    """
    try:
        probe = ImageProcess(payload, verify_resolution=False)
        # ImageProcess sets image to FALSE (not None) for SVG and WEBP, which
        # it deliberately does not decode — `if probe.image is not None` would
        # call .load() on a bool and reject every legitimate WebP upload.
        if probe.image:
            probe.image.load()
    except Exception as exc:
        raise ApiError(422, 'invalid_image',
                       'The file could not be decoded as an image') from exc


def _references(node, attachment_id):
    """True when the JSON tree holds an image prop pointing at attachment_id.

    A structural walk, not a substring match on json.dumps: the needle
    '"attachment_id": 4' is a prefix of '"attachment_id": 42', so text
    matching would refuse to delete attachment 4 whenever any page happens
    to reference 42.
    """
    if isinstance(node, dict):
        if node.get('attachment_id') == attachment_id:
            return True
        return any(_references(value, attachment_id) for value in node.values())
    if isinstance(node, list):
        return any(_references(item, attachment_id) for item in node)
    return False


class MediaController(http.Controller):

    @http.route('/api/v1/media', type='http', auth='public',
                methods=['POST'], csrf=False)
    @api_endpoint()
    @require_editor
    def upload(self, **kwargs):
        upload = request.httprequest.files.get('file')
        if upload is None or not upload.filename:
            raise ApiError(422, 'invalid_field', "multipart 'file' is required")
        # Check the declared size BEFORE buffering. Odoo's own ceiling is
        # 128 MiB (http.py:247), so reading first lets a single request pin
        # that much memory per worker.
        if (request.httprequest.content_length or 0) > MAX_UPLOAD_BYTES:
            raise ApiError(422, 'file_too_large',
                           'Uploads are capped at 5 MiB')
        payload = upload.read(MAX_UPLOAD_BYTES + 1)
        if len(payload) > MAX_UPLOAD_BYTES:
            raise ApiError(422, 'file_too_large',
                           'Uploads are capped at 5 MiB')
        # Decide on the GUESSED mimetype before anything is inserted. The
        # multipart Content-Type is attacker-controlled, and rejecting here
        # means a disallowed upload never becomes a row at all — the unlink
        # below is only the backstop for a type Odoo re-guesses on write.
        if guess_mimetype(payload) not in ALLOWED_MIMETYPES:
            raise ApiError(422, 'unsupported_media_type',
                           'Only PNG, JPEG, WebP and GIF are accepted')
        _reject_undecodable_image(payload)
        attachment = request.env['ir.attachment'].create({
            'name': upload.filename,
            'raw': payload,
            'type': 'binary',
            'public': True,  # website imagery is meant to be public
            'res_model': MEDIA_MODEL_TAG,
            'res_id': 0,
        })
        # Trust Odoo's guessed mimetype (magic bytes via _check_contents),
        # not the client-declared one.
        if attachment.mimetype not in ALLOWED_MIMETYPES:
            # The 422 is RETURNED through the envelope, not raised out of the
            # request, so this transaction still commits. Drop the row now or
            # the rejected bytes stay in the library — and stay referenceable
            # by an image block, which is exactly what the allowlist forbids.
            attachment.unlink()
            raise ApiError(422, 'unsupported_media_type',
                           'Only PNG, JPEG, WebP and GIF are accepted')
        return success(_serialize(attachment), headers=NO_STORE)

    @http.route('/api/v1/media', type='http', auth='public',
                methods=['GET'], csrf=False)
    @api_endpoint()
    @require_editor
    def library(self, **params):
        limit, cursor = parse_pagination(params)
        domain = [('res_model', '=', MEDIA_MODEL_TAG)]
        if cursor:
            domain.append(('id', '<', cursor))
        items = request.env['ir.attachment'].search(
            domain, order='id desc', limit=limit)
        return success({
            'items': [_serialize(attachment) for attachment in items],
            'next_cursor': items[-1].id if len(items) == limit else None,
        }, headers=NO_STORE)

    @http.route('/api/v1/media/<int:attachment_id>', type='http',
                auth='public', methods=['DELETE'], csrf=False)
    @api_endpoint()
    @require_editor
    def delete(self, attachment_id, **kwargs):
        attachment = request.env['ir.attachment'].search(
            [('id', '=', attachment_id),
             ('res_model', '=', MEDIA_MODEL_TAG)], limit=1)
        if not attachment:
            raise ApiError(404, 'not_found', 'Attachment not found')
        # Small-N scan over both JSON copies of every page; an app-level
        # referential check, not a DB constraint. sudo() because the check
        # must cover pages this editor cannot read — deleting bytes another
        # website still renders is the failure mode being prevented.
        pages = request.env['website_api.block_page'].sudo().search([])
        for page in pages:
            for content in (page.draft_json, page.published_json):
                if content and _references(content, attachment.id):
                    # Deliberately does not name the page: this scan is sudo
                    # and spans websites the caller may not read, so echoing
                    # a slug would leak another site's content back to them.
                    raise ApiError(409, 'attachment_in_use',
                                   'This image is still used by a page')
        # sudo() for the unlink: ir.attachment._check_access treats a falsy
        # res_id as "only the creator may write" (ir_attachment.py:553-556),
        # so without it editor B cannot delete editor A's upload from what is
        # meant to be a SHARED library. Authorization here is @require_editor
        # plus the res_model pin in the search above.
        attachment.sudo().unlink()
        return success({'deleted': attachment_id}, headers=NO_STORE)

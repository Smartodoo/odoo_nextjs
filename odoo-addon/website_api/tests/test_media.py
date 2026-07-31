import io

from odoo.tests import tagged

from .test_content_common import ContentCase

# 1x1 RGBA PNG (70 bytes) — byte-for-byte the Playwright fixture
# nextjs-app/e2e/fixtures/pixel.png, so both suites upload the same sample.
# It must be a REAL image: ir.attachment.create runs _postprocess_contents,
# which hands the bytes to PIL.
PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d494844520000000100000001080600'
    '00001f15c4890000000d4944415478da63fccfc0500f0004850180'
    '84a98c210000000049454e44ae426082')

# A PNG header followed by garbage: PIL raises OSError('Truncated File Read')
# on it, which is NOT a UserError and therefore escapes ir.attachment.create.
TRUNCATED_PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d494844520000000100000001080600000'
    '01f15c4890000000d49444154789c626001000000ffff030000060005'
    '57bfabd40000000049454e44ae426082')


class MediaCase(ContentCase):
    def upload(self, name='pic.png', payload=PNG, mimetype='image/png'):
        return self.opener.post(
            self.base_url() + '/api/v1/media',
            files={'file': (name, io.BytesIO(payload), mimetype)},
            headers={'X-CSRF-Token': self.token or '',
                     'Origin': 'http://localhost:3100'},
            timeout=30)


@tagged('post_install', '-at_install')
class TestMediaEndpoints(MediaCase):

    def test_upload_requires_editor(self):
        response = self.upload()
        self.assertEqual(response.status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.upload()
        self.assertEqual(response.status_code, 403)

    def test_upload_without_csrf_is_refused(self):
        self.login('editor@example.com', 'editor123456')
        # The cookie IS seeded (setUp/login assert it), so this exercises the
        # missing-header comparison rather than the missing-cookie shortcut.
        self.assertTrue(self.opener.cookies.get('csrf_token'))
        response = self.opener.post(
            self.base_url() + '/api/v1/media',
            files={'file': ('pic.png', io.BytesIO(PNG), 'image/png')},
            headers={'Origin': 'http://localhost:3100'}, timeout=30)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'csrf_failed')

    def test_upload_and_shape(self):
        self.login('editor@example.com', 'editor123456')
        response = self.upload()
        self.assertEqual(response.status_code, 200)
        data = response.json()['data']
        self.assertTrue(data['id'])
        self.assertEqual(data['mimetype'], 'image/png')
        self.assertTrue(data['url'].startswith('/web/image/'))
        self.assertIn(data['checksum'][:8], data['url'])
        attachment = self.env['ir.attachment'].browse(data['id'])
        self.assertEqual(attachment.res_model, 'website_api.media')
        self.assertTrue(attachment.public)

    def test_upload_dedup_shares_filestore(self):
        self.login('editor@example.com', 'editor123456')
        first = self.upload().json()['data']
        second = self.upload(name='again.png').json()['data']
        a1 = self.env['ir.attachment'].browse(first['id'])
        a2 = self.env['ir.attachment'].browse(second['id'])
        self.assertNotEqual(a1.id, a2.id)
        self.assertEqual(a1.checksum, a2.checksum)
        self.assertEqual(a1.store_fname, a2.store_fname)

    def test_svg_and_nonimage_rejected(self):
        self.login('editor@example.com', 'editor123456')
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'
        response = self.upload(name='x.svg', payload=svg,
                               mimetype='image/svg+xml')
        self.assertEqual(response.status_code, 422)
        response = self.upload(name='x.pdf', payload=b'%PDF-1.4 fake',
                               mimetype='application/pdf')
        self.assertEqual(response.status_code, 422)

    def test_rejected_upload_leaves_nothing_in_the_library(self):
        # A 422 is returned through the envelope, so the transaction COMMITS:
        # without an explicit unlink the rejected bytes would stay in the
        # library and stay referenceable by an image block.
        self.login('editor@example.com', 'editor123456')
        response = self.upload(name='x.svg',
                               payload=b'<svg xmlns="http://www.w3.org/2000/svg"/>',
                               mimetype='image/svg+xml')
        # Pin the status too: without it, an upload that started failing with
        # 403 or 500 would also leave the library empty and pass this test.
        self.assertEqual(response.status_code, 422)
        listed = self.url_open('/api/v1/media').json()['data']['items']
        self.assertEqual([item for item in listed if item['name'] == 'x.svg'], [])

    def test_delete_and_library_are_editor_gated(self):
        # Without this, deleting @require_editor from either route leaves the
        # whole suite green — every other media test logs in as an editor.
        self.login('editor@example.com', 'editor123456')
        item = self.upload(name='gated.png', payload=PNG + b'gate').json()['data']
        self.logout()
        self.assertEqual(
            self.api_json('/api/v1/media/%s' % item['id'], None, 'DELETE').status_code,
            401)
        self.assertEqual(self.url_open('/api/v1/media').status_code, 401)
        self.login('content-portal@example.com', 'portal123456')
        response = self.api_json('/api/v1/media/%s' % item['id'], None, 'DELETE')
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()['error']['code'], 'forbidden')
        self.assertEqual(self.url_open('/api/v1/media').status_code, 403)
        self.assertTrue(self.env['ir.attachment'].browse(item['id']).exists())

    def test_a_second_editor_can_delete_the_first_editors_upload(self):
        # ir.attachment._check_access reads a falsy res_id as "creator only",
        # so an un-sudoed unlink makes a SHARED library un-shared.
        other_editor = self.env['res.users'].create({
            'name': 'Second Editor', 'login': 'editor2@example.com',
            'email': 'editor2@example.com', 'password': 'editor223456',
            'group_ids': [
                (4, self.env.ref('base.group_user').id),
                (4, self.env.ref('website_api.group_website_api_editor').id)],
        })
        self.login('editor@example.com', 'editor123456')
        item = self.upload(name='shared.png', payload=PNG + b'shared').json()['data']
        self.login(other_editor.login, 'editor223456')
        response = self.api_json('/api/v1/media/%s' % item['id'], None, 'DELETE')
        self.assertEqual(response.status_code, 200)
        self.assertFalse(self.env['ir.attachment'].browse(item['id']).exists())

    def test_corrupt_image_is_422_not_500(self):
        # An interrupted upload is ordinary, not exceptional: PIL's OSError
        # would otherwise escape ir.attachment.create as an HTML-less 500.
        self.login('editor@example.com', 'editor123456')
        response = self.upload(name='broken.png', payload=TRUNCATED_PNG)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['error']['code'], 'invalid_image')

    def test_oversize_rejected(self):
        self.login('editor@example.com', 'editor123456')
        big = PNG + b'\0' * (5 * 1024 * 1024)
        response = self.upload(payload=big)
        self.assertEqual(response.status_code, 422)

    def test_public_bytes_serve_anonymously_and_immutably(self):
        self.login('editor@example.com', 'editor123456')
        data = self.upload().json()['data']
        self.logout()
        response = self.url_open(data['url'])
        self.assertEqual(response.status_code, 200)
        self.assertIn('immutable', response.headers.get('Cache-Control', ''))

    def test_private_attachment_not_served_anonymously(self):
        secret = self.env['ir.attachment'].create({
            'name': 'secret.png', 'raw': PNG, 'public': False,
            'res_model': 'website_api.media', 'res_id': 0})
        self.logout()
        response = self.url_open(f'/web/image/{secret.id}')
        # Odoo answers a placeholder/404, never the private bytes. Compare the
        # WHOLE body: the placeholder is itself a PNG, so the first 8 bytes are
        # the same magic signature either way and prove nothing.
        self.assertNotEqual(response.content, PNG,
                            'private attachment bytes were served anonymously')

    def test_list_requires_editor_and_paginates(self):
        self.login('editor@example.com', 'editor123456')
        for index in range(3):
            self.upload(name=f'pic-{index}.png',
                        payload=PNG + bytes([index]))
        response = self.url_open('/api/v1/media?limit=2')
        self.assertEqual(response.status_code, 200)
        body = response.json()['data']
        self.assertEqual(len(body['items']), 2)
        self.assertTrue(body['next_cursor'])
        self.logout()
        self.assertEqual(self.url_open('/api/v1/media').status_code, 401)

    def test_delete_referenced_conflicts_unreferenced_succeeds(self):
        self.login('editor@example.com', 'editor123456')
        used = self.upload(name='used.png').json()['data']
        free = self.upload(name='free.png', payload=PNG + b'x').json()['data']
        self.make_page('media-page', blocks=[{
            'id': 'i1', 'type': 'image_text', 'props': {
                'title': 'T', 'html': '<p>x</p>', 'side': 'left',
                'image': {'attachment_id': used['id'], 'url': used['url'],
                          'alt': 'x'}}}])
        response = self.api_json(f"/api/v1/media/{used['id']}", None, 'DELETE')
        self.assertEqual(response.status_code, 409)
        response = self.api_json(f"/api/v1/media/{free['id']}", None, 'DELETE')
        self.assertEqual(response.status_code, 200)
        self.assertFalse(self.env['ir.attachment'].browse(free['id']).exists())

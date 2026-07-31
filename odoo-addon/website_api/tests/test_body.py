import json
from unittest.mock import patch

from odoo.tests import TransactionCase, tagged

from ..utils.body import json_body, require_int
from ..utils.response import ApiError


class _FakeHttpRequest:
    def __init__(self, raw):
        self.data = raw


class _FakeRequest:
    def __init__(self, raw):
        self.httprequest = _FakeHttpRequest(raw)


@tagged('post_install', '-at_install')
class TestJsonBody(TransactionCase):

    def _with_body(self, raw):
        return patch('odoo.addons.website_api.utils.body.request', _FakeRequest(raw))

    def test_parses_a_json_object(self):
        with self._with_body(json.dumps({'product_id': 5}).encode()):
            self.assertEqual(json_body(), {'product_id': 5})

    def test_empty_body_is_an_empty_dict(self):
        with self._with_body(b''):
            self.assertEqual(json_body(), {})

    def test_malformed_json_is_422_not_500(self):
        # A client typo must not look like a server fault, and must not escape
        # as werkzeug's HTML BadRequest page.
        with self._with_body(b'{nope'):
            with self.assertRaises(ApiError) as caught:
                json_body()
        self.assertEqual(caught.exception.status, 422)
        self.assertEqual(caught.exception.code, 'invalid_json')

    def test_a_json_array_is_rejected(self):
        # Every endpoint in this API takes an object; accepting a list would let
        # a caller smuggle positional data into **kwargs downstream.
        with self._with_body(b'[1,2]'):
            with self.assertRaises(ApiError) as caught:
                json_body()
        self.assertEqual(caught.exception.status, 422)

    def test_require_int_coerces_numeric_strings(self):
        self.assertEqual(require_int({'quantity': '3'}, 'quantity'), 3)

    def test_require_int_rejects_non_numeric(self):
        with self.assertRaises(ApiError) as caught:
            require_int({'quantity': 'lots'}, 'quantity')
        self.assertEqual(caught.exception.status, 422)

    def test_require_int_rejects_a_missing_key(self):
        with self.assertRaises(ApiError) as caught:
            require_int({}, 'product_id')
        self.assertEqual(caught.exception.status, 422)

    def test_require_int_rejects_a_float_string(self):
        # "2.7" silently truncating to 2 would be a quantity bug the shopper
        # only discovers on the invoice.
        with self.assertRaises(ApiError):
            require_int({'quantity': '2.7'}, 'quantity')

from odoo.tests import TransactionCase, tagged

from ..utils.query import MAX_LIMIT, build_domain, parse_pagination
from ..utils.response import ApiError


@tagged('post_install', '-at_install')
class TestFilterGrammar(TransactionCase):

    def test_maps_whitelisted_filters_to_a_domain(self):
        domain = build_domain({'category_id': '4', 'q': 'chair'})
        self.assertIn(('public_categ_ids', 'child_of', 4), domain)
        self.assertIn(('name', 'ilike', 'chair'), domain)

    def test_rejects_a_field_that_is_not_whitelisted(self):
        # Cost/margin fields must never be filterable by the public.
        with self.assertRaises(ApiError):
            build_domain({'standard_price': '10'})

    def test_rejects_a_raw_client_supplied_domain(self):
        with self.assertRaises(ApiError):
            build_domain({'domain': "[('id','>',0)]"})

    def test_rejects_a_non_numeric_value_for_a_numeric_filter(self):
        with self.assertRaises(ApiError):
            build_domain({'category_id': 'abc'})

    def test_price_range_is_bounded_and_typed(self):
        domain = build_domain({'price_min': '10.5', 'price_max': '20'})
        self.assertIn(('list_price', '>=', 10.5), domain)
        self.assertIn(('list_price', '<=', 20.0), domain)

    def test_limit_is_capped(self):
        limit, _ = parse_pagination({'limit': '10000'})
        self.assertEqual(limit, MAX_LIMIT)

    def test_cursor_must_be_numeric(self):
        with self.assertRaises(ApiError):
            parse_pagination({'cursor': 'not-a-number'})

    def test_keyset_cursor_becomes_an_id_bound(self):
        limit, cursor = parse_pagination({'limit': '5', 'cursor': '42'})
        self.assertEqual((limit, cursor), (5, 42))

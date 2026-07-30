from odoo.tests import HttpCase, TransactionCase, tagged


@tagged('post_install', '-at_install')
class TestCatalogContext(TransactionCase):

    def test_apply_request_context_is_importable_and_exposes_lazies(self):
        # Guard against the seam silently disappearing: _get_combination_info
        # reads request.pricelist, so these names are a hard contract.
        from ..utils import context
        for attribute in ('apply_request_context', 'REQUEST_LAZIES'):
            self.assertTrue(hasattr(context, attribute), f'missing {attribute}')
        self.assertEqual(
            set(context.REQUEST_LAZIES),
            {'pricelist', 'fiscal_position', 'cart'},
        )

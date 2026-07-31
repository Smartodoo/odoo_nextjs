from psycopg2 import IntegrityError

from odoo.exceptions import AccessError
from odoo.tests import TransactionCase, tagged
from odoo.tools import mute_logger


@tagged('post_install', '-at_install')
class TestPspEvent(TransactionCase):

    def test_claim_returns_true_the_first_time(self):
        self.assertTrue(self.env['website_api.psp_event']._claim('evt_1', 'pi_1'))

    @mute_logger('odoo.sql_db')
    def test_claim_returns_false_for_a_replay(self):
        Event = self.env['website_api.psp_event']
        self.assertTrue(Event._claim('evt_2', 'pi_2'))
        self.assertFalse(Event._claim('evt_2', 'pi_2'),
                         "a replayed Stripe event must not be processed twice")

    @mute_logger('odoo.sql_db')
    def test_the_constraint_is_enforced_in_the_database(self):
        # The guard must survive two concurrent workers, so it has to be a DB
        # constraint, not a Python search. Slice 5 sets workers >= 2 and a
        # process-local set would silently stop working there.
        Event = self.env['website_api.psp_event']
        Event.create({'event_id': 'evt_3', 'provider_reference': 'pi_3'})
        with self.assertRaises(IntegrityError):
            with self.env.cr.savepoint():
                Event.create({'event_id': 'evt_3', 'provider_reference': 'pi_3'})

    def test_public_user_has_no_access(self):
        public = self.env.ref('base.public_user')
        with self.assertRaises(AccessError):
            self.env['website_api.psp_event'].with_user(public).search([])

    @mute_logger('odoo.sql_db')
    def test_the_cursor_is_still_usable_after_a_refused_claim(self):
        # The savepoint inside _claim is the whole point: without it the
        # IntegrityError poisons the transaction and the settle controller
        # could not go on to answer 200 (which is what stops Stripe retrying
        # a duplicate forever).
        Event = self.env['website_api.psp_event']
        self.assertTrue(Event._claim('evt_4', 'pi_4'))
        self.assertFalse(Event._claim('evt_4', 'pi_4'))
        self.assertEqual(
            Event.search_count([('event_id', '=', 'evt_4')]), 1,
            "the transaction was poisoned by the refused claim")

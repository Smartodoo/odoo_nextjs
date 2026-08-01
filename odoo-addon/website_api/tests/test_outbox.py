"""The durable revalidation outbox.

The point of this table is that a cache hint becomes ATOMIC with the data
change that caused it. The Slice 0 implementation POSTed from a post-commit
callback, so a process that died between COMMIT and the callback lost the
revalidation silently and the page stayed stale until its TTL. Every test here
is about that guarantee or about not letting the queue hurt the ERP.
"""

import json
from unittest.mock import patch

from odoo.tests import TransactionCase, tagged

from ..utils import revalidate


@tagged('post_install', '-at_install')
class TestRevalidationOutbox(TransactionCase):

    def setUp(self):
        super().setUp()
        # The table is SHARED runtime state, not a fixture: an e2e run whose
        # frontend has already exited leaves pending rows behind, and that is
        # normal operation, not corruption. Start each test from empty (inside
        # the test transaction, so the rollback restores whatever was there)
        # rather than asserting over rows this test never created. Found red:
        # the suite failed only when run AFTER Playwright.
        self.env['website_api.revalidation_outbox'].search(
            [('state', '=', 'pending')]).unlink()

    @property
    def outbox(self):
        return self.env['website_api.revalidation_outbox']

    def test_enqueue_creates_one_pending_row_per_tag(self):
        self.outbox.enqueue({'page:a', 'product:1'})
        rows = self.outbox.search([('state', '=', 'pending')])
        self.assertEqual(set(rows.mapped('tag')), {'page:a', 'product:1'})

    def test_enqueueing_a_pending_tag_again_coalesces(self):
        # Two unrelated writes touching the same page must not queue two POSTs.
        self.outbox.enqueue({'page:a'})
        self.outbox.enqueue({'page:a'})
        self.assertEqual(
            self.outbox.search_count([('tag', '=', 'page:a'), ('state', '=', 'pending')]), 1)

    def test_a_done_row_does_not_block_a_later_enqueue(self):
        # The unique index is partial ON PURPOSE: once drained, the same tag
        # must be queueable again or the second edit of a page never ships.
        self.outbox.enqueue({'page:a'})
        self.outbox.search([('tag', '=', 'page:a')]).state = 'done'
        self.outbox.enqueue({'page:a'})
        self.assertEqual(
            self.outbox.search_count([('tag', '=', 'page:a'), ('state', '=', 'pending')]), 1)

    def test_enqueue_ignores_an_empty_tag_set(self):
        before = self.outbox.search_count([])
        self.outbox.enqueue(set())
        self.assertEqual(self.outbox.search_count([]), before)

    def test_the_coalesce_is_enforced_by_the_database(self):
        # Not by the Python check alone: two workers can pass the check
        # simultaneously. Prove the partial unique index actually exists.
        self.env.cr.execute("""
            SELECT indexdef FROM pg_indexes
             WHERE tablename = 'website_api_revalidation_outbox'
               AND indexname = 'website_api_revalidation_outbox_pending_tag_uniq'
        """)
        [(definition,)] = self.env.cr.fetchall()
        self.assertIn('UNIQUE', definition.upper())
        # Postgres normalises the predicate on a varchar column, so the stored
        # text is ((state)::text = 'pending'::text) rather than the spelling we
        # passed. Assert the SHAPE - a WHERE clause naming pending - because a
        # literal-string match would break on that normalisation while a bare
        # `assertIn("pending")` would pass on an index with no WHERE at all.
        _, _, predicate = definition.upper().partition(' WHERE ')
        self.assertTrue(predicate, f'index is not partial: {definition}')
        self.assertIn("'PENDING'", predicate)


@tagged('post_install', '-at_install')
class TestRegisterRevalidateEnqueues(TransactionCase):
    """_register_revalidate is now a thin front door onto the outbox."""

    def setUp(self):
        super().setUp()
        # See TestRevalidationOutbox.setUp - leftover pending rows are normal.
        self.env['website_api.revalidation_outbox'].search(
            [('state', '=', 'pending')]).unlink()

    @property
    def outbox(self):
        return self.env['website_api.revalidation_outbox']

    def test_registering_writes_a_row_immediately(self):
        # IMMEDIATELY, i.e. in this transaction - not from a post-commit
        # callback. This is the durability guarantee: the row is visible to a
        # query in the same transaction, so it commits atomically with
        # whatever business write triggered it.
        revalidate._register_revalidate(self.env, {'page:home'})
        self.assertEqual(
            self.outbox.search_count([('tag', '=', 'page:home'), ('state', '=', 'pending')]), 1)

    def test_a_bulk_write_coalesces_to_one_row_per_tag(self):
        revalidate._register_revalidate(self.env, {'page:a', 'page:b'})
        revalidate._register_revalidate(self.env, {'page:a'})
        self.assertEqual(self.outbox.search_count([('state', '=', 'pending')]), 2)

    def test_registering_no_longer_posts_from_the_request_thread(self):
        # The old helper attached a post-commit callback that made an HTTP
        # call inline, adding up to its timeout to the latency of EVERY ERP
        # write whenever the frontend was down. Nothing may schedule that now.
        #
        # Asserting on the callback COUNT rather than on the old data key: the
        # key is gone, and "registered no callback at all" is the requirement.
        before = len(self.env.cr.postcommit._funcs)
        revalidate._register_revalidate(self.env, {'page:home'})
        self.assertEqual(len(self.env.cr.postcommit._funcs), before)

    def test_registering_works_with_no_frontend_configured(self):
        # The URL/secret check moved to the CRON. Dropping tags at enqueue time
        # because the frontend is not configured yet would mean a deployment
        # that sets the parameter later starts with a silently stale cache.
        self.env['ir.config_parameter'].sudo().set_param(revalidate.URL_PARAM, '')
        revalidate._register_revalidate(self.env, {'page:home'})
        self.assertEqual(
            self.outbox.search_count([('tag', '=', 'page:home'), ('state', '=', 'pending')]), 1)


@tagged('post_install', '-at_install')
class TestOutboxDrain(TransactionCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        icp = cls.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3100/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')

    def setUp(self):
        super().setUp()
        # See TestRevalidationOutbox.setUp - leftover pending rows are normal.
        self.env['website_api.revalidation_outbox'].search(
            [('state', '=', 'pending')]).unlink()

    @property
    def outbox(self):
        return self.env['website_api.revalidation_outbox']

    def test_a_successful_drain_marks_every_row_done(self):
        self.outbox.enqueue({'page:a', 'page:b'})
        with patch.object(self.outbox.__class__, '_post', return_value=None) as posted:
            self.outbox.drain()
        posted.assert_called_once()
        # ONE call carrying both tags, not one call per row: a bulk ERP write
        # must not turn into N HTTP requests.
        self.assertEqual(sorted(posted.call_args[0][0]), ['page:a', 'page:b'])
        self.assertFalse(self.outbox.search([('state', '=', 'pending')]))

    def test_a_failed_drain_retries_rather_than_losing_the_tag(self):
        self.outbox.enqueue({'page:a'})
        with patch.object(self.outbox.__class__, '_post', side_effect=OSError('down')):
            self.outbox.drain()
        row = self.outbox.search([('tag', '=', 'page:a')])
        self.assertEqual(row.state, 'pending')
        self.assertEqual(row.attempts, 1)
        self.assertIn('down', row.last_error)

    def test_a_permanently_failing_tag_stops_spinning_the_cron(self):
        # Without a cap the cron retries a dead endpoint forever, and the log
        # fills with the same error every minute until someone notices. The TTL
        # on the frontend is what actually heals the cache in this case.
        self.outbox.enqueue({'page:a'})
        with patch.object(self.outbox.__class__, '_post', side_effect=OSError('down')):
            for _ in range(self.outbox._MAX_ATTEMPTS):
                self.outbox.drain()
        row = self.outbox.search([('tag', '=', 'page:a')])
        self.assertEqual(row.state, 'failed')
        self.assertEqual(row.attempts, self.outbox._MAX_ATTEMPTS)

    def test_a_failed_row_no_longer_blocks_the_same_tag(self):
        # The index is partial on 'pending', so a poisoned row must not make
        # the page permanently unrevalidatable.
        self.outbox.enqueue({'page:a'})
        self.outbox.search([('tag', '=', 'page:a')]).state = 'failed'
        self.outbox.enqueue({'page:a'})
        self.assertEqual(
            self.outbox.search_count([('tag', '=', 'page:a'), ('state', '=', 'pending')]), 1)

    def test_draining_an_empty_queue_makes_no_request(self):
        with patch.object(self.outbox.__class__, '_post') as posted:
            self.outbox.drain()
        posted.assert_not_called()

    def test_the_drain_skips_entirely_when_no_frontend_is_configured(self):
        self.env['ir.config_parameter'].sudo().set_param('website_api.revalidate_url', '')
        self.outbox.enqueue({'page:a'})
        with patch.object(self.outbox.__class__, '_post') as posted:
            self.outbox.drain()
        posted.assert_not_called()
        # Still PENDING, not failed: an unconfigured frontend is a deployment
        # state, not a delivery failure, and burning attempts on it would
        # poison every tag before anyone sets the parameter.
        self.assertEqual(self.outbox.search([('tag', '=', 'page:a')]).state, 'pending')

    def test_vacuum_drops_old_done_rows_and_keeps_failed_ones(self):
        def age(record, state):
            """Put a row in `state` and backdate it past the retention window.

            The flush is load-bearing and cost a red test to find: write() is
            BUFFERED, so without it the raw UPDATE lands first and the flush
            then stamps write_date = now() over the backdated value - leaving a
            row vacuum() correctly declines to touch, for a reason invisible
            from reading the test.
            """
            record.write({'state': state})
            record.flush_recordset()
            self.env.cr.execute(
                "UPDATE website_api_revalidation_outbox "
                "   SET write_date = now() - interval '90 days' WHERE id = %s",
                (record.id,))
            record.invalidate_recordset()

        self.outbox.enqueue({'page:old'})
        old = self.outbox.search([('tag', '=', 'page:old')])
        age(old, 'done')

        self.outbox.enqueue({'page:poison'})
        poison = self.outbox.search([('tag', '=', 'page:poison')])
        age(poison, 'failed')

        self.outbox.vacuum()
        self.assertFalse(old.exists())
        # A failed row is the only record that a tag was never delivered.
        # Vacuuming it away turns a visible problem into an invisible one.
        self.assertTrue(poison.exists())


@tagged('post_install', '-at_install')
class TestOutboxTransport(TransactionCase):
    """The Odoo -> Next.js wire contract.

    These assertions used to live on utils.revalidate._post_tags. That function
    is gone; _post is the transport now. The contract itself did not change -
    the frontend route still authenticates on X-Revalidate-Secret and still
    expects {"tags": [...]} - so losing this coverage in the move would have
    been silent until a deploy.
    """

    def setUp(self):
        super().setUp()
        # See TestRevalidationOutbox.setUp - leftover pending rows are normal.
        self.env['website_api.revalidation_outbox'].search(
            [('state', '=', 'pending')]).unlink()

    @property
    def outbox(self):
        return self.env['website_api.revalidation_outbox']

    def test_post_sends_a_json_post_with_the_secret_header(self):
        with patch('urllib.request.urlopen') as urlopen:
            self.outbox._post(['page:a', 'page:b'],
                              'http://127.0.0.1:3100/api/revalidate', 's3cret')
            self.assertEqual(urlopen.call_count, 1)
            request = urlopen.call_args.args[0]

        self.assertEqual(request.get_method(), 'POST')
        self.assertEqual(request.full_url, 'http://127.0.0.1:3100/api/revalidate')
        # Header keys are capitalised by urllib, so compare case-insensitively.
        headers = {k.lower(): v for k, v in request.header_items()}
        self.assertEqual(headers['content-type'], 'application/json')
        self.assertEqual(headers['x-revalidate-secret'], 's3cret')
        self.assertEqual(json.loads(request.data.decode()), {'tags': ['page:a', 'page:b']})

    def test_a_malformed_url_is_caught_by_the_drain_not_raised_at_the_cron(self):
        # C-1 REGRESSION, relocated. urllib.request.Request('not a url') raises
        # ValueError before any I/O - NOT an OSError - so a drain that caught
        # only OSError would let it escape and kill the cron job, leaving every
        # queued tag stuck behind one bad parameter value. Caught here means
        # the row is marked and the next tag still ships.
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.revalidate_url', 'not a url')
        self.env['ir.config_parameter'].sudo().set_param(
            'website_api.revalidate_secret', 's')
        self.outbox.enqueue({'page:a'})
        self.outbox.drain()  # must not raise
        row = self.outbox.search([('tag', '=', 'page:a')])
        self.assertEqual(row.attempts, 1)
        self.assertTrue(row.last_error)

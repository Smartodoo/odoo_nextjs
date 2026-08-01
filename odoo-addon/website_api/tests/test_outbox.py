"""The durable revalidation outbox.

The point of this table is that a cache hint becomes ATOMIC with the data
change that caused it. The Slice 0 implementation POSTed from a post-commit
callback, so a process that died between COMMIT and the callback lost the
revalidation silently and the page stayed stale until its TTL. Every test here
is about that guarantee or about not letting the queue hurt the ERP.
"""

from odoo.tests import TransactionCase, tagged


@tagged('post_install', '-at_install')
class TestRevalidationOutbox(TransactionCase):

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

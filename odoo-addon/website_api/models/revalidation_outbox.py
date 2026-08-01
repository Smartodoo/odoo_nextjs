"""Durable ISR revalidation queue.

Rows are written IN THE BUSINESS TRANSACTION - not from a post-commit hook -
so a cache hint commits atomically with the change that caused it. That is the
entire reason this table exists: the Slice 0 helper POSTed post-commit, and a
process that died between COMMIT and the callback dropped the revalidation
with nothing to replay.

This does not contradict the locked "revalidation fires post-commit" rule.
That rule forbids CALLING THE FRONTEND before commit, because the frontend
would re-fetch over its own connection and cache the pre-commit row, and a
frontend outage would fail the ERP write. Inserting a local row has neither
problem. The HTTP call still happens strictly after commit - from the cron, in
a separate transaction.
"""

import logging

from odoo import api, fields, models, tools

_logger = logging.getLogger(__name__)

PENDING_TAG_INDEX = 'website_api_revalidation_outbox_pending_tag_uniq'


class RevalidationOutbox(models.Model):
    _name = 'website_api.revalidation_outbox'
    _description = 'Durable ISR revalidation queue'
    _order = 'id'

    tag = fields.Char(required=True, index=True)
    state = fields.Selection(
        [('pending', 'Pending'), ('done', 'Done'), ('failed', 'Failed')],
        default='pending', index=True, required=True)
    attempts = fields.Integer(default=0)
    last_error = fields.Text()

    def init(self):
        # PARTIAL unique index: one pending row per tag, but any number of
        # done/failed rows. A plain unique constraint would make the second
        # edit of a page unqueueable forever, and models.Constraint has no
        # WHERE clause to express this (tools/sql.py:564-575 does).
        tools.create_index(
            self.env.cr, PENDING_TAG_INDEX, self._table, ['tag'],
            where="state = 'pending'", unique=True,
            comment='Coalesces repeat revalidations of the same tag',
        )

    @api.model
    def enqueue(self, tags):
        """Queue tags for the cron to POST. Never raises, never duplicates.

        ON CONFLICT DO NOTHING rather than a search-then-create: two workers
        can pass a Python existence check at the same instant, and the
        IntegrityError that follows would poison a request transaction - for a
        CACHE HINT. Losing that race must cost nothing.
        """
        tags = sorted({t for t in (tags or ()) if t})
        if not tags:
            return
        # Raw SQL does not see buffered ORM writes, and the ON CONFLICT below
        # consults the DB. Without this flush the drain path silently drops
        # revalidations: the cron sets state='done' through the ORM, and an
        # enqueue of the same tag before that write lands hits a row Postgres
        # still reads as 'pending', so DO NOTHING swallows it and the flush
        # then leaves zero pending rows. Measured - it cost a whole tag.
        self.flush_model(['tag', 'state'])
        self.env.cr.execute(
            """
            INSERT INTO website_api_revalidation_outbox
                        (tag, state, attempts, create_uid, create_date,
                         write_uid, write_date)
                 SELECT unnest(%s), 'pending', 0, %s, now(), %s, now()
            ON CONFLICT DO NOTHING
            """,
            (tags, self.env.uid, self.env.uid),
        )

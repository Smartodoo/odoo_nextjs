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

import json
import logging
import urllib.request

from odoo import api, fields, models, tools

from ..utils.revalidate import SECRET_PARAM, URL_PARAM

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

    # A tag that has failed this many times is not coming back on its own -
    # usually the frontend URL is wrong or the route is gone. Keep retrying
    # and the cron logs the same error every minute forever; the frontend TTL
    # is what actually heals the cache meanwhile. Give up loudly instead.
    _MAX_ATTEMPTS = 5

    # One request carries the whole batch, so this bounds the POST body rather
    # than the request count.
    _BATCH = 500

    _DONE_RETENTION_DAYS = 30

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

    def _post(self, tags, url, secret):
        """Make the HTTP call.

        Isolated so tests can drive drain() without a frontend, and so a
        subclass could swap the transport. Allowed to raise - drain() is what
        turns a failure into a retry.
        """
        payload = json.dumps({'tags': tags}).encode('utf-8')
        request = urllib.request.Request(
            url, data=payload, method='POST',
            headers={'Content-Type': 'application/json',
                     'X-Revalidate-Secret': secret},
        )
        with urllib.request.urlopen(request, timeout=10) as response:
            response.read()

    @api.model
    def drain(self):
        """Deliver every pending tag in one request. Called by ir.cron.

        Unlike the Slice 0 post-commit POST, this runs in the cron thread, so
        the 10s timeout above costs an unrelated shopper nothing. That is why
        it can afford to be five times longer than the old 2s.
        """
        icp = self.env['ir.config_parameter'].sudo()
        url, secret = icp.get_param(URL_PARAM), icp.get_param(SECRET_PARAM)

        rows = self.search([('state', '=', 'pending')], limit=self._BATCH)
        if not rows:
            return

        if not url or not secret:
            # A deployment state, not a delivery failure. Burning attempts here
            # would mark every tag failed before anyone sets the parameter.
            _logger.info(
                "website_api: revalidation not configured; %s tags waiting", len(rows))
            return

        tags = sorted(set(rows.mapped('tag')))
        try:
            self._post(tags, url, secret)
        except Exception as exc:  # noqa: BLE001 - a queue drain must not die
            # Bare Exception, not OSError: a malformed revalidate_url makes
            # urllib raise ValueError before any I/O, and letting that escape
            # would kill the cron job and strand every other queued tag behind
            # one bad parameter value.
            attempts = rows[0].attempts + 1
            rows.write({
                'attempts': attempts,
                'last_error': str(exc),
                'state': 'failed' if attempts >= self._MAX_ATTEMPTS else 'pending',
            })
            _logger.warning(
                "website_api: revalidation POST failed (attempt %s/%s) for %s tags: %s",
                attempts, self._MAX_ATTEMPTS, len(tags), exc)
            return

        rows.write({'state': 'done', 'last_error': False})
        _logger.info("website_api: revalidated %s tags", len(tags))

    @api.model
    def vacuum(self):
        """Drop delivered rows. Keeps FAILED ones on purpose.

        A failed row is the only durable record that a tag was never
        delivered. Sweeping it up would turn a visible problem into an
        invisible one, which is precisely the failure mode this table exists
        to remove.
        """
        # Same reason as enqueue(): raw SQL cannot see a buffered ORM write, so
        # a row marked done earlier in this transaction would be invisible to
        # the DELETE below.
        self.flush_model(['state'])
        self.env.cr.execute(
            """
            DELETE FROM website_api_revalidation_outbox
                  WHERE state = 'done'
                    AND write_date < now() - make_interval(days => %s)
            """,
            (self._DONE_RETENTION_DAYS,),
        )

import logging

from psycopg2 import IntegrityError

from odoo import fields, models

_logger = logging.getLogger(__name__)


class PspEvent(models.Model):
    """One row per PSP event we have already acted on.

    This is the shared replay store the reconciliation resolution requires.
    Stripe delivers at least once, so the same event id will arrive again; a
    process-local set would work on one worker and silently fail on two, which
    is exactly the configuration Slice 5 ships.

    It also doubles as the HMAC nonce store: the settle guard requires a fresh
    timestamp AND an event id that has not been claimed, so replaying a
    captured request inside the timestamp window is refused here.
    """

    _name = 'website_api.psp_event'
    _description = 'Processed PSP webhook event'
    _order = 'id desc'

    event_id = fields.Char(required=True, index=True,
                           help="The PSP's own event identifier (Stripe: evt_...).")
    provider_reference = fields.Char(required=True, index=True,
                                     help="The PSP payment intent id this event concerns.")
    payload_digest = fields.Char(help="SHA-256 of the raw settle body, for forensics.")

    _event_id_uniq = models.Constraint(
        'unique(event_id)',
        'This PSP event has already been recorded.',
    )

    def _claim(self, event_id, provider_reference, payload_digest=None):
        """Atomically claim an event id. True = ours to process, False = replay.

        We INSERT and catch the unique violation rather than SELECT-then-INSERT:
        the check-then-act version has a window in which two workers both see
        "not processed" and both settle. The savepoint keeps the outer
        transaction usable after the violation - without it the whole cursor
        would be poisoned and the caller could not return a 200.
        """
        try:
            with self.env.cr.savepoint():
                self.sudo().create({
                    'event_id': event_id,
                    'provider_reference': provider_reference,
                    'payload_digest': payload_digest,
                })
        except IntegrityError:
            _logger.info("website_api: PSP event %s already processed; ignoring replay", event_id)
            return False
        return True

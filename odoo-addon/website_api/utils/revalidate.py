import logging

_logger = logging.getLogger(__name__)

URL_PARAM = 'website_api.revalidate_url'
SECRET_PARAM = 'website_api.revalidate_secret'


def _register_revalidate(env, tags):
    """Queue ISR cache tags durably. The ONLY sanctioned way to revalidate.

    Writes rows into website_api.revalidation_outbox IN THIS TRANSACTION, so
    the cache hint commits atomically with the data change. ir.cron drains the
    table and makes the HTTP call afterwards, in its own transaction.

    Two things this deliberately does NOT do:

    - It does not check whether the frontend is configured. That check belongs
      to the cron: dropping tags here because website_api.revalidate_url is
      unset would mean a deployment that configures the frontend an hour later
      starts life with a silently stale cache and no record of what to purge.

    - It does not call the frontend. Doing so pre-commit would let the frontend
      re-fetch over its own connection and cache the OLD row, and would make a
      frontend outage fail the ERP write. Doing so post-commit - the Slice 0
      design - kept the second problem (an inline HTTP call in the request
      thread) and added a durability hole, because a process that died between
      COMMIT and the callback dropped the tags with nothing to replay.

    sudo() here is infrastructure, not business data: the outbox is system-only
    by ACL and the user whose write triggered the revalidation is frequently a
    portal customer with no access to it. Same category as ir.config_parameter.
    """
    env['website_api.revalidation_outbox'].sudo().enqueue(tags)

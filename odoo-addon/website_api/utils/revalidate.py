import json
import logging
import urllib.request

_logger = logging.getLogger(__name__)

URL_PARAM = 'website_api.revalidate_url'
SECRET_PARAM = 'website_api.revalidate_secret'
_DATA_KEY = 'website_api.revalidate_tags'  # Callbacks.data key convention: "{module}.{feature}"

# Post-commit callbacks run in the request thread, so this timeout is added to
# the latency of EVERY ERP write whenever the frontend is unreachable. Two
# seconds is the most we are willing to charge an unrelated user for a cache
# hint. See _post_tags for why this is not truly asynchronous.
_TIMEOUT = 2


def _register_revalidate(env, tags):
    """Queue ISR cache tags to be POSTed to Next.js AFTER the transaction commits.

    This is the ONLY sanctioned way to trigger revalidation. Calling the frontend
    from inside write()/create() would run pre-commit: the frontend would re-fetch
    over a separate connection and cache the OLD row, and a frontend outage would
    fail the ERP write. Registering post-commit avoids both.

    Tags accumulate in the cursor's callback data so a bulk write of N records
    results in ONE request carrying the union of tags, not N requests.
    """
    tags = set(tags or ())
    if not tags:
        return

    icp = env['ir.config_parameter'].sudo()
    url = icp.get_param(URL_PARAM)
    secret = icp.get_param(SECRET_PARAM)
    if not url or not secret:
        _logger.info("website_api: revalidation not configured; skipping tags %s", sorted(tags))
        return

    callbacks = env.cr.postcommit
    pending = callbacks.data.setdefault(_DATA_KEY, set())
    needs_callback = not pending
    pending.update(tags)

    if needs_callback:
        callbacks.add(lambda: _post_tags(url, secret, callbacks.data.pop(_DATA_KEY, set())))


def _post_tags(url, secret, tags):
    """POST the cache tags to Next.js. Best effort: it must never raise.

    Honest description of the cost: this is NOT fire-and-forget. It runs as a
    post-commit callback, which Odoo executes synchronously in the request
    thread, so an unreachable frontend adds up to _TIMEOUT seconds to the ERP
    write that triggered it. A durable outbox (row written in the same
    transaction, drained by a cron/queue worker) is the planned fix in a later
    slice; until then the short timeout above caps the damage and the frontend's
    time-based TTL is the safety net for anything that gets dropped.

    EVERYTHING is inside the try, including building the Request. Post-commit
    callbacks run AFTER the SQL commit has already succeeded, so raising here
    would 500 a write that actually landed, skip every other module's remaining
    post-commit callback, and leave Callbacks.data/_funcs uncleared for the next
    transaction on this pooled cursor. A malformed URL alone is enough to do
    that: urllib.request.Request('not a url') raises ValueError before any I/O.
    """
    if not tags:
        return
    sorted_tags = sorted(tags)
    try:
        payload = json.dumps({'tags': sorted_tags}).encode('utf-8')
        req = urllib.request.Request(
            url,
            data=payload,
            method='POST',
            headers={'Content-Type': 'application/json', 'X-Revalidate-Secret': secret},
        )
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            resp.read()
        _logger.info("website_api: revalidated tags %s", sorted_tags)
    except Exception:  # noqa: BLE001 - a post-commit notifier must never raise
        _logger.warning(
            "website_api: revalidation POST failed for tags %s; "
            "the frontend TTL will heal this", sorted_tags, exc_info=True,
        )

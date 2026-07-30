import json
import logging
import urllib.error
import urllib.request

_logger = logging.getLogger(__name__)

URL_PARAM = 'website_api.revalidate_url'
SECRET_PARAM = 'website_api.revalidate_secret'
_DATA_KEY = 'website_api.revalidate_tags'  # Callbacks.data key convention: "{module}.{feature}"
_TIMEOUT = 5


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
    """Fire-and-forget POST. The frontend's time-based TTL is the safety net."""
    if not tags:
        return
    payload = json.dumps({'tags': sorted(tags)}).encode('utf-8')
    req = urllib.request.Request(
        url,
        data=payload,
        method='POST',
        headers={'Content-Type': 'application/json', 'X-Revalidate-Secret': secret},
    )
    try:
        with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
            resp.read()
        _logger.info("website_api: revalidated tags %s", sorted(tags))
    except (urllib.error.URLError, OSError):
        _logger.warning(
            "website_api: revalidation POST failed for tags %s; "
            "the frontend TTL will heal this", sorted(tags), exc_info=True,
        )

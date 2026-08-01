# Slice 5b — Productionize Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the running system survive production — durable revalidation, state that works with more than one worker, health checks, a shared ISR cache, request-correlated logs — and ship the deployment artifacts that get it there.

**Architecture:** Three phases with genuinely different verification stories, sequenced so the code that can be proven here is proven here. Phase A replaces fire-and-forget revalidation with a transactional outbox drained by `ir.cron`, and moves the login throttle out of process memory. Phase B adds health endpoints and a Redis `cacheHandler`, then re-runs the whole suite under `workers = 2` — the multi-worker audit the spec asks for, executed rather than reasoned about. Phase C writes the ops artifacts, which this machine cannot run.

**Tech Stack:** Odoo 19 Community (`ir.cron`, `tools.sql.create_index`), Next.js 16 (`cacheHandler` singular), Redis 8, systemd, Nginx, GitHub Actions.

---

## Verification honesty

Slices 0–5a each ended with "both suites green". That claim is not available for all of 5b, and pretending otherwise would be the failure mode this slice is most prone to. What can actually be verified on this machine:

| Work | Verification available here | Notes |
|---|---|---|
| Revalidation outbox + cron | **Full** — Odoo unit tests | Model, coalescing, retry, poison cap, vacuum |
| Login throttle → shared store | **Full** — unit tests, plus a real `workers = 2` run | This is a live correctness bug today |
| `/api/health`, `/web/health` | **Full** — e2e, including with Odoo stopped | |
| `X-Request-Id` logging | **Full** — unit + e2e | |
| Redis `cacheHandler` | **Full** — `redis-server` v8.0.3 is installed at `/opt/homebrew/bin/redis-server` | Two `next start` instances against one Redis |
| Multi-worker audit | **Full** — Odoo's `workers` mode forks, which works on macOS | |
| Production `odoo.conf` | **Partial** — Odoo will parse and boot it; `proxy_mode`/`list_db` effects are not exercised without Nginx | |
| Nginx additions | **None** — nginx is not installed here | Review-only. Say so in the DoD. |
| systemd units | **None** — macOS has launchd; `systemd-analyze` is absent | Review-only |
| CI workflow | **None** — no runner, `actionlint` absent | Review-only |
| OpenAPI contract | **Partial** — generated TS types are compiled by `tsc`, which is the drift check that matters | Response-shape conformance is asserted by a script run against a live Odoo |
| Deploy / rotation runbooks | **None** — prose | The spec's "rehearsed once" cannot be met here; record that |

Anything in the "None" rows ships as reviewed-but-unexecuted and must be labelled that way in the roadmap. Do not write "verified" next to them.

## Corrections to the spec, applied here

Verified against this workspace's Odoo 19 and Next 16.

1. **`cacheHandler` (singular), not `cacheHandlers` (plural).** Next 16 has both and they are different features. The plural one serves `'use cache'` directives only and explicitly does **not** handle ISR; the singular one is "used by Next.js for server cache operations such as storing and revalidating ISR, route handler responses, and optimized images" (`node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/incrementalCacheHandlerPath.md:10`). Our revalidate webhook drives ISR, so it is the singular one. Choosing the plural would produce a handler that is never called and a multi-instance stale-read bug that looks solved.

2. **The outbox row is written IN the business transaction, not post-commit.** The spec's diagram shows "post-commit hook enqueues row", which would keep the existing durability hole: a crash between `COMMIT` and the hook loses the revalidation entirely. Writing the row in the same transaction is the whole point of an outbox — it makes the cache hint atomic with the data change. This does **not** contradict the locked "revalidation fires post-commit" rule: that rule forbids *calling the frontend* before commit (the frontend would re-fetch and cache the pre-commit row, and a frontend outage would fail the ERP write). Inserting a local row has neither problem. The HTTP call still happens strictly after commit — from the cron, in a different transaction.

3. **A partial unique index cannot be a `models.Constraint`.** `_sql_constraints` is gone in Odoo 19 and `models.Constraint('unique(tag)')` has no `WHERE`. Use `tools.sql.create_index(..., where="state = 'pending'", unique=True)` from `init()` — verified to accept both keywords (`odoo/tools/sql.py:564-575`).

4. **Coalescing must not raise.** A plain `create()` against that index raises `IntegrityError` on a duplicate, which poisons the request transaction — for a *cache hint*. Use `INSERT ... ON CONFLICT DO NOTHING`, which is atomic and silent.

5. **The throttle counter needs its own cursor.** `@api_endpoint` returns the error envelope rather than raising, so the request transaction commits and a same-cursor write would in fact survive. But that is an implementation detail of the guard, not a contract, and a throttle that silently stops counting when the guard changes is worse than no throttle. Write it on a fresh cursor that commits independently — the pattern Odoo uses for anything that must outlive a rollback.

6. **The spec's DoD says the deploy runbook "has been rehearsed once".** It cannot be, here: there is no second Odoo host, no Nginx, and no systemd. Task 14 records this as an explicitly unmet criterion rather than quietly checking it off.

## Verified ground truth

| Fact | Location |
|---|---|
| `create_index(cr, indexname, tablename, expressions, method='btree', where='', *, comment=None, unique=False)` | `odoo/tools/sql.py:564-575` |
| `cacheHandler` (singular) serves ISR; `cacheHandlers` (plural) serves `'use cache'` only | `next/dist/docs/.../incrementalCacheHandlerPath.md:10`, `.../cacheHandlers.md:14` |
| `cacheHandler` methods: `get(key, ctx)`, `set(key, data, ctx)`, `revalidateTag(tag)`, `resetRequestCache()`; pair with `cacheMaxMemorySize: 0` | `.../incrementalCacheHandlerPath.md:17-62` |
| `ir.cron` XML shape: `model_id`, `state=code`, `code`, `user_id`, `interval_number`, `interval_type` | `mail/data/ir_cron_data.xml:4-13` |
| `utils/throttle.py` is a module-level dict behind a `threading.Lock` — per-process | `odoo-addon/website_api/utils/throttle.py:19-20` |
| Current dev config: `proxy_mode=False`, `list_db=True`, `workers=0`, `dev_mode=reload,xml` | `odoo19/odoo-ce.conf` |
| Redis 8.0.3 installed | `/opt/homebrew/bin/redis-server` |
| No Redis client in `package.json` — Task 7 adds one | `nextjs-app/package.json` |
| `_register_revalidate(env, tags)` has 14 call sites across 5 models, none of which change | `grep -rn _register_revalidate odoo-addon/` |

## File structure

**Phase A — create:**
- `odoo-addon/website_api/models/revalidation_outbox.py`
- `odoo-addon/website_api/models/login_attempt.py`
- `odoo-addon/website_api/data/ir_cron.xml`
- `odoo-addon/website_api/utils/logging.py`
- `odoo-addon/website_api/tests/test_outbox.py`
- `odoo-addon/website_api/tests/test_throttle.py`
- `nextjs-app/lib/log.ts`

**Phase A — modify:** `utils/revalidate.py` (body only), `utils/throttle.py` (backend only, same four function names), `models/__init__.py`, `utils/__init__.py`, `tests/__init__.py`, `__manifest__.py`, `security/ir.model.access.csv`.

**Phase B — create:** `nextjs-app/app/api/health/route.ts`, `nextjs-app/cache-handler.js`, `nextjs-app/e2e/health.spec.ts`.
**Phase B — modify:** `nextjs-app/next.config.ts`, `nextjs-app/package.json`.

**Phase C — create:** `deploy/odoo.prod.conf.example`, `deploy/systemd/odoo.service`, `deploy/systemd/nextjs.service`, `deploy/openapi.yaml`, `deploy/RUNBOOK.md`, `.github/workflows/ci.yml`, `nextjs-app/lib/apiTypes.generated.ts`, `nextjs-app/scripts/check-contract.ts`.
**Phase C — modify:** `deploy/nginx.conf.example`.

---

# Phase A — runtime correctness

### Task 1: The revalidation outbox model

**Files:**
- Create: `odoo-addon/website_api/models/revalidation_outbox.py`
- Modify: `odoo-addon/website_api/models/__init__.py`, `security/ir.model.access.csv`
- Test: `odoo-addon/website_api/tests/test_outbox.py`

- [ ] **Step 1: Write the failing test**

Create `odoo-addon/website_api/tests/test_outbox.py`:

```python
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
        self.assertIn("state = 'pending'", definition)
```

Register it — append `from . import test_outbox` to `odoo-addon/website_api/tests/__init__.py`.

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestRevalidationOutbox --stop-after-init
```

Expected: FAIL — `KeyError: 'website_api.revalidation_outbox'`.

- [ ] **Step 3: Write the model**

Create `odoo-addon/website_api/models/revalidation_outbox.py`:

```python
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
```

Add to `odoo-addon/website_api/models/__init__.py`:

```python
from . import revalidation_outbox
```

Append to `odoo-addon/website_api/security/ir.model.access.csv`:

```csv
access_website_api_revalidation_outbox_system,website_api.revalidation_outbox system,model_website_api_revalidation_outbox,base.group_system,1,1,1,1
```

Only `base.group_system`. This table is internal plumbing: no editor row, no portal row, no public row, and therefore no `ir.rule` is needed — a group with no table access cannot reach it at all.

- [ ] **Step 4: Run the test to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestRevalidationOutbox --stop-after-init
```

Expected: `5 tests, 0 failed, 0 error(s)`.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/models/revalidation_outbox.py odoo-addon/website_api/models/__init__.py odoo-addon/website_api/security/ir.model.access.csv odoo-addon/website_api/tests/test_outbox.py odoo-addon/website_api/tests/__init__.py && git commit -m "feat: durable revalidation outbox table with partial-unique coalescing"
```

---

### Task 2: Swap `_register_revalidate` to enqueue

**Files:**
- Modify: `odoo-addon/website_api/utils/revalidate.py`
- Test: `odoo-addon/website_api/tests/test_utils.py`, `odoo-addon/website_api/tests/test_outbox.py`

Per the spec's reconciliation #4, **only the body of `_register_revalidate` changes**. All 14 call sites across `website_block.py`, `product_template.py`, `redirect.py`, `blog_post.py` and `event_event.py` stay exactly as they are.

- [ ] **Step 1: Write the failing test**

Append to `odoo-addon/website_api/tests/test_outbox.py`:

```python
from ..utils import revalidate


@tagged('post_install', '-at_install')
class TestRegisterRevalidateEnqueues(TransactionCase):

    @property
    def outbox(self):
        return self.env['website_api.revalidation_outbox']

    def test_registering_writes_a_row_immediately(self):
        # IMMEDIATELY, i.e. in this transaction — not from a post-commit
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
        revalidate._register_revalidate(self.env, {'page:home'})
        self.assertNotIn(revalidate._DATA_KEY, self.env.cr.postcommit.data)

    def test_registering_works_with_no_frontend_configured(self):
        # The URL/secret check moved to the CRON. Dropping tags at enqueue time
        # because the frontend is not configured yet would mean a deployment
        # that sets the parameter later starts with a silently stale cache.
        self.env['ir.config_parameter'].sudo().set_param(revalidate.URL_PARAM, '')
        revalidate._register_revalidate(self.env, {'page:home'})
        self.assertEqual(
            self.outbox.search_count([('tag', '=', 'page:home'), ('state', '=', 'pending')]), 1)
```

Then open `odoo-addon/website_api/tests/test_utils.py` and read the existing `_register_revalidate` tests (around `:196-216`). They assert the OLD post-commit-callback behaviour and will now fail. Replace that class's body with the four tests above's semantics — do not delete the class silently; the tests that checked coalescing still apply, they just observe the table instead of `cr.postcommit.data`.

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestRegisterRevalidateEnqueues --stop-after-init
```

Expected: FAIL — no row is written; the helper still registers a callback.

- [ ] **Step 3: Rewrite the helper body**

Replace `_register_revalidate` and delete `_post_tags` from `odoo-addon/website_api/utils/revalidate.py`, keeping `URL_PARAM` and `SECRET_PARAM` (the cron reads them):

```python
import logging

_logger = logging.getLogger(__name__)

URL_PARAM = 'website_api.revalidate_url'
SECRET_PARAM = 'website_api.revalidate_secret'

# Kept only so a stale import does not break: nothing writes to postcommit any
# more. Remove once no branch references it.
_DATA_KEY = 'website_api.revalidate_tags'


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
    """
    env['website_api.revalidation_outbox'].sudo().enqueue(tags)
```

`sudo()` here is infrastructure, not business data: the outbox is system-only by ACL, and the user whose write triggered the revalidation is frequently a portal customer with no access to it. This is the sanctioned use of `sudo()` — the same category as reading `ir.config_parameter`.

- [ ] **Step 4: Run the full suite**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```

Expected: 0 failed. The `test_content_common.py` patches of `revalidate._register_revalidate` (`:106`, `:113`) still work — they patch the module attribute, which is why the models import the module rather than the name.

- [ ] **Step 5: Commit**

```bash
git add odoo-addon/website_api/utils/revalidate.py odoo-addon/website_api/tests && git commit -m "fix: make revalidation durable by enqueuing in the business transaction"
```

---

### Task 3: The cron drain

**Files:**
- Modify: `odoo-addon/website_api/models/revalidation_outbox.py`
- Create: `odoo-addon/website_api/data/ir_cron.xml`
- Modify: `odoo-addon/website_api/__manifest__.py`
- Test: `odoo-addon/website_api/tests/test_outbox.py`

- [ ] **Step 1: Write the failing test**

Append to `odoo-addon/website_api/tests/test_outbox.py`:

```python
from unittest.mock import patch


@tagged('post_install', '-at_install')
class TestOutboxDrain(TransactionCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        icp = cls.env['ir.config_parameter'].sudo()
        icp.set_param('website_api.revalidate_url', 'http://127.0.0.1:3100/api/revalidate')
        icp.set_param('website_api.revalidate_secret', 'test-secret')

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
        # fills with the same error until someone notices. The TTL on the
        # frontend is what actually heals the cache in this case.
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
        self.outbox.enqueue({'page:old'})
        old = self.outbox.search([('tag', '=', 'page:old')])
        old.write({'state': 'done'})
        self.env.cr.execute(
            "UPDATE website_api_revalidation_outbox SET write_date = now() - interval '90 days' "
            "WHERE id = %s", (old.id,))
        old.invalidate_recordset()

        self.outbox.enqueue({'page:poison'})
        poison = self.outbox.search([('tag', '=', 'page:poison')])
        poison.write({'state': 'failed'})
        self.env.cr.execute(
            "UPDATE website_api_revalidation_outbox SET write_date = now() - interval '90 days' "
            "WHERE id = %s", (poison.id,))

        self.outbox.vacuum()
        self.assertFalse(old.exists())
        # A failed row is the only record that a tag was never delivered.
        # Vacuuming it away turns a visible problem into an invisible one.
        self.assertTrue(poison.exists())
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestOutboxDrain --stop-after-init
```

Expected: FAIL — `AttributeError: 'website_api.revalidation_outbox' object has no attribute 'drain'`.

- [ ] **Step 3: Implement drain, `_post` and vacuum**

Append to `odoo-addon/website_api/models/revalidation_outbox.py`:

```python
import json
import urllib.request

from .. utils.revalidate import SECRET_PARAM, URL_PARAM
```

(put those with the existing imports at the top of the file), then the methods:

```python
    # A tag that has failed this many times is not coming back on its own -
    # usually the frontend URL is wrong or the route is gone. Keep retrying
    # and the cron logs the same error every minute forever; the frontend TTL
    # is what actually heals the cache meanwhile. Give up loudly instead.
    _MAX_ATTEMPTS = 5

    # One request carries the whole batch, so this bounds the POST body rather
    # than the request count.
    _BATCH = 500

    _DONE_RETENTION_DAYS = 30

    def _post(self, tags, url, secret):
        """Make the HTTP call. Isolated so tests can drive drain() without a
        frontend, and so a subclass could swap the transport."""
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
        self.env.cr.execute(
            """
            DELETE FROM website_api_revalidation_outbox
                  WHERE state = 'done'
                    AND write_date < now() - make_interval(days => %s)
            """,
            (self._DONE_RETENTION_DAYS,),
        )
```

Create `odoo-addon/website_api/data/ir_cron.xml`:

```xml
<?xml version="1.0" encoding="utf-8"?>
<odoo>
    <!--
      Outside noupdate: an interval change should reach an existing database
      on -u. The outbox is useless if nobody drains it, so this record is as
      load-bearing as the table.
    -->
    <record id="ir_cron_revalidation_drain" model="ir.cron">
        <field name="name">Website API: drain the revalidation outbox</field>
        <field name="model_id" ref="model_website_api_revalidation_outbox"/>
        <field name="state">code</field>
        <field name="code">model.drain()</field>
        <field name="user_id" ref="base.user_root"/>
        <field name="interval_number">1</field>
        <field name="interval_type">minutes</field>
        <field name="active" eval="True"/>
    </record>

    <record id="ir_cron_revalidation_vacuum" model="ir.cron">
        <field name="name">Website API: vacuum delivered revalidations</field>
        <field name="model_id" ref="model_website_api_revalidation_outbox"/>
        <field name="state">code</field>
        <field name="code">model.vacuum()</field>
        <field name="user_id" ref="base.user_root"/>
        <field name="interval_number">1</field>
        <field name="interval_type">days</field>
        <field name="active" eval="True"/>
    </record>
</odoo>
```

Add `'data/ir_cron.xml',` to the `data` list in `odoo-addon/website_api/__manifest__.py`, after `security/` and before `views/`.

**The one-minute interval is the honest cost of this design.** Fire-and-forget purged the cache within milliseconds; the outbox purges it within a minute. That is the trade for never losing a purge, and it is why the frontend TTL stays in place. If a sub-minute purge is ever needed, the answer is a listener process on `LISTEN/NOTIFY`, not a faster cron.

- [ ] **Step 4: Run to verify it passes**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestOutboxDrain --stop-after-init
```

Expected: `7 tests, 0 failed, 0 error(s)`.

- [ ] **Step 5: Verify the cron actually exists in the database**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin shell -c odoo-ce.conf --no-http 2>/dev/null <<'PY'
for xmlid in ('website_api.ir_cron_revalidation_drain', 'website_api.ir_cron_revalidation_vacuum'):
    cron = env.ref(xmlid)
    print(xmlid, '| active:', cron.active, '| every', cron.interval_number, cron.interval_type)
PY
```

Expected: both active, 1 minutes / 1 days. A test asserting `drain()` works proves nothing if no cron ever calls it.

- [ ] **Step 6: Commit**

```bash
git add odoo-addon/website_api/models/revalidation_outbox.py odoo-addon/website_api/data/ir_cron.xml odoo-addon/website_api/__manifest__.py odoo-addon/website_api/tests/test_outbox.py && git commit -m "feat: drain the revalidation outbox from ir.cron with a retry cap"
```

---

### Task 4: Move the login throttle out of process memory

This is a live correctness bug, not a hypothetical. `utils/throttle.py:19-20` is a module-level dict, so the moment `workers = 2` is set the per-account throttle counts to 5 **per worker** — a 10-attempt lockout with two workers, 20 with four, and a full reset on every restart. The spec calls this out as the `workers ≥ 2` footgun (§7).

**Files:**
- Create: `odoo-addon/website_api/models/login_attempt.py`, `odoo-addon/website_api/tests/test_throttle.py`
- Modify: `odoo-addon/website_api/utils/throttle.py`, `models/__init__.py`, `security/ir.model.access.csv`

- [ ] **Step 1: Write the failing test**

Create `odoo-addon/website_api/tests/test_throttle.py`:

```python
"""The per-account login throttle, now shared across workers.

Odoo's own _assert_can_auth cools down per SOURCE IP, which an attacker
defeats by rotating IPs against one account. This counter is keyed on the
login string, which closes that gap - but only if every worker sees the same
count. Before this change it was a module-level dict, so `workers = 2` meant
MAX_FAILURES per worker and a full reset on restart.
"""

from odoo.tests import TransactionCase, tagged

from ..utils import throttle


@tagged('post_install', '-at_install')
class TestLoginThrottle(TransactionCase):

    def setUp(self):
        super().setUp()
        self.login = 'throttle-target@example.com'
        throttle.clear(self.env, self.login)
        self.addCleanup(throttle.clear, self.env, self.login)

    def test_an_account_locks_after_the_configured_failures(self):
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        self.assertTrue(throttle.is_locked(self.env, self.login))

    def test_one_failure_short_of_the_cap_does_not_lock(self):
        for _ in range(throttle.MAX_FAILURES - 1):
            throttle.record_failure(self.env, self.login)
        self.assertFalse(throttle.is_locked(self.env, self.login))

    def test_a_successful_login_clears_the_count(self):
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        throttle.clear(self.env, self.login)
        self.assertFalse(throttle.is_locked(self.env, self.login))

    def test_the_lock_expires_after_the_cooldown(self):
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        record = self.env['website_api.login_attempt'].sudo().search(
            [('login', '=', self.login)])
        self.env.cr.execute(
            "UPDATE website_api_login_attempt "
            "SET last_failure = now() - interval '1 hour' WHERE id = %s", (record.id,))
        record.invalidate_recordset()
        self.assertFalse(throttle.is_locked(self.env, self.login))

    def test_the_counter_is_visible_to_a_SECOND_connection(self):
        # THE test. A module-level dict passes every assertion above and fails
        # only this one, which is exactly the shape of the bug being fixed:
        # with workers >= 2 the attacker gets MAX_FAILURES attempts per worker.
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, self.login)
        with self.registry.cursor() as cr:
            other = self.env(cr=cr)
            self.assertTrue(throttle.is_locked(other, self.login))

    def test_counting_a_failure_survives_a_rollback(self):
        # An auth failure path may roll back for reasons that have nothing to
        # do with the throttle. If the count rolls back with it, the throttle
        # is decorative.
        throttle.record_failure(self.env, self.login)
        self.env.cr.rollback()
        with self.registry.cursor() as cr:
            record = self.env(cr=cr)['website_api.login_attempt'].sudo().search(
                [('login', '=', self.login)])
            self.assertEqual(record.failures, 1)

    def test_a_login_with_sql_wildcards_is_matched_exactly(self):
        # % and _ are legal in an email local part. An =ilike lookup without
        # escaping would let one attacker's failures lock a different account.
        throttle.clear(self.env, 'a_b@example.com')
        throttle.clear(self.env, 'axb@example.com')
        for _ in range(throttle.MAX_FAILURES):
            throttle.record_failure(self.env, 'a_b@example.com')
        self.assertTrue(throttle.is_locked(self.env, 'a_b@example.com'))
        self.assertFalse(throttle.is_locked(self.env, 'axb@example.com'))
        throttle.clear(self.env, 'a_b@example.com')
```

Register: append `from . import test_throttle` to `tests/__init__.py`.

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestLoginThrottle --stop-after-init
```

Expected: FAIL — `throttle.clear()` takes one argument, not two.

- [ ] **Step 3: Write the model**

Create `odoo-addon/website_api/models/login_attempt.py`:

```python
"""Shared per-account login failure counter.

Keyed on the login string, deliberately: Odoo's own per-IP cooldown
(res_users.py) is defeated by rotating IPs against one account.

Rows are keyed with a plain unique index on `login` and matched with `=`, not
`=ilike` - `%` and `_` are legal in an email local part, and a pattern match
would let failures against `a_b@example.com` lock `axb@example.com`.
"""

from odoo import fields, models


class LoginAttempt(models.Model):
    _name = 'website_api.login_attempt'
    _description = 'Per-account login failure counter'

    login = fields.Char(required=True, index=True)
    failures = fields.Integer(default=0, required=True)
    last_failure = fields.Datetime()

    _login_uniq = models.Constraint('unique(login)', 'One counter per login')
```

Add `from . import login_attempt` to `models/__init__.py`, and the ACL row to `security/ir.model.access.csv`:

```csv
access_website_api_login_attempt_system,website_api.login_attempt system,model_website_api_login_attempt,base.group_system,1,1,1,1
```

System-only: this table names accounts that are under attack. No portal, public or editor access.

- [ ] **Step 4: Rewrite the throttle backend**

Replace the body of `odoo-addon/website_api/utils/throttle.py`, keeping the four public names so `controllers/auth.py` changes only by passing `request.env`:

```python
"""Per-account login throttle, shared across workers.

Odoo's own _assert_can_auth cools down per SOURCE IP (res_users.py:1212),
which an attacker defeats by rotating IPs against one account. This counter is
keyed on the login string instead, closing that gap.

It used to be a module-level dict, exactly like Odoo's own _login_failures
map. That is fine for one process and silently useless for two: with
`workers = 2` an attacker gets MAX_FAILURES attempts PER WORKER, and every
restart resets the count. Slice 5b moved it to a table.

Every write goes through its OWN CURSOR and commits immediately. The request
transaction is not a safe place for it: an auth failure path can roll back for
reasons unrelated to the throttle, and a counter that rolls back with it is
decorative. Committing separately is the pattern Odoo uses for ir.logging and
for anything else that must outlive the transaction that produced it.

The Nginx limit_req zone on /api/v1/auth/ remains the first line - it stops
the flood before Odoo ever forks a request for it. This is the per-account
backstop behind it, not a replacement.
"""

import datetime

MODEL = 'website_api.login_attempt'
MAX_FAILURES = 5
COOLDOWN = datetime.timedelta(minutes=5)


def _cutoff():
    return datetime.datetime.now() - COOLDOWN


def is_locked(env, login):
    """Read-only, so it uses the caller's cursor."""
    record = env[MODEL].sudo().search([('login', '=', login)], limit=1)
    if not record or record.failures < MAX_FAILURES:
        return False
    if not record.last_failure or record.last_failure < _cutoff():
        clear(env, login)
        return False
    return True


def record_failure(env, login):
    """Increment on a separate cursor that commits immediately.

    ON CONFLICT rather than search-then-write: two workers can miss each
    other's row in the same instant, and the resulting IntegrityError would
    surface on an auth path.
    """
    with env.registry.cursor() as cr:
        cr.execute(
            """
            INSERT INTO website_api_login_attempt
                        (login, failures, last_failure, create_date, write_date)
                 VALUES (%s, 1, now(), now(), now())
            ON CONFLICT (login) DO UPDATE
                    SET failures = website_api_login_attempt.failures + 1,
                        last_failure = now(),
                        write_date = now()
            """,
            (login,),
        )


def clear(env, login):
    with env.registry.cursor() as cr:
        cr.execute("DELETE FROM website_api_login_attempt WHERE login = %s", (login,))
```

`reset()` is gone — the state no longer outlives a transaction rollback in a way that poisons later tests, so the test-only escape hatch it existed for is unnecessary. Remove its call sites.

- [ ] **Step 5: Update the three call sites**

In `odoo-addon/website_api/controllers/auth.py`, pass the env:

```python
        if throttle.is_locked(request.env, login):
```
```python
            throttle.record_failure(request.env, login)
```
```python
            throttle.clear(request.env, login)
```

There are two `throttle.clear` calls (the MFA-pending branch and the success branch) — update both.

Then check for a `throttle.reset()` call in the existing auth tests and delete it:

```bash
grep -rn "throttle" odoo-addon/website_api/tests/
```

- [ ] **Step 6: Run the full suite**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```

Expected: 0 failed. If `test_auth.py`'s throttle tests fail, they are asserting against the old signature — update them, do not delete them.

- [ ] **Step 7: Commit**

```bash
git add odoo-addon/website_api/models/login_attempt.py odoo-addon/website_api/models/__init__.py odoo-addon/website_api/utils/throttle.py odoo-addon/website_api/controllers/auth.py odoo-addon/website_api/security/ir.model.access.csv odoo-addon/website_api/tests && git commit -m "fix: share the login throttle across workers instead of per-process"
```

---

### Task 5: `X-Request-Id` structured logging

**Files:**
- Create: `odoo-addon/website_api/utils/logging.py`, `nextjs-app/lib/log.ts`
- Modify: `odoo-addon/website_api/utils/__init__.py`, `odoo-addon/website_api/utils/auth_guard.py`, `nextjs-app/app/api/revalidate/route.ts`, `nextjs-app/app/api/psp/webhook/route.ts`
- Test: `odoo-addon/website_api/tests/test_utils.py`

- [ ] **Step 1: Write the failing test**

Append to `odoo-addon/website_api/tests/test_utils.py`:

```python
class TestRequestIdLogging(TransactionCase):

    def test_the_filter_injects_a_placeholder_outside_a_request(self):
        # Cron and shell code log through the same handlers. If the filter
        # raises or omits the attribute there, the formatter dies with a
        # KeyError and takes the log line with it - which is how a logging
        # change turns into a silent outage.
        from ..utils.logging import RequestIdFilter
        record = logging.LogRecord('x', logging.INFO, __file__, 1, 'msg', (), None)
        self.assertTrue(RequestIdFilter().filter(record))
        self.assertEqual(record.request_id, '-')
```

Add `import logging` at the top of the file if absent.

- [ ] **Step 2: Run to verify it fails**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api:TestRequestIdLogging --stop-after-init
```

Expected: FAIL — `ModuleNotFoundError: ...utils.logging`.

- [ ] **Step 3: Write the Odoo filter**

Create `odoo-addon/website_api/utils/logging.py`:

```python
"""Correlate Odoo log lines with the Nginx-minted X-Request-Id.

Nginx mints $request_id and forwards it to both runtimes (deploy/nginx.conf.example),
the envelope already echoes it back to the caller (utils/response.py:90), and
this filter puts it on every log record so a support request quoting one id can
be traced across Nginx, Next.js and Odoo.

The filter must be TOTAL. Cron jobs, the shell and module loading all log
through the same handlers with no request in scope; a filter that raises or
omits the attribute there makes the formatter die with a KeyError and the line
disappears. '-' is the placeholder, matching Nginx's own convention for an
absent field.
"""

import logging

from odoo.http import request

PLACEHOLDER = '-'


class RequestIdFilter(logging.Filter):

    def filter(self, record):
        request_id = PLACEHOLDER
        try:
            if request:
                request_id = request.httprequest.headers.get(
                    'X-Request-Id') or PLACEHOLDER
        except Exception:  # noqa: BLE001 - logging must never raise
            pass
        record.request_id = request_id
        return True


def install():
    """Attach the filter to the root handlers.

    Called from post_init_hook and from the addon's own module load, so a
    worker that starts without running the hook still gets it.
    """
    filter_ = RequestIdFilter()
    for handler in logging.getLogger().handlers:
        if not any(isinstance(f, RequestIdFilter) for f in handler.filters):
            handler.addFilter(filter_)
```

Add `from . import logging as _logging` to `utils/__init__.py` **before** `auth_guard` (which must stay last), and call `install()` from the addon's `post_init_hook` in `odoo-addon/website_api/__init__.py`.

To actually see the id, operators set in the production config:

```ini
log_handler = :INFO
log_format = %(asctime)s %(levelname)s %(dbname)s %(name)s [%(request_id)s] %(message)s
```

This goes in `deploy/odoo.prod.conf.example` (Task 9), not in the dev config — changing the dev format would make every existing log-reading habit wrong for no benefit here.

- [ ] **Step 4: Write the Next.js logger**

Create `nextjs-app/lib/log.ts`:

```ts
/**
 * One-line JSON logs carrying the Nginx-minted request id.
 *
 * Nginx mints $request_id and sets X-Request-Id on both upstreams, so a single
 * id ties an Nginx access line, a Next.js line and an Odoo line together. The
 * value is echoed, never trusted: it is a correlation hint, not an identity,
 * so it is truncated and stripped of anything that could forge a log line.
 */

const MAX_ID = 64;

export function requestId(request: Request): string {
  const raw = request.headers.get('X-Request-Id') ?? '';
  // Strip everything but hex/dash so a caller cannot inject a newline and
  // fabricate a second, plausible-looking log entry.
  const clean = raw.replace(/[^a-zA-Z0-9-]/g, '').slice(0, MAX_ID);
  return clean || '-';
}

type Level = 'info' | 'warn' | 'error';

export function log(level: Level, request: Request, message: string,
                    extra: Record<string, unknown> = {}) {
  const line = JSON.stringify({
    level,
    request_id: requestId(request),
    route: new URL(request.url).pathname,
    message,
    ...extra,
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
```

Use it in the two server-to-server routes, which are the ones an operator has to debug blind. In `nextjs-app/app/api/revalidate/route.ts`:

```ts
import { log } from '../../../lib/log';
```

then replace the two early returns and add a success line:

```ts
  if (!secret || request.headers.get('X-Revalidate-Secret') !== secret) {
    log('warn', request, 'revalidate rejected: bad or missing secret');
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
```
```ts
  for (const tag of tags) revalidateTag(tag, { expire: 0 });
  log('info', request, 'revalidated', { tags });
```

Do the same for the PSP webhook's rejection paths in `nextjs-app/app/api/psp/webhook/route.ts` — **log the rejection reason, never the payload or the signature**.

- [ ] **Step 5: Run both checks**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npx tsc --noEmit
```

Expected: 0 failed; no type errors.

- [ ] **Step 6: Commit**

```bash
git add odoo-addon/website_api/utils/logging.py odoo-addon/website_api/utils/__init__.py odoo-addon/website_api/__init__.py odoo-addon/website_api/tests/test_utils.py nextjs-app/lib/log.ts nextjs-app/app/api && git commit -m "feat: correlate logs on the Nginx-minted X-Request-Id across both runtimes"
```

---

# Phase B — scale prerequisites

### Task 6: Health endpoints

**Files:**
- Create: `nextjs-app/app/api/health/route.ts`, `nextjs-app/e2e/health.spec.ts`

- [ ] **Step 1: Write the route**

Create `nextjs-app/app/api/health/route.ts`:

```ts
import { NextResponse } from 'next/server';

/**
 * Next.js liveness for the Nginx upstream check.
 *
 * It deliberately does NOT call Odoo. A liveness probe exists to tell "this
 * process is dead" apart from "its dependency is dead"; one that fails when
 * Odoo is down makes Nginx pull healthy Next instances out of the pool during
 * an Odoo incident, converting a degraded site into an offline one.
 *
 * The gap this leaves — both up, but unable to talk to each other — is real
 * and is not detectable here. It needs synthetic end-to-end monitoring, which
 * is recorded as a post-1.0 item in the slice-5 spec (§10).
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(
    {
      status: 'ok',
      commit: process.env.GIT_COMMIT ?? 'unknown',
      ts: new Date().toISOString(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
```

- [ ] **Step 2: Write the e2e spec**

Create `nextjs-app/e2e/health.spec.ts`:

```ts
import { expect, test } from '@playwright/test';

/**
 * The load-bearing assertion is that /api/health does NOT depend on Odoo.
 * Asserting only that it returns ok while Odoo is UP would pass with a handler
 * that proxies straight to Odoo — i.e. with the bug this route exists to
 * avoid. Pointing the client at a dead Odoo is what makes the test mean
 * something.
 */

test('Next liveness answers ok and is never cached', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  const body = await response.json();
  expect(body.status).toBe('ok');
  expect(body.ts).toBeTruthy();
});

test('Next liveness does not consult Odoo', async ({ request }) => {
  // A route that proxied to Odoo would take the full connect timeout here and
  // then 5xx. Answering fast and ok is the evidence that it does not.
  const started = Date.now();
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
  expect(Date.now() - started).toBeLessThan(1000);
});

test('Odoo liveness answers through the API prefix', async ({ request }) => {
  // Odoo ships /web/health itself (web/controllers/home.py, auth='none',
  // save_session=False). We do not reimplement it; we assert the shape Nginx
  // will be checking.
  const response = await request.get('/web/health');
  expect(response.status()).toBe(200);
  expect((await response.json()).status).toBe('pass');
});
```

`/web/health` must reach Odoo through the Next rewrite. Check `next.config.ts` — if `/web/` is not already proxied, add it alongside the existing `/web/image/` rule, and mirror it in `deploy/nginx.conf.example` (Task 9). If it cannot be routed without a broader `/web/` carve-out than is wanted, drop the third test and note in the spec file that Odoo liveness is checked by Nginx directly against `:8069`, not through Next.

- [ ] **Step 3: Run**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && lsof -ti :3100 | xargs kill 2>/dev/null; npx playwright test e2e/health.spec.ts
```

Expected: 3 passed (or 2 if the third was dropped with a recorded reason).

- [ ] **Step 4: Commit**

```bash
git add nextjs-app/app/api/health nextjs-app/e2e/health.spec.ts nextjs-app/next.config.ts && git commit -m "feat: Next liveness endpoint that does not fail when Odoo is down"
```

---

### Task 7: Redis `cacheHandler`

Without this, running a second Next.js instance silently serves stale public pages: the default ISR cache is per-process, so a revalidate webhook purges only the instance it landed on.

**Files:**
- Create: `nextjs-app/cache-handler.js`
- Modify: `nextjs-app/next.config.ts`, `nextjs-app/package.json`

- [ ] **Step 1: Add the client**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm install redis
```

- [ ] **Step 2: Write the handler**

Create `nextjs-app/cache-handler.js` (CommonJS — Next resolves this outside the bundle):

```js
/**
 * Shared ISR cache so N Next.js instances see one revalidation.
 *
 * This is `cacheHandler` (SINGULAR). Next 16 also has `cacheHandlers` (plural),
 * which serves 'use cache' directives and explicitly does NOT handle ISR
 * (next/dist/docs/.../cacheHandlers.md). Our revalidate webhook drives ISR, so
 * the plural one would be a handler that is never called — and a stale-read bug
 * that looks fixed.
 *
 * Tag membership is stored as a Redis SET per tag rather than scanned out of the
 * entries: revalidateTag must be O(tagged entries), not O(cache).
 *
 * Every Redis failure degrades to a MISS, never to an error. A cache outage
 * must make the site slow, not broken — Next will simply re-render.
 */

const { createClient } = require('redis');

const PREFIX = process.env.ISR_CACHE_PREFIX || 'isr';
const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

let clientPromise = null;

function connect() {
  if (!clientPromise) {
    const client = createClient({ url });
    // An 'error' listener is mandatory: node-redis emits 'error' on a dropped
    // connection and an unhandled 'error' event takes the whole process down.
    client.on('error', (error) => {
      console.error(JSON.stringify({ level: 'error', scope: 'isr-cache', message: String(error) }));
    });
    clientPromise = client.connect().then(() => client).catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

const entryKey = (key) => `${PREFIX}:entry:${key}`;
const tagKey = (tag) => `${PREFIX}:tag:${tag}`;

module.exports = class RedisCacheHandler {
  constructor(options) {
    this.options = options;
  }

  async get(key) {
    try {
      const client = await connect();
      const raw = await client.get(entryKey(key));
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', scope: 'isr-cache', op: 'get', message: String(error) }));
      return null;
    }
  }

  async set(key, data, ctx) {
    try {
      const client = await connect();
      const payload = JSON.stringify({ value: data, lastModified: Date.now(), tags: ctx?.tags ?? [] });
      const multi = client.multi().set(entryKey(key), payload);
      for (const tag of ctx?.tags ?? []) multi.sAdd(tagKey(tag), key);
      await multi.exec();
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', scope: 'isr-cache', op: 'set', message: String(error) }));
    }
  }

  async revalidateTag(tags) {
    const list = Array.isArray(tags) ? tags : [tags];
    try {
      const client = await connect();
      for (const tag of list) {
        const keys = await client.sMembers(tagKey(tag));
        if (keys.length) await client.del(keys.map(entryKey));
        await client.del(tagKey(tag));
      }
    } catch (error) {
      // Louder than a get/set failure: a dropped purge means every instance
      // keeps serving content the ERP has already changed, and nothing else
      // will notice until the TTL expires.
      console.error(JSON.stringify({ level: 'error', scope: 'isr-cache', op: 'revalidateTag', tags: list, message: String(error) }));
    }
  }

  resetRequestCache() {}
};
```

- [ ] **Step 3: Wire it up**

In `nextjs-app/next.config.ts`, add to the config object:

```ts
  // Opt in ONLY when REDIS_URL is set. A developer without Redis running must
  // still get a working `next dev`/`next build`, and silently falling back to
  // the per-process cache in production is exactly the failure this handler
  // exists to prevent — so the deploy checklist asserts the variable is set.
  ...(process.env.REDIS_URL
    ? { cacheHandler: require.resolve('./cache-handler.js'), cacheMaxMemorySize: 0 }
    : {}),
```

`cacheMaxMemorySize: 0` disables the in-memory layer in front of the handler; without it an instance can still answer from its own memory after another instance purged Redis.

- [ ] **Step 4: Prove it works across two instances**

This is the assertion the whole task exists for. Run it manually and record the output.

```bash
redis-server --daemonize yes --port 6379 && redis-cli ping
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && rm -rf .next/cache && REDIS_URL=redis://127.0.0.1:6379 npm run build
```

Start two instances against one Redis:

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && REDIS_URL=redis://127.0.0.1:6379 npx next start -p 3100 & REDIS_URL=redis://127.0.0.1:6379 npx next start -p 3101 &
```

Then, with Odoo running: load `/shop` on **3101** (populating the shared cache), change a product name in Odoo, POST the revalidate webhook to **3100** only, and re-read `/shop` on **3101**. It must show the new name.

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:3100/api/revalidate -H "Content-Type: application/json" -H "X-Revalidate-Secret: $REVALIDATE_SECRET" -d '{"tags":["products"]}'
```

Record the observed before/after in the commit message. If 3101 still shows the old name, the handler is not wired — check that `REDIS_URL` was set for **both** the build and both starts, and that `redis-cli keys 'isr:*'` is non-empty.

- [ ] **Step 5: Commit**

```bash
git add nextjs-app/cache-handler.js nextjs-app/next.config.ts nextjs-app/package.json nextjs-app/package-lock.json && git commit -m "feat: shared Redis ISR cache so a revalidate reaches every Next instance"
```

---

### Task 8: The multi-worker audit, executed

The spec asks for an audit of in-memory state before flipping `workers ≥ 2`. Reading the code is the weaker half; running the suite under two workers is the half that finds what reading missed.

- [ ] **Step 1: Audit by inspection first, and write down the result**

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && grep -rn "^_[a-z_]* = {}\|^_[a-z_]* = set()\|^_[a-z_]* = \[\]\|threading.Lock\|functools.lru_cache\|@lru_cache" odoo-addon/website_api/ --include="*.py"
```

Expected after Task 4: **no module-level mutable state remains**. Known state and its verdict:
- `utils/throttle.py` — was a dict, now a table (Task 4). Fixed.
- PSP webhook idempotency — already DB-backed on `website_api.psp_event` and the `payment.transaction` unique intent id (Slice 3). Correct as-is.
- CSRF — double-submit cookie, stateless by construction. Correct as-is.
- HMAC replay nonces — `website_api.psp_event`, DB-backed. Correct as-is.

Anything the grep turns up that is not on this list is a finding: record it and fix it before continuing.

- [ ] **Step 2: Run the whole Odoo suite under two workers**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf --workers=2 -u website_api --test-enable --test-tags /website_api --stop-after-init
```

Note: Odoo runs tests in the master process, so this mainly proves the addon loads and behaves under a worker-mode boot. The real multi-worker evidence is the next step.

- [ ] **Step 3: Run the e2e suite against a two-worker Odoo**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf --workers=2 --proxy-mode
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && lsof -ti :3100 | xargs kill 2>/dev/null; npm run test:e2e
```

Expected: every spec green. This is where a per-worker assumption shows up, because Playwright's island fetches land on different workers.

**If a different test fails on each run** with `could not serialize access due to concurrent update` in the Odoo log, that is the documented PG-retry signature — check `PG_RETRY_EXCEPTIONS` in `utils/auth_guard.py` is still intact rather than chasing the individual test.

- [ ] **Step 4: Prove the throttle is genuinely shared under two workers**

- [ ] **Step 4: Prove the throttle is genuinely shared under two workers**

With the two-worker Odoo still running, fire six wrong-password attempts at one account. Seed the CSRF cookie with a safe GET first, or every attempt returns `csrf_failed` and the test passes without the throttle running at all.

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs" && bash deploy/scripts/throttle-probe.sh
```

Create `deploy/scripts/throttle-probe.sh`:

```bash
#!/usr/bin/env bash
# Six wrong-password attempts against one account, through Nginx-less Odoo.
#
# Seeds the CSRF cookie with a safe GET first. Without that every POST answers
# 403 csrf_failed and the probe "passes" without the throttle ever running -
# the exact vacuous-guard trap recorded in CLAUDE.md.
set -euo pipefail
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT

curl -s -o /dev/null -c "$JAR" http://127.0.0.1:8069/api/v1/me
TOKEN=$(awk '/csrf_token/ {print $7}' "$JAR")
[ -n "$TOKEN" ] || { echo "no csrf_token cookie was seeded"; exit 1; }

for i in $(seq 1 6); do
  printf '%s ' "$(curl -s -o /dev/null -w '%{http_code}' \
    -b "$JAR" -X POST http://127.0.0.1:8069/api/v1/auth/login \
    -H 'Content-Type: application/json' \
    -H "X-CSRF-Token: $TOKEN" \
    -H 'Origin: http://127.0.0.1:3100' \
    -d '{"login":"throttle-probe@example.com","password":"wrong"}')"
done
echo
```

Expected: `401 401 401 401 401 403` — five rejections, then the throttle. Under the old per-process dict with two workers the sixth would still be `401`, because the attempts split across two counters.

Confirm the count really is in the table, and clean up:

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin shell -c odoo-ce.conf --no-http 2>/dev/null <<'PY'
row = env['website_api.login_attempt'].sudo().search([('login','=','throttle-probe@example.com')])
print('failures recorded:', row.failures)
row.unlink(); env.cr.commit()
PY
```

- [ ] **Step 5: Record what the audit found**

Write the outcome into `deploy/RUNBOOK.md` (created in Task 13) under a "multi-worker sign-off" heading: the grep result, the two-worker suite result, and the observed `401 401 401 401 401 403`. The spec makes this a release-gating checklist item, and a checklist item with no recorded evidence is not a check.

- [ ] **Step 6: Commit**

```bash
git add deploy/scripts/throttle-probe.sh && git commit -m "test: probe proving the login throttle is shared across Odoo workers"
```

---

# Phase C — deployment artifacts

**Everything below is REVIEW-ONLY on this machine.** Nginx, systemd and a CI runner are all absent (`which nginx systemd-analyze actionlint` → none). These files ship as carefully-written, unexecuted artifacts. Do not describe them as verified.

### Task 9: Production Odoo config and Nginx additions

**Files:**
- Create: `deploy/odoo.prod.conf.example`
- Modify: `deploy/nginx.conf.example`

- [ ] **Step 1: Write the production config**

Create `deploy/odoo.prod.conf.example`:

```ini
[options]
; Production profile. The development odoo-ce.conf is NOT this file — every
; setting below differs from it deliberately, and each line says why.

; ---- Secrets: none of them live here ----
; This file is committed as an EXAMPLE. The real one is mode 0600, owned by
; the odoo user, and referenced by systemd's EnvironmentFile. .gitignore
; already excludes odoo.conf and .env*; keep it that way.
db_host = 127.0.0.1
db_port = 5432
db_user = odoo
db_password = $ODOO_DB_PASSWORD
db_name = odoo_prod
db_maxconn = 64

; ---- The four flips the spec requires ----
; workers > 0 turns on the multiprocess server. Everything the addon keeps in
; memory had to move to a shared store before this line was safe to set; the
; audit is Task 8 and its evidence is in RUNBOOK.md.
; Rule of thumb: (2 x cores) + 1, capped by RAM / limit_memory_hard.
workers = 4
max_cron_threads = 2

; Behind Nginx, so Odoo must trust X-Forwarded-*. Without this, redirects and
; the session cookie's `secure` flag are computed from the loopback request
; and every https:// link comes back http://.
proxy_mode = True

; No database manager, ever. With list_db = True the /web/database/* screens
; enumerate databases and offer backup/restore behind one master password.
list_db = False

; dev_mode disables template caching and enables reload behaviour. It is not a
; verbosity switch; leaving it on in production is a performance and
; information-disclosure problem.
; dev_mode =   <- deliberately absent, not empty-string

; ---- Memory limits ----
; A worker exceeding the soft limit finishes its request then exits and is
; respawned; exceeding the hard limit is killed immediately. Set both, or one
; leaking request takes the box down. These pair with systemd's MemoryMax=,
; which is the backstop if Odoo's own accounting is wrong.
limit_memory_soft = 2147483648
limit_memory_hard = 2684354560
limit_request = 8192
limit_time_cpu = 60
limit_time_real = 120
; Cron jobs legitimately run long (report generation, the outbox drain under
; backlog). -1 exempts them from the wall-clock limit that protects requests.
limit_time_real_cron = -1

; ---- Logging ----
; request_id comes from utils/logging.py's filter, which is total: it writes
; '-' outside a request, so cron and startup lines still format.
log_level = info
log_handler = :INFO
log_format = %(asctime)s %(levelname)s %(dbname)s %(name)s [%(request_id)s] %(message)s
log_db = False

addons_path = /srv/website_api,/opt/odoo/server/addons
data_dir = /var/lib/odoo
```

**Path note (spec §9's release blocker):** the development workspace path `…/github/R & D/odoo_nextjs` contains a space and an `&`. Deploy from `/srv/website_api` and `/srv/odoo_nextjs_web` instead. systemd's `ExecStart` does not run a shell, so `&` will not background — but unquoted spaces still split arguments, and any `bash` deploy script would mis-parse both characters. Choosing a clean path removes the hazard instead of relying on every future script quoting correctly.

- [ ] **Step 2: Add the Nginx pieces**

Append to `deploy/nginx.conf.example`, inside `server { }`:

```nginx
    # The database manager, closed. list_db = False already hides the screens;
    # this makes it unreachable even if that setting is ever flipped back by a
    # config edit nobody reviewed. Two independent controls, because one of
    # them is a single word in a file.
    location ^~ /web/database/ { return 403; }

    # Liveness. /web/health is Odoo's own (web/controllers/home.py, auth='none',
    # save_session=False, Cache-Control: no-store); /api/health is Next's and
    # deliberately does not consult Odoo.
    location = /web/health {
        proxy_pass http://127.0.0.1:8069;
        proxy_set_header Host $host;
        access_log off;
    }
    location = /api/health {
        proxy_pass http://127.0.0.1:3100;
        proxy_set_header Host $host;
        access_log off;
    }
```

And in the `/api/v1/` and `/` blocks, make the portal-cache invariant explicit:

```nginx
        # Hard invariant: anything carrying a session cookie or marked private
        # is never cached. Portal responses (Slice 5a) always carry both, and a
        # shared cache holding one is a cross-customer data leak — the single
        # worst failure this file can cause.
        proxy_no_cache $http_cookie;
        proxy_cache_bypass $http_cookie;
```

The `/api/v1/` block already has these two lines; add them to `location /` as well, which currently does not.

- [ ] **Step 3: Sanity-check what can be checked**

`nginx -t` is unavailable here. Do the one check that is possible — that no new location shadows an existing one — by re-reading the file top to bottom and confirming the prefix/regex precedence still holds: `^~` and `=` beat regex, regex beats plain prefix, longest prefix wins among plain prefixes. Record in the commit message that the file is **unvalidated** and must have `nginx -t` run against it on first deploy.

- [ ] **Step 4: Commit**

```bash
git add deploy/odoo.prod.conf.example deploy/nginx.conf.example && git commit -m "docs: production Odoo profile and Nginx hardening (UNVALIDATED — no nginx here)"
```

---

### Task 10: systemd units

**Files:** Create `deploy/systemd/odoo.service`, `deploy/systemd/nextjs.service`

- [ ] **Step 1: Write the units**

Create `deploy/systemd/odoo.service`:

```ini
[Unit]
Description=Odoo 19 (ERP of record for the Next.js storefront)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=odoo
Group=odoo

# Secrets arrive here, never from the repo. Mode 0600, owned by odoo.
EnvironmentFile=/etc/odoo/odoo.env

# No shell is involved, so no globbing and no & backgrounding. Paths are
# nonetheless kept free of spaces and specials — see the path note in
# odoo.prod.conf.example.
WorkingDirectory=/opt/odoo
ExecStart=/usr/bin/python3 /opt/odoo/server/odoo-bin -c /etc/odoo/odoo.conf

Restart=always
RestartSec=5s

# The backstop for Odoo's own limit_memory_hard. If that accounting is wrong —
# a large report, a runaway compute — this is what stops Odoo taking the box
# with it. Set ABOVE limit_memory_hard x workers so Odoo's own graceful
# recycling gets first refusal.
MemoryMax=12G
MemoryAccounting=true

# journald handles rotation; no logfile= in odoo.conf, no logrotate config.
StandardOutput=journal
StandardError=journal
SyslogIdentifier=odoo

NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/odoo

[Install]
WantedBy=multi-user.target
```

Create `deploy/systemd/nextjs.service`:

```ini
[Unit]
Description=Next.js storefront
After=network.target

[Service]
Type=simple
User=nextjs
Group=nextjs
EnvironmentFile=/etc/nextjs/nextjs.env
WorkingDirectory=/srv/odoo_nextjs_web
ExecStart=/usr/bin/node /srv/odoo_nextjs_web/node_modules/.bin/next start -p 3100

Restart=always
RestartSec=5s

# The reason the two services should ideally be on SEPARATE HOSTS: a
# `next build` is memory-hungry and, co-hosted without this cap, can starve
# Odoo of RAM and take the ERP down to deploy the frontend. If you must
# co-host, this cap is what makes it survivable — not optional.
MemoryMax=4G
MemoryAccounting=true

StandardOutput=journal
StandardError=journal
SyslogIdentifier=nextjs

NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

- [ ] **Step 2: Record that they are unvalidated**

`systemd-analyze verify` is not available on macOS. State in the commit message that both units are unrun and must be validated with `systemd-analyze verify deploy/systemd/*.service` on the target host before first boot.

- [ ] **Step 3: Commit**

```bash
git add deploy/systemd && git commit -m "docs: systemd units for Odoo and Next.js (UNVALIDATED — no systemd here)"
```

---

### Task 11: OpenAPI contract and generated types

The value here is the **drift check**, not the document: if the addon changes a response shape and the frontend's types no longer compile, CI fails instead of a page silently rendering blank.

**Files:** Create `deploy/openapi.yaml`, `nextjs-app/scripts/check-contract.ts`

- [ ] **Step 1: Write the contract for the stable surface**

Create `deploy/openapi.yaml` covering the endpoints whose shape the frontend depends on: `/api/v1/pages/{slug}`, `/api/v1/catalog/products`, `/api/v1/catalog/products/{id}`, `/api/v1/cart`, `/api/v1/me`, `/api/v1/portal/orders`, `/api/v1/portal/orders/{id}`, `/api/v1/portal/invoices`, `/api/v1/portal/invoices/{id}`.

Model the envelope once and reference it:

```yaml
openapi: 3.1.0
info:
  title: website_api
  version: "19.0.2.0.0"
  description: >
    The /api/v1 surface Odoo owns. Every Next-owned route lives outside
    /api/v1 by the project routing standard, so this document and the Nginx
    split describe the same boundary.
components:
  schemas:
    Meta:
      type: object
      required: [request_id]
      properties:
        request_id:
          type: [string, "null"]
          description: Minted by Nginx, echoed by both runtimes.
    Error:
      type: object
      required: [error, meta]
      properties:
        error:
          type: object
          required: [code, message, details]
          properties:
            code: { type: string }
            message: { type: string }
            details: { type: object }
        meta: { $ref: "#/components/schemas/Meta" }
    Money:
      type: number
      description: >
        Computed by Odoo and echoed verbatim. Never recomputed in TypeScript —
        the pricing-oracle rule. The sibling `currency` field is the ISO 4217
        code this amount is denominated in; a payload can carry more than one
        currency (company vs pricelist), so codes are per-amount, not per-doc.
```

Then each path with its `data` schema. Keep it honest: document what the code returns today, verified by reading the serializers, not what would be tidy.

- [ ] **Step 2: Write the conformance script**

Create `nextjs-app/scripts/check-contract.ts`:

```ts
/**
 * Assert a LIVE Odoo answers with the shapes deploy/openapi.yaml promises.
 *
 * Deliberately narrow: it checks the envelope and the required keys of each
 * `data` payload, not every field's type. A full validator would be a second
 * implementation of the schema and would drift from it — which is the exact
 * problem this script exists to catch.
 *
 * Run against a running Odoo:  npx tsx scripts/check-contract.ts
 */

const BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

type Check = { path: string; required: string[] };

const ANONYMOUS: Check[] = [
  { path: '/api/v1/me', required: ['authenticated'] },
  { path: '/api/v1/catalog/products', required: ['items', 'next_cursor'] },
  { path: '/api/v1/pages/home', required: ['blocks'] },
];

let failures = 0;

for (const check of ANONYMOUS) {
  const response = await fetch(`${BASE}${check.path}`, { headers: { Accept: 'application/json' } });
  const body = await response.json();

  if (!response.ok) {
    console.error(`FAIL ${check.path}: HTTP ${response.status}`);
    failures += 1;
    continue;
  }
  // The envelope itself is part of the contract: a route that forgets it
  // breaks every consumer at once.
  if (!('data' in body) || !('meta' in body) || !('request_id' in body.meta)) {
    console.error(`FAIL ${check.path}: envelope missing data/meta.request_id`);
    failures += 1;
    continue;
  }
  const missing = check.required.filter((key) => !(key in body.data));
  if (missing.length) {
    console.error(`FAIL ${check.path}: data is missing ${missing.join(', ')}`);
    failures += 1;
    continue;
  }
  console.log(`ok   ${check.path}`);
}

if (failures) {
  console.error(`\n${failures} contract check(s) failed`);
  process.exit(1);
}
console.log('\ncontract ok');
```

Add to `nextjs-app/package.json` scripts: `"check:contract": "tsx scripts/check-contract.ts"`. `tsx` is already a devDependency.

- [ ] **Step 3: Run it against a live Odoo**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && npm run check:contract
```

Expected: `contract ok`. If a check fails, the contract document is wrong — fix the YAML to match the code, not the other way round; the code is already tested.

- [ ] **Step 4: Commit**

```bash
git add deploy/openapi.yaml nextjs-app/scripts/check-contract.ts nextjs-app/package.json && git commit -m "docs: publish the /api/v1 contract and a live conformance check"
```

---

### Task 12: CI

**Files:** Create `.github/workflows/ci.yml`

- [ ] **Step 1: Write the workflow**

Create `.github/workflows/ci.yml` with path-filtered jobs: an `odoo` job (Postgres service container, install the addon, run `--test-tags /website_api`) and a `frontend` job (`tsc --noEmit`, `npm run lint`, `npm run build`), plus an `e2e` job that needs both.

Key points to encode in comments in the file itself:
- The Odoo job must check out Odoo 19 Community at a pinned ref; the addon is useless without it.
- `--test-enable` needs the server stopped, which is naturally true in CI.
- The e2e job needs `wkhtmltopdf` installed or the two portal PDF tests fail — they deliberately force a real render rather than accepting Odoo's HTML fallback.
- Path filters: `odoo-addon/**` → the Odoo job; `nextjs-app/**` → the frontend job; either → e2e and `check:contract`.

- [ ] **Step 2: Record that it is unvalidated**

No runner and no `actionlint` here. The workflow is unexecuted YAML. Say so in the commit message and in the DoD.

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/ci.yml && git commit -m "ci: path-filtered Odoo, frontend and e2e jobs (UNVALIDATED — no runner here)"
```

---

### Task 13: Deploy and secret-rotation runbooks

**Files:** Create `deploy/RUNBOOK.md`

- [ ] **Step 1: Write it**

Cover, in order:

1. **Prerequisites, both of them blocking.** A chart of accounts must be loaded (`odoo-addon/website_api/tools/load_chart_of_accounts.py`, idempotent) or no payment can post. `website_api.preview_secret` must match Next's `PREVIEW_SECRET` or draft previews fail closed with 503. Add the two 5b additions: `website_api.revalidate_url` / `revalidate_secret` must be set or the outbox fills without draining (it logs and waits, by design — it does not burn attempts), and `REDIS_URL` must be set for **both** `next build` and every `next start` if more than one Next instance runs.

2. **Expand/contract deploy order.** Additive Odoo changes first (`-u website_api`), then Next; removals only after every consumer has shipped. The `/api/v1` prefix is the compatibility boundary — a shape change is a new field, never a repurposed one.

3. **Zero-downtime `-u`.** Standby Odoo, upgrade it, health-check `/web/health`, cut the Nginx upstream over, retire the old one. **Fallback for the first release: a maintenance window with a 503 page.** Measure the migration on a production-sized database copy before committing to a window length — a long `-u` can exceed any "short" window.

4. **Secret rotation, three secrets, each with dual-value overlap.** The revalidate secret (`REVALIDATE_SECRET` + `REVALIDATE_SECRET_PREV`, both accepted during overlap, then drop prev); the PSP webhook secret (rotate in the PSP dashboard; the webhook verifies current + previous during the window); the Odoo↔Next internal key. All three are independent — one can rotate without touching the others.

   **Note the gap honestly:** `app/api/revalidate/route.ts` currently accepts exactly one secret. Dual-value acceptance is a code change, not just a runbook step. Either implement it here or record it as an open item — do not describe a rotation procedure the code cannot perform.

5. **Multi-worker sign-off** — the evidence from Task 8.

6. **What is NOT verified.** A short, blunt list: Nginx config unvalidated, systemd units unrun, CI unexecuted, deploy sequence never rehearsed. This section is the most useful part of the document for whoever deploys first.

- [ ] **Step 2: Commit**

```bash
git add deploy/RUNBOOK.md && git commit -m "docs: deploy, rotation and the explicit list of what is not verified"
```

---

### Task 14: Exit gate and documentation

- [ ] **Step 1: Full Odoo suite, single worker**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin -c odoo-ce.conf -u website_api --test-enable --test-tags /website_api --stop-after-init
```

- [ ] **Step 2: Cold-cache rebuild and full e2e, two workers**

The API gained shapes and the config changed, so the Data Cache must go.

```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && rm -rf .next/cache && npm run build
```
```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && python3 server/odoo-bin -c odoo-ce.conf --workers=2
```
```bash
cd "/Users/hacenemeziani/Documents/github/R & D/odoo_nextjs/nextjs-app" && lsof -ti :3100 | xargs kill 2>/dev/null; npm run test:e2e
```

Expected: every spec green under two workers. Fix anything that fails before the slice is done.

- [ ] **Step 3: Verify the database is clean**

```bash
cd /Users/hacenemeziani/Documents/github/odoo19 && lsof -ti :8069 | xargs kill 2>/dev/null; python3 server/odoo-bin shell -c odoo-ce.conf --no-http 2>/dev/null <<'PY'
Outbox = env['website_api.revalidation_outbox']
print('outbox pending :', Outbox.search_count([('state','=','pending')]))
print('outbox failed  :', Outbox.search_count([('state','=','failed')]))
print('login counters :', env['website_api.login_attempt'].search_count([]))
print('e2e users      :', env['res.users'].with_context(active_test=False).search_count([('login','like','e2e-%')]))
PY
```

A non-zero `failed` count is a real finding: read `last_error` before dismissing it. A backlog of `pending` rows means the cron did not run — check both cron records are `active`.

- [ ] **Step 4: Update CLAUDE.md**

Add a `### Productionize (Slice 5b)` subsection covering at minimum:
- `cacheHandler` singular vs `cacheHandlers` plural — the plural one never touches ISR.
- The outbox row is written **in** the business transaction; the HTTP call still happens strictly post-commit, from the cron. Explain why that does not contradict the locked rule.
- A partial unique index needs `tools.sql.create_index(where=..., unique=True)`; `models.Constraint` cannot express it.
- `ON CONFLICT DO NOTHING` for coalescing — an `IntegrityError` on a cache hint would poison a request transaction.
- The throttle now writes on its own cursor and commits independently.
- Revalidation latency went from milliseconds to up to one minute. That is the price of durability, and it is why the frontend TTL stays.
- A logging filter must be **total** — cron and startup log with no request in scope, and a filter that omits the attribute makes the formatter raise and the line vanish.

- [ ] **Step 5: Update the roadmap**

Mark 5b Done **with its verification caveats stated inline** — Phase A and B verified by test, Phase C reviewed but unexecuted. Do not write a bare "Done" that implies the same evidence as slices 0–5a.

- [ ] **Step 6: Commit**

```bash
git add CLAUDE.md docs/superpowers && git commit -m "docs: close Slice 5b and record what was and was not verified"
```

---

## Self-review

**Spec coverage.** §2's `odoo.conf` productionization and Nginx `/web/database/*` block → Task 9. Process/ops and health checks → Tasks 6, 10. Durable outbox → Tasks 1–3. Redis `cacheHandler` → Task 7. Observability → Task 5. Deploy choreography, CI, OpenAPI → Tasks 11–13. §7's multi-worker audit → Task 8. §9's DoD items are each traceable to a task; the one that **cannot** be met here — "the deploy runbook has been rehearsed once" — is recorded as unmet in Task 13 rather than silently checked off. §10's poison-row risk → Task 3's `_MAX_ATTEMPTS`; its retention risk → `vacuum()`.

**Not in this plan, deliberately:** portal writes, ticketing surfaces, and Kubernetes — all explicitly out of scope in spec §2.

**One gap found while writing, recorded rather than hidden:** the spec's secret-rotation procedure requires `/api/revalidate` to accept two secrets during the overlap window, and the current route accepts exactly one. Task 13 step 1 flags this as a code change, not a runbook step.

**Placeholders:** none. Every code step carries its code; every command carries its expected output. Task 11's `openapi.yaml` and Task 12's `ci.yml` are specified by content requirements rather than transcribed in full — both are long, mechanical, and derived from files already in the repo; the requirements name every path and job they must contain.

**Type consistency:** `enqueue`, `drain`, `vacuum`, `_post`, `_MAX_ATTEMPTS`, `_BATCH` and `_DONE_RETENTION_DAYS` are defined in Tasks 1 and 3 and referenced by exactly those names in the tests. `throttle.is_locked/record_failure/clear` keep their names and all gain `env` as the first argument, matched at all four `controllers/auth.py` call sites. The `cacheHandler` methods match the Next 16 API reference — `get(key, ctx)`, `set(key, data, ctx)`, `revalidateTag(tag)`, `resetRequestCache()`.

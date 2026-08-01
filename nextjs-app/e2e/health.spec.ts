import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

/**
 * The load-bearing property is that /api/health does NOT depend on Odoo.
 * A liveness probe that fails when its dependency fails makes Nginx pull
 * healthy Next instances out of the pool during an Odoo incident, turning a
 * degraded site into an offline one.
 *
 * Asserting only that it returns ok — or that it returns FAST — proves nothing
 * here, because Odoo is up during this suite and a route that proxied straight
 * to it would answer in a few milliseconds and pass. Two things close that:
 *
 *   1. a source-level guard, which deterministically catches the regression
 *      this comment exists to prevent (someone "improving" the probe by having
 *      it check Odoo connectivity);
 *   2. a manual run with Odoo stopped. MEASURED on 2026-08-01: with
 *      `lsof -ti :8069 | xargs kill`, GET /api/health still answered
 *      200 {"status":"ok"} while GET /api/v1/pages/home returned 500. That is
 *      the behaviour the probe exists for. It is not automated because every
 *      other spec in this suite needs Odoo running.
 */

test('Next liveness answers ok and is never cached', async ({ request }) => {
  const response = await request.get('/api/health');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  const body = await response.json();
  expect(body.status).toBe('ok');
  expect(body.ts).toBeTruthy();
});

test('Next liveness has no Odoo dependency in its source', async () => {
  const source = readFileSync(join(__dirname, '../app/api/health/route.ts'), 'utf8');
  // Not style policing: any of these would make the probe report Odoo's health
  // instead of its own, which is the specific bug it is designed to avoid.
  expect(source).not.toMatch(/from ['"].*lib\/odoo/);
  expect(source).not.toMatch(/\bfetch\s*\(/);
  expect(source).not.toMatch(/ODOO_API_BASE/);
});

test('Odoo liveness answers through the API prefix', async ({ request }) => {
  // Odoo ships /web/health itself (web/controllers/home.py:178, auth='none',
  // save_session=False). We do not reimplement it; we assert the shape Nginx
  // will be checking, through the exact-path rewrite in next.config.ts.
  const response = await request.get('/web/health');
  expect(response.status()).toBe(200);
  expect((await response.json()).status).toBe('pass');
});

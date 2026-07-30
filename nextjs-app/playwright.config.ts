import { defineConfig } from '@playwright/test';

// Port 3000 is the Next.js default and is frequently taken by another project's
// dev server. Binding elsewhere by default keeps the suite from silently testing
// somebody else's app; override with E2E_PORT if 3100 is busy too.
const PORT = Number(process.env.E2E_PORT ?? 3100);

/** Exported so the suite can aim Odoo's revalidation webhook at this exact port. */
export const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false, // tests mutate shared Odoo records
  workers: 1,
  reporter: 'list',
  use: { baseURL: BASE_URL, trace: 'on-first-retry' },
  webServer: {
    // ISR and revalidateTag are no-ops in `next dev`, so the suite must run
    // against a real production build or it proves nothing about caching.
    command: `npm run build && npm run start -- --port ${PORT}`,
    url: BASE_URL,
    timeout: 240_000,
    // Deliberately NOT reusing: a leftover server may be running a stale build
    // or, worse, a different app entirely, and the suite would test that instead.
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});

import type { NextConfig } from "next";

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? "http://127.0.0.1:8069";

const nextConfig: NextConfig = {
  // DEV ONLY (ignored by `next build`/`next start`): Next 16's dev server
  // refuses hydration assets to origins it does not know, so a page opened
  // via 127.0.0.1 or the LAN address renders but never hydrates - buttons
  // stay dead with no error. Odoo's website_api.allowed_origins must list
  // the same origins or mutations 403 as origin_rejected.
  allowedDevOrigins: ["127.0.0.1", "192.168.28.5"],
  /**
   * Opt in ONLY when REDIS_URL is set. A developer without Redis running must
   * still get a working `next dev`/`next build`, and silently falling back to
   * the per-process cache in production is exactly the failure this handler
   * exists to prevent — so the deploy checklist asserts the variable is set.
   *
   * `cacheMaxMemorySize: 0` disables the in-memory layer in FRONT of the
   * handler; without it an instance can still answer from its own memory after
   * another instance purged Redis, which is the bug this whole task is about.
   */
  ...(process.env.REDIS_URL
    ? {
        cacheHandler: require.resolve("./cache-handler.js"),
        cacheMaxMemorySize: 0,
      }
    : {}),
  /**
   * The client islands fetch /api/v1/* SAME-ORIGIN on purpose: that is the only
   * way the browser sends Odoo's session cookie, so record rules and the
   * customer's pricelist apply to the price and stock they see.
   *
   * In production Nginx already routes /api/v1/* to Odoo
   * (deploy/nginx.conf.example). This rewrite reproduces that hop whenever Next
   * is reached directly - `next dev` on 3100, `next start`, and the Playwright
   * suite, which runs a real build with no Nginx in front of it. Without it the
   * islands 404 against Next's own router.
   */
  async rewrites() {
    return [
      { source: "/api/v1/:path*", destination: `${ODOO_API_BASE}/api/v1/:path*` },
      // Product media. The catalog API serialises images as Odoo-served
      // /web/image/... paths (utils/catalog.py:_image_url); Nginx carves that
      // prefix out in production (deploy/nginx.conf.example:91) and this line
      // reproduces the hop for `next dev` / `next start` / Playwright, exactly
      // like the /api/v1 rewrite above.
      { source: "/web/image/:path*", destination: `${ODOO_API_BASE}/web/image/:path*` },
      // Odoo's OWN liveness endpoint (web/controllers/home.py:178 — auth='none',
      // save_session=False). Routed as an exact path, not a `/web/*` prefix: a
      // broad carve-out would expose the whole Odoo backoffice web client
      // through the storefront origin, which is a far bigger decision than a
      // health check needs.
      { source: "/web/health", destination: `${ODOO_API_BASE}/web/health` },
      // Odoo MODULE ASSETS. Blog covers and in-article images are authored in
      // the backoffice and reference Odoo's universal public asset convention,
      // /<addon>/static/... (e.g. /website_blog/static/src/img/cover_3.jpg).
      // Without this the images in every demo post 404.
      //
      // The `(?!_next)` is load-bearing: /_next/static/* would otherwise match
      // this pattern and proxy Next's OWN javascript and CSS to Odoo, breaking
      // the entire app. Rewrites run after filesystem routes, so ordering alone
      // would probably save us — but "probably" is not a good property for a
      // rule that takes the whole site down when it is wrong.
      {
        source: "/:module((?!_next)[a-zA-Z0-9_]+)/static/:path*",
        destination: `${ODOO_API_BASE}/:module/static/:path*`,
      },
    ];
  },
};

export default nextConfig;

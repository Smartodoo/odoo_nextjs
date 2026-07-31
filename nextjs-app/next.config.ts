import type { NextConfig } from "next";

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? "http://127.0.0.1:8069";

const nextConfig: NextConfig = {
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
    ];
  },
};

export default nextConfig;

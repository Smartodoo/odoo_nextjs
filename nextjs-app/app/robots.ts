import type { MetadataRoute } from 'next';

const SITE_URL = process.env.SITE_URL ?? 'http://127.0.0.1:3100';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // Never let crawlers into the API or personalised surfaces. /editor is
      // editor-only behind Odoo's record rules; keeping it out of the index
      // also keeps its URLs out of scrapers' link graphs.
      disallow: ['/api/', '/cart', '/checkout', '/account', '/editor'],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}

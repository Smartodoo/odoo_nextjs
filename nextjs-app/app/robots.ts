import type { MetadataRoute } from 'next';

const SITE_URL = process.env.SITE_URL ?? 'http://127.0.0.1:3100';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // Never let crawlers into the API or personalised surfaces.
      disallow: ['/api/', '/cart', '/checkout', '/account'],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}

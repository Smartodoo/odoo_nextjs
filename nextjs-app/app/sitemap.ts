import type { MetadataRoute } from 'next';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';
const SITE_URL = process.env.SITE_URL ?? 'http://127.0.0.1:3100';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const response = await fetch(`${ODOO_API_BASE}/api/v1/seo/sitemap`, {
    next: { tags: ['sitemap'], revalidate: 3600 },
  });
  const body = await response.json();
  const items = (body.data.items ?? []) as { path: string; lastmod: string | null }[];
  return [
    { url: `${SITE_URL}/shop`, changeFrequency: 'daily', priority: 0.8 },
    ...items.map((item) => ({
      url: `${SITE_URL}${item.path}`,
      lastModified: item.lastmod ? new Date(item.lastmod) : undefined,
    })),
  ];
}

import { odooFetch } from '@/lib/odoo';

/**
 * Read-only projections of the blog and event APIs.
 *
 * Everything here is ANONYMOUS and cacheable on purpose: these fetchers never
 * pass `forwardSession`, so one visitor's response is safe to hand to the next.
 * The per-visitor and live-moving parts (seat counts, registration) belong to
 * the islands, which call Odoo from the browser with the session cookie.
 */

export type BlogListItem = {
  id: number; name: string; slug: string; subtitle: string; teaser: string;
  author_name: string; post_date: string | null;
  blog: { id: number; name: string } | null;
  tags: { id: number; name: string }[];
  cover_image: string;
};
export type BlogPost = BlogListItem & {
  content: string;
  seo: { title: string; description: string; og_image: string };
};
export type EventListItem = {
  id: number; name: string; slug: string; subtitle: string;
  date_begin: string; date_end: string; date_tz: string;
  address: string; country: string; organizer: string;
  tags: { id: number; name: string }[]; is_multi_slots: boolean;
};
export type EventTicket = {
  id: number; name: string; description: string; price: number | null;
  start_sale_datetime: string | null; end_sale_datetime: string | null;
};
export type EventSlot = {
  id: number;
  /** Odoo's own formatted "date, start - end" label — display it verbatim. */
  display_name: string;
  start_datetime: string; end_datetime: string;
};
export type EventDetail = EventListItem & {
  description: string;
  tickets: EventTicket[];
  /** Present only when is_multi_slots; already filtered to OPEN slots. */
  slots?: EventSlot[];
};

export const contentRevalidate = 3600;

export function listPosts() {
  return odooFetch<{ items: BlogListItem[] }>(
    '/api/v1/blog/posts?limit=24',
    { tags: ['blog-list'], revalidate: contentRevalidate });
}

export function idFromSlug(slug: string): number | null {
  const match = /-(\d+)$/.exec(slug);
  return match ? Number(match[1]) : null;
}

export function getPost(slug: string, id: number) {
  return odooFetch<BlogPost>(
    `/api/v1/blog/posts/${encodeURIComponent(slug)}`,
    { tags: [`blog-post:${id}`], revalidate: contentRevalidate });
}

export function listEvents() {
  return odooFetch<{ items: EventListItem[] }>(
    '/api/v1/events?limit=24',
    { tags: ['event-list'], revalidate: contentRevalidate });
}

export function getEvent(slug: string, id: number) {
  return odooFetch<EventDetail>(
    `/api/v1/events/${encodeURIComponent(slug)}`,
    { tags: [`event:${id}`], revalidate: contentRevalidate });
}

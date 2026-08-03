/**
 * Shared ISR cache so N Next.js instances see one revalidation.
 *
 * This is `cacheHandler` (SINGULAR). Next 16 also has `cacheHandlers` (plural),
 * which serves 'use cache' directives and explicitly does NOT handle ISR
 * (next/dist/docs/.../cacheHandlers.md:14). Our revalidate webhook drives ISR,
 * so the plural one would be a handler that is never called — and a stale-read
 * bug that looks fixed.
 *
 * TWO THINGS HERE ARE NOT OPTIONAL, and both were found by watching a purge
 * fail rather than by reading the API reference:
 *
 * 1. **A page's cache tags do NOT arrive in `ctx.tags`.** For FETCH entries
 *    they do; for APP_PAGE / APP_ROUTE / PAGES they arrive inside the entry
 *    itself, as the comma-separated `x-next-cache-tags` response header
 *    (file-system-cache.js:216-222). A handler that reads only `ctx.tags`
 *    stores every page with an EMPTY tag list, so `revalidateTag` finds
 *    nothing to purge and the page is served from cache forever. Measured:
 *    renaming a product, purging `product-list`, then re-reading /shop
 *    returned the old name with `get /shop kind=APP_PAGE hit=true`.
 *
 * 2. **Deleting tagged keys is not sufficient on its own.** An entry written
 *    before this handler ever saw the tag — or written by another instance
 *    mid-purge — is not in the set. Next's own model is a per-tag expiry
 *    TIMESTAMP compared against the entry's lastModified
 *    (tags-manifest.external.js:28-42), which invalidates those too. We keep
 *    both: the sets make the common purge O(tagged entries), the timestamps
 *    make it correct.
 *
 * Every Redis failure degrades to a MISS, never to an error. A cache outage
 * must make the site slow, not broken — Next will simply re-render.
 */

// This file is resolved by Next OUTSIDE the bundle (next.config.ts
// require.resolve) and must stay CommonJS; ESM here breaks the cacheHandler
// contract. The disable below must stay on ONE line of its own: a wrapped
// directive only covers the line after its first comment line, and any
// comment containing the directive keyword is itself parsed as one.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createClient } = require('redis');

const PREFIX = process.env.ISR_CACHE_PREFIX || 'isr';
const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

// next/dist/lib/constants.js:275. Hard-coded rather than imported: this file is
// resolved outside the bundle, so it cannot reach into Next's internals.
const CACHE_TAGS_HEADER = 'x-next-cache-tags';

let clientPromise = null;

function connect() {
  if (!clientPromise) {
    const client = createClient({ url });
    // An 'error' listener is mandatory: node-redis emits 'error' on a dropped
    // connection and an unhandled 'error' event takes the whole process down.
    client.on('error', (error) => report('connection', error));
    clientPromise = client
      .connect()
      .then(() => client)
      .catch((error) => {
        clientPromise = null;
        throw error;
      });
  }
  return clientPromise;
}

function report(op, error, extra = {}) {
  console.error(
    JSON.stringify({ level: 'error', scope: 'isr-cache', op, message: String(error), ...extra }),
  );
}

/**
 * Next's cache entries carry Buffers (RSC payloads, route-handler bodies,
 * optimized images). Buffer.toJSON() serialises to {type:'Buffer',data:[...]},
 * but JSON.parse hands that back as a PLAIN OBJECT — so a naive round-trip
 * returns something that is no longer a Buffer and the entry is silently
 * corrupt on the way out. This reviver restores it.
 */
function reviver(_key, value) {
  if (
    value !== null &&
    typeof value === 'object' &&
    value.type === 'Buffer' &&
    Array.isArray(value.data)
  ) {
    return Buffer.from(value.data);
  }
  return value;
}

/** Union of the fetch-cache tags and the tags a page carries in its headers. */
function tagsOf(data, ctx) {
  const tags = new Set(ctx?.tags ?? []);
  const header = data?.headers?.[CACHE_TAGS_HEADER];
  if (typeof header === 'string') {
    for (const tag of header.split(',')) {
      const trimmed = tag.trim();
      if (trimmed) tags.add(trimmed);
    }
  }
  return [...tags];
}

const entryKey = (key) => `${PREFIX}:entry:${key}`;
const tagKey = (tag) => `${PREFIX}:tag:${tag}`;
const tagExpiryKey = (tag) => `${PREFIX}:tagexp:${tag}`;

module.exports = class RedisCacheHandler {
  constructor(options) {
    this.options = options;
  }

  async get(key, ctx) {
    try {
      const client = await connect();
      const raw = await client.get(entryKey(key));
      if (!raw) return null;

      const entry = JSON.parse(raw, reviver);
      const tags = new Set([...(entry.tags ?? []), ...(ctx?.tags ?? []), ...(ctx?.softTags ?? [])]);
      if (tags.size) {
        const expiries = await client.mGet([...tags].map(tagExpiryKey));
        const invalidated = expiries.some(
          (value) => value !== null && Number(value) > (entry.lastModified ?? 0),
        );
        // Return a MISS, not stale data: an ERP unpublish has to bite on the
        // next request, not after a background regeneration two requests later.
        if (invalidated) return null;
      }
      return entry;
    } catch (error) {
      report('get', error);
      return null;
    }
  }

  async set(key, data, ctx) {
    try {
      const client = await connect();
      const tags = tagsOf(data, ctx);
      const payload = JSON.stringify({ value: data, lastModified: Date.now(), tags });
      const multi = client.multi().set(entryKey(key), payload);
      for (const tag of tags) multi.sAdd(tagKey(tag), key);
      await multi.exec();
    } catch (error) {
      report('set', error);
    }
  }

  async revalidateTag(tags) {
    const list = (Array.isArray(tags) ? tags : [tags]).filter(Boolean);
    if (!list.length) return;
    try {
      const client = await connect();
      const now = Date.now();
      for (const tag of list) {
        const keys = await client.sMembers(tagKey(tag));
        const multi = client.multi();
        if (keys.length) multi.del(keys.map(entryKey));
        multi.del(tagKey(tag));
        // Outlives the entries it just deleted, so an entry written before
        // this handler learned the tag is invalidated on read as well.
        multi.set(tagExpiryKey(tag), String(now));
        await multi.exec();
      }
    } catch (error) {
      // Louder than a get/set failure: a dropped purge means every instance
      // keeps serving content the ERP has already changed, and nothing else
      // will notice until the TTL expires.
      report('revalidateTag', error, { tags: list });
    }
  }

  resetRequestCache() {}
};

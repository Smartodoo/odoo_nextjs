import Link from 'next/link';
import { formatMoney } from '@/lib/money';
import { odooFetch } from '@/lib/odoo';
import type { BlockProps } from '@/lib/blocks';

type ProductListItem = {
  id: number;
  name: string;
  slug: string;
  list_price: number;
  currency: string;
  image: string;
};

/**
 * The one block that talks to the ERP. It reuses the anonymous catalog list
 * the shop page already caches (`product-list` tag), so a composed page stays
 * ISR-safe: no session, no per-customer pricing, only the public list price
 * formatted for display — no arithmetic.
 */
export default async function ProductGrid(props: BlockProps<'product_grid'>) {
  const params = new URLSearchParams({ limit: String(props.limit) });
  if (props.category_id) params.set('category_id', String(props.category_id));

  let items: ProductListItem[] = [];
  try {
    const body = await odooFetch<{ items: ProductListItem[] }>(
      `/api/v1/catalog/products?${params}`,
      { tags: ['product-list'], revalidate: 3600 },
    );
    // Shape-check rather than trust: a 200 whose body lacks `items` would
    // otherwise reach `items.length` below as undefined and throw OUTSIDE
    // this try, 500-ing the whole composed page — the exact outcome the
    // catch exists to prevent.
    if (!Array.isArray(body?.items)) return null;
    items = body.items;
  } catch {
    // An ERP hiccup must not 500 a composed page — the rest of the page is
    // still perfectly renderable without this section.
    return null;
  }
  if (items.length === 0) return null;

  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div
          className={`mb-10 flex items-baseline gap-4 ${
            props.title ? 'justify-between' : 'justify-end'
          }`}
        >
          {props.title && (
            <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">{props.title}</h2>
          )}
          <Link
            href="/shop"
            prefetch={false}
            className="shrink-0 text-sm font-medium text-neutral-600 underline-offset-4 hover:text-neutral-900 hover:underline dark:text-neutral-400 dark:hover:text-neutral-100"
          >
            All products
          </Link>
        </div>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-3 sm:gap-x-6 lg:grid-cols-4">
          {items.map((product) => (
            <li key={product.id} className="group">
              <Link href={`/shop/${product.slug}`} className="block">
                <div className="aspect-square overflow-hidden rounded-xl bg-neutral-100 dark:bg-neutral-900">
                  {/* Plain <img>: same reasoning as the shop page — the Odoo
                      URL already picks its variant and cache-busts on write. */}
                  <img
                    src={product.image}
                    alt={product.name}
                    loading="lazy"
                    className="h-full w-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-105"
                  />
                </div>
                <h3 className="mt-4 text-sm font-medium group-hover:underline group-hover:underline-offset-4">
                  {product.name}
                </h3>
                {/* Anonymous list price only — the shared cache stays anonymous. */}
                <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
                  {formatMoney(product.list_price, product.currency)}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

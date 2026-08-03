import Link from 'next/link';
import { formatMoney } from '@/lib/money';
import { odooFetch } from '@/lib/odoo';

type ProductListItem = {
  id: number; name: string; slug: string; list_price: number; image: string;
  currency: string;
};

export const revalidate = 3600;

export default async function ShopPage() {
  const { items } = await odooFetch<{ items: ProductListItem[] }>(
    '/api/v1/catalog/products?limit=24',
    { tags: ['product-list'], revalidate },
  );

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <header className="mb-10 flex items-end justify-between border-b border-hairline pb-8">
        <div>
          <p className="kicker mb-3">The catalog</p>
          <h1 className="text-4xl font-medium tracking-tight" style={{ color: 'var(--o-cc1-headings)' }}>Shop</h1>
        </div>
        <p className="kicker">
          {items.length} {items.length === 1 ? 'product' : 'products'}
        </p>
      </header>

      {items.length === 0 ? (
        <p className="py-24 text-center opacity-60">
          No products yet — publish one in Odoo and it appears here.
        </p>
      ) : (
        <ul
          className="grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-3 sm:gap-x-6 lg:grid-cols-4"
          data-testid="product-grid"
        >
          {items.map((product) => (
            <li key={product.id} className="group">
              <Link href={`/shop/${product.slug}`} className="block">
                <div className="aspect-square overflow-hidden rounded-xl bg-surface" style={{ color: 'var(--o-cc2-text)' }}>
                  {/*
                    Plain <img>, not next/image: the src is an Odoo-served
                    /web/image/... URL that already picks its variant server-side
                    (image_512) and cache-busts on write_date, so the optimizer
                    would only add a second cache with a second invalidation
                    problem in front of one that already works.
                  */}
                  <img
                    src={product.image}
                    alt={product.name}
                    loading="lazy"
                    className="h-full w-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-105"
                  />
                </div>
                <h2 className="mt-4 font-heading text-sm font-medium group-hover:underline group-hover:underline-offset-4">
                  {product.name}
                </h2>
                {/* Anonymous list price only - the shared cache must stay anonymous. */}
                <p className="kicker mt-1">
                  {formatMoney(product.list_price, product.currency)}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

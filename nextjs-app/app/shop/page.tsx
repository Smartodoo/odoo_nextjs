import Link from 'next/link';
import { odooFetch } from '@/lib/odoo';

type ProductListItem = {
  id: number; name: string; slug: string; list_price: number; image: string;
};

export const revalidate = 3600;

export default async function ShopPage() {
  const { items } = await odooFetch<{ items: ProductListItem[] }>(
    '/api/v1/catalog/products?limit=24',
    { tags: ['product-list'], revalidate },
  );

  return (
    <main className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="mb-6 text-3xl font-bold">Shop</h1>
      <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3" data-testid="product-grid">
        {items.map((product) => (
          <li key={product.id} className="rounded border p-4">
            <Link href={`/shop/${product.slug}`}>
              <h2 className="font-semibold">{product.name}</h2>
              {/* Anonymous list price only - the shared cache must stay anonymous. */}
              <p className="mt-2 text-gray-700">{product.list_price.toFixed(2)}</p>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { jsonLdScript } from '@/lib/jsonLd';
import { odooFetch, OdooApiError } from '@/lib/odoo';
import AddToCartIsland from '@/components/AddToCartIsland';
import PriceIsland from '@/components/PriceIsland';
import StockIsland from '@/components/StockIsland';

type ProductDetail = {
  id: number; name: string; sku: string | null; description: string | null;
  list_price: number; currency: string; image: string;
  seo: { title: string; description: string | null; og_image: string | null };
  // product_id is the product.product VARIANT, which is what the cart takes;
  // `id` above is the product.template. Mixing them up adds the wrong record.
  default_combination: { product_id: number | null; price: number | null };
};

export const revalidate = 3600;

// The slug carries a trailing id (e.g. "blue-office-chair-373"), which is what
// the API resolves by. Keeping the words in the URL is what makes it a good slug.
function productIdFromSlug(slug: string): number | null {
  const id = Number(slug.split('-').pop());
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function loadProduct(slug: string): Promise<ProductDetail> {
  const id = productIdFromSlug(slug);
  if (id === null) notFound();
  try {
    return await odooFetch<ProductDetail>(`/api/v1/catalog/products/${id}`, {
      tags: [`product:${id}`], revalidate,
    });
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }
}

export async function generateMetadata(
  { params }: { params: Promise<{ slug: string }> },
): Promise<Metadata> {
  const { slug } = await params;
  const product = await loadProduct(slug);
  return {
    title: product.seo.title,
    description: product.seo.description ?? undefined,
    openGraph: { images: product.seo.og_image ? [product.seo.og_image] : undefined },
  };
}

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const product = await loadProduct(slug);

  // JSON-LD uses the ANONYMOUS list price so structured data always matches the
  // cacheable render. Emitting a personalised price here would misreport offers.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description: product.description ?? undefined,
    sku: product.sku ?? undefined,
    offers: {
      '@type': 'Offer',
      price: product.list_price,
      priceCurrency: product.currency,
      availability: 'https://schema.org/InStock',
    },
  };

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6">
      {/* jsonLdScript, never JSON.stringify: a product NAMED "</script>..."
          would otherwise close this element and run as HTML. */}
      <script type="application/ld+json"
              dangerouslySetInnerHTML={{ __html: jsonLdScript(jsonLd) }} />
      <div className="grid gap-10 md:grid-cols-2">
        <div className="overflow-hidden rounded-2xl border border-hairline"
          style={{ backgroundColor: 'var(--o-cc2-bg)' }}>
          {/* Plain <img>, same as ProductGrid: the src is Odoo's own
              /web/image path (proxied by the rewrite), which next/image
              cannot optimise without a remote-pattern carve-out. */}
          <img
            src={product.image}
            alt={product.name}
            className="aspect-square w-full object-contain p-6"
            data-testid="product-image"
          />
        </div>
        <div>
          <h1 className="text-3xl font-medium tracking-tight sm:text-4xl" data-testid="product-name">{product.name}</h1>
          {product.description ? <p className="mt-4 opacity-70">{product.description}</p> : null}
          <div className="mt-8 border-t border-hairline pt-6">
            <PriceIsland
              productId={product.id}
              fallback={product.list_price}
              fallbackCurrency={product.currency}
            />
            <StockIsland productId={product.id} />
            {product.default_combination.product_id ? (
              <AddToCartIsland productId={product.default_combination.product_id} />
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}

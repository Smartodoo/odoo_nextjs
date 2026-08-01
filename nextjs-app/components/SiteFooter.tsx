import Link from 'next/link';

const COLUMNS = [
  { heading: 'Store', links: [['Shop', '/shop'], ['Cart', '/cart']] },
  { heading: 'Discover', links: [['Blog', '/blog'], ['Events', '/events']] },
  // No /checkout link: it is force-dynamic and per-customer, so from every
  // page in the site it lands the visitor on an empty-cart flow. Checkout is
  // reached FROM the cart, which is linked above.
  { heading: 'Account', links: [['Sign in', '/login'], ['Your orders', '/account/orders']] },
] as const;

/**
 * Global chrome, so every <Link> carries prefetch={false}: a layout link sits
 * in the viewport of EVERY page, and its RSC prefetch never settles — which
 * hangs any spec waiting on `networkidle`.
 */
export default function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-neutral-200 py-14 dark:border-neutral-800">
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-8 px-4 sm:grid-cols-4 sm:px-6 lg:px-8">
        <div className="col-span-2 sm:col-span-1">
          <p className="text-lg font-semibold tracking-tight">Shop</p>
          <p className="mt-2 max-w-xs text-sm text-neutral-500 dark:text-neutral-400">
            Catalog, checkout and content on one stack — Odoo as the engine,
            Next.js on top.
          </p>
        </div>
        {COLUMNS.map((column) => (
          <div key={column.heading}>
            <p className="text-sm font-semibold">{column.heading}</p>
            <ul className="mt-3 space-y-2">
              {column.links.map(([label, href]) => (
                <li key={href}>
                  <Link
                    href={href}
                    prefetch={false}
                    className="text-sm text-neutral-600 transition hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
                  >
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-12 max-w-7xl border-t border-neutral-200 px-4 pt-6 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400 sm:px-6 lg:px-8">
        © {new Date().getFullYear()} Shop. Powered by Odoo and Next.js.
      </div>
    </footer>
  );
}

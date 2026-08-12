import Link from 'next/link';

const COLUMNS = [
  { heading: 'Expertise', links: [['Services', '/services'], ['Industries', '/industries'], ['Projects', '/projects'], ['What is ERP?', '/what-is-erp']] },
  { heading: 'Company', links: [['About us', '/about-us'], ['Careers', '/careers'], ['Contact', '/contact']] },
  { heading: 'Store', links: [['Shop', '/shop'], ['Cart', '/cart']] },
  { heading: 'Discover', links: [['Blog', '/blog'], ['Events', '/events']] },
  // No /checkout link: it is force-dynamic and per-customer, so from every
  // page it lands the visitor on an empty-cart flow. Checkout is reached FROM
  // the cart, which is linked above.
  { heading: 'Account', links: [['Sign in', '/login'], ['Your orders', '/account/orders']] },
] as const;

/**
 * Site footer. One design now (the v1 footer variants lived on the dropped
 * `layout` token). Surfaced on the theme's muted band with a hairline rule.
 *
 * Global chrome, so every <Link> carries prefetch={false}: a layout link sits
 * in the viewport of EVERY page, and its RSC prefetch never settles.
 */
export default function SiteFooter() {
  const copyright = `© ${new Date().getFullYear()} Shop. Powered by Odoo and Next.js.`;
  return (
    <footer className="surface-muted mt-auto border-t border-hairline py-16" data-testid="site-footer">
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-8 px-4 sm:grid-cols-3 lg:grid-cols-6 sm:px-6 lg:px-8">
        <div className="col-span-2 sm:col-span-1">
          <p className="font-heading text-lg font-medium tracking-tight">Shop</p>
          <p className="mt-2 max-w-xs text-sm text-muted-foreground">
            Catalog, checkout and content on one stack — Odoo as the engine,
            Next.js on top.
          </p>
        </div>
        {COLUMNS.map((column) => (
          <div key={column.heading}>
            <p className="kicker">{column.heading}</p>
            <ul className="mt-4 space-y-2.5">
              {column.links.map(([label, href]) => (
                <li key={href}>
                  <Link href={href} prefetch={false}
                    className="link-editorial text-sm opacity-80 hover:opacity-100">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-12 max-w-7xl border-t border-hairline px-4 pt-6 text-xs text-muted-foreground sm:px-6 lg:px-8">
        {copyright}
      </div>
    </footer>
  );
}

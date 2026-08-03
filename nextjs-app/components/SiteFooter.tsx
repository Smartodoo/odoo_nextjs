import Link from 'next/link';

import type { ThemeTokens } from '@/lib/theme';

const COLUMNS = [
  { heading: 'Expertise', links: [['Services', '/services'], ['Industries', '/industries'], ['Projects', '/projects'], ['What is ERP?', '/what-is-erp']] },
  { heading: 'Company', links: [['About us', '/about-us'], ['Careers', '/careers'], ['Contact', '/contact']] },
  { heading: 'Store', links: [['Shop', '/shop'], ['Cart', '/cart']] },
  { heading: 'Discover', links: [['Blog', '/blog'], ['Events', '/events']] },
  // No /checkout link: it is force-dynamic and per-customer, so from every
  // page in the site it lands the visitor on an empty-cart flow. Checkout is
  // reached FROM the cart, which is linked above.
  { heading: 'Account', links: [['Sign in', '/login'], ['Your orders', '/account/orders']] },
] as const;

const FLAT_LINKS: readonly (readonly [string, string])[] =
  COLUMNS.flatMap((column): readonly (readonly [string, string])[] => column.links);

/**
 * The three footer variants (spec: Odoo's descriptive / centered / minimal
 * footer templates), styled from the theme's footer colour combination.
 *
 * Global chrome, so every <Link> carries prefetch={false}: a layout link sits
 * in the viewport of EVERY page, and its RSC prefetch never settles — which
 * hangs any spec waiting on `networkidle`.
 */
export default function SiteFooter({ tokens }: { tokens: ThemeTokens }) {
  const cc = tokens.layout.footer_cc;
  const style = {
    backgroundColor: `var(--o-cc${cc}-bg)`,
    color: `var(--o-cc${cc}-text)`,
  } as React.CSSProperties;
  const variant = tokens.layout.footer;
  const copyright = `© ${new Date().getFullYear()} Shop. Powered by Odoo and Next.js.`;

  if (variant === 'centered') {
    return (
      <footer className="mt-auto border-t border-hairline py-12" style={style} data-testid="site-footer" data-variant="centered">
        <div className="mx-auto flex max-w-7xl flex-col items-center gap-6 px-4 text-center sm:px-6 lg:px-8">
          <p className="font-heading text-lg font-medium tracking-tight">Shop</p>
          <nav className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
            {FLAT_LINKS.map(([label, href]) => (
              <Link key={href} href={href} prefetch={false}
                className="link-editorial text-sm opacity-80 hover:opacity-100">
                {label}
              </Link>
            ))}
          </nav>
          <p className="text-xs opacity-70">{copyright}</p>
        </div>
      </footer>
    );
  }
  if (variant === 'minimal') {
    return (
      <footer className="mt-auto border-t border-hairline py-6" style={style} data-testid="site-footer" data-variant="minimal">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-4 sm:flex-row sm:px-6 lg:px-8">
          <p className="text-xs opacity-70">{copyright}</p>
          <nav className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {FLAT_LINKS.map(([label, href]) => (
              <Link key={href} href={href} prefetch={false}
                className="link-editorial text-xs opacity-80 hover:opacity-100">
                {label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    );
  }
  return (
    <footer className="mt-auto border-t border-hairline py-16" style={style} data-testid="site-footer" data-variant="descriptive">
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-8 px-4 sm:grid-cols-3 lg:grid-cols-6 sm:px-6 lg:px-8">
        <div className="col-span-2 sm:col-span-1">
          <p className="font-heading text-lg font-medium tracking-tight">Shop</p>
          <p className="mt-2 max-w-xs text-sm opacity-70">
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
                  <Link
                    href={href}
                    prefetch={false}
                    className="link-editorial text-sm opacity-80 hover:opacity-100"
                  >
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto mt-12 max-w-7xl border-t border-hairline px-4 pt-6 text-xs opacity-70 sm:px-6 lg:px-8">
        {copyright}
      </div>
    </footer>
  );
}

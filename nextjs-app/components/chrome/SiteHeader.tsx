import Link from 'next/link';

import AccountLink from '@/components/AccountLink';
import DarkModeToggle from '@/components/DarkModeToggle';
import MiniCart from '@/components/MiniCart';

/**
 * Site header. One design now (the v1 header/footer variants lived on the
 * dropped `layout` token). Surfaced on the theme background with a hairline
 * rule; the dark-mode toggle sits at the end of the nav.
 *
 * All links keep prefetch={false} — a layout <Link> is in every page's
 * viewport and a prefetching one hangs `networkidle` (the CLAUDE.md gotcha).
 */
const NAV = [
  { href: '/services', label: 'Services', testid: 'nav-services' },
  { href: '/industries', label: 'Industries', testid: 'nav-industries' },
  { href: '/projects', label: 'Projects', testid: 'nav-projects' },
  { href: '/shop', label: 'Products', testid: 'nav-shop' },
  { href: '/blog', label: 'Blog', testid: 'nav-blog' },
  { href: '/events', label: 'Events', testid: 'nav-events' },
  { href: '/about-us', label: 'About', testid: 'nav-about' },
  { href: '/contact', label: 'Contact', testid: 'nav-contact' },
] as const;

export default function SiteHeader() {
  return (
    <header
      className="surface-base sticky top-0 z-40 border-b border-hairline bg-background/80 backdrop-blur"
      data-testid="site-header"
    >
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        <Link href="/" prefetch={false} className="font-heading text-lg font-medium tracking-tight">Shop</Link>
        <nav className="flex items-center gap-5 sm:gap-7">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href} prefetch={false}
              className="text-xs font-semibold uppercase tracking-[0.14em] opacity-70 transition hover:opacity-100"
              data-testid={item.testid}>
              {item.label}
            </Link>
          ))}
          <MiniCart />
          <AccountLink />
          <DarkModeToggle />
        </nav>
      </div>
    </header>
  );
}

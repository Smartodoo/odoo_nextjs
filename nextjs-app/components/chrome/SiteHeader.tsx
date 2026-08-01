import Link from 'next/link';

import MiniCart from '@/components/MiniCart';
import type { ThemeTokens } from '@/lib/theme';

/**
 * The three header variants (spec: modelled on Odoo's template_header_default
 * / _boxed-centered / _minimal). All links keep prefetch={false} — layout
 * links are in every page's viewport and a prefetching one hangs networkidle
 * (the CLAUDE.md gotcha); that rule applies to every variant equally.
 */

const NAV = [
  { href: '/shop', label: 'Products', testid: 'nav-shop' },
  { href: '/blog', label: 'Blog', testid: 'nav-blog' },
  { href: '/events', label: 'Events', testid: 'nav-events' },
] as const;

function NavLinks({ className }: { className?: string }) {
  return (
    <>
      {NAV.map((item) => (
        <Link key={item.href} href={item.href} prefetch={false}
          className={className ?? 'opacity-80 transition hover:opacity-100'}
          data-testid={item.testid}>
          {item.label}
        </Link>
      ))}
    </>
  );
}

export default function SiteHeader({ tokens }: { tokens: ThemeTokens }) {
  const cc = tokens.layout.menu_cc;
  const style = {
    backgroundColor: `var(--o-cc${cc}-bg)`,
    color: `var(--o-cc${cc}-text)`,
  } as React.CSSProperties;
  const variant = tokens.layout.header;

  if (variant === 'centered') {
    return (
      <header className="sticky top-0 z-40 border-b border-black/10" style={style} data-testid="site-header" data-variant="centered">
        <div className="mx-auto flex w-full max-w-7xl flex-col items-center gap-2 px-4 py-3.5">
          <Link href="/" prefetch={false} className="text-lg font-semibold tracking-tight">Shop</Link>
          <nav className="flex items-center gap-6 text-sm">
            <NavLinks />
            <MiniCart />
            <Link href="/login" prefetch={false} data-testid="nav-login">Sign in</Link>
          </nav>
        </div>
      </header>
    );
  }
  if (variant === 'minimal') {
    return (
      <header className="sticky top-0 z-40" style={style} data-testid="site-header" data-variant="minimal">
        <div className="mx-auto flex w-full max-w-7xl items-center justify-between px-4 py-2 text-sm">
          <Link href="/" prefetch={false} className="font-semibold">Shop</Link>
          <nav className="flex items-center gap-4">
            <NavLinks />
            <MiniCart />
            <Link href="/login" prefetch={false} data-testid="nav-login">Sign in</Link>
          </nav>
        </div>
      </header>
    );
  }
  return (
    <header className="sticky top-0 z-40 border-b border-black/10 backdrop-blur" style={style} data-testid="site-header" data-variant="default">
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
        <Link href="/" prefetch={false} className="text-lg font-semibold tracking-tight">Shop</Link>
        <nav className="flex items-center gap-4 text-sm sm:gap-6">
          <NavLinks />
          <MiniCart />
          <Link href="/login" prefetch={false} data-testid="nav-login">Sign in</Link>
        </nav>
      </div>
    </header>
  );
}

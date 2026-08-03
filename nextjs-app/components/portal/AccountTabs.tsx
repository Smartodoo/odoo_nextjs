'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * The account section tabs. Client-side only because the active state needs
 * the pathname; the links themselves keep prefetch={false} — persistent
 * chrome, the networkidle gotcha.
 */
const TABS = [
  { href: '/account/orders', label: 'Orders' },
  { href: '/account/quotations', label: 'Quotations' },
  { href: '/account/invoices', label: 'Invoices' },
];

export default function AccountTabs() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 border-b border-hairline" data-testid="account-tabs">
      {TABS.map((tab) => {
        const active = pathname?.startsWith(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            prefetch={false}
            className={`-mb-px border-b-2 px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.14em] transition ${
              active
                ? 'border-current font-medium'
                : 'border-transparent opacity-60 hover:opacity-100'
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

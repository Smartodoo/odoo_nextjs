import Link from 'next/link';

/**
 * force-dynamic on the whole /account subtree.
 *
 * `forwardSession: true` already sets cache: 'no-store' on each fetch, which
 * opts these routes out of static generation. This is the belt to that
 * braces: a future page that renders WITHOUT fetching — an empty state, an
 * error boundary — would otherwise be prerendered once and served to every
 * customer.
 */
export const dynamic = 'force-dynamic';

const TABS = [
  { href: '/account/orders', label: 'Orders' },
  { href: '/account/quotations', label: 'Quotations' },
  { href: '/account/invoices', label: 'Invoices' },
];

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <main
      data-testid="account-shell"
      style={{ maxWidth: 960, margin: '0 auto', padding: '2rem 1rem' }}
    >
      <h1>Your account</h1>
      <nav style={{ display: 'flex', gap: '1rem', margin: '1rem 0 2rem' }}>
        {TABS.map((tab) => (
          // prefetch={false}: these links sit in persistent chrome, and a
          // prefetching <Link> there fires RSC requests that never settle,
          // which hangs any Playwright wait on networkidle.
          <Link key={tab.href} href={tab.href} prefetch={false}>
            {tab.label}
          </Link>
        ))}
      </nav>
      {children}
    </main>
  );
}

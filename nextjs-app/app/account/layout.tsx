import AccountTabs from '../../components/portal/AccountTabs';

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

export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <main data-testid="account-shell" className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
      <p className="kicker mb-2">Your account</p>
      <h1 className="text-3xl font-medium tracking-tight">Orders &amp; documents</h1>
      <div className="mt-6">
        <AccountTabs />
      </div>
      <div className="mt-8">{children}</div>
    </main>
  );
}

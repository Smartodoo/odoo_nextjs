import Link from 'next/link';

import ConfirmationPoller from '@/components/checkout/ConfirmationPoller';

export const dynamic = 'force-dynamic'; // never ISR: fully per-customer

export const metadata = { title: 'Order confirmation' };

/**
 * Only `ref` is read. `redirect_status` and every other parameter the PSP
 * appends on its return redirect are deliberately ignored — the poller asks
 * Odoo what actually happened.
 */
export default async function ConfirmationPage({
  searchParams,
}: {
  searchParams: Promise<{ ref?: string | string[] }>;
}) {
  const params = await searchParams;
  const ref = typeof params.ref === 'string' ? params.ref : '';

  return (
    <main className="mx-auto max-w-3xl p-8">
      {ref ? (
        <ConfirmationPoller orderRef={ref} />
      ) : (
        <div data-testid="confirmation-missing-ref">
          <h1 className="mb-2 text-2xl font-semibold">Order confirmation</h1>
          <p>
            No order reference was provided.{' '}
            <Link href="/shop" className="underline">Continue shopping</Link>
          </p>
        </div>
      )}
    </main>
  );
}

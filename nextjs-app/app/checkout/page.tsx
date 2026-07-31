import CheckoutFlow from '@/components/checkout/CheckoutFlow';

export const dynamic = 'force-dynamic'; // never ISR: fully per-customer

export const metadata = { title: 'Checkout' };

export default function CheckoutPage() {
  return (
    <main className="mx-auto max-w-5xl p-8">
      <h1 className="mb-6 text-2xl font-semibold">Checkout</h1>
      <CheckoutFlow />
    </main>
  );
}

import CartContents from '@/components/CartContents';

/**
 * Static shell + client island. The chrome has no per-user data so it can be
 * prerendered; the contents are personal and must never be baked in.
 */
export const metadata = { title: 'Your cart' };

export default function CartPage() {
  return (
    <main className="mx-auto max-w-3xl p-8">
      <h1 className="mb-6 text-2xl font-semibold">Your cart</h1>
      <CartContents />
    </main>
  );
}

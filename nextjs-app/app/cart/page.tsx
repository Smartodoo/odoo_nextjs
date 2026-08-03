import CartContents from '@/components/CartContents';

/**
 * Static shell + client island. The chrome has no per-user data so it can be
 * prerendered; the contents are personal and must never be baked in.
 */
export const metadata = { title: 'Your cart' };

export default function CartPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <p className="kicker mb-3">Checkout · step 0</p>
      <h1 className="mb-8 text-3xl font-medium tracking-tight">Your cart</h1>
      <CartContents />
    </main>
  );
}

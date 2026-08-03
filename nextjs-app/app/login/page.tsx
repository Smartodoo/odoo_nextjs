import LoginIsland from '@/components/LoginIsland';

export const metadata = { title: 'Sign in' };

export default function LoginPage() {
  return (
    <main className="mx-auto w-full max-w-sm px-4 py-16 sm:px-6">
      <p className="kicker mb-3">Welcome back</p>
      <h1 className="mb-8 text-3xl font-medium tracking-tight">Sign in</h1>
      <LoginIsland />
    </main>
  );
}

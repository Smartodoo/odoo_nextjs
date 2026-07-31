import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";
import CartProvider from "@/components/CartProvider";
import MiniCart from "@/components/MiniCart";
import SiteFooter from "@/components/SiteFooter";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "Shop", template: "%s · Shop" },
  description: "Storefront",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      {/*
        CartProvider wraps everything so the header count is live on every page.
        `children` stays a server-rendered subtree — passing it through a client
        provider does not pull the pages into the client bundle, so the ISR
        catalog pages keep prerendering while the cart stays per-customer.
      */}
      <body className="min-h-full flex flex-col">
        <CartProvider>
          {/*
            prefetch={false} on the global chrome. A <Link> in the layout is in
            the viewport of EVERY page, so Next prefetches its target on every
            single page view — and the RSC prefetch for /shop is one the browser
            keeps open, which stops the page from ever reaching `networkidle`
            and hangs the e2e specs that wait on it. Nav chrome is not a hot
            path; prefetching it buys nothing and costs a request per page view.
          */}
          <header className="sticky top-0 z-40 border-b border-neutral-200 bg-white/80 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/80">
            <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
              <Link href="/" prefetch={false} className="text-lg font-semibold tracking-tight">Shop</Link>
              <nav className="flex items-center gap-4 text-sm sm:gap-6">
                <Link href="/shop" prefetch={false} className="text-neutral-600 transition hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100" data-testid="nav-shop">Products</Link>
                <Link href="/blog" prefetch={false} className="text-neutral-600 transition hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100" data-testid="nav-blog">Blog</Link>
                <Link href="/events" prefetch={false} className="text-neutral-600 transition hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100" data-testid="nav-events">Events</Link>
                <MiniCart />
                <Link href="/login" prefetch={false} className="text-sm text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100" data-testid="nav-login">Sign in</Link>
              </nav>
            </div>
          </header>
          {children}
          <SiteFooter />
        </CartProvider>
      </body>
    </html>
  );
}

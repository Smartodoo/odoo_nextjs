import type { Metadata } from "next";
import "./globals.css";
import CartProvider from "@/components/CartProvider";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/chrome/SiteHeader";
import { themeStyle } from "@/components/ThemeStyle";
import { fontVariableClasses } from "@/lib/fonts";

export const metadata: Metadata = {
  title: { default: "Shop", template: "%s · Shop" },
  description: "Storefront",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { style, tokens } = await themeStyle();
  return (
    <html
      lang="en"
      className={`${fontVariableClasses} h-full antialiased`}
      style={style as React.CSSProperties}
    >
      {/*
        CartProvider wraps everything so the header count is live on every page.
        `children` stays a server-rendered subtree — passing it through a client
        provider does not pull the pages into the client bundle, so the ISR
        catalog pages keep prerendering while the cart stays per-customer.

        Chrome links all carry prefetch={false} (see SiteHeader/SiteFooter):
        a layout <Link> is in the viewport of EVERY page and its RSC prefetch
        never settles, which hangs any e2e spec waiting on `networkidle`.
      */}
      <body
        className="min-h-full flex flex-col"
        data-btn-primary-style={tokens.buttons.primary_style}
        data-btn-secondary-style={tokens.buttons.secondary_style}
      >
        <CartProvider>
          <SiteHeader tokens={tokens} />
          {children}
          <SiteFooter tokens={tokens} />
        </CartProvider>
      </body>
    </html>
  );
}

import type { Metadata } from "next";
import "./globals.css";
import CartProvider from "@/components/CartProvider";
import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/chrome/SiteHeader";
import { themeStyle } from "@/components/ThemeStyle";
import { NO_FLASH_SCRIPT } from "@/lib/darkMode";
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
  const { css } = await themeStyle();
  return (
    // suppressHydrationWarning: the no-flash script toggles `.dark` on <html>
    // before React hydrates, so the class attribute legitimately differs from
    // the server-rendered markup.
    <html lang="en" suppressHydrationWarning className={`${fontVariableClasses} h-full antialiased`}>
      <head>
        {/*
          The theme's CSS variables as an UNLAYERED <style>: :root carries the
          light palette + base tokens, .dark overrides the colours. Unlayered
          beats globals.css's @layer base fallback, so the published theme wins
          regardless of stylesheet injection order. Both palettes ship on every
          page — ISR-safe; the script below picks the mode per visitor.
        */}
        <style id="theme-vars" dangerouslySetInnerHTML={{ __html: css }} />
        <script dangerouslySetInnerHTML={{ __html: NO_FLASH_SCRIPT }} />
      </head>
      {/*
        CartProvider wraps everything so the header count is live on every page.
        `children` stays a server-rendered subtree — passing it through a client
        provider does not pull the pages into the client bundle.

        Chrome links all carry prefetch={false} (see SiteHeader/SiteFooter):
        a layout <Link> is in the viewport of EVERY page and its RSC prefetch
        never settles, which hangs any e2e spec waiting on `networkidle`.
      */}
      <body className="min-h-full flex flex-col">
        <CartProvider>
          <SiteHeader />
          {children}
          <SiteFooter />
        </CartProvider>
      </body>
    </html>
  );
}

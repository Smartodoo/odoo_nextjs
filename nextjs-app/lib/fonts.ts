/**
 * The nine Odoo theme fonts, declared once at build time.
 *
 * next/font REQUIRES literal font calls (it subsets at build), so a dynamic
 * "load whatever the theme says" is impossible — the closed list is what
 * makes theming buildable at all. Every option object is written out inline
 * because the SWC transform rejects spreads ("Font loader values must be
 * explicitly written literals"). `preload: false` on every one: the
 * variables are all attached to <html>, but only the two families the
 * theme's CSS actually uses get fetched by the browser. display:'swap'
 * keeps text visible during the load.
 *
 * SYSTEM_FONTS has no entry: it maps to a plain font stack in
 * lib/theme.ts's FONT_VAR and loads nothing.
 */
import {
  Arvo, Inter, Inter_Tight, Noto_Serif, Open_Sans, Raleway, Roboto,
  Source_Sans_3,
} from 'next/font/google';

const roboto = Roboto({
  subsets: ['latin'], display: 'swap', preload: false,
  weight: ['300', '400', '700'], variable: '--font-roboto',
});
const openSans = Open_Sans({
  subsets: ['latin'], display: 'swap', preload: false, variable: '--font-open-sans',
});
// Google renamed Source Sans Pro -> Source Sans 3; Odoo's list predates it.
const sourceSans = Source_Sans_3({
  subsets: ['latin'], display: 'swap', preload: false, variable: '--font-source-sans',
});
const raleway = Raleway({
  subsets: ['latin'], display: 'swap', preload: false, variable: '--font-raleway',
});
const notoSerif = Noto_Serif({
  subsets: ['latin'], display: 'swap', preload: false, variable: '--font-noto-serif',
});
const arvo = Arvo({
  subsets: ['latin'], display: 'swap', preload: false,
  weight: ['400', '700'], variable: '--font-arvo',
});
const interTight = Inter_Tight({
  subsets: ['latin'], display: 'swap', preload: false, variable: '--font-inter-tight',
});
const inter = Inter({
  subsets: ['latin'], display: 'swap', preload: false, variable: '--font-inter',
});

/** Join of every font variable class — applied to <html> unconditionally. */
export const fontVariableClasses = [
  roboto, openSans, sourceSans, raleway, notoSerif, arvo, interTight, inter,
].map((font) => font.variable).join(' ');

/**
 * Every Google font referenced by the 36 tweakcn presets, declared once at
 * build time.
 *
 * next/font REQUIRES literal font calls (it subsets at build), so the closed
 * union is what makes theming buildable — a dynamic "load whatever the theme
 * says" is impossible. Every option object is inline (the SWC transform rejects
 * spreads). `preload: false` on every one: all variables attach to <html>, but
 * only the families the published theme actually uses get fetched. Non-variable
 * families carry an explicit `weight`; variable ones omit it.
 *
 * Georgia / Menlo (system fonts) and SYSTEM load nothing — see FONT_STACK in
 * lib/theme.ts. Variable names here must match that map exactly.
 */
import {
  DM_Sans, Fira_Code, Geist, Geist_Mono, IBM_Plex_Mono, Inter, JetBrains_Mono,
  Libre_Baskerville, Lora, Merriweather, Montserrat, Open_Sans, Outfit, Oxanium,
  Playfair_Display, Plus_Jakarta_Sans, Poppins, Quicksand, Roboto, Roboto_Mono,
  Source_Code_Pro, Source_Serif_4, Space_Mono, Ubuntu_Mono,
} from 'next/font/google';

const dmSans = DM_Sans({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-dm-sans' });
const firaCode = Fira_Code({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-fira-code' });
const geist = Geist({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-geist' });
const geistMono = Geist_Mono({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-geist-mono' });
const ibmPlexMono = IBM_Plex_Mono({ subsets: ['latin'], display: 'swap', preload: false, weight: ['400', '500', '600'], variable: '--font-ibm-plex-mono' });
const inter = Inter({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-inter' });
const jetbrainsMono = JetBrains_Mono({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-jetbrains-mono' });
const libreBaskerville = Libre_Baskerville({ subsets: ['latin'], display: 'swap', preload: false, weight: ['400', '700'], variable: '--font-libre-baskerville' });
const lora = Lora({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-lora' });
const merriweather = Merriweather({ subsets: ['latin'], display: 'swap', preload: false, weight: ['300', '400', '700'], variable: '--font-merriweather' });
const montserrat = Montserrat({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-montserrat' });
const openSans = Open_Sans({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-open-sans' });
const outfit = Outfit({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-outfit' });
const oxanium = Oxanium({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-oxanium' });
const playfairDisplay = Playfair_Display({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-playfair-display' });
const plusJakartaSans = Plus_Jakarta_Sans({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-plus-jakarta-sans' });
const poppins = Poppins({ subsets: ['latin'], display: 'swap', preload: false, weight: ['400', '500', '600', '700'], variable: '--font-poppins' });
const quicksand = Quicksand({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-quicksand' });
const roboto = Roboto({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-roboto' });
const robotoMono = Roboto_Mono({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-roboto-mono' });
const sourceCodePro = Source_Code_Pro({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-source-code-pro' });
const sourceSerif4 = Source_Serif_4({ subsets: ['latin'], display: 'swap', preload: false, variable: '--font-source-serif-4' });
const spaceMono = Space_Mono({ subsets: ['latin'], display: 'swap', preload: false, weight: ['400', '700'], variable: '--font-space-mono' });
const ubuntuMono = Ubuntu_Mono({ subsets: ['latin'], display: 'swap', preload: false, weight: ['400', '700'], variable: '--font-ubuntu-mono' });

/** Join of every font variable class — applied to <html> unconditionally. */
export const fontVariableClasses = [
  dmSans, firaCode, geist, geistMono, ibmPlexMono, inter, jetbrainsMono,
  libreBaskerville, lora, merriweather, montserrat, openSans, outfit, oxanium,
  playfairDisplay, plusJakartaSans, poppins, quicksand, roboto, robotoMono,
  sourceCodePro, sourceSerif4, spaceMono, ubuntuMono,
].map((font) => font.variable).join(' ');

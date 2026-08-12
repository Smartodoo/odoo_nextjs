/**
 * Dark-mode plumbing shared by the no-flash script and the toggle.
 *
 * Class-based (`html.dark`), the shadcn convention: both palettes ship in the
 * CSS (ThemeStyle), so switching modes is a class toggle — ISR-safe, no server
 * personalization. Preference precedence: explicit cookie/localStorage choice,
 * else the OS `prefers-color-scheme`.
 */
export const THEME_COOKIE = 'theme';
export type ThemeChoice = 'light' | 'dark' | 'system';

/** The IIFE injected into <head> before paint. Reads the cookie (SSR-visible)
 *  and applies `.dark` so the first frame is already correct — no flash. Kept
 *  tiny and dependency-free; stringified into a <script>. */
export const NO_FLASH_SCRIPT = `(function(){try{
var m=document.cookie.match(/(?:^|; )${THEME_COOKIE}=([^;]*)/);
var c=m?decodeURIComponent(m[1]):'system';
var d=c==='dark'||(c!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);
document.documentElement.classList.toggle('dark',d);
}catch(e){}})();`;

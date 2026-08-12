'use client';

import { useEffect, useState } from 'react';

import { THEME_COOKIE, type ThemeChoice } from '@/lib/darkMode';

/**
 * Cycles light → dark → system, persisting the choice to a cookie (so the SSR
 * no-flash script reads it next load) and localStorage. Applies the `.dark`
 * class immediately. In `system` mode it follows OS changes live.
 *
 * Renders nothing until mounted: the server cannot know the resolved mode
 * (the script sets it client-side), so an icon rendered on the server would
 * hydrate-mismatch. A fixed-size placeholder keeps the header from shifting.
 */
const ORDER: ThemeChoice[] = ['light', 'dark', 'system'];
const ICON: Record<ThemeChoice, string> = { light: '☀', dark: '☾', system: '◐' };
const LABEL: Record<ThemeChoice, string> = {
  light: 'Light', dark: 'Dark', system: 'System',
};

function systemDark() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function apply(choice: ThemeChoice) {
  const dark = choice === 'dark' || (choice === 'system' && systemDark());
  document.documentElement.classList.toggle('dark', dark);
}

export default function DarkModeToggle() {
  const [choice, setChoice] = useState<ThemeChoice | null>(null);

  useEffect(() => {
    const stored = (localStorage.getItem(THEME_COOKIE) as ThemeChoice | null)
      ?? readCookie() ?? 'system';
    setChoice(stored);
    // Live-follow the OS only while in system mode.
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => { if (localStorageChoice() === 'system') apply('system'); };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  function set(next: ThemeChoice) {
    setChoice(next);
    localStorage.setItem(THEME_COOKIE, next);
    document.cookie = `${THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
    apply(next);
  }

  if (choice === null) {
    return <span className="inline-block h-8 w-8" aria-hidden data-testid="dark-toggle-placeholder" />;
  }
  return (
    <button
      type="button"
      data-testid="dark-toggle"
      data-choice={choice}
      onClick={() => set(ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length])}
      aria-label={`Theme: ${LABEL[choice]} (click to change)`}
      title={`Theme: ${LABEL[choice]}`}
      className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius)] border border-hairline text-base leading-none opacity-70 transition hover:opacity-100"
    >
      <span aria-hidden>{ICON[choice]}</span>
    </button>
  );
}

function readCookie(): ThemeChoice | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${THEME_COOKIE}=([^;]*)`));
  return m ? (decodeURIComponent(m[1]) as ThemeChoice) : null;
}
function localStorageChoice(): ThemeChoice {
  return (localStorage.getItem(THEME_COOKIE) as ThemeChoice | null) ?? 'system';
}

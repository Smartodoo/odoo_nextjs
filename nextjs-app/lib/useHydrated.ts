'use client';

import { useSyncExternalStore } from 'react';

/** Never fires: hydration happens once and never "changes" again. */
const subscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;

/**
 * `false` during SSR and the first (hydrating) client render, `true` after.
 *
 * Every mutation island gates its submit button on this: a button that is
 * clickable before hydration would drop the click, and Playwright's
 * actionability wait (click waits for :enabled) then synchronises on
 * hydration instead of racing it.
 *
 * Why not the obvious `useEffect(() => setReady(true), [])`: that renders
 * once with the wrong value and immediately schedules a second render, which
 * is what `react-hooks/set-state-in-effect` is warning about. React's own
 * answer to "give me a different value on the server than on the client" is
 * useSyncExternalStore's third argument — one render, no effect, no lint
 * suppression. `subscribe` is module-scope so it stays referentially stable;
 * defined inline it would resubscribe on every render.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, onClient, onServer);
}

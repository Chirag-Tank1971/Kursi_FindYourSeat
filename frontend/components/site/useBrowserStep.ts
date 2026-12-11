'use client';

import { useEffect, useRef } from 'react';
import { jumpTo } from './SmoothScroll';

const namespace = 'kursiNavigation';
export function clearBrowserSteps(...keys: string[]) {
  const steps = { ...window.history.state?.[namespace] };
  keys.forEach(key => delete steps[key]);
  window.history.replaceState({ ...window.history.state, [namespace]: steps }, '');
}

/** Record screens, replace edits within a screen, and restore Back/Forward snapshots.
 * Preserve Next's own history metadata. Never put credentials in snapshots.
 */
export function useBrowserStep<T>(key: string, screen: string, value: T, restore: (value: T) => void, { scrollTop = true }: { scrollTop?: boolean } = {}) {
  const serialized = JSON.stringify({ screen, value });
  const previous = useRef<string | null>(null);
  const restoreRef = useRef(restore);
  restoreRef.current = restore;
  useEffect(() => {
    const pop = () => {
      const entry = window.history.state?.[namespace]?.[key];
      if (!entry) return;
      previous.current = JSON.stringify(entry);
      restoreRef.current(entry.value);
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [key]);
  useEffect(() => {
    const entries = window.history.state?.[namespace] ?? {};
    if (previous.current === null && entries[key]) {
      previous.current = JSON.stringify(entries[key]);
      restoreRef.current(entries[key].value);
      return;
    }
    if (previous.current === serialized) return;
    const entry = JSON.parse(serialized);
    const push = previous.current !== null && JSON.parse(previous.current).screen !== entry.screen;
    previous.current = serialized;
    window.history[push ? 'pushState' : 'replaceState']({ ...window.history.state, [namespace]: { ...entries, [key]: entry } }, '');
    if (push && scrollTop) jumpTo(0);
  }, [key, serialized, scrollTop]);
}

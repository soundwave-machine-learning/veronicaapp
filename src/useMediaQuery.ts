import { useSyncExternalStore } from 'react';

/** Wide screens get the two-column layouts. Must match the `min-width: 1024px` breakpoint in styles.css. */
export const WIDE_QUERY = '(min-width: 1024px)';

/**
 * True while the CSS media query matches. It is read synchronously on the first render, so the
 * right layout is drawn at once (no flash of the other one), and it updates when the window is
 * resized, a phone is rotated or the page is zoomed.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

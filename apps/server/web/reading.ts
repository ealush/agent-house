import { useLayoutEffect } from 'react';
import { paintBarSoon } from './theme.ts';

let screens = 0;

/**
 * A phone's screen that is read or written on (a conversation, a note, New session) stands on the
 * reading ground, not on the lists' (docs/spec/11-design-system.md DS-4, readingTones.ts). The screen itself is
 * styles.css's; this says it of the document around it, which shows behind the status bar and the
 * home indicator, and of the browser's own bar.
 */
export function useReading(on: boolean): void {
  useLayoutEffect(() => {
    if (!on) return;
    said(1);
    return () => said(-1);
  }, [on]);
}

function said(by: 1 | -1) {
  screens += by;
  document.documentElement.toggleAttribute('data-reading', screens > 0);
  paintBarSoon();
}

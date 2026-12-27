import { useSyncExternalStore } from 'react';
import { type WindowControlsMode, windowInfo, mode, subs } from './windowControls.ts';

/** The setting, and whether this device could have window buttons at all (an iPad). */
export function useWindowControls(): { mode: WindowControlsMode; ipad: boolean; on: boolean } {
  const m = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => mode,
    () => 'auto' as const,
  );
  const ipad = typeof window !== 'undefined' && windowInfo(window).ipad;
  const on = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-window-controls');
  return { mode: m, ipad, on };
}

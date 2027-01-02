// New session's agents over the on-screen keyboard are one line that scrolls sideways (styles.css, .ns-agents).
// This says which ends have more past them (data-before, data-after on the box round it), and keeps the
// picked one in sight. In rows, as at rest, nothing overflows and it does nothing.
import { useEffect, useRef, type RefObject } from 'react';

export function useAgentLine(picked: string | undefined): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<string | undefined>(undefined);
  useEffect(() => {
    const line = ref.current;
    if (!line) return;
    const box = line.parentElement!;
    const say = () => {
      const past = line.scrollWidth - line.clientWidth;
      const on = line.querySelector<HTMLElement>('[aria-checked="true"]');
      if (past <= 1) shown.current = undefined;
      else if (on && shown.current !== picked) {
        shown.current = picked;
        line.scrollLeft = on.offsetLeft - line.offsetLeft - (line.clientWidth - on.offsetWidth) / 2;
      }
      box.toggleAttribute('data-before', past > 1 && line.scrollLeft > 1);
      box.toggleAttribute('data-after', past > 1 && line.scrollLeft < past - 1);
    };
    say();
    const sized = new ResizeObserver(say);
    sized.observe(line);
    line.addEventListener('scroll', say, { passive: true });
    return () => {
      sized.disconnect();
      line.removeEventListener('scroll', say);
    };
  }, [picked]);
  return ref;
}

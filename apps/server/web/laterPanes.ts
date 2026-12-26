// A split asked for before the panes' code is here (Workspace.tsx, fetched once the page is idle): the page stays as it
// is, as if it hadn't been asked, and the split comes once it can be drawn.
import { useEffect, useRef } from 'react';
import { showMissing } from './ask.tsx';
import { dismissToast, toast } from './toast.tsx';

const SAY_MS = 400;
const WRITES = 'textarea, input, [contenteditable]';

interface Asked {
  /** The same again while it waits is the same ask. */
  what: string;
  says: string;
  /** For what would take you away from the page you're on: said, with a way there, when you've gone on writing here. */
  ready?: { says: string; go: () => void };
  /** `writing`: you've written, or gone to a text box, since you asked. */
  run: (writing: boolean) => void;
}

/** `here`: panes can be drawn now. `place`: where you are; an ask is dropped once you've gone elsewhere. */
export function useLaterPanes(panes: { here: () => boolean; wait: () => Promise<void> }, open: boolean, place: string) {
  const drop = useRef(() => {});
  const waits = useRef<string | null>(null);
  useEffect(() => () => drop.current(), [place]);

  function ask({ what, says, ready, run }: Asked) {
    if (open || panes.here()) {
      drop.current();
      return run(false);
    }
    if (waits.current === what) return;
    drop.current();
    waits.current = what;
    let writing = false;
    let composing = false;
    let said = 0;
    const hears = (e: Event) => {
      if (e.type.startsWith('composition')) composing = e.type !== 'compositionend';
      const at = e.target instanceof Element ? e.target : null;
      // A terminal's keys never become text in its box: they're heard as they're pressed.
      if (e instanceof KeyboardEvent ? at?.closest('.xterm') && !e.ctrlKey && !e.altKey && !e.metaKey : at?.closest(WRITES)) writing = true;
    };
    const heard = ['beforeinput', 'pointerdown', 'keydown', 'compositionstart', 'compositionend'];
    heard.forEach((type) => addEventListener(type, hears, true));
    const timer = setTimeout(() => (said = toast({ text: says, ms: 3_600_000 })), SAY_MS);
    const end = (drop.current = () => {
      drop.current = () => {};
      waits.current = null;
      clearTimeout(timer);
      if (said) dismissToast(said);
      heard.forEach((type) => removeEventListener(type, hears, true));
    });
    const arrive = () => {
      if (drop.current !== end) return;
      // A word still being composed would be lost with its box.
      if (composing) return addEventListener('compositionend', () => setTimeout(arrive), { once: true });
      end();
      if (writing && ready) toast({ text: ready.says, action: { label: 'Open', run: ready.go } });
      else run(writing);
    };
    panes.wait().then(arrive, () => {
      if (drop.current !== end) return;
      end();
      showMissing('Couldn’t open the split');
    });
  }
  return { ask, drop: () => drop.current() };
}

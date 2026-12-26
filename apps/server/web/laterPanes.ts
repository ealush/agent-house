// A split asked for before the panes' code is here (Workspace.tsx, fetched once the page is idle): the page stays as it
// is, as if it hadn't been asked, and the split comes once it can be drawn.
import { useEffect, useRef } from 'react';
import { showMissing } from './ask.tsx';
import { dismissToast, toast } from './toast.tsx';
import { unsent } from './unsent.ts';

const SAY_MS = 400;
/** A terminal drawn anew takes a moment, and a key pressed in it goes nowhere: the split comes once you've rested this long. */
const REST_MS = 700;
const WRITES = 'textarea, input, [contenteditable]';
/** What a session drawn anew as a pane would lose: a window of its own, an answer half given, words being said. */
const begun = () => !!document.querySelector('dialog[open]') || unsent(true);

interface Asked {
  /** The same again is the same ask; once the page has said that it's coming, it calls it off. */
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
  const waits = useRef<{ what: string; again: () => void } | null>(null);
  useEffect(() => () => drop.current(), [place]);

  function ask({ what, says, ready, run }: Asked) {
    if (open || panes.here()) {
      drop.current();
      return run(false);
    }
    if (waits.current?.what === what) return waits.current.again();
    drop.current();
    let released = false;
    waits.current = { what, again: () => void (said && released && drop.current()) };
    let writing = false;
    let composing = false;
    /** The last key in a terminal. */
    let typed = -REST_MS;
    let said = 0;
    const hears = (e: Event) => {
      // Keys held down ask again and again: that's one ask.
      if (e.type === 'keyup' || e.type === 'pointerdown') released = true;
      if (e.type === 'keyup') return;
      if (e.type.startsWith('composition')) composing = e.type !== 'compositionend';
      const at = e.target instanceof Element ? e.target : null;
      // A terminal's keys never become text in its box: they're heard as they're pressed.
      if (e instanceof KeyboardEvent) {
        if (!at?.closest('.xterm') || e.ctrlKey || e.altKey || e.metaKey) return;
        typed = e.timeStamp;
        writing = true;
      } else if (at?.closest(WRITES)) writing = true;
    };
    const heard = ['beforeinput', 'pointerdown', 'keydown', 'keyup', 'compositionstart', 'compositionend'];
    heard.forEach((type) => addEventListener(type, hears, true));
    const say = (detail?: string) => {
      if (said) dismissToast(said);
      said = toast({ text: says, detail, ms: 3_600_000, onClose: () => drop.current === end && end() });
    };
    const timer = setTimeout(say, SAY_MS);
    let held = false;
    const end = (drop.current = () => {
      drop.current = () => {};
      waits.current = null;
      clearTimeout(timer);
      if (said) dismissToast(said);
      heard.forEach((type) => removeEventListener(type, hears, true));
    });
    const arrive = () => {
      if (drop.current !== end) return;
      const yours = begun();
      if (ready && (writing || yours)) {
        end();
        return void toast({ text: ready.says, action: { label: 'Open', run: ready.go } });
      }
      // A word still being composed would be lost with its box, and what's begun with its session.
      if (composing || yours || performance.now() - typed < REST_MS) {
        if (yours && !held) {
          held = true;
          clearTimeout(timer);
          say('It opens once what you began here is sent or closed.');
        }
        return void setTimeout(arrive, 200);
      }
      end();
      run(writing);
    };
    panes.wait().then(arrive, () => {
      if (drop.current !== end) return;
      end();
      showMissing('Couldn’t open the split');
    });
  }
  return { ask, drop: () => drop.current() };
}

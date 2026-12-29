import { useLayoutEffect, useState } from 'react';
import { reloadComing } from './hostReach.ts';
import { alsoUnsent } from './unsent.ts';

/** Ends the wait before this one: a box it still held would be taken for one that can't be written in. */
let end = () => {};

/**
 * Stands for what a key opened until its code is here. You type on for that, and it would go to the message box or the
 * terminal you were in, where Enter sends it. So the keys are kept from the press on, and the words are in the field it
 * opens with, one that says it takes them (`data-ahead`), or nowhere; Enter does nothing unseen, and ends them. Focus stays
 * where it was: whatever opens reads there who gets the keys back. Escape calls it off (`onClose`), and so does a press
 * anywhere, as it would once it's open.
 */
export function Coming({ onClose }: { onClose: () => void }) {
  const [words, setWords] = useState('');
  useLayoutEffect(() => {
    end();
    const had = document.activeElement as HTMLTextAreaElement | null;
    const wrote = had?.readOnly;
    const over = new AbortController();
    const on = { capture: true, signal: over.signal };
    let shown = true;
    let typed = '';
    let whole = false;
    // In the middle of a word the page isn't loaded anew for a part that's gone, nor are the keys given back because it
    // can't be had: the rest would be in the message box, and Enter would send it.
    let until = 0;
    const typing = () => performance.now() < until;
    const more = (ms: number) => (until = Math.max(until, performance.now() + ms));
    more(1000);
    const heard = alsoUnsent(typing);
    const mine = (end = () => {
      if (over.signal.aborted) return;
      over.abort();
      heard();
      clearInterval(look);
      if (wrote === false) had!.readOnly = false;
      // A key that's still down was meant for none of what's here now: nothing, till one is pressed anew.
      const fresh = new AbortController();
      const stale = (e: KeyboardEvent) => {
        if (e.type === 'keydown' && !e.repeat) return fresh.abort();
        e.stopImmediatePropagation();
        e.preventDefault();
      };
      addEventListener('keydown', stale, { capture: true, signal: fresh.signal });
      addEventListener('keyup', stale, { capture: true, signal: fresh.signal });
    });
    const off = () => {
      mine();
      if (shown) onClose();
    };
    // Gone without having come; or it isn't coming: the page is to load anew for it, and says that what you've written holds
    // it (reloadWhenKept.ts). Your keys, for that.
    const look = setInterval(() => typing() || (shown ? reloadComing.waits && off() : mine()), 100);
    // An input method writes without its keys being asked, and a paste isn't one.
    if (wrote === false) had!.readOnly = true;
    addEventListener('beforeinput', (e) => e.preventDefault(), on);
    addEventListener('keydown', (e) => {
      // A command's own keys: they did what they do (shortcuts.ts hears them first).
      if (e.defaultPrevented) return void (until = 0);
      e.stopImmediatePropagation();
      const { key } = e;
      const chord = (e.ctrlKey || e.metaKey || e.altKey) && !e.getModifierState('AltGraph');
      // The browser's own (⌘R, F5) stay its, but for undo: WebKit has used it up by the time it asks the box (beforeinput).
      if (!(chord || /^F\d/.test(key)) || /^[zy]$/i.test(key)) e.preventDefault();
      if (chord || !e.defaultPrevented) return;
      more(1000);
      if (key === 'Escape') off();
      whole ||= key === 'Enter';
      if (!whole) setWords((typed = key[1] ? (key === 'Backspace' ? typed.slice(0, -1) : typed) : typed + key));
    }, on);
    addEventListener('pointerdown', off, on);
    return () => {
      shown = false;
      more(100);
      // It's here, and takes the focus in a moment: the keys are its from then on, the words first. Called off, nothing does.
      addEventListener('focusin', () => queueMicrotask(() => {
        if (over.signal.aborted) return;
        mine();
        if (typed && document.activeElement?.matches('[data-ahead]')) document.execCommand('insertText', false, typed);
      }), on);
    };
  }, []);
  return (
    <div className="whichkey coming" role="status">
      {words || 'Opening…'} <kbd>Esc</kbd>
    </div>
  );
}

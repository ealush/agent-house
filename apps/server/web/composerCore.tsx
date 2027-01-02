import { memo, Suspense, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { triggerAt, type Trigger } from './Suggest.tsx';
import { clipboardFiles } from './clipboard.ts';
import { useDictation, type Levels, type MicBox, type VoiceHost } from './dictation.ts';
import { Icon } from './icons.tsx';
import { useHeldPick } from './heldPick.ts';
import { haptic } from './haptic.ts';
import { lazyRetry } from './hostReach.ts';
import { isLargePaste } from './snippets.ts';

// The one composer core (CMP-05), as the app's ComposerBox has roles: every box you write
// to an agent in (a session's, New session's first message, a note) completes the same way,
// takes files the same way, and can be dictated into. Each box keeps its own text, files
// and layout; this is what they share.
//
//   const done = useCompletion('note', text, caret);
//   const items = useSuggestions(find, client, '', done.trigger, dir);        // the role's own source
//   const pick = useCompletionPicker(done, items, (it, t) => replace(t, it.value));
//   <textarea {...pick.field} onKeyDown={(e) => pick.onKey(e) || …} onPaste={pasteFiles(attach)} />
//   {pick.suggesting && <SuggestList {...pick.list} items={items} index={pick.index} onPick={pick.take} … />}
//   <ComposerMic role="note" onSaid={…} />

export type ComposerRole = 'session' | 'shell' | 'new-session' | 'note' | 'reviewer' | 'message';

/**
 * What a box of each role does. session: @ files, / commands, # sessions and reviews, and
 * the mic. shell: none of them (its @ and / are the shell's). New session and a note: @ files
 * (in the folder they'll run in, or the note's) and the mic.
 */
export const ROLES: Record<ComposerRole, { completes: Trigger['kind'][]; mic: boolean }> = {
  session: { completes: ['file', 'slash', 'session'], mic: true },
  shell: { completes: [], mic: false },
  'new-session': { completes: ['file'], mic: true },
  note: { completes: ['file'], mic: true },
  // Ask the reviewer (review/Thread.tsx): words only, dictated or typed, long pastes as chips (the app's .message role).
  reviewer: { completes: [], mic: true },
  // A message from Review to an agent (review/Dispatch.tsx): the app's .message role too, files and the mic.
  message: { completes: [], mic: true },
};

/** What's being completed at the caret (an @, a / or a #), unless Escape put it away. */
export function useCompletion(role: ComposerRole, text: string, caret: number) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const found = ROLES[role].completes.length ? triggerAt(text, caret) : null;
  const raw = found && ROLES[role].completes.includes(found.kind) ? found : null;
  const key = raw ? `${raw.kind}:${raw.start}` : null;
  const trigger = raw && key !== dismissed ? raw : null;
  return { raw, trigger, dismiss: () => setDismissed(key) };
}

/**
 * The completion's list as a screen reader knows one (A11Y-04): the box says which choice is
 * current (aria-activedescendant moves with the arrows) and which list it controls; ↑↓ move,
 * Tab or Enter take it, Escape puts the list away and leaves the text as typed. `onKey`
 * returns whether it took the key, so the box's own keys come after.
 */
export function useCompletionPicker<T extends { value: string }>(completion: ReturnType<typeof useCompletion>, items: T[], accept: (item: T, trigger: Trigger) => void, /** The first is at the foot of the list, nearest your words. */ upward = false) {
  const { trigger } = completion;
  // The first until you move, as the host's answer may still be coming; then the one you moved to, wherever it goes.
  const { index, step } = useHeldPick(items.map((it) => it.value), trigger ? `${trigger.kind} ${trigger.query}` : '', { loose: true });
  const suggesting = !!trigger && items.length > 0;
  const base = useId();
  const listId = `${base}list`;
  const optionId = (i: number) => `${base}o${i}`;
  const take = (i: number) => {
    const item = items[i];
    if (item !== undefined && trigger) accept(item, trigger);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!suggesting) return false;
    // Safari can report the final IME Enter as keyCode 229 after isComposing clears.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      step((e.key === 'ArrowDown') !== upward ? 1 : -1, true);
      return true;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      // The one you were on is gone: the key is still the list's, and takes nothing.
      e.preventDefault();
      take(index);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      completion.dismiss();
      return true;
    }
    return false;
  };
  return {
    suggesting,
    index,
    take,
    onKey,
    /** For the text box: what it completes, and the choice current now. */
    field: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': suggesting ? listId : undefined,
      'aria-activedescendant': suggesting && index >= 0 ? optionId(index) : undefined,
    },
    /** For SuggestList: its id, and each option's. */
    list: { id: listId, optionId },
  };
}

/**
 * A paste that carries files (a screenshot, a copied file) attaches them; text pastes as text,
 * unless it's long (isLargePaste) and the box takes it as a chip (`large`).
 */
export function pasteFiles(attach: (files: File[]) => void, large?: (text: string) => void) {
  return (e: ClipboardEvent<HTMLTextAreaElement>) => {
    // Screenshots often arrive via items with an empty files list.
    const pasted = clipboardFiles(e.clipboardData);
    if (!pasted.length) {
      const text = large ? e.clipboardData.getData('text/plain') : '';
      if (!large || !isLargePaste(text)) return;
      e.preventDefault();
      haptic('selection');
      large(text);
      return;
    }
    e.preventDefault();
    attach(pasted);
  };
}

/**
 * Dictation into a box: what's said goes in at the caret, as you say it (Words as You Speak) or once
 * you're done. `host`: the box's host, whose speech subscription hears it when Settings → Voice
 * picked one; else the browser does. Shown where one of them can listen and the role takes a mic.
 */
export function useComposerMic(role: ComposerRole, box: MicBox, host?: VoiceHost) {
  const d = useDictation(box, host);
  const { available, listening, writing, armed, heard, levels, tidied } = d;
  // One object while listening doesn't change: the mic doesn't draw again with each key.
  const latest = useRef(d);
  latest.current = d;
  const shown = available && ROLES[role].mic;
  return useMemo(() => {
    // Held, the mic listens until let go (micHold.ts, loaded at the press); the click after a hold isn't a tap.
    let held = false;
    const live = { start: () => latest.current.start(), finish: () => latest.current.finish(), cancel: () => latest.current.cancel() };
    return {
      shown, listening, writing, armed, heard, levels, tidied,
      asSaid: () => latest.current.asSaid(),
      toggle: () => (held ? void (held = false) : latest.current.toggle()),
      cancel: () => latest.current.cancel(),
      arm: () => latest.current.arm(),
      press: (e: PointerEvent<HTMLElement>) => {
        if (e.button || latest.current.listening || latest.current.writing) return;
        held = false;
        const down = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now(), mic: e.currentTarget };
        // Let go before the part is here, it was a tap: a hold that never saw its end would take the mouse's next way left for a cancel.
        const over = new AbortController();
        const up = (u: globalThis.PointerEvent) => u.pointerId === down.id && over.abort();
        for (const end of ['pointerup', 'pointercancel'] as const) addEventListener(end, up, { capture: true, signal: over.signal });
        void import('./micHold.ts').then((m) => over.signal.aborted || m.hold(down, live, () => (held = true)));
      },
    };
  }, [shown, listening, writing, armed, heard, levels, tidied]);
}

/** The mic button, the same in every box. While the host writes down what was said, it waits. */
export const ComposerMic = memo(function ComposerMic({ mic, className = 'icon-btn' }: { mic: ReturnType<typeof useComposerMic>; className?: string }) {
  if (!mic.shown) return null;
  const label = mic.writing ? 'Writing down what you said' : mic.listening ? 'Stop dictation' : 'Dictate';
  return (
    <button type="button" className={`${className} mic-btn ${mic.listening ? 'live' : ''} ${mic.writing ? 'writing' : ''}`} title={label} aria-label={label} aria-pressed={mic.listening} aria-busy={mic.writing || undefined} aria-disabled={mic.writing || undefined} onPointerDown={mic.press} onClick={mic.toggle}>
      <Icon name="mic" />
    </button>
  );
});

// The waves and the halo are drawn from the microphone's loudness (voiceWaves.tsx): loaded when a dictation starts.
// A picture only: without it you dictate on, never a page that broke while you spoke, and ✓ stays where it was, away from ✕.
const none = { default: (_: { levels: Levels }): ReactNode => null };
const noWaves: typeof none = { default: () => <span className="dictation-waves" /> };
const Waves = lazyRetry(() => import('./voiceWaves.tsx').then((m): typeof none => ({ default: m.Waves })).catch(() => noWaves));
const Halo = lazyRetry(() => import('./voiceWaves.tsx').then((m): typeof none => ({ default: m.Halo })).catch(() => none));

/**
 * The box's foot while it listens, as the app's (ComposerBox's dictation row): ✕ (nothing goes in),
 * the waves of what the microphone hears and how long it has, and ✓ (done: the words go in), a halo breathing behind it.
 */
export const DictationFoot = memo(function DictationFoot({ mic }: { mic: ReturnType<typeof useComposerMic> }) {
  return (
    <div className="dictation-foot">
      <button type="button" className="icon-btn dictation-cancel" aria-label="Cancel Dictation" title="Cancel dictation: nothing goes into the box" onClick={mic.cancel}>
        <Icon name="close" />
      </button>
      <Suspense fallback={<span className="dictation-waves" />}>
        <Waves levels={mic.levels} />
      </Suspense>
      <button type="button" className="dictation-done" aria-label="Stop dictation" title="Done: the words go into the box" onClick={mic.toggle}>
        <Suspense fallback={null}>
          <Halo levels={mic.levels} />
        </Suspense>
        <span className="disc">
          <Icon name="check" size={18} />
        </span>
      </button>
    </div>
  );
});

/** What the browser is hearing but hasn't settled on yet: above the box, muted, its end (three lines at most). */
// Memoized: the box it sits under draws on every key; this only when what's heard changes.
export const DictationHeard = memo(function DictationHeard({ heard }: { heard: string }) {
  return heard ? (
    <p className="dictation-heard" aria-live="polite">
      {heard.length > 240 ? `…${heard.slice(-240)}` : heard}
    </p>
  ) : null;
});

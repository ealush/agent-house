import { memo, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { triggerAt, type Trigger } from './Suggest.tsx';
import { clipboardFiles } from './clipboard.ts';
import { useDictation, type VoiceHost } from './dictation.ts';
import { Icon } from './icons.tsx';
import { haptic } from './haptic.ts';
import { isLargePaste } from './snippets.ts';

// The one composer core (CMP-05), as the app's ComposerBox has roles: every box you write
// to an agent in (a session's, New session's first message, a note) completes the same way,
// takes files the same way, and can be dictated into. Each box keeps its own text, files
// and layout; this is what they share.
//
//   const done = useCompletion('note', text, caret);
//   const items = useSuggestions(client, '', done.trigger, dir);          // the role's own source
//   const pick = useCompletionPicker(done, items, (it, t) => replace(t, it.value));
//   <textarea {...pick.field} onKeyDown={(e) => pick.onKey(e) || …} onPaste={pasteFiles(attach)} />
//   {pick.suggesting && <SuggestList {...pick.list} items={items} index={pick.index} onPick={pick.take} … />}
//   <ComposerMic role="note" onSaid={…} />

export type ComposerRole = 'session' | 'shell' | 'new-session' | 'note' | 'reviewer';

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
export function useCompletionPicker<T>(completion: ReturnType<typeof useCompletion>, items: T[], accept: (item: T, trigger: Trigger) => void) {
  const { trigger } = completion;
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [trigger?.kind, trigger?.query]);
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
      setIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
      return true;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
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
    index: Math.min(index, Math.max(0, items.length - 1)),
    take,
    onKey,
    /** For the text box: what it completes, and the choice current now. */
    field: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': suggesting ? listId : undefined,
      'aria-activedescendant': suggesting ? optionId(Math.min(index, items.length - 1)) : undefined,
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
 * Dictation into a box: what's said goes in at the end. `host`: the box's host, whose speech
 * subscription hears it when Settings → Voice picked one; else the browser does. Shown where
 * one of them can listen and the role takes a mic.
 */
export function useComposerMic(role: ComposerRole, onSaid: (said: string) => void, host?: VoiceHost) {
  const { available, listening, writing, toggle } = useDictation(onSaid, host);
  // One object while listening doesn't change: the mic doesn't draw again with each key.
  const latest = useRef(toggle);
  latest.current = toggle;
  const shown = available && ROLES[role].mic;
  return useMemo(() => ({ shown, listening, writing, toggle: () => latest.current() }), [shown, listening, writing]);
}

/** The mic button, the same in every box. While the host writes down what was said, it waits. */
export const ComposerMic = memo(function ComposerMic({ mic, className = 'icon-btn' }: { mic: ReturnType<typeof useComposerMic>; className?: string }) {
  if (!mic.shown) return null;
  const label = mic.writing ? 'Writing down what you said' : mic.listening ? 'Stop dictation' : 'Dictate';
  return (
    <button type="button" className={`${className} ${mic.listening ? 'live' : ''} ${mic.writing ? 'writing' : ''}`} title={label} aria-label={label} aria-pressed={mic.listening} aria-busy={mic.writing || undefined} aria-disabled={mic.writing || undefined} onClick={mic.toggle}>
      <Icon name="mic" />
    </button>
  );
});

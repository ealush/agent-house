import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dropWords, keepWords, onWords, wordsOf, wordsVersion, type Words, type WordsKind } from './words.ts';

/** Changes as words beside a box, a message, or a closed window's words come and go (words.ts). */
export const useWordsVersion = () => useSyncExternalStore(onWords, wordsVersion);

/**
 * A box's words, for a box whose host keeps no draft: on this device from the key that wrote them
 * (words.ts), until they're sent or you empty it, over a reload, a crash, or its panel closed.
 */
export function useKeptWords(kind: WordsKind, base: string, uid: string, extra?: Pick<Partial<Words>, 'on' | 'data'>) {
  const at = `${base} ${uid}`;
  const [box, setBox] = useState(() => ({ at, text: wordsOf(kind, base, uid)?.text ?? '' }));
  // Another session's box: what was left in that one.
  const text = box.at === at ? box.text : (wordsOf(kind, base, uid)?.text ?? '');
  const now = useRef(text);
  now.current = text;
  const set = (next: string | ((was: string) => string)) => {
    const words = typeof next === 'function' ? next(now.current) : next;
    now.current = words;
    if (words.trim()) keepWords({ kind, base, uid, text: words, ...extra });
    else dropWords(kind, base, uid);
    setBox({ at, text: words });
  };
  // A closed window's, found after the box was drawn: in it while it's empty.
  const version = useWordsVersion();
  useEffect(() => {
    const kept = wordsOf(kind, base, uid)?.text;
    if (kept && !now.current) setBox({ at, text: kept });
  }, [version, at]);
  return [text, set] as const;
}

import { useEffect, useState } from 'react';

/**
 * A word that stands for `ms` and goes: "Copied" on the button just pressed. Said again while it
 * stands, its time starts anew; what said it going away takes the timer with it.
 */
export function useBriefly<T>(ms: number): [T | null, (word: T | null) => void] {
  // An object each time, so the same word said again is a change.
  const [said, setSaid] = useState<{ word: T | null }>({ word: null });
  useEffect(() => {
    if (said.word === null) return;
    const t = setTimeout(() => setSaid({ word: null }), ms);
    return () => clearTimeout(t);
  }, [said, ms]);
  return [said.word, (word) => setSaid({ word })];
}

import type { CSSProperties } from 'react';
import { Icon, type IconName } from './icons.tsx';
import type { PullMark } from './pullStands.ts';

// How a pull request stands, as a sign: told apart by shape alone, with no color to go by.
const GLYPH: Partial<Record<PullMark, IconName>> = { pass: 'check', fail: 'close', pending: 'clock', merged: 'merge', closed: 'ban', draft: 'edit', open: 'pull', old: 'history' };
const ASK = 'M8.5 8.5a3.5 3.5 0 1 1 5.3 3c-1.2.7-1.8 1.4-1.8 2.8M12 18.4v.1';

export function PullGlyph({ mark, size }: { mark: PullMark; size: number }) {
  const icon = GLYPH[mark];
  if (icon) return <Icon name={icon} size={size} />;
  // Only here, so not among the page's icons.
  return (
    <svg className="icon" viewBox="0 0 24 24" style={{ '--icon': `${size / 14}rem` } as CSSProperties} fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ASK} />
    </svg>
  );
}

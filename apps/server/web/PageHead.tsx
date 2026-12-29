import type { ReactNode } from 'react';
import { Icon } from './icons.tsx';
import { shortcutTitle } from './shortcuts.tsx';
import type { CommandId } from './shortcuts.ts';

// What every page is made of, drawn one way (docs/spec/11-design-system.md DS-6): its header, the
// headings over its lists, and its New button. ListRow.tsx has the rows, states.tsx their marks.

/** The heading over a list: small, semibold, quiet. `first`: nothing above it on the page. `action` sits at the row's end. */
export function SectionLabel({ children, count, also, first = false, flip, action, rolls }: { children: ReactNode; count?: ReactNode; /** Said after the count. */ also?: ReactNode; /** Of what, for a count that rolls as it changes (rollDigits.ts). */ rolls?: string; first?: boolean; /** Its key, in a list that moves its rows (useFlip.ts). */ flip?: string; action?: ReactNode }) {
  const heading = (
    <h2 className={`section-label${first ? ' first' : ''}`} data-flip={flip}>
      <span className="section-name" dir="auto">{children}</span>
      {count != null && <span className="count" data-rolls={rolls}>{count}</span>}
      {also && <span className="count">{also}</span>}
    </h2>
  );
  if (!action) return heading;
  return (
    <div className={`section-row${first ? ' first' : ''}`}>
      {heading}
      {action}
    </div>
  );
}

/**
 * The page's New button: the same one on every page. A pointer gets the word and a plus, its
 * shortcut in the tooltip; `round` is a phone's, the plus alone in a circle a thumb can reach.
 */
export function NewButton({ label, command, onClick, round = false, here = false }: { label: string; command?: CommandId; onClick: () => void; round?: boolean; /** What it opens is on screen. */ here?: boolean }) {
  if (round)
    return (
      <button type="button" className="icon-btn round light" onClick={onClick} aria-label={label}>
        <Icon name="plus" size={22} />
      </button>
    );
  return (
    <button type="button" className={`btn new-btn${here ? ' on' : ''}`} aria-current={here ? 'page' : undefined} onClick={onClick} title={command ? shortcutTitle(label, command) : undefined}>
      <Icon name="plus" size={14} />
      {label}
    </button>
  );
}

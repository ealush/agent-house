import type { MouseEvent, ReactNode } from 'react';
import { opensElsewhere } from './sessionKeys.ts';

type Props = {
  /** An icon or an agent's mark; every row of a list has one or none does, so their words line up. */
  lead?: ReactNode;
  title: ReactNode;
  /** The quiet line: beside the title for a pointer, under it for a finger. */
  sub?: ReactNode;
  /** The row's one mark and its time, at its end. */
  trail?: ReactNode;
  /**
   * What else can be done with it: small buttons over the row's end, shown to a pointer resting on
   * the row and to the keyboard inside it. A finger sees only those marked `list-row-more` (the ···
   * that opens the rest as a menu).
   */
  actions?: ReactNode;
  onOpen?: () => void;
  /** A right click on it: the same menu as its ···. */
  onMenu?: () => void;
  /** Where it goes, when it has an address: ⌘/Ctrl or a middle click then opens a new tab. */
  href?: string;
  /** Shown beside the list. A neutral tint, never louder than what needs you. */
  selected?: boolean;
  /** Something in it nobody has looked at yet: the title is bolder. */
  unseen?: boolean;
  /** Its key, in a list that moves its rows (useFlip.ts). */
  flip?: string;
};

/**
 * One row of any list: 36 px for a pointer, 60 pt and two lines for a finger, in a
 * `<ul className="list-rows">`. The whole row opens; its other actions wait until they're wanted.
 */
export function ListRow({ lead, title, sub, trail, actions, onOpen, onMenu, href, selected = false, unseen = false, flip }: Props) {
  const inside = (
    <>
      {lead && <span className="list-row-lead">{lead}</span>}
      <span className="list-row-text">
        <span className="list-row-title">{title}</span>
        {sub && <span className="list-row-sub">{sub}</span>}
      </span>
      {trail && <span className="list-row-trail">{trail}</span>}
    </>
  );
  const main = `list-row-main${unseen ? ' unseen' : ''}`;
  const current = selected ? true : undefined;
  return (
    <li className={`list-row${selected ? ' on' : ''}`} data-flip={flip}
      onContextMenu={
        onMenu &&
        ((e: MouseEvent) => {
          e.preventDefault();
          onMenu();
        })
      }
    >
      {href ? (
        <a
          className={main}
          href={href}
          draggable={false}
          aria-current={current}
          onClick={(e: MouseEvent) => {
            if (!onOpen || opensElsewhere(e)) return;
            e.preventDefault();
            onOpen();
          }}
        >
          {inside}
        </a>
      ) : onOpen ? (
        <button type="button" className={main} aria-current={current} onClick={onOpen}>
          {inside}
        </button>
      ) : (
        <div className={main}>{inside}</div>
      )}
      {actions && <span className="list-row-acts">{actions}</span>}
    </li>
  );
}

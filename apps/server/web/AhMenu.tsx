import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.tsx';
import { steady } from './steadyMenu.ts';

// One menu for every ··· and row menu (A11Y-14): a real menu to a screen reader (menu,
// menuitem, menuitemcheckbox), arrow keys and typeahead, Escape and focus back to where it
// was, and it stays open when the pointer wanders off it. A popover beside its button on a
// desktop or an iPad, an action sheet near the thumb on a phone.
//
// Its behaviour is React Aria's Menu (AhMenuView.tsx). That lives in its own chunk, fetched
// once the page is idle (main.tsx) or when a menu first opens, so it costs the page's first
// load nothing. The items are data, so building a menu never pulls React Aria in. A menu is
// never dead for want of that chunk (offline before it came, a deploy that took it away):
// it opens as a plain menu of the same items, and React Aria is asked for again.
//
//   <button ref={more} onClick={() => setOpen(!open)} aria-expanded={open}>···</button>
//   <AhMenu label="More" trigger={more} open={open} onOpenChange={setOpen} sheet={narrow} items={[
//     { id: 'rename', label: 'Rename', onAction: rename, end: <ShortcutHint id="rename" /> },
//     { separator: true },
//     { id: 'kill', label: 'Terminate', onAction: kill, danger: true },
//   ]} />

export type MenuAction = {
  id: string;
  /** What it says, and what typeahead matches. */
  label: string;
  onAction: () => void;
  /** Before the label (an icon, a logo). */
  icon?: ReactNode;
  /** After it: a value, a count, a shortcut's keycaps. */
  end?: ReactNode;
  /** A screen reader's name when the label alone isn't it. */
  ariaLabel?: string;
  /** A second line under the label (what a Space holds). */
  detail?: string;
  /** The label's own class (an agent's name under its logo). */
  labelClassName?: string;
  danger?: boolean;
  disabled?: boolean;
  /** An on/off item (menuitemcheckbox): its state. */
  checked?: boolean;
  /** The menu stays open once it's chosen (ticking several, as Search's status chip does). */
  keepOpen?: boolean;
  className?: string;
};

/** A second level: what's needed now and then, behind one line by its name. */
export type MenuSub = { id: string; label: string; icon?: ReactNode; sub: MenuEntry[] };

export type MenuEntry =
  | MenuAction
  | MenuSub
  | { separator: true; id?: string }
  /** Items under a heading (a screen reader hears the group's name). */
  | {
      /** Its heading ('' for none: a group only a screen reader hears, by `label`). */
      section: string;
      id: string;
      label?: string;
      className?: string;
      style?: CSSProperties;
      items: MenuAction[];
      labelClassName?: string;
      labelTitle?: string;
      /** One of its items is the choice (menuitemradio): the one `checked`. */
      radio?: boolean;
    };

/** What takes something away stands apart, below a line: a list's own order puts it last. */
export const dangerApart = (items: MenuAction[]): MenuEntry[] =>
  items.flatMap((it, i) => (i > 0 && it.danger && !items[i - 1].danger ? [{ separator: true as const, id: `apart-${it.id}` }, it] : [it]));

export type AhMenuProps = {
  /** The menu's name (its button's, usually). */
  label: string;
  /** The button that opens it: the popover is placed against it, and focus goes back to it. */
  trigger: RefObject<HTMLElement | null>;
  /** Where focus goes once it's shut when the button itself is hidden then (a row's ···). */
  returnFocus?: RefObject<HTMLElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: MenuEntry[];
  /** A phone: an action sheet instead of a popover. */
  sheet?: boolean;
  /** Which edge of the button it lines up with: its end (a ··· at a row's end), or its start (a title). */
  align?: 'start' | 'end';
  /** Beside the button instead of under it: a sidebar row's, so it covers no other row. */
  beside?: boolean;
  className?: string;
};

/** Entries behind one line by their name; one alone is itself, and none is nothing. */
export function under(id: string, label: string, sub: MenuEntry[]): MenuEntry[] {
  if (sub.filter((e) => !('separator' in e)).length < 2) return sub.filter((e) => !('separator' in e));
  // A line between two groups only: what's around it may not be there.
  return [{ id, label, sub: sub.filter((e, i) => !('separator' in e) || (i > 0 && i < sub.length - 1 && !('separator' in sub[i - 1]))) }];
}

/**
 * One level at a time in the same place (a phone's sheet, the plain menu): the entries on show, the
 * second level's name when that's it, and the ways in and back. `turned` is false until the first turn.
 */
export function useLevels(items: MenuEntry[]) {
  const [at, setAt] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const sub = items.find((e): e is MenuSub => 'sub' in e && e.id === at);
  const behind = useSteady(sub?.sub ?? [], sub ? sub.id : null);
  return {
    sub,
    entries: sub ? behind : items,
    into: (id: string) => {
      setFrom(null);
      setAt(id);
    },
    back: () => {
      setFrom(at);
      setAt(null);
    },
    /** The line you came back from: where focus goes. */
    from,
  };
}

/** These entries while `level` is open (null: shut), each where it stood when it opened (steadyMenu.ts). */
export function useSteady(items: MenuEntry[], level: string | null): MenuEntry[] {
  const held = useRef<{ level: string | null; items: MenuEntry[] | null }>({ level: null, items: null });
  const shown = level === null ? items : steady(held.current.level === level ? held.current.items : null, items);
  held.current = { level, items: level === null ? null : shown };
  return shown;
}

type View = (props: AhMenuProps) => ReactNode;
let View: View | null = null;
let loading: Promise<void> | null = null;
/** Menus waiting on the behaviour, told when it's here. */
const waiting = new Set<() => void>();
/** How soon a chunk that didn't come is asked for again (and at once when the device is back online). */
const RETRY_MS = 5000;

/**
 * Fetch the menu's behaviour (React Aria) now; main.tsx asks once the page is idle. A load that
 * fails (offline, a deploy that took the chunk away) is forgotten, so the next ask tries again.
 */
export function loadMenus(): Promise<void> {
  loading ??= import('./AhMenuView.tsx')
    .then((m) => {
      // A failure main.tsx took over (to reload the page) arrives as nothing at all.
      if (!m?.AhMenuView) throw new Error("the menu didn't load");
      View = m.AhMenuView;
      for (const done of waiting) done();
    })
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}

/**
 * Where a menu is drawn: on the page itself, since a header or a pane clips what's inside it; or in
 * the dialog its button is in, since a modal dialog covers the page and leaves nothing outside it to press.
 */
export const menuRoot = (trigger: RefObject<HTMLElement | null>): HTMLElement => trigger.current?.closest<HTMLElement>('dialog[open]') ?? document.body;

/**
 * A menu that is never dead: React Aria's once its chunk is here; while that chunk can't be
 * had, a plain one with the same items (AhMenuFallback), retried every few seconds and when
 * the device is back online.
 */
export function AhMenu(given: AhMenuProps) {
  const [, loaded] = useState(0);
  const [failed, setFailed] = useState(false);
  // From when it's drawn: until its code is here there is no line to miss.
  const props = { ...given, items: useSteady(given.items, given.open && (View || failed) ? 'first' : null) };
  const { open } = props;
  useEffect(() => {
    if (!open || View) return;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const done = () => !stopped && loaded((n) => n + 1);
    const attempt = () => {
      clearTimeout(retry);
      loadMenus().catch(() => {
        if (stopped) return;
        setFailed(true);
        retry = setTimeout(attempt, RETRY_MS);
      });
    };
    waiting.add(done);
    attempt();
    addEventListener('online', attempt);
    return () => {
      stopped = true;
      clearTimeout(retry);
      waiting.delete(done);
      removeEventListener('online', attempt);
    };
  }, [open]);
  if (!open) return null;
  if (View) return <View {...props} />;
  return failed ? <AhMenuFallback {...props} /> : null;
}

/**
 * The same menu without React Aria, for while its chunk can't be had: a menu of menu items,
 * the first focused, arrows to move, Escape or a press outside to close, focus back to the
 * button. Under the button, or at the bottom of a phone's screen.
 */
function AhMenuFallback({ label, trigger, onOpenChange, items, sheet, className = '' }: AhMenuProps) {
  const box = useRef<HTMLDivElement>(null);
  const level = useLevels(items);
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const close = (refocus = true) => {
    onOpenChange(false);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const r = trigger.current?.getBoundingClientRect();
    if (r && !sheet) setAt({ top: r.bottom + 6, right: Math.max(8, innerWidth - r.right) });
  }, []);
  // The first item takes focus once the menu is placed (hidden until then, it can't).
  const placed = sheet || !!at;
  useEffect(() => {
    // On the current choice, as a native menu opens; else the first item.
    if (!placed) return;
    const find = (sel: string) => box.current?.querySelector<HTMLElement>(sel);
    (level.from ? find(`[data-sub="${level.from}"]`) : (find('[role=menuitemradio][aria-checked=true]') ?? find('[role^=menuitem]:not([aria-disabled=true])')))?.focus({ preventScroll: true });
  }, [placed, level.sub?.id]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not([aria-disabled=true])') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      all[(n + all.length) % all.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(all.length - 1);
    else if (level.sub && (e.key === 'Escape' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      level.back();
    } else if (e.key === 'ArrowRight' && document.activeElement instanceof HTMLElement && document.activeElement.dataset.sub) {
      e.preventDefault();
      level.into(document.activeElement.dataset.sub);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      close();
    }
  };
  const item = (a: MenuAction, radio?: boolean) => (
    <button
      key={a.id}
      type="button"
      role={radio ? 'menuitemradio' : a.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={a.checked}
      aria-label={a.ariaLabel}
      aria-disabled={a.disabled || undefined}
      tabIndex={-1}
      className={`${a.danger ? 'danger' : ''} ${a.className ?? ''}`}
      onClick={() => {
        if (a.disabled) return;
        if (!a.keepOpen) close(false);
        a.onAction();
      }}
    >
      {a.icon}
      <span className={a.labelClassName ?? 'grow'}>{a.detail ? <><span>{a.label}</span><span className="menu-item-detail">{a.detail}</span></> : a.label}</span>
      {a.checked && (
        <span className="check" aria-hidden>
          <Icon name="check" size={15} />
        </span>
      )}
      {a.end}
    </button>
  );
  return createPortal(
    <div
      ref={box}
      role="menu"
      aria-label={label}
      className={`menu ah-menu ah-menu-plain ${sheet ? 'sheet' : ''} ${className}`}
      style={
        sheet
          ? { position: 'fixed', left: 8, right: 8, bottom: 'calc(8px + var(--safe-bottom))', zIndex: 'var(--layer-sheet)' }
          : { position: 'fixed', top: at?.top ?? 0, right: at?.right ?? 8, left: 'auto', zIndex: 'var(--layer-sheet)', visibility: at ? undefined : 'hidden' }
      }
      onKeyDown={onKeyDown}
    >
      {level.sub && (
        <button type="button" role="menuitem" tabIndex={-1} className="menu-back" aria-label={`Back from ${level.sub.label}`} onClick={level.back}>
          <Icon name="back" size={18} />
          <span className="grow">{level.sub.label}</span>
        </button>
      )}
      {level.entries.map((e, i) =>
        'sub' in e ? (
          <button key={e.id} type="button" role="menuitem" aria-haspopup="menu" data-sub={e.id} tabIndex={-1} onClick={() => level.into(e.id)}>
            {e.icon}
            <span className="grow">{e.label}</span>
            <Icon name="chevron-right" size={14} />
          </button>
        ) : 'separator' in e ? (
          <div key={`sep-${i}`} role="separator" className="menu-sep" />
        ) : 'section' in e ? (
          <div key={e.id} role="group" aria-label={e.label ?? e.section} className={e.className} style={e.style}>
            {e.section && (
              <span className={`menu-section-label ${e.labelClassName ?? ''}`} title={e.labelTitle} aria-hidden>
                {e.section}
              </span>
            )}
            {e.items.map((a) => item(a, e.radio))}
          </div>
        ) : (
          item(e)
        ),
      )}
    </div>,
    menuRoot(trigger),
  );
}

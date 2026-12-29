import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { menuRoot } from './AhMenu.tsx';
import { ActionSheet } from './sheet.tsx';
import type { Preset } from './api.ts';
import type { CommandId } from './shortcuts.ts';
import { shortcutTitle, useCommand } from './shortcuts.tsx';
import { focusFirst } from './rove.ts';
import { onPressOutside } from './closingPress.ts';

/** The machine joined to a host that something runs on; none when it's the host itself. */
type On = { id: string } | null;
/** Resolves an agent's preset (with its live model catalog) on a given host, or a machine joined to it. */
export const PresetsContext = createContext<(host: string, id: string | null, on?: On) => Preset | undefined>(() => undefined);
export const usePreset = (host: string, id: string | null, on?: On) => useContext(PresetsContext)(host, id, on);
/** Every preset a host, or a machine joined to it, offers (to start or continue a conversation in another agent). */
export const HostPresetsContext = createContext<(host: string, on?: On) => Preset[]>(() => []);
/** What each host supports (its state's `features`): a host without an entry doesn't have it. */
export const HostFeaturesContext = createContext<(host: string) => Record<string, number> | undefined>(() => undefined);

export type Pick = { model?: string; effort?: string };

/** An effort as a person says it: agents call one "xhigh". */
export const effortName = (effort: string) => (effort.toLowerCase() === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1));

/** A menu whose code is still on its way: open, and saying so. */
export const COMING = <div className="picker"><p className="hint">Loading…</p></div>;

/** An Enter held down opens a menu, or chooses in it, once: its repeats press nothing. */
export const onlyOnce = (e: React.KeyboardEvent): void => void (e.repeat && e.key === 'Enter' && e.preventDefault());

/** A button that opens a popover; a press outside it, or Escape, closes it and does nothing else. */
export function Popover({ label, name, className, children, up = true, align = 'left', title, command, active = false, tabIndex, keepFocus = false, menu, dialog, sheet = false, held }: { label: React.ReactNode; /** What a screen reader calls it, when its label is a value (a branch). */ name?: string; className?: string; children: (close: () => void) => React.ReactNode; up?: boolean; align?: 'left' | 'right'; title?: string; command?: CommandId; active?: boolean; tabIndex?: number; /** Pressing it leaves focus (and a phone's keyboard) where it was. */ keepFocus?: boolean; /** A menu of actions (its name): a menu to a screen reader, its buttons role="menuitem". */ menu?: string; /** A phone's: it rises from the bottom edge, as AhMenu's does. */ sheet?: boolean; /** What's in it is no list of actions: a dialog by this name to a screen reader. */ dialog?: string; /** Whether it's open is kept by who draws it. */ held?: { open: boolean; set: (open: boolean) => void } }) {
  const own = useState(false);
  const [open, setOpen] = held ? [held.open, held.set] : own;
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useCommand(command ?? 'pick-model', () => setOpen(!open), !!command && active);
  useEffect(() => {
    if (!open) return;
    // Opens on the current choice, as a native menu does; arrows move from there.
    const before = document.activeElement as HTMLElement | null;
    // keepFocus under a finger: the menu opens without taking focus from the box (and its keyboard).
    const stay = keepFocus && matchMedia('(hover: none)').matches;
    const current = body.current?.querySelector<HTMLElement>('.check')?.closest<HTMLElement>('button');
    if (stay) {
      // nothing: a tap chooses
    } else if (current) current.focus();
    else {
      // The menu itself till then: what's typed meanwhile isn't your words'.
      if (dialog) body.current?.focus({ preventScroll: true });
      focusFirst(body.current);
    }
    let escaped = false;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Claimed: whatever holds the picker (a screen, a composer) doesn't also close.
      e.preventDefault();
      escaped = true;
      setOpen(false);
    };
    // A sheet has its own ways out: Cancel, the page behind it, a finger down.
    const unpress = sheet ? () => {} : onPressOutside((t) => !!ref.current?.contains(t), () => setOpen(false));
    document.addEventListener('keydown', esc);
    return () => {
      unpress();
      document.removeEventListener('keydown', esc);
      // Closed by a choice or Escape: the keyboard goes back where it was (the composer,
      // when the picker came from a shortcut there), or to the button that opened it.
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected && !body.current?.contains(a) && a !== button.current) return;
      const back = before && before.isConnected && !body.current?.contains(before) ? before : button.current;
      // At once after Escape: a session that's opening hands it to your words the next frame (Session.tsx).
      if (escaped) return back?.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        // Not from what has taken it since: you've gone on, or another opened as this one closed.
        const now = document.activeElement;
        if (!now || now === document.body || now === a || !now.isConnected) back?.focus({ preventScroll: true });
      });
    };
  }, [open]);
  return (
    <div className="popover-wrap" ref={ref} onKeyDown={onlyOnce}>
      <button ref={button} type="button" className={className} tabIndex={tabIndex} aria-label={name} aria-expanded={open} aria-haspopup={menu ? 'menu' : dialog ? 'dialog' : undefined} title={command ? shortcutTitle(title ?? '', command) : title} onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && sheet && createPortal(
        <ActionSheet label={menu ?? title ?? ''} onClose={() => setOpen(false)}>
          <div ref={body} data-rove role={menu ? 'menu' : undefined} aria-label={menu} className="menu sheet">
            {children(() => setOpen(false))}
          </div>
        </ActionSheet>,
        menuRoot(button),
      )}
      {open && !sheet && (
        <div className={`popover opens ${up ? 'up' : 'down'} ${align === 'right' ? 'right' : ''}`}>
          <div ref={body} data-rove role={menu ? 'menu' : dialog ? 'dialog' : undefined} tabIndex={dialog ? -1 : undefined} aria-label={menu ?? dialog}>
            {children(() => setOpen(false))}
          </div>
        </div>
      )}
    </div>
  );
}

import { createContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { HostApi, RunsOn, Win } from './api.ts';
import { contextMenu } from './contextMenu.ts';
import { haptic } from './haptic.ts';
import { lazyPage } from './hostReach.ts';
import { whenIdle } from './idle.ts';
import { SESSION_THERE } from './machines.ts';
import type { IconName } from './icons.tsx';
import { commandLabel, runCommandSoon } from './shortcuts.ts';
import { confirmTerminate } from './Sidebar.tsx';
import { copySessionLink } from './selection.ts';
import { elsewhere } from './sessionKeys.ts';
import { canShare, shareLink } from './share.ts';
import { sessionLink } from './sessionKeys.ts';
import type { SwipeAction } from './Swipe.tsx';
import type { Handoff } from './Handoff.tsx';

export type PressItem = { label: string; icon?: IconName; danger?: boolean; run: () => void };

const TOUCH = typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;

// The menu itself loads once the page is idle, where a finger can hold a row: held before that, it opens as it comes (`onceHere`).
const PressMenu = lazyPage(() => import('./PressMenuView.tsx').then((m) => ({ default: m.PressMenu })));
if (TOUCH) whenIdle(PressMenu.fetch);

/** Runs `open` once the menu is here, unless you've pressed, typed or gone somewhere by then: that calls it off. */
function onceHere(open: () => void) {
  if (PressMenu.here()) return open();
  const off = new AbortController();
  for (const step of ['pointerdown', 'keydown', 'hashchange', 'popstate']) addEventListener(step, () => off.abort(), { capture: true, signal: off.signal });
  void PressMenu.wait().then(() => !off.signal.aborted && open()).catch(() => {}).finally(() => off.abort());
}

/**
 * A list row's menu the way iOS opens one: hold a finger on the row and it lifts out of
 * the list over the blurred page, its actions in a menu under it (over it near the
 * bottom); a tap anywhere else puts it back. The lift opens nothing (contextMenu.ts).
 * Touch screens only; a pointer has the row's own ··· and hover.
 *
 *   const { bind, menu } = usePressMenu();
 *   <button {...bind(() => items)}>…</button> … {menu}
 */
export function usePressMenu(): { bind: (items: () => PressItem[], w?: Win | false) => Partial<ReturnType<typeof contextMenu>>; menu: ReactNode } {
  const [at, setAt] = useState<{ el: HTMLElement; items: PressItem[]; w?: Win | false } | null>(null);
  const bind = (items: () => PressItem[], w?: Win | false) => {
    if (!TOUCH) return {};
    let el: HTMLElement | null = null;
    const press = contextMenu(() => {
      if (!el) return;
      haptic('rigid');
      const row = el;
      onceHere(() => row.isConnected && setAt({ el: row, items: items(), w }));
    });
    return {
      ...press,
      onPointerDown: (e: React.PointerEvent) => {
        el = e.currentTarget as HTMLElement;
        press.onPointerDown(e);
      },
      onContextMenu: (e: React.MouseEvent) => {
        el = e.currentTarget as HTMLElement;
        press.onContextMenu(e);
      },
    };
  };
  // In the app, not the body: the lifted copy keeps the phone's row layout (.narrow .row).
  const menu = at && createPortal(<PressMenu anchor={at.el} items={at.items} session={at.w} onClose={() => setAt(null)} />, at.el.closest('.app') ?? document.body);
  return { bind, menu };
}

/** What a session row's held-finger menu can do without opening the session first. */
export type SessionActions = {
  open: (w: Win) => void;
  pin: (w: Win) => void;
  fork: (w: Win) => void;
  kill: (w: Win) => void;
  /** Whether something works for it on the machine it runs on, by the version that brought it (machines.ts). */
  works: (x: { host: string; runsOn?: RunsOn | null }, version: number) => boolean;
  /** The agents on the machine it runs on; null when they're its ah's own. */
  agentsOn: (x: { host: string; runsOn?: RunsOn | null }) => string[] | null;
  /** The machines of an ah's House whose files can be asked for now: '' is the ah itself. None before one joins. */
  machines: (host: string) => string[];
  /** A session an ah lists, running or ended: where it is. */
  find: (host: string, uid: string) => { host: string; runsOn?: RunsOn | null } | null;
  /** Whether a session of this agent, listed by this ah, can go on on another machine. */
  movable: (host: string, agent: string | null) => boolean;
  move: (w: Win) => void;
  client?: (host: string) => HostApi;
};
export const SessionActionsContext = createContext<SessionActions | null>(null);

/** A session row's menu: the desktop sidebar row's choices, in its words (Sidebar.tsx). */
export function sessionItems(w: Win, a: SessionActions, handoff: Handoff | null = null): PressItem[] {
  const away = elsewhere();
  const there = a.works(w, SESSION_THERE);
  const thenRun = (id: Parameters<typeof runCommandSoon>[0]) => () => {
    a.open(w);
    runCommandSoon(id);
  };
  return [
    // In the row menu's order: what you'd come for first, the rest after, the one that ends it last.
    { label: 'Open', icon: 'terminal', run: () => a.open(w) },
    { label: commandLabel('rename'), icon: 'edit', run: thenRun('rename') },
    ...(w.agent
      ? [
          ...(there ? [{ label: commandLabel('fork'), icon: 'fork' as const, run: () => a.fork(w) }] : []),
          { label: commandLabel('send-to'), icon: 'send' as const, run: thenRun('send-to') },
        ]
      : []),
    { label: w.pinned ? 'Unpin' : commandLabel('pin'), icon: 'pin', run: () => a.pin(w) },
    // To paste into another session's box.
    { label: 'Copy link', icon: 'copy', run: () => copySessionLink(w.key) },
    // To another device or person: the device's share sheet, where it has one.
    ...(canShare ? [{ label: 'Share…', icon: 'share' as const, run: () => shareLink(sessionLink(w.key, location.origin), w.title) }] : []),
    ...(handoff?.key === w.key ? [{ label: `Hide “From ${handoff.device}”`, icon: 'close' as const, run: handoff.dismiss }] : []),
    ...(there ? [{ label: 'Terminal', icon: 'terminal' as const, run: thenRun('panel-terminal') }] : []),
    ...(away ? [{ label: away.label, icon: 'external' as const, run: () => away.open(w.key) }] : []),
    ...(a.movable(w.host, w.agent) ? [{ label: commandLabel('move-machine'), icon: 'reload' as const, run: () => a.move(w) }] : []),
    {
      label: commandLabel('terminate'),
      icon: 'trash',
      danger: true,
      run: () =>
        void confirmTerminate(w).then((ok) => {
          if (ok) a.kill(w);
        }),
    },
  ];
}

/** A session row's swipe actions (Swipe.tsx): Pin, then Terminate outermost, so a full swipe asks to terminate. */
export function sessionSwipes(w: Win, a: SessionActions): SwipeAction[] {
  return [
    { label: w.pinned ? 'Unpin' : 'Pin', icon: 'pin', tone: 'accent', run: () => a.pin(w) },
    {
      label: 'Terminate',
      icon: 'trash',
      tone: 'danger',
      run: () =>
        void confirmTerminate(w).then((ok) => {
          if (ok) a.kill(w);
        }),
    },
  ];
}

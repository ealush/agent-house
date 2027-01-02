// The entries of a menu that chooses which Space's sessions are listed (docs/spec/17-spaces.md): the
// Inbox's title and the sidebar's heading open the same one, and choose the same thing.
import type { Win } from './api.ts';
import { capital, counts, type Doing } from './inboxLayout.ts';
import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { AhMenu, type MenuAction, type MenuEntry } from './AhMenu.tsx';
import type { State } from './api.ts';
import { Icon } from './icons.tsx';
import { projectLabel, type InboxProject } from './inboxProject.ts';
import { plainSpaces, spaceOn, type HostSpaces } from './spaces.ts';
import { needWords } from './status.ts';

export function spaceChoices({ projects, lists, needs, chosen, multiHost, onPick, more = [], onNewSpace }: { projects: InboxProject[]; lists: HostSpaces[]; /** How many need you there (null: everywhere). */ needs: (p: InboxProject | null) => number; chosen: InboxProject | null; multiHost: boolean; onPick: (p: InboxProject | null) => void; /** Between the Spaces and New Space…. */ more?: MenuEntry[]; onNewSpace?: () => void }): MenuEntry[] {
  const made = new Set(plainSpaces(lists).map((s) => `${s.host}\n${s.project}`));
  const item = (p: InboxProject | null): MenuAction => {
    const detail = p?.name ? (spaceOn(lists, p.host, p.name)?.projects ?? []).map((x) => x.split('/').pop()).join(', ') : '';
    const label = p ? projectLabel(p, multiHost) : 'All sessions';
    const n = needs(p);
    return {
      id: p ? `${p.host}\n${p.name}` : 'all',
      label,
      checked: p ? !!chosen && p.name === chosen.name && p.host === chosen.host : !chosen,
      labelClassName: 'grow menu-item-text',
      detail: detail || undefined,
      ariaLabel: n ? `${label}, ${needWords(n)}${detail ? `, ${detail}` : ''}` : undefined,
      end: n ? <span className="menu-needs">{n}</span> : undefined,
      onAction: () => onPick(p),
    };
  };
  const spaces = projects.filter((p) => made.has(`${p.host}\n${p.name}`));
  // Not in a Space (name ''): a spaces 3 host's sessions in none, after the Spaces.
  const none = projects.filter((p) => !p.name);
  // An older host's projects, which were its Spaces.
  const repos = projects.filter((p) => p.name && !made.has(`${p.host}\n${p.name}`));
  // One choice across them all: each block is a group of radio items.
  return [
    { section: '', label: 'All', id: 'all-group', radio: true, items: [item(null)] },
    ...(spaces.length > 0 ? [{ section: 'Spaces', id: 'spaces', radio: true, items: spaces.map(item) }] : []),
    ...(none.length > 0 ? [{ section: '', label: 'Not in a Space', id: 'none', radio: true, items: none.map(item) }] : []),
    ...(repos.length > 0 ? [{ section: spaces.length > 0 ? 'Projects' : '', label: 'Projects', id: 'projects', radio: true, items: repos.map(item) }] : []),
    ...more,
    ...(onNewSpace ? [{ separator: true } as const, { id: 'new-space', label: 'New Space…', onAction: () => onNewSpace(), end: <Icon name="plus" size={15} /> }] : []),
  ];
}

/** The hosts whose state says which Space each session is in (`spaces` 3): there a project is never a Space. */
export const spacedHosts = (all: State, hostStateFor?: (host: string) => State | null | undefined) =>
  new Set(all.hosts.map((h) => h.name).filter((h) => ((hostStateFor?.(h) ?? (h === all.hostname ? all : null))?.features?.spaces ?? 0) >= 3));

/** A button and the menu it opens. `named`: the menu's name; the button's own, when its words aren't it, is `label`. */
export function MenuButton({ named, label, title = named, className, children, wrap = '', trigger, ...menu }: { named: string; label?: string; title?: string; className: string; children: ReactNode; wrap?: string; trigger?: RefObject<HTMLButtonElement | null>; 'data-on'?: string | null; items: MenuEntry[]; align: 'start' | 'end'; sheet?: boolean; menuClass?: string }) {
  const [open, setOpen] = useState(false);
  const own = useRef<HTMLButtonElement>(null);
  const button = trigger ?? own;
  return (
    <span className={`menu-wrap ${wrap}`}>
      <button ref={button} type="button" className={className} data-on={menu['data-on']} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={title} onClick={() => setOpen(!open)}>
        {children}
      </button>
      <AhMenu label={named} trigger={button} open={open} onOpenChange={setOpen} sheet={menu.sheet} align={menu.align} items={menu.items} className={menu.menuClass} />
    </span>
  );
}

/** What a list can show: all, or only those that work, finished or are held up, with how many do. One nobody does can't be chosen. */
export const filters = (windows: Win[], only: Doing | null, pick: (d: Doing | null) => void): MenuAction[] =>
  [[null, null] as const, ...counts(windows)].map(([d, n]) => ({ id: capital(d), label: capital(d), checked: d === only, disabled: n === 0 && d !== only, end: d && <span className="menu-value">{n}</span>, onAction: () => pick(d) }));
/** A choice among some: each a radio item (AhMenu's `radio`). */
export const radios = <T extends string>(options: { id: T; label: string }[], value: T, pick: (v: T) => void): MenuAction[] =>
  options.map((o) => ({ id: o.id, label: o.label, checked: o.id === value, labelClassName: 'grow menu-item-text', onAction: () => pick(o.id) }));

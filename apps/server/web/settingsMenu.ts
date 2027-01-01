// Settings' sections and where you are among them. The Settings page itself loads lazily, so this
// module keeps clear of it; what the palette offers of it is settingsNodes.ts.
import { useEffect, useState } from 'react';

/** Each section's name, all the page has of them before Settings opens; the rest is settingsSections.ts. */
export const SECTION_NAMES = {
  appearance: 'Appearance',
  notifications: 'Notifications',
  shortcuts: 'Shortcuts',
  agents: 'Agents',
  'outside-agents': 'Outside agents',
  subscriptions: 'Subscriptions',
  voice: 'Voice',
  environment: 'Environment',
  spaces: 'Spaces',
  hosts: 'Hosts',
  security: 'Security',
  search: 'Search',
  storage: 'Storage',
  system: 'System',
} as const;

export type Section = keyof typeof SECTION_NAMES;

export const sectionHash = (id: Section) => `settings/${id}`;

/** The section a hash names (#settings/agents, or the older #security), or null for bare #settings (the first section on a desktop, the list on a phone). */
export function sectionPart(hash = typeof location === 'undefined' ? '' : location.hash): Section | null {
  const h = hash.replace(/^#/, '');
  if (h === 'security') return h;
  const part = h.startsWith('settings/') ? h.slice('settings/'.length) : '';
  if (part.startsWith('storage/')) return 'storage';
  return Object.hasOwn(SECTION_NAMES, part) ? (part as Section) : null;
}

/** The section in the hash, kept current: the phone's Settings sheet titles itself by it. */
export function useSectionPart(): Section | null {
  const [part, setPart] = useState(() => sectionPart());
  useEffect(() => {
    const on = () => setPart(sectionPart());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return part;
}

// A phone's Settings is a list you go into, as iOS's: a section opened from the list
// pushes, so Back pops to the list; one linked straight at returns to the list in place.
// The list and its sections scroll in one sheet: a section starts at its top, and Back
// finds the list where you left it (Settings.tsx).
let fromList = false;
let listTop = 0;
const sheet = () => document.querySelector<HTMLElement>('dialog.settings-sheet');
export function openSection(id: Section) {
  fromList = true;
  listTop = sheet()?.scrollTop ?? 0;
  // Pushed over the list's entry, with where Settings came from: closing the sheet from a
  // section steps back past both (App's goBack), not to a list that is no longer open.
  const s = history.state as Record<string, unknown> | null;
  history.pushState({ ...s, section: id }, '', `#settings/${id}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}
/** Where the phone's Settings sheet scrolls to as it shows a section (its top) or the list (where it was). */
export function placeSettingsScroll(section: Section | null) {
  const el = sheet();
  if (el) el.scrollTop = section ? 0 : listTop;
}
export function backToList() {
  if (fromList) history.back();
  else location.replace('#settings');
  fromList = false;
}

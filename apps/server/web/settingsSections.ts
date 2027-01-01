import type { IconName } from './icons.tsx';
import { hasHostsPage } from './machines.ts';
import { SECTION_NAMES, type Section } from './settingsMenu.ts';

// In the order people come for them: what this device keeps, then what the host does for every
// device. The desktop's list, the phone's and the palette's are all this one. It loads with them.
const SECTIONS: ReadonlyArray<{ id: Section; group: (typeof GROUPS)[number]; icon: IconName; detail: string }> = [
  { id: 'appearance', group: 'This device', icon: 'view', detail: 'Theme, pictures and the sidebar' },
  { id: 'notifications', group: 'This device', icon: 'bell', detail: 'Push alerts on this device' },
  { id: 'shortcuts', group: 'This device', icon: 'keyboard', detail: 'Every key, and changing one' },
  { id: 'agents', group: 'This host', icon: 'model', detail: 'Which agents New session offers' },
  { id: 'outside-agents', group: 'This host', icon: 'shield', detail: 'Registered outside agents, their Spaces and keys' },
  { id: 'subscriptions', group: 'This host', icon: 'chat', detail: 'Chat providers for side chats and Review' },
  { id: 'voice', group: 'This host', icon: 'mic', detail: 'Dictation, and reading messages aloud' },
  { id: 'environment', group: 'This host', icon: 'terminal', detail: 'Variables every session starts with' },
  { id: 'spaces', group: 'This host', icon: 'files', detail: 'The Spaces folder, and removed Spaces to restore' },
  { id: 'hosts', group: 'This host', icon: 'home', detail: 'The machines sessions run on: add, rename, pause, remove' },
  { id: 'security', group: 'This host', icon: 'shield', detail: 'Devices, passkeys and sign-in' },
  { id: 'search', group: 'This host', icon: 'search', detail: 'Content search and its index' },
  { id: 'storage', group: 'This host', icon: 'drive', detail: 'What ah keeps on each computer, and which projects take space' },
  { id: 'system', group: 'This host', icon: 'gear', detail: 'Updates, restart, agent hooks, logs' },
];

export const GROUPS = ['This device', 'This host'] as const;

/** The sections an ah has. */
export const sectionsOf = (features: Record<string, number> | undefined) =>
  SECTIONS.filter((s) => (s.id !== 'hosts' || hasHostsPage(features)) && (s.id !== 'storage' || (features?.storage ?? 0) >= 1) && (s.id !== 'outside-agents' || (features?.externalAgents ?? 0) >= 1)).map((s) => ({ ...s, label: SECTION_NAMES[s.id] }));

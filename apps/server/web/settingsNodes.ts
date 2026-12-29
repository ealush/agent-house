// Settings in the command palette. What a click does in settings runs right
// from the palette: the theme, reload, restart, rebuild, clear uploads.
// Anything that needs more than a click (typing a variable, signing in a
// device, a permission prompt) opens its settings page instead.
// Loads with the palette (CommandPalette.tsx) and with Settings, not with the page.
import { api } from './api.ts';
import { askConfirm, showError } from './ask.tsx';
import type { PaletteNode } from './paletteProviders.ts';
import { restartServer } from './restartServer.ts';
import type { Section } from './settingsMenu.ts';
import { sectionsOf } from './settingsSections.ts';
import { getMode, setThemeMode, type ThemeMode } from './theme.ts';

export const THEMES: { id: ThemeMode; label: string; hint: string }[] = [
  { id: 'system', label: 'System', hint: 'Follow the OS' },
  { id: 'dark', label: 'Dark', hint: 'Always dark' },
  { id: 'light', label: 'Light', hint: 'Always light' },
  { id: 'omarchy', label: 'Omarchy', hint: "Wear the host's Omarchy theme, and change with it" },
];

/**
 * Confirm, then rebuild the UI and restart. `onBuilding` runs once confirmed, while the build
 * runs; `onFailed` takes a failed build's output (the build's own log) instead of an error box.
 */
export async function rebuildServer(onBuilding?: () => void, onFailed?: (log: string) => void): Promise<boolean> {
  if (
    !(await askConfirm({
      title: 'Rebuild and restart?',
      body: 'The old build is deleted, the UI is built again from this checkout, and then the server restarts. This takes longer than a restart. Sessions keep running.',
      confirm: 'Rebuild and restart',
      danger: true,
    }))
  )
    return false;
  onBuilding?.();
  try {
    await api.rebuild();
    return true;
  } catch (e) {
    if (onFailed) onFailed(e instanceof Error ? e.message : String(e));
    else showError(e, "Couldn't rebuild the server");
    return false;
  }
}

/** Confirm, then empty the uploads folder. The note to show, or null if cancelled or failed. */
export async function clearUploads(): Promise<string | null> {
  if (
    !(await askConfirm({
      title: 'Clear the uploads folder?',
      body: 'Delete unused pasted and dropped files. Files needed by drafts, pending messages, jobs and unfinished moves stay, as do uploads still arriving.',
      confirm: 'Clear uploads',
      danger: true,
    }))
  )
    return null;
  try {
    const { removed, kept } = await api.clearUploads();
    if (kept) return `Cleared ${removed} ${removed === 1 ? 'file' : 'files'}. Kept ${kept} ${kept === 1 ? 'entry' : 'entries'} still in use or awaiting a safe check.`;
    return removed === 0 ? 'Uploads folder is already empty.' : removed === 1 ? 'Cleared 1 file from the uploads folder.' : `Cleared ${removed} files from the uploads folder.`;
  } catch (e) {
    showError(e, "Couldn't clear the uploads folder");
    return null;
  }
}

const toast = (msg: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: msg }));

/** Palette → Settings: the one-click settings, then every settings page. */
export function settingsNodes(open: (id: Section) => void, features?: Record<string, number>): PaletteNode[] {
  const mode = getMode();
  return [
    {
      key: 'theme',
      label: 'Theme',
      icon: 'view',
      detail: 'System, dark, light or Omarchy, on this device',
      terms: ['appearance', 'dark mode'],
      children: THEMES.map((t) => ({
        key: `theme:${t.id}`,
        label: t.label,
        icon: 'view' as const,
        detail: t.id === mode ? `${t.hint} · In use` : t.hint,
        run: () => setThemeMode(t.id),
      })),
    },
    { key: 'reload-page', label: 'Reload page', command: 'reload-page', detail: 'Load the app again on this device. Sessions keep running.' },
    {
      key: 'restart-server',
      label: 'Restart server',
      icon: 'reload',
      detail: 'Bounce the ah server on this host. Sessions keep running.',
      terms: ['daemon', 'restart ah'],
      run: () => void restartServer().then((ok) => ok && toast('Restarting… this page reconnects when the server is back')),
    },
    {
      key: 'rebuild-server',
      label: 'Rebuild and restart',
      icon: 'reload',
      detail: 'Build the UI again from this checkout, then restart the server',
      terms: ['build', 'update'],
      run: () => void rebuildServer(() => toast('Rebuilding… the server restarts when the build finishes')).then((ok) => ok && toast('Restarting… this page reconnects when the server is back')),
    },
    {
      key: 'clear-uploads',
      label: 'Clear uploads folder',
      icon: 'trash',
      detail: 'Delete pasted and dropped files on this host',
      run: () => void clearUploads().then((note) => note && toast(note)),
    },
    {
      key: 'pages',
      label: 'Open settings',
      icon: 'gear',
      detail: 'Hooks, environment, notifications and the rest',
      children: sectionsOf(features).map((s) => ({ key: `settings:${s.id}`, label: s.label, icon: s.icon, detail: s.detail, ...(s.id === 'hosts' ? { terms: ['add a machine', 'join'] as const } : {}), run: () => open(s.id) })),
    },
  ];
}

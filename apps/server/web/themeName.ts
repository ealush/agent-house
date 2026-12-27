import { getPalette, type ThemeMode } from './theme.ts';

/** Which of Appearance's themes is marked: ah's own by its mode, the host's, or a palette by its id. A palette nobody can read is ah's own, as it paints. */
export function themeInUse(mode: ThemeMode): { id: string; name: string } {
  const palette = getPalette();
  if (mode === 'palette' && palette) return { id: palette.id, name: palette.name };
  if (mode === 'omarchy') return { id: mode, name: 'Omarchy' };
  const own = mode === 'palette' ? 'system' : mode;
  return { id: own, name: `Agent House · ${own[0].toUpperCase()}${own.slice(1)}` };
}

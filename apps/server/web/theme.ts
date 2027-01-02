// Appearance theme: 'system' follows the OS, 'dark' / 'light' pin it.
// The resolved value lands on <html data-theme="..."> so every CSS variable
// flips at once; the terminal's palette follows (terminalPalette.ts).
// It draws nothing, so node --test can import this directly.

import { onceHere } from './hostReach.ts';
import { statusVars } from './statusColors.ts';

export type ThemeMode = 'system' | 'dark' | 'light' | 'omarchy' | 'palette';
export type ResolvedTheme = 'dark' | 'light';

export const THEME_KEY = 'ah.theme';

const MODES: ThemeMode[] = ['system', 'dark', 'light', 'omarchy', 'palette'];

/** Unknown / corrupt values fall back to following the OS. */
export function parseThemeMode(v: unknown): ThemeMode {
  return v === 'dark' || v === 'light' || v === 'system' || v === 'omarchy' || v === 'palette' ? v : 'system';
}

export function resolveTheme(mode: ThemeMode, systemDark: boolean): ResolvedTheme {
  if (mode === 'omarchy') return omarchy?.mode ?? (systemDark ? 'dark' : 'light');
  if (mode === 'palette') return ((systemDark && palette?.dark) || palette)?.mode ?? (systemDark ? 'dark' : 'light');
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

function getDocument(): Document | null {
  return typeof document === 'undefined' ? null : document;
}

export function systemIsDark(): boolean {
  try {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return true;
  }
}

export function currentMode(): ThemeMode {
  try {
    return parseThemeMode(localStorage.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

type Listener = (resolved: ResolvedTheme, mode: ThemeMode) => void;

const listeners = new Set<Listener>();
let cachedMode: ThemeMode = 'system';
let cachedResolved: ResolvedTheme = 'dark';
let initialized = false;

export function getMode(): ThemeMode {
  return cachedMode;
}

export function getResolved(): ResolvedTheme {
  return cachedResolved;
}

// ---------- Omarchy: wear the desktop's theme (server/omarchy.ts reads it)

export type OmarchyPalette = { name: string; mode: 'dark' | 'light'; colors: Record<string, string>; font?: string | null };

/** ah's monospace stack; the desktop's font goes first when following Omarchy. */
export const MONO = "'JetBrainsMono Nerd Font', 'JetBrains Mono Variable', 'SF Mono', Menlo, ui-monospace, monospace";

/** The terminal's font right now (devices without the desktop's font fall back down the stack). */
export function terminalFont(): string {
  const f = cachedMode === 'omarchy' ? omarchy?.font : null;
  return f ? `'${f.replace(/'/g, '')}', ${MONO}` : MONO;
}

const OMARCHY_KEY = 'ah.omarchy.palette';
let omarchy: OmarchyPalette | null = (() => {
  try {
    return JSON.parse(localStorage.getItem(OMARCHY_KEY) ?? 'null');
  } catch {
    return null;
  }
})();

function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** ah's color tokens from an Omarchy colors.toml. */
export function omarchyVars(p: OmarchyPalette): Record<string, string> {
  const c = p.colors;
  const pick = (...keys: string[]) => keys.map((k) => c[k]).find(Boolean) ?? c.foreground;
  return {
    '--bg': c.background,
    '--surface': pick('dark_background', 'background'),
    '--raised': pick('lighter_background', 'selection'),
    '--sunken': pick('darker_background', 'dark_background'),
    '--line': alpha(c.foreground, 0.1),
    '--line-2': alpha(c.foreground, 0.2),
    '--text': pick('bright_foreground', 'foreground'),
    '--text-2': c.foreground,
    '--muted': pick('dark_foreground', 'muted'),
    '--faint': pick('muted', 'dark_foreground'),
    '--brand': c.accent,
    '--accent': c.accent,
    '--accent-strong': c.accent,
    '--accent-hover': c.accent,
    '--accent-press': c.accent,
    '--ask-lead-edge': c.accent,
    '--accent-ink': c.background,
    '--accent-bg': alpha(c.accent, 0.12),
    '--accent-line': alpha(c.accent, 0.4),
    '--cyan': pick('cyan', 'blue'),
    '--run': pick('cyan', 'blue'),
    '--done': pick('green'),
    // A session stopped on its plan's limit: amber, as in the app (ThemePalette.omarchy).
    '--limited': pick('yellow', 'accent'),
    '--danger': pick('red'),
    '--danger-ink': c.background,
    '--amber': pick('yellow', 'accent'),
    ...(p.font ? { '--mono': `'${p.font.replace(/'/g, '')}', ${MONO}` } : {}),
  };
}

/** A fresh palette from the host; repaints when Omarchy mode is on. */
export function setOmarchyPalette(p: OmarchyPalette | null): void {
  omarchy = p;
  try {
    if (p) localStorage.setItem(OMARCHY_KEY, JSON.stringify(p));
    else localStorage.removeItem(OMARCHY_KEY);
  } catch {}
  if (cachedMode === 'omarchy') applyTheme(resolveTheme('omarchy', systemIsDark()), 'omarchy');
}

export function getOmarchyPalette(): OmarchyPalette | null {
  return omarchy;
}

// ---------- a palette of one's own: one of those both clients carry (packages/design/palettes.json)

/** `dark`: its other side, worn while the device is dark (the light one names it in palettes.json). */
export type BuiltinPalette = OmarchyPalette & { id: string; dark?: OmarchyPalette };
const PALETTE_KEY = 'ah.palette';
let palette: BuiltinPalette | null = (() => {
  try {
    return JSON.parse(localStorage.getItem(PALETTE_KEY) ?? 'null');
  } catch {
    return null;
  }
})();

/** Wear one of the built-in palettes on this device, mapped as a host's Omarchy theme is (as the app does). */
export function setPalette(p: BuiltinPalette, paint?: (apply: () => void) => void): void {
  palette = p;
  try {
    localStorage.setItem(PALETTE_KEY, JSON.stringify(p));
  } catch {}
  setThemeMode('palette', paint);
}

export function getPalette(): BuiltinPalette | null {
  return palette;
}

/** The terminal's own ground (terminalPalette.ts), tokens.css --sunken. */
export const TERMINAL_BG = '#15161f';

/** The palette this page wears, the host's Omarchy one or a chosen one; null for ah's own. */
export const paletteWorn = (): OmarchyPalette | null =>
  cachedMode === 'omarchy' ? omarchy : cachedMode === 'palette' ? (cachedResolved === 'dark' && palette?.dark) || palette : null;

let painted: string[] = [];

// What's worked out from a palette loads once one is worn, and is kept: the next visit opens in the colors this one had.
const FITTED_KEY = 'ah.palette.fitted';
let fit: ((vars: Record<string, string>) => Record<string, string>) | null = null;
const loadFitted = onceHere(() => import('./fittedTones.ts'));
/** Loads it, so that a palette put on after it is whole at once (Appearance.tsx). */
export const readyToFit = (): Promise<unknown> => loadFitted().then((m) => (fit = m.fittedTones));
const lastFit = (of: string, key: string): Record<string, string> => {
  try {
    const last = JSON.parse(localStorage.getItem(key) ?? 'null');
    return last?.of === of ? last.colors : {};
  } catch {
    return {};
  }
};

/** Paint the resolved theme onto the document (no-op outside a browser). */
export function applyTheme(resolved: ResolvedTheme, mode: ThemeMode): void {
  cachedMode = mode;
  cachedResolved = resolved;
  const doc = getDocument();
  if (doc) {
    const root = doc.documentElement;
    root.dataset.theme = resolved;
    for (const k of painted) root.style.removeProperty(k);
    painted = [];
    const worn = paletteWorn();
    const vars = worn ? omarchyVars(worn) : null;
    if (vars) {
      const [now, of] = [painted, JSON.stringify(vars)];
      // A palette's two sides each keep their own, so a reload in either is whole at once.
      const key = worn === palette?.dark ? FITTED_KEY + '.dark' : FITTED_KEY;
      const put = (colors: Record<string, string>) => {
        for (const [k, v] of Object.entries(colors)) if (v) (root.style.setProperty(k, v), now.push(k));
      };
      const fitted = () => {
        if (painted !== now) return;
        const colors = fit!(vars);
        put(colors);
        paintBar();
        try {
          localStorage.setItem(key, JSON.stringify({ of, colors }));
        } catch {}
      };
      put({ ...vars, ...statusVars(vars) });
      if (fit) fitted();
      else {
        put(lastFit(of, key));
        void readyToFit().then(fitted, () => {});
      }
    }
    // The terminal's gutter matches its canvas, whichever palette it has.
    root.style.setProperty('--term-bg', paletteWorn()?.colors.background ?? TERMINAL_BG);
    paintBar();
  }
  for (const fn of listeners) fn(resolved, mode);
}

/** The browser's own bar takes the colour of what the page stands on: the reading ground where you read (reading.ts), the lists' otherwise. */
export function paintBar(): void {
  const doc = getDocument();
  const meta = doc?.querySelector('meta[name="theme-color"]');
  if (!doc || !meta) return;
  const root = doc.documentElement;
  const color = getComputedStyle(root).getPropertyValue(root.dataset.reading === undefined ? '--bg' : '--reading').trim();
  meta.setAttribute('content', color || (root.dataset.theme === 'light' ? '#eef0f4' : '#191a25'));
}

let soon = false;
/** The same once what's being done is done: to know the color, the page's styles are worked out first. */
export function paintBarSoon(): void {
  if (soon) return;
  soon = true;
  queueMicrotask(() => {
    soon = false;
    paintBar();
  });
}

/** Persist a mode at once and apply it: now, or through `paint` (Appearance's cross-fade). */
export function setThemeMode(mode: ThemeMode, paint: (apply: () => void) => void = (apply) => apply()): void {
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {}
  paint(() => applyTheme(resolveTheme(mode, systemIsDark()), mode));
}

export function subscribeTheme(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Read the stored mode, paint it, and keep it fresh: OS changes while in
 * 'system' mode or a palette with two sides, and stored changes from another tab. Returns a cleanup.
 */
export function initTheme(): () => void {
  const apply = () => {
    const mode = currentMode();
    applyTheme(resolveTheme(mode, systemIsDark()), mode);
  };
  apply();
  if (initialized) return () => {};
  initialized = true;
  let media: MediaQueryList | null = null;
  const onMedia = () => {
    if (currentMode() === 'system' || palette?.dark) apply();
  };
  try {
    media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', onMedia);
  } catch {
    media = null;
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_KEY) apply();
  };
  try {
    window.addEventListener('storage', onStorage);
  } catch {}
  return () => {
    try {
      media?.removeEventListener('change', onMedia);
    } catch {}
    try {
      window.removeEventListener('storage', onStorage);
    } catch {}
    initialized = false;
  };
}

/** Next mode for a quick toggle: the opposite of what's on screen, pinned. */
export function toggleMode(mode: ThemeMode, resolved: ResolvedTheme): ThemeMode {
  void mode;
  return resolved === 'dark' ? 'light' : 'dark';
}

export const MODES_IN_ORDER = MODES;

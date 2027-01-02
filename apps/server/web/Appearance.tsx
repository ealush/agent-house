import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from './api.ts';
import { Icon } from './icons.tsx';
import { calm } from './motion.ts';
import { getOmarchyPalette, getPalette, readyToFit, setOmarchyPalette, setPalette, setThemeMode, type BuiltinPalette, type ThemeMode } from './theme.ts';
import { themeInUse } from './themeName.ts';
import palettes from '../../../packages/design/palettes.json' with { type: 'json' };
import { useTheme } from './useTheme.ts';
import { SettingRow } from './SettingRow.tsx';
import { THEMES } from './settingsNodes.ts';
import { setWindowControls, type WindowControlsMode } from './windowControls.ts';
import { useWindowControls } from './useWindowControls.ts';
import { setPictureLook, usePictureLook, type PictureLook } from './gui/pictureLook.ts';
import { setSessionOrder, setSessionSort, useSessionOrder, useSessionSort } from './groupOrder.ts';
import type { SessionOrder, SessionSort } from './sessionOrder.ts';

/** What the list offers: a palette's dark side is worn with it (theme.ts), not picked on its own. */
const carried = palettes.palettes as (Omit<BuiltinPalette, 'dark'> & { dark?: string })[];
const offered: BuiltinPalette[] = carried
  .filter((p) => !carried.some((o) => o.dark === p.id))
  .map(({ dark, ...p }) => ({ ...p, dark: carried.find((o) => o.id === dark) as BuiltinPalette | undefined }));

const WINDOW: { id: WindowControlsMode; label: string }[] = [
  { id: 'auto', label: 'In a window' },
  { id: 'on', label: 'Always' },
  { id: 'off', label: 'Never' },
];

const PICTURES: { id: PictureLook; label: string }[] = [
  { id: 'stack', label: 'Stack' },
  { id: 'grid', label: 'Grid' },
];

/** Settings → Appearance: theme mode picker. Device-local, like layout. */
/**
 * A theme or palette change paints by cross-fading the page into it (a view transition), as the
 * app's animates; at once where the reader asked for less motion, or the browser can't. The choice
 * itself is kept at once (theme.ts), whichever.
 */
function crossFade(apply: () => void) {
  if (calm() || typeof document.startViewTransition !== 'function') return apply();
  // Stepping on (arrow keys) skips the fade before: its `ready` rejects, and that's fine.
  document.startViewTransition(apply).ready.catch(() => {});
}

/** `host`: it has a theme of its own (Omarchy's). */
export function AppearancePanel({ narrow, host }: { narrow: boolean; host: boolean }) {
  const { mode } = useTheme();
  const look = usePictureLook();
  const sort = useSessionSort();
  const order = useSessionOrder();
  return (
    <div className="system-panels">
      <div className="sec-card">
        <h2 className="sr-only">Appearance</h2>
        <Theme mode={mode} host={host} />
        <SettingRow name="Pictures in messages">
          <Seg label="Pictures in messages" options={PICTURES} value={look} onPick={setPictureLook} />
        </SettingRow>
        <SettingRow name="Group sessions">
          <Few narrow={narrow} label="Group sessions" options={SORTS} value={sort} onPick={setSessionSort} />
        </SettingRow>
        <SettingRow name="Order sessions" sub={order === 'manual' ? 'Drag a session in the sidebar to place it.' : undefined}>
          <Few narrow={narrow} label="Order sessions" options={ORDERS} value={order} onPick={setSessionOrder} />
        </SettingRow>
        <WindowButtons />
      </div>
    </div>
  );
}

/** One of a few, picked in place. */
function Seg<T extends string>({ label, options, value, onPick }: { label: string; options: readonly { id: T; label: string; hint?: string }[]; value: string; onPick: (id: T) => void }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={value === o.id} className={value === o.id ? 'on' : ''} title={o.hint} onClick={() => onPick(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The same on a phone where the choices don't fit a line: the one picked, which opens the device's own list of them. */
function Few<T extends string>({ narrow, label, options, value, onPick }: { narrow: boolean; label: string; options: readonly { id: T; label: string }[]; value: string; onPick: (id: T) => void }) {
  if (!narrow) return <Seg label={label} options={options} value={value} onPick={onPick} />;
  return (
    <select className="set-pick" aria-label={label} value={value} onChange={(e) => onPick(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/**
 * One choice: ah's own colours by their mode, the host's theme, or one of the palettes both clients
 * carry (packages/design/palettes.json). A row names the one in use; a press opens them all under it,
 * and one is always marked.
 */
function Theme({ mode, host }: { mode: ThemeMode; host: boolean }) {
  const { id: on, name } = themeInUse(mode);
  const [open, setOpen] = useState(false);
  const [omarchy, setOmarchy] = useState(getOmarchyPalette);
  // Its colours, to show it in them; the page itself fetches them only while it wears them (App.tsx).
  useEffect(() => {
    if (open && host) void api.omarchyTheme().then(setOmarchy, () => {});
  }, [open, host]);
  // The one that's picked is whole at once: its page doesn't change its colors a moment later.
  useEffect(() => {
    if (open) void readyToFit().catch(() => {});
  }, [open]);
  const every = offered;
  const stored = getPalette();
  const dark = useSystemDark();
  // One kept here that ah no longer carries is still worn, so it's still in the list.
  const shown = stored && stored.id === on && !every.some((p) => p.id === on) ? [...every, stored] : every;
  return (
    <>
      <SettingRow name="Theme" sub={mode === 'omarchy' && !host ? 'No Omarchy theme found on the host yet.' : undefined}>
        <button type="button" className="btn ghost small themes-pick" aria-expanded={open} aria-label={`Theme: ${name}`} onClick={() => setOpen(!open)}>
          {name}
          <Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} />
        </button>
      </SettingRow>
      {open && (
        <div className="themes" role="radiogroup" aria-label="Theme">
          <div className="theme-own">
            <span id="theme-own">Agent House</span>
            <div className="seg" role="group" aria-labelledby="theme-own">
              {THEMES.filter((t) => t.id !== 'omarchy').map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={on === t.id} className={on === t.id ? 'on' : ''} title={t.hint} onClick={() => setThemeMode(t.id, crossFade)}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="palettes">
            {(host || mode === 'omarchy') && (
              <Swatch
                name="Omarchy"
                colors={omarchy?.colors}
                on={on === 'omarchy'}
                onPick={() => {
                  if (omarchy) setOmarchyPalette(omarchy);
                  setThemeMode('omarchy', crossFade);
                }}
              />
            )}
            {shown.map((p) => (
              <Swatch key={p.id} name={p.name} colors={((dark && p.dark) || p).colors} on={on === p.id} onPick={() => setPalette(p, crossFade)} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}

const DARK = '(prefers-color-scheme: dark)';
function useSystemDark(): boolean {
  return useSyncExternalStore((changed) => {
    const media = matchMedia(DARK);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, () => matchMedia(DARK).matches);
}

/** A theme, shown in its own colours. */
function Swatch({ name, colors, on, onPick }: { name: string; colors?: Record<string, string>; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={on ? 'palette on' : 'palette'}
      style={colors && ({ '--p-bg': colors.background, '--p-fg': colors.foreground, '--p-accent': colors.accent } as React.CSSProperties)}
      onClick={onPick}
    >
      {colors && (
        <span className="palette-swatch" aria-hidden>
          <i style={{ background: colors.accent }} />
          <i style={{ background: colors.green }} />
          <i style={{ background: colors.red }} />
        </span>
      )}
      {name}
    </button>
  );
}

const SORTS: { id: SessionSort; label: string }[] = [
  { id: 'project', label: 'By Space' },
  { id: 'recent', label: 'All sessions' },
];

const ORDERS: { id: SessionOrder; label: string }[] = [
  { id: 'yours', label: 'Your latest message' },
  { id: 'message', label: 'Latest message' },
  { id: 'manual', label: 'As arranged' },
];

/** Room for iPadOS's window buttons (windowControls.ts): only on an iPad, or once changed. */
function WindowButtons() {
  const { mode, ipad } = useWindowControls();
  if (!ipad && mode === 'auto') return null;
  return (
    <SettingRow name="Room for iPadOS’s window buttons">
      <Seg label="Room for window buttons" options={WINDOW} value={mode} onPick={setWindowControls} />
    </SettingRow>
  );
}

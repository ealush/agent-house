import { calm } from './motion.ts';
import { getOmarchyPalette, getPalette, setPalette, setThemeMode, type BuiltinPalette } from './theme.ts';
import palettes from '../../../packages/design/palettes.json' with { type: 'json' };
import { useTheme } from './useTheme.ts';
import { SettingRow } from './SettingRow.tsx';
import { THEMES } from './settingsMenu.ts';
import { setWindowControls, useWindowControls, type WindowControlsMode } from './windowControls.ts';
import { setPictureLook, usePictureLook, type PictureLook } from './gui/pictureLook.ts';
import { setSessionOrder, setSessionSort, useSessionOrder, useSessionSort } from './groupOrder.ts';
import type { SessionOrder, SessionSort } from './sessionOrder.ts';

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

export function AppearancePanel() {
  const { mode } = useTheme();
  const look = usePictureLook();
  const sort = useSessionSort();
  const order = useSessionOrder();
  return (
    <div className="system-panels">
      <div className="sec-card">
        <h2 className="sr-only">Appearance</h2>
        <SettingRow name="Theme" sub={mode === 'omarchy' && !getOmarchyPalette() ? 'No Omarchy theme found on the host yet.' : undefined}>
          <Seg label="Appearance" options={THEMES} value={mode} onPick={(id) => setThemeMode(id, crossFade)} />
        </SettingRow>
        <Palettes on={mode === 'palette' ? getPalette()?.id : undefined} />
        <SettingRow name="Pictures in messages">
          <Seg label="Pictures in messages" options={PICTURES} value={look} onPick={setPictureLook} />
        </SettingRow>
        <SettingRow name="Group sessions">
          <Seg label="Group sessions" options={SORTS} value={sort} onPick={setSessionSort} />
        </SettingRow>
        <SettingRow name="Order sessions" sub={order === 'manual' ? 'Drag a session in the sidebar to place it.' : undefined}>
          <Seg label="Order sessions" options={ORDERS} value={order} onPick={setSessionOrder} />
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

/** The palettes both clients carry (packages/design/palettes.json), as in the app's Appearance. */
function Palettes({ on }: { on?: string }) {
  return (
    <div className="palettes" role="radiogroup" aria-label="Palette">
      {(palettes.palettes as BuiltinPalette[]).map((p) => (
        <button
          key={p.id}
          role="radio"
          aria-checked={on === p.id}
          className={on === p.id ? 'palette on' : 'palette'}
          style={{ '--p-bg': p.colors.background, '--p-fg': p.colors.foreground, '--p-accent': p.colors.accent } as React.CSSProperties}
          onClick={() => setPalette(p, crossFade)}
        >
          <span className="palette-swatch" aria-hidden>
            <i style={{ background: p.colors.accent }} />
            <i style={{ background: p.colors.green }} />
            <i style={{ background: p.colors.red }} />
          </span>
          {p.name}
        </button>
      ))}
    </div>
  );
}

const SORTS: { id: SessionSort; label: string }[] = [
  { id: 'project', label: 'By Space' },
  { id: 'recent', label: 'All sessions' },
];

const ORDERS: { id: SessionOrder; label: string }[] = [
  { id: 'message', label: 'Latest message' },
  { id: 'yours', label: 'Your latest message' },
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

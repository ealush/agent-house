import { calm } from './motion.ts';
import { getOmarchyPalette, getPalette, setPalette, setThemeMode, type BuiltinPalette } from './theme.ts';
import palettes from '../../../packages/design/palettes.json' with { type: 'json' };
import { useTheme } from './useTheme.ts';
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
  return (
    <div className="system-panels">
      <div className="sec-card">
        <h2>Theme</h2>
        <div className="seg" role="radiogroup" aria-label="Appearance">
          {THEMES.map((o) => (
            <button
              key={o.id}
              role="radio"
              aria-checked={mode === o.id}
              className={mode === o.id ? 'on' : ''}
              title={o.hint}
              onClick={() => setThemeMode(o.id, crossFade)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <p className="hint" style={{ margin: 0 }}>
          {mode === 'omarchy'
            ? getOmarchyPalette()
              ? `Wearing the host's Omarchy theme (${getOmarchyPalette()!.name || 'current'}) on this device; it changes when you switch themes there.`
              : "Following the host's Omarchy theme. None found yet: is the host running Omarchy?"
            : mode === 'palette'
            ? `Wearing ${getPalette()?.name ?? 'a palette'} on this device, the terminal too.`
            : mode === 'system'
            ? 'Following your OS setting on this device.'
            : mode === 'dark'
              ? 'Dark on this device, whatever the OS says.'
              : 'Light on this device, whatever the OS says.'}
        </p>
      </div>
      <Palettes on={mode === 'palette' ? getPalette()?.id : undefined} />
      <PicturesInMessages />
      <SortSessions />
      <WindowButtons />
    </div>
  );
}

/** The palettes both clients carry (packages/design/palettes.json), as in the app's Appearance. */
function Palettes({ on }: { on?: string }) {
  return (
    <div className="sec-card">
      <h2>Palettes</h2>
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
    </div>
  );
}

/** How a message's pictures sit in the conversation (gui/pictureLook.ts). */
function PicturesInMessages() {
  const look = usePictureLook();
  return (
    <div className="sec-card">
      <h2>Pictures in messages</h2>
      <div className="seg" role="radiogroup" aria-label="Pictures in messages">
        {PICTURES.map((o) => (
          <button key={o.id} role="radio" aria-checked={look === o.id} className={look === o.id ? 'on' : ''} onClick={() => setPictureLook(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
      <p className="hint" style={{ margin: 0 }}>
        {look === 'stack'
          ? 'Several pictures in a message sit in a pile, the first on top. Tap it to see them all, and swipe through.'
          : 'Several pictures in a message sit side by side as tiles. Tap one to open it there, and swipe through.'}
      </p>
    </div>
  );
}

/** How the sidebar lists sessions: grouped by Space or all together, and which comes first (groupOrder.ts). */
function SortSessions() {
  const sort = useSessionSort();
  const order = useSessionOrder();
  return (
    <div className="sec-card">
      <h2>Sessions in the sidebar</h2>
      <h3 className="sec-sub">Group</h3>
      <div className="seg" role="radiogroup" aria-label="Group sessions">
        {SORTS.map((o) => (
          <button key={o.id} role="radio" aria-checked={sort === o.id} className={sort === o.id ? 'on' : ''} onClick={() => setSessionSort(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
      <p className="hint" style={{ margin: 0 }}>
        {sort === 'project'
          ? 'A block for each Space, in the order you arrange them.'
          : 'One list of every session, whatever Space it is in; each row says which. Open a Space from its session’s header to see only its own.'}
      </p>
      <h3 className="sec-sub">Order</h3>
      <div className="seg" role="radiogroup" aria-label="Order sessions">
        {ORDERS.map((o) => (
          <button key={o.id} role="radio" aria-checked={order === o.id} className={order === o.id ? 'on' : ''} onClick={() => setSessionOrder(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
      <p className="hint" style={{ margin: 0 }}>
        {order === 'message'
          ? 'The session with the latest message, yours or the agent’s, comes first. Pinned ones stay on top.'
          : order === 'yours'
            ? 'The session you wrote to last comes first. Pinned ones stay on top.'
            : 'Drag a row to place it; sessions you never placed go in the order they were opened. Pinned ones stay on top.'}
      </p>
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
  const { mode, ipad, on } = useWindowControls();
  if (!ipad && mode === 'auto') return null;
  return (
    <div className="sec-card">
      <h2>Window buttons</h2>
      <div className="seg" role="radiogroup" aria-label="Room for window buttons">
        {WINDOW.map((o) => (
          <button key={o.id} role="radio" aria-checked={mode === o.id} className={mode === o.id ? 'on' : ''} onClick={() => setWindowControls(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
      <p className="hint" style={{ margin: 0 }}>
        {`In a Stage Manager window iPadOS puts its window buttons over the top-left corner. ${
          mode === 'auto'
            ? `ah leaves a strip for them when it is a home-screen app in a window${on ? ', as it is now' : ''}.`
            : mode === 'on'
              ? 'ah always leaves a strip for them on this device.'
              : 'ah never leaves a strip for them on this device.'
        }`}
      </p>
    </div>
  );
}

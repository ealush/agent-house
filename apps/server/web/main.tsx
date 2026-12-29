import { Component, Suspense, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, SLIDERS } from './App.tsx';
import { AskHost } from './ask.tsx';
import { Toasts } from './toast.tsx';
import { authStatus, type AuthStatus } from './authStatus.ts';
import { hubSpaces, openStateEarly, setUnauthorizedHandler } from './api.ts';
import { initTheme } from './theme.ts';
import { confirmKey } from './confirm.ts';
import { installEdges } from './edges.ts';
import { installHardwareKeyboard } from './hardwareKeyboard.ts';
import { installWindowControls } from './windowControls.ts';
import { installPointer } from './pointer.ts';
import { installPressAnswers } from './pressAnswers.ts';
import { installSwitch } from './switch.ts';
import { installCaretDirection } from './caretDir.ts';
import { fetchingAhead, lazyRetry, quietly, untilHere } from './hostReach.ts';
import { loadNewBuild } from './newBuild.ts';
// The lock screen, only for a device that isn't signed in: off the critical path every signed-in launch takes.
const Lock = lazyRetry(() => import('./Lock.tsx').then((m) => ({ default: m.Lock })));
import { installTabStops } from './rove.ts';
import { KEYBOARD } from './motion.ts';

initTheme();
// The screen's side edges swipe ah's way, never the browser's Back on top of it (edges.ts).
installEdges();
installHardwareKeyboard();
installWindowControls();
// A mouse takes the keyboard to no answer it didn't give (pressAnswers.ts); before the next, which takes the ring away.
installPressAnswers();
// Hover is the trackpad's and the Pencil's, never a finger's tap left behind (pointer.ts).
installPointer();
installSwitch();
// The caret stands at the end of a Hebrew or Arabic line that's written next (caretDir.ts).
installCaretDirection();
// A radio group or a row of tabs is one Tab stop (rove.ts).
installTabStops();
// What you write in any box, so the page never loads again over it (unsent.ts).
watchBoxes();
// ⌘↵ / Ctrl+↵ presses the main button, signed in or on the lock screen (confirm.ts).
window.addEventListener('keydown', confirmKey);
// A chunk a deploy took away: the page loads the new build (newBuild.ts), and the import that failed
// ends quietly. Vite says the same of an error thrown by what runs right after an import
// (`import(…).then(…)`): that one is for whoever asked, and reloading would only take the page away.
// While pages are fetched ahead (App.tsx) this can't tell a miss nobody asked for from one that's
// wanted: whoever wants it decides then (loadRetry).
window.addEventListener('vite:preloadError', (e) => {
  if (!fetchingAhead() && loadNewBuild(e.payload)) e.preventDefault();
});
// Fonts ship with the app: nothing loads from third parties.
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/rubik';
import './tokens.css';
import './styles.css';
import './site-theme.css';
import { whenIdle } from './idle.ts';
import { watchBoxes } from './unsent.ts';
import { loadMarkdown } from './markdownLoad.ts';
import { installWorker } from './notify.ts';
import { Unreachable } from './Unreachable.tsx';
import { isNetworkError } from './errors.ts';
import { outOfConnections } from './otherTabs.ts';
import { loadMenus } from './AhMenu.tsx';
import { loadCommandViews } from './shortcuts.tsx';

/** A crash shows what happened and a way out, never a blank screen. */
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page" style={{ maxWidth: 640 }}>
        <h1>Something broke</h1>
        <p className="hint">If you just updated ah, restart the server (pnpm serve) and reload.</p>
        <pre className="ask-box code">{String(this.state.error.stack ?? this.state.error)}</pre>
        <p>
          <button className="btn light" onClick={() => location.reload()}>
            Reload
          </button>
        </p>
      </div>
    );
  }
}

/**
 * Nothing of the app mounts (no state stream, no terminals) until this device is
 * signed in. Any 401 later (expired, revoked, locked elsewhere) comes back here.
 */
function Gate() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  /** The host can't be reached (nor asked whether this device is signed in), or not from this tab: ah's own screen. */
  const [away, setAway] = useState<false | 'host' | 'crowded'>(false);
  const check = () =>
    authStatus()
      .then((s) => {
        // Signed out, refused or revoked: nothing read while it was signed in is kept for the next.
        if (s.enabled && !s.authenticated) hubSpaces.list = null;
        setAway(false);
        setStatus(s);
      })
      .catch(async (e) => {
        // Out of reach, or too slow to say (Tailscale down): never taken for "no sign-in here".
        const late = (e as Error)?.name === 'TimeoutError';
        if (isNetworkError(e) || late) return setAway(late && (await outOfConnections()) ? 'crowded' : 'host');
        // An older server without auth routes: nothing to gate.
        setStatus({ enabled: false, enrolled: true, authenticated: true, password: false });
      });

  useEffect(() => {
    check();
    setUnauthorizedHandler(check);
    window.addEventListener('ah:unauthorized', check);
    return () => window.removeEventListener('ah:unauthorized', check);
  }, []);

  if (!status) return away ? <Unreachable crowded={away === 'crowded'} onRetry={check} /> : null;
  if (status.enabled && !status.authenticated)
    return (
      <Suspense fallback={null}>
        <Lock status={status} onUnlocked={check} />
      </Suspense>
    );
  return <App onLock={check} />;
}

// The markdown renderer (notes, files, chats): not on the first screen, fetched once it's up,
// so opening one doesn't wait.
whenIdle(() => void quietly(loadMarkdown).catch(() => {}));
// The page kept for a launch without the host (public/sw.js), once the first screen is up.
whenIdle(() => void installWorker()?.catch(() => {}));
// Menus' behaviour (React Aria, AhMenu.tsx): fetched once the page is up, so a menu opens at once.
whenIdle(() => void quietly(loadMenus).catch(() => {}));
// Every segmented control and toggle slides under a finger, as on iOS.
whenIdle(() => untilHere(() => import('./slide.ts').then((m) => m.installSlide(SLIDERS))));
// A control's title shows to the keyboard too.
whenIdle(() => untilHere(() => import('./tooltip.ts').then((m) => m.installTooltips())));
// The command palette and the shortcut table (CommandPalette.tsx), so ⌘⇧P and ⌘/ open at once.
whenIdle(() => void quietly(loadCommandViews).catch(() => {}));
// iOS Safari: the message box rides the keyboard (keyboardRide.ts).
if (/iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
  whenIdle(() => void quietly(() => import('./keyboardRide.ts')).then((m) => m.installKeyboardRide(window, document, KEYBOARD), () => {}));

function start() {
  // The state stream and the sign-in check set off together: the app mounts on the check, and
  // finds its first state already on the way (or here).
  openStateEarly();
  createRoot(document.getElementById('root')!).render(
    <Boundary>
      <AskHost />
      <Gate />
      <Toasts />
    </Boundary>,
  );
}
// With this device's developer log on (Settings → System), it's there first, so it sees every request.
let logged = false;
try {
  logged = localStorage.getItem('ah.clientLog') === '1';
} catch {}
if (logged) void import('./clientLog.ts').then((m) => m.installClientLog()).catch(() => {}).then(start);
else start();

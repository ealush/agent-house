import { Component, Suspense, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { AskHost } from './ask.tsx';
import { Toasts } from './toast.tsx';
import { authApi, type AuthStatus } from './auth.ts';
import { openStateEarly, setUnauthorizedHandler } from './api.ts';
import { initTheme } from './theme.ts';
import { installClientLog } from './clientLog.ts';
import { confirmKey } from './confirm.ts';
import { installSlide } from './slide.ts';
import { installEdges } from './edges.ts';
import { installHardwareKeyboard } from './hardwareKeyboard.ts';
import { installWindowControls } from './windowControls.ts';
import { installPointer } from './pointer.ts';
import { installSwitch } from './switch.ts';
import { installCaretDirection } from './caretDir.ts';
import { hostAnswers, lazyRetry, reloadComing } from './hostReach.ts';
// The lock screen, only for a device that isn't signed in: off the critical path every signed-in launch takes.
const Lock = lazyRetry(() => import('./Lock.tsx').then((m) => ({ default: m.Lock })));
import { installTabStops } from './rove.ts';
import { installTooltips } from './tooltip.ts';
import { KEYBOARD } from './motion.ts';

// This device's developer log, when turned on in Settings → System (clientLog.ts): first, so it sees every request.
installClientLog();
initTheme();
// Every segmented control and toggle slides under a finger, as on iOS (slide.ts).
installSlide();
// The screen's side edges swipe ah's way, never the browser's Back on top of it (edges.ts).
installEdges();
installHardwareKeyboard();
installWindowControls();
// Hover is the trackpad's and the Pencil's, never a finger's tap left behind (pointer.ts).
installPointer();
installSwitch();
// The caret stands at the end of a Hebrew or Arabic line that's written next (caretDir.ts).
installCaretDirection();
// A radio group or a row of tabs is one Tab stop (rove.ts); a control's title shows to the keyboard too (tooltip.ts).
installTabStops();
installTooltips();
// What you write in any box, so the page never loads again over it (unsent.ts).
watchBoxes();
// ⌘↵ / Ctrl+↵ presses the main button, signed in or on the lock screen (confirm.ts).
window.addEventListener('keydown', confirmKey);
// A deploy replaced the build this tab loaded, and a chunk it now asks for is gone: load the
// new build, once. A chunk still missing right after that reload is a real fault, and shows.
// With the host out of reach the chunk isn't gone, the host is: no reload (it would land on
// "Can't reach" and lose the page); the import fails where it was asked, and the page stays.
// Vite says the same of an error thrown by what runs right after an import (`import(…).then(…)`):
// that one is for whoever asked, and reloading would only take the page away.
// Never over words only this page has (unsent.ts): it waits until they're sent or gone, and the
// part that was asked for shows its placeholder meanwhile.
window.addEventListener('vite:preloadError', (e) => {
  if (!isMissingChunk(e.payload)) return;
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < 30_000) return;
  } catch {
    return;
  }
  e.preventDefault();
  if (reloadComing.now) return; // one is on its way already
  reloadComing.now = hostAnswers();
  void reloadComing.now.then((up) => {
    if (up) void reloadWhenKept();
    else reloadComing.now = null;
  });
});
// Fonts ship with the app: nothing loads from third parties.
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/rubik';
import './tokens.css';
import './styles.css';
import './site-theme.css';
import { whenIdle } from './idle.ts';
import { RELOADED, reloadWhenKept } from './reloadWhenKept.ts';
import { watchBoxes } from './unsent.ts';
import { loadMarkdown } from './Markdown.tsx';
import { installWorker } from './notify.ts';
import { Unreachable } from './Unreachable.tsx';
import { isMissingChunk, isNetworkError } from './errors.ts';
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
  /** The host can't be reached (nor asked whether this device is signed in): ah's own screen. */
  const [away, setAway] = useState(false);
  const check = () =>
    authApi
      .status()
      .then((s) => (setAway(false), setStatus(s)))
      .catch((e) => {
        // Out of reach, or too slow to say (Tailscale down): never taken for "no sign-in here".
        if (isNetworkError(e) || (e as Error)?.name === 'TimeoutError') {
          setAway(true);
          return;
        }
        // An older server without auth routes: nothing to gate.
        setStatus({ enabled: false, enrolled: true, authenticated: true, password: false });
      });

  useEffect(() => {
    check();
    setUnauthorizedHandler(check);
    window.addEventListener('ah:unauthorized', check);
    return () => window.removeEventListener('ah:unauthorized', check);
  }, []);

  if (!status) return away ? <Unreachable onRetry={check} /> : null;
  if (status.enabled && !status.authenticated)
    return (
      <Suspense fallback={null}>
        <Lock status={status} onUnlocked={check} />
      </Suspense>
    );
  return <App onLock={check} />;
}

// The state stream and the sign-in check set off together: the app mounts on the check, and
// finds its first state already on the way (or here).
openStateEarly();

// The markdown renderer (notes, files, chats): not on the first screen, fetched once it's up,
// so opening one doesn't wait.
whenIdle(() => void loadMarkdown().catch(() => {}));
// The page kept for a launch without the host (public/sw.js), once the first screen is up.
whenIdle(() => void installWorker()?.catch(() => {}));
// Menus' behaviour (React Aria, AhMenu.tsx): fetched once the page is up, so a menu opens at once.
whenIdle(() => void loadMenus().catch(() => {}));
// New session (App.tsx), so it opens at once.
whenIdle(() => void import('./NewDialog.tsx').catch(() => {}));
// The command palette and the shortcut table (CommandPalette.tsx), so ⌘⇧P and ⌘/ open at once.
whenIdle(() => void loadCommandViews().catch(() => {}));
// iOS Safari: the message box rides the keyboard (keyboardRide.ts).
if (/iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1))
  whenIdle(() => void import('./keyboardRide.ts').then((m) => m.installKeyboardRide(window, document, KEYBOARD), () => {}));

createRoot(document.getElementById('root')!).render(
  <Boundary>
    <AskHost />
    <Gate />
    <Toasts />
  </Boundary>,
);

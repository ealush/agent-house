import type { VhBadge } from './vhBadge.ts';

// The app shell is pinned to the layout viewport. Only override its height for
// a software keyboard: a smaller visual viewport can also be browser chrome or
// pinch zoom. Dialogs and the lock screen still use --vh (CSS 100dvh).
// https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport
export function keyboardViewportHeight(layoutHeight: number, visualHeight: number, scale: number, editing: boolean): number | null {
  if (!editing || !Number.isFinite(visualHeight) || visualHeight <= 0 || Math.abs(scale - 1) > 0.05) return null;
  // Normal browser/safe-area differences are much smaller than a docked keyboard.
  if (layoutHeight - visualHeight < 120) return null;
  return visualHeight;
}

/**
 * iOS home-screen apps can get a layout viewport that stops ~60pt short of the
 * screen bottom (the "bottom shim"). position: fixed is measured against that
 * viewport and clipped to it, so a fixed shell either leaves a blank band or,
 * stretched, gets cut off. With a shim the document is stretched to the screen
 * and the shell is positioned absolutely in it (styles.css, :root.ios-shim),
 * since ordinary content paints all the way down. Only iOS standalone, and only
 * for a shim-sized gap (Android's screen height includes its navigation bar).
 */
export function standaloneHeight(o: { standalone: boolean; ios: boolean; portrait: boolean; screenW: number; screenH: number; inner: number }): number | null {
  if (!o.standalone || !o.ios) return null;
  const full = o.portrait ? Math.max(o.screenW, o.screenH) : Math.min(o.screenW, o.screenH);
  const short = full - o.inner;
  return short >= 16 && short <= 100 ? full : null;
}

export type Shim = { portrait: boolean; full: number };

/**
 * The shim, measured once per orientation and then kept. Measuring again while
 * the fix is on would read the stretched page (no gap left), turn the fix off,
 * bring the gap back, and flicker several times a second.
 */
export function nextShim(kept: Shim | null, o: Parameters<typeof standaloneHeight>[0]): Shim | null {
  if (!o.standalone || !o.ios) return null;
  if (kept && kept.portrait === o.portrait) return kept;
  const full = standaloneHeight(o);
  return full === null ? null : { portrait: o.portrait, full };
}

function standaloneInfo(win: Window) {
  const nav = win.navigator as Navigator & { standalone?: boolean };
  const media = (q: string) => typeof win.matchMedia === 'function' && win.matchMedia(q).matches;
  return {
    standalone: media('(display-mode: standalone)') || nav?.standalone === true,
    ios: /iPhone|iPad|iPod/.test(nav?.userAgent ?? '') || (/Macintosh/.test(nav?.userAgent ?? '') && (nav?.maxTouchPoints ?? 0) > 1),
    portrait: media('(orientation: portrait)'),
    screenW: win.screen?.width ?? 0,
    screenH: win.screen?.height ?? 0,
    inner: win.innerHeight ?? 0,
  };
}

export function trackViewport(win: Window, doc: Document): () => void {
  const viewport = win.visualViewport;
  if (!viewport) return () => {};
  const root = doc.documentElement;
  // Window timers in the browser, global timers under test fakes.
  const hasTimers = typeof win.setInterval === 'function' && typeof win.clearInterval === 'function';
  let frame: number | null = null;
  let shim: Shim | null = null;
  // While a pixel override is active, re-read the viewport on a timer: iOS does
  // not reliably fire resize/scroll/focus events when its keyboard dismisses,
  // and a stale small --vh leaves dead space under the app (mobile Inbox and
  // Session views). The timer only runs while the override is set.
  let guard: number | NodeJS.Timeout | undefined;
  // Its numbers on screen, for `?vh=1` only.
  let badge: VhBadge | null = null;
  let stopped = false;
  if (new URLSearchParams(win.location?.search ?? '').has('vh')) void import('./vhBadge.ts').then((m) => !stopped && (badge = m.mountVhBadge(win, doc)), () => {});
  const update = () => {
    frame = null;
    // The message box riding the keyboard up (keyboardRide.ts): the shell keeps its height until the
    // slide is done, then takes the keyboard's at once (ah:viewport-sync).
    if (root.dataset.keyboardRide === 'up') return;
    const active = doc.activeElement as HTMLElement | null;
    const editing = !!active && (active.isContentEditable || active.matches(
      'textarea, input:not([type="button"]):not([type="submit"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="hidden"])',
    ));
    const height = keyboardViewportHeight(root.clientHeight, viewport.height, viewport.scale, editing);
    // Kept across the keyboard too: while it is up the shell uses the keyboard height instead.
    shim = nextShim(shim, standaloneInfo(win));
    // A software keyboard sizes the shell itself (--keyboard-vh), so the shim steps aside.
    const full = height === null ? (shim?.full ?? null) : null;
    if (full !== null) {
      root.style.setProperty('--app-h', `${full}px`);
      root.classList.add('ios-shim');
    } else {
      root.style.removeProperty('--app-h');
      root.classList.remove('ios-shim');
    }
    // Typing on a hardware keyboard: WebKit scrolls the page to reveal the caret after every
    // keystroke unless the caret is inside position: fixed, so the shell is fixed while a
    // field is edited, still at the full height of the stretched page. Stepping aside to the
    // short viewport instead made the app jump up by the gap on focus (iPad, ~33px), and
    // left the caret drawn that far below its line after the page moved under it.
    if (full !== null && editing) root.classList.add('ios-shim-typing');
    else root.classList.remove('ios-shim-typing');
    if (height === null) {
      root.style.removeProperty('--vh');
      root.style.removeProperty('--keyboard-vh');
      root.style.removeProperty('--keyboard-top');
      delete root.dataset.keyboard;
      if (guard !== undefined) {
        if (hasTimers) win.clearInterval(guard as number);
        else clearInterval(guard as NodeJS.Timeout);
        guard = undefined;
      }
    } else {
      root.style.setProperty('--vh', `${height}px`);
      root.style.setProperty('--keyboard-vh', `${height}px`);
      // Safari scrolls the page to keep the field in view; the shell follows, so
      // nothing slides under the top edge and no gap opens above the keyboard.
      root.style.setProperty('--keyboard-top', `${Math.max(0, Math.round(viewport.offsetTop ?? 0))}px`);
      // The home indicator is behind the keyboard: its inset would be a gap.
      root.dataset.keyboard = '1';
      // The field being typed in stays in sight: a form's field low on the page (New session's
      // prompt) ended up under the keyboard with nothing to bring it back, typed into blind.
      const shown = { top: viewport.offsetTop ?? 0, bottom: (viewport.offsetTop ?? 0) + height };
      win.requestAnimationFrame?.(() => {
        const a = doc.activeElement as HTMLElement | null;
        if (!a?.matches?.('input, textarea, [contenteditable="true"]') || typeof a.getBoundingClientRect !== 'function') return;
        const r = a.getBoundingClientRect();
        if (r.bottom > shown.bottom - 8 || r.top < shown.top) a.scrollIntoView({ block: 'nearest' });
      });
      if (guard === undefined) {
        guard = hasTimers ? win.setInterval(update, 500) : setInterval(update, 500);
        // Never hold a test runner (or a background tab) open for debug timing.
        (guard as unknown as { unref?: () => void })?.unref?.();
      }
    }
    badge?.refresh(editing);
  };
  // Read fresh dimensions after the browser has applied resize/focus changes.
  const schedule = () => {
    if (frame === null) frame = win.requestAnimationFrame(update);
  };
  // The stretched document is a little taller than the viewport: keep it from
  // scrolling (inner scrollers are unaffected), or the shell slides up.
  const pin = () => {
    if (root.classList.contains('ios-shim') && (win.scrollY || 0) !== 0) win.scrollTo(0, 0);
  };
  win.addEventListener('scroll', pin, { passive: true });
  update();
  viewport.addEventListener('resize', schedule);
  viewport.addEventListener('scroll', schedule);
  win.addEventListener('resize', schedule);
  win.addEventListener('pageshow', schedule);
  doc.addEventListener('focusin', schedule);
  doc.addEventListener('focusout', schedule);
  // Now, in this frame, not the next (keyboardRide.ts swaps its slide for the real layout).
  const sync = () => {
    if (frame !== null) win.cancelAnimationFrame(frame);
    update();
  };
  win.addEventListener('ah:viewport-sync', sync);
  return () => {
    if (frame !== null) win.cancelAnimationFrame(frame);
    if (guard !== undefined) {
      if (hasTimers) win.clearInterval(guard as number);
      else clearInterval(guard as NodeJS.Timeout);
    }
    viewport.removeEventListener('resize', schedule);
    viewport.removeEventListener('scroll', schedule);
    win.removeEventListener('resize', schedule);
    win.removeEventListener('pageshow', schedule);
    doc.removeEventListener('focusin', schedule);
    doc.removeEventListener('focusout', schedule);
    win.removeEventListener('ah:viewport-sync', sync);
    stopped = true;
    badge?.remove();
    root.style.removeProperty('--vh');
    root.style.removeProperty('--keyboard-vh');
    root.style.removeProperty('--keyboard-top');
    root.style.removeProperty('--app-h');
    root.classList.remove('ios-shim');
    root.classList.remove('ios-shim-typing');
    win.removeEventListener('scroll', pin);
    delete root.dataset.keyboard;
  };
}

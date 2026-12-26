export type VhBadge = { refresh: (editing: boolean) => void; remove: () => void };

/** Live viewport numbers for one screenshot: open any page with `?vh=1`. */
export function mountVhBadge(win: Window, doc: Document): VhBadge {
  const el = doc.createElement('div');
  el.setAttribute('data-vh-badge', '1');
  el.style.cssText = 'position:fixed;left:8px;bottom:84px;z-index:9999;pointer-events:none;white-space:pre;font:11px/1.5 ui-monospace,monospace;color:#fff;background:rgba(0,0,0,.85);border:1px solid #555;border-radius:8px;padding:6px 8px;';
  // A zero-width probe: what does CSS think 100dvh is right now?
  const probe = doc.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100dvh;visibility:hidden;pointer-events:none;';
  doc.body?.appendChild(probe);
  doc.body?.appendChild(el);
  const standalone =
    (typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches) ||
    (win.navigator as Navigator & { standalone?: boolean } | undefined)?.standalone === true;
  const refresh = (editing: boolean) => {
    const inline = doc.documentElement.style.getPropertyValue?.('--vh') || '(css 100dvh)';
    const focus = doc.activeElement as HTMLElement | null;
    el.textContent =
      `vv ${Math.round(win.visualViewport?.height ?? -1)} · lay ${doc.documentElement.clientHeight} · scr ${win.screen?.height ?? -1} · dvh ${probe.clientHeight} · --vh ${inline}\n` +
      `edit ${editing ? 1 : 0} · focus ${focus?.tagName ?? 'none'} · pwa ${standalone ? 1 : 0} · inner ${win.innerHeight} · shim ${doc.documentElement.classList?.contains('ios-shim') ? doc.documentElement.style.getPropertyValue?.('--app-h') + (doc.documentElement.classList.contains('ios-shim-typing') ? ' fixed' : '') : 'off'} · y ${Math.round(win.scrollY || 0)}\n` +
      `win ${win.innerWidth}×${win.innerHeight} · scr ${win.screen?.width ?? -1}×${win.screen?.height ?? -1} · window buttons ${doc.documentElement.hasAttribute?.('data-window-controls') ? 'room' : 'none'}`;
  };
  const hasTimers = typeof win.setInterval === 'function' && typeof win.clearInterval === 'function';
  const timer: number | NodeJS.Timeout = hasTimers
    ? win.setInterval(tick, 500)
    : setInterval(tick, 500);
  function tick() {
    const active = doc.activeElement as HTMLElement | null;
    refresh(!!active && !!active.matches?.('textarea, input'));
  }
  const remove = () => {
    if (hasTimers) win.clearInterval(timer as number);
    else clearInterval(timer as NodeJS.Timeout);
    el.remove();
    probe.remove();
  };
  return { refresh, remove };
}


import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { goesOnFromChoice } from './askGuard.ts';
import { keyboardFirst } from './hardwareKeyboard.ts';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { ClipboardAddon } from '@xterm/addon-clipboard';
import '@xterm/xterm/css/xterm.css';
import { copyText } from './selection.ts';
import { autoCopySelection } from './copyOnSelect.ts';
import { terminalArrow } from './terminalKeys.ts';
import { optionWrites } from './shortcuts.ts';
import { rowsEnd, TerminalLook } from './terminalLook.ts';
import { subscribeTheme, terminalFont } from './theme.ts';
import { terminalTheme } from './terminalPalette.ts';
import { toast } from './toast.tsx';

// WebGL is fastest on desktop, but mobile Safari drops GL contexts when backgrounded
// and headless browsers paint it unreliably; the DOM renderer is the safe default there.
// Only a device that uses it downloads it (a third of this chunk): fetched as this
// module loads, so it is normally in before the first terminal opens.
const WEBGL = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches && !navigator.webdriver ? import('@xterm/addon-webgl') : null;
let Webgl: typeof import('@xterm/addon-webgl').WebglAddon | null = null;
void WEBGL?.then((m) => (Webgl = m.WebglAddon)).catch(() => {});

export type TerminalHandle = {
  send: (data: string) => void;
  paste: (data: string) => void;
  focus: () => void;
  /** A card lies over its lowest `px`: its last words stand over the card. Never by its size, which the host is told. */
  cover: (px: number) => void;
  /** How high one of its rows is. */
  row: () => number;
  /** The words selected on its screen, if any. */
  selection: () => string;
};

type Props = {
  windowId: string;
  /** Kept mounted (and connected) while another tab is showing. */
  hidden?: boolean;
  /** Builds the socket URL for this window on its host (local, or proxied peer). */
  wsUrl: (windowId: string, cols: number, rows: number) => string;
  /** Lets the on-screen key bar rewrite typed input (sticky Ctrl/Alt). */
  transformInput?: (data: string) => string;
  onGone: () => void;
  /** Its rows are of another height (`row`), its box as it was. */
  onRowHeight?: () => void;
};

type Conn = 'connecting' | 'open' | 'retrying' | 'gone';

/** What the component showing a live terminal tells it; swapped when another adopts it. */
type Handlers = {
  wsUrl: Props['wsUrl'];
  transform?: (data: string) => string;
  gone: () => void;
  conn: (c: Conn) => void;
  height?: () => void;
};

/**
 * A live terminal: xterm in a container of its own, attached to one tmux window, with
 * its socket, reconnects, resizing and touch handling. It outlives the component showing
 * it by a few seconds (parked), so the same window shown again (a split forming around
 * it, switching back to it) adopts it already painted, instead of a blank terminal
 * attaching and measuring again.
 */
type Live = {
  windowId: string;
  el: HTMLDivElement;
  t: XTerm;
  conn: Conn;
  on: Handlers;
  pasting: boolean;
  ws: () => WebSocket | null;
  send: (data: string) => void;
  cover: (px: number) => void;
  row: () => number;
  typed: (data: string) => void;
  dispose: () => void;
  timer?: number;
};

const PARK_MS = 4000;

/** Words typed before a terminal is there wait for it this long. */
const EARLY_MS = 30_000;
/** And the host this long to say whether they went in: one from before it was asked never does. */
const IN_MS = 5000;
const lost = (words: string) => {
  if (words.trim()) toast({ text: 'What you typed didn’t all reach the terminal', tone: 'error', action: { label: 'Copy', run: () => void copyText(words) } });
};
const PARK_MAX = 3;
const parked = new Map<string, Live>();

/** Which terminal it is, and on which host: two hosts in one page number their windows alike, and one's keys are never for the other. */
const placeOf = (wsUrl: Props['wsUrl'], windowId: string) => wsUrl(windowId, 0, 0);

function park(l: Live) {
  const at = placeOf(l.on.wsUrl, l.windowId);
  l.el.remove();
  l.on = { ...l.on, transform: undefined, height: undefined, gone: () => {}, conn: (c) => void (l.conn = c) };
  const old = parked.get(at);
  if (old && old !== l) old.dispose();
  parked.delete(at);
  parked.set(at, l);
  l.timer = window.setTimeout(() => {
    if (parked.get(at) !== l) return;
    parked.delete(at);
    l.dispose();
  }, PARK_MS);
  for (const [id, oldest] of parked) {
    if (parked.size <= PARK_MAX) break;
    parked.delete(id);
    clearTimeout(oldest.timer);
    oldest.dispose();
  }
}

function adopt(wsUrl: Props['wsUrl'], windowId: string): Live | null {
  const at = placeOf(wsUrl, windowId);
  const l = parked.get(at);
  if (!l) return null;
  parked.delete(at);
  clearTimeout(l.timer);
  return l;
}

/** How long a terminal waits for the page's font before it opens without. */
const FONT_WAIT_MS = 300;

/** A new live terminal, opened inside `host` (xterm measures on open, so it must be in the page). */
function create(windowId: string, host: HTMLElement, on: Handlers): Live {
  const el = document.createElement('div');
  el.className = 'term-live';
  host.appendChild(el);
  const t = new XTerm({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: terminalFont(),
    fontSize: storedFontSize(),
    lineHeight: 1.15,
    scrollback: 0, // tmux owns scrollback
    macOptionIsMeta: true,
    macOptionClickForcesSelection: true,
    theme: terminalTheme(),
  });
  const f = new FitAddon();
  t.loadAddon(f);
  t.loadAddon(new WebLinksAddon());
  t.loadAddon(new ClipboardAddon());
  t.loadAddon(new Unicode11Addon());
  t.unicode.activeVersion = '11';
  t.open(el);
  const webgl = (Addon: NonNullable<typeof Webgl>) => {
    try {
      const gl = new Addon();
      gl.onContextLoss(() => gl.dispose());
      t.loadAddon(gl);
    } catch {
      // DOM renderer fallback
    }
  };
  if (Webgl) webgl(Webgl);
  else void WEBGL?.then((m) => !disposed && webgl(m.WebglAddon)).catch(() => {});

  let covered = 0;
  const look = new TerminalLook();
  const row = () => t.element!.querySelector<HTMLElement>('.xterm-screen')!.offsetHeight / t.rows;
  const raise = () => {
    const line = covered > 0 ? row() : 0;
    if (line) {
      const { active } = t.buffer;
      const end = rowsEnd(t.rows, (at) => active.getLine(active.viewportY + at)?.translateToString(true) ?? '');
      look.stand(Math.floor((el.clientHeight - covered) / line), Math.max(end, active.cursorY + 1));
    } else look.stand(null, 0);
    const at = look.up ? `translateY(${-look.up * line}px)` : '';
    if (el.style.transform !== at) el.style.transform = at;
  };
  t.onWriteParsed(raise);
  t.onResize(raise);
  // Its own letters came late, or two fingers made them larger: the box is as it was, and what keeps rows free over a card has to
  // hear of it. All its rows together are then of another height, or there are more or fewer of them.
  let high = row();
  const heights = () => {
    const now = row();
    if (!now || now === high) return;
    high = now;
    raise();
    live.on.height?.();
  };
  t.onResize(heights);
  const tall = new ResizeObserver(heights);
  tall.observe(t.element!.querySelector('.xterm-screen')!);
  /** The rows here first; what's left is the host's, to scroll its history by. */
  const drag = (rows: number) => {
    const rest = look.drag(rows);
    raise();
    return rest;
  };
  /** You typed: what you type is in sight. Not for what xterm answers tmux by itself, nor a mouse's report. */
  const typed = (d: string) => {
    if (covered <= 0 || /^\x1b(?:\[(?:[<?>MIO]|\d+;\d+R)|[P\]])/.test(d)) return;
    look.settle();
    raise();
  };
  let wheeled = 0;
  t.attachCustomWheelEventHandler((e) => {
    if (covered <= 0 || !e.deltaY || e.ctrlKey || e.shiftKey) return true;
    const rows = -e.deltaY / (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? row() : 1);
    if (!look.goes(rows)) return true;
    if (Math.sign(rows) !== Math.sign(wheeled)) wheeled = 0;
    wheeled += rows;
    const whole = Math.trunc(wheeled);
    wheeled -= whole;
    if (whole) drag(whole);
    e.preventDefault();
    return false;
  });

  let ws: WebSocket | null = null;
  const say = (data: string) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'i', d: data }));
  };
  /** The first of this connection's screen is here: until then every key is typed blind, and none is sent as one. */
  let drawn = false;
  // The keyboard is here before the terminal is. Words typed until then wait, and go in where a box for them is up (the host
  // looks, server/terminal.ts); sending them is left to you. `rest`: what can't go in. Only at first: null from then on.
  let blind: { words: string; rest: string; since: number; ended?: boolean } | null = { words: '', rest: '', since: 0 };
  /** Words the host hasn't said it put in. */
  let told: { words: string; rest: string; timer: number } | null = null;
  const typeBlind = (data: string) => {
    if (!blind) return;
    if (data === '\r') blind.ended = true;
    else if (data === '\x7f') {
      if (!blind.ended) blind.words = [...blind.words].slice(0, -1).join('');
    } else if (/[\x00-\x1f\x7f-\x9f]/.test(data)) {
      // Any other key acts on a screen you haven't seen, and pasted lines would be sent one by one: then none of it, not half.
      blind = { words: '', rest: blind.words + blind.rest + (data.length === 1 || data[0] === '\x1b' ? '' : data), since: 0, ended: true };
    } else if (blind.ended) blind.rest += data;
    else {
      if (!blind.words) blind.since = performance.now();
      blind.words += data;
    }
  };
  const answered = (went: boolean) => {
    if (!told) return;
    clearTimeout(told.timer);
    lost(went ? told.rest : told.words + told.rest);
    told = null;
  };
  const drawnFirst = () => {
    drawn = true;
    if (!blind) return;
    const { words, rest, since } = blind;
    blind = null;
    if (!words || performance.now() - since > EARLY_MS) return lost(words + rest);
    // A message of its own: a host from before this knows nothing of it, and types nothing.
    told = { words, rest, timer: window.setTimeout(() => answered(false), IN_MS) };
    ws?.send(JSON.stringify({ t: 'w', d: words }));
  };
  const live: Live = {
    windowId,
    el,
    t,
    conn: 'connecting',
    on,
    pasting: false,
    ws: () => ws,
    send: (data) => {
      if (drawn) say(data);
      else typeBlind(data);
    },
    cover: (px) => {
      covered = px;
      raise();
    },
    row,
    typed,
    dispose: () => {},
  };
  const setConn = (c: Conn) => {
    live.conn = c;
    live.on.conn(c);
  };

  // Copy a local (shift/option-drag) selection instead of sending ^C.
  t.attachCustomKeyEventHandler((e) => {
    // The second Enter of a choice in the palette or Search or jump: nothing was read here yet.
    if (e.type === 'keydown' && e.key === 'Enter' && goesOnFromChoice()) {
      e.preventDefault(); // else its keypress types it
      return false;
    }
    const copy = (e.metaKey && e.key === 'c') || (e.ctrlKey && e.shiftKey && e.key === 'C');
    if (e.type === 'keydown' && copy && t.hasSelection()) {
      void copyText(t.getSelection());
      return false;
    }
    // Cmd/Option arrows go to the pty with terminal-native encodings (and
    // never reach the browser as Back/Forward navigation). Returning false
    // prevents xterm's default handling of the same event.
    // Option is Meta here, but not where it's how the layout writes @ [ ] | { }. Escape, then the key, is Meta there.
    if (e.type === 'keydown' && optionWrites(e)) {
      e.preventDefault();
      t.input(e.key);
      return false;
    }
    if (e.type === 'keydown') {
      const action = terminalArrow(e.key, { meta: e.metaKey, alt: e.altKey, ctrl: e.ctrlKey, shift: e.shiftKey });
      if (action && ws?.readyState === WebSocket.OPEN) {
        live.send(action.send);
        return false;
      }
    }
    return true;
  });

  const stopSelectionCopy = autoCopySelection(el, t, () => navigator.clipboard);
  t.onData((d) => {
    typed(d);
    live.send(!live.pasting && live.on.transform ? live.on.transform(d) : d);
  });
  t.onBinary((d) => live.send(d));

  /** The size the host has from this socket: the one it was opened with, or the last one sent. */
  let sizeTold = '';
  const sizeNow = () => JSON.stringify({ t: 'r', c: t.cols, r: t.rows });
  const tellSize = () => {
    const size = sizeNow();
    if (size === sizeTold || ws?.readyState !== WebSocket.OPEN) return;
    sizeTold = size;
    ws.send(size);
  };
  const safeFit = () => {
    if (!el.offsetWidth) return;
    f.fit();
    tellSize();
  };
  let timer: number | undefined;
  const refit = (ms: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(safeFit, ms);
  };
  // Also fires when an adopted terminal lands in a pane of another size.
  const ro = new ResizeObserver(() => refit(40));
  ro.observe(el);

  // Follow the theme live (Omarchy's palette changes with the desktop).
  const stopTheme = subscribeTheme(() => {
    t.options.theme = terminalTheme();
    const font = terminalFont();
    if (t.options.fontFamily !== font) {
      t.options.fontFamily = font;
      refit(40);
    }
  });
  const stopTouch = touchScroll(
    el,
    t,
    (lines, c, r) => {
      const n = drag(lines);
      if (n && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 's', n, c, r }));
    },
    () => refit(30),
  );

  // The connection, with reconnect after sleep / network loss.
  let disposed = false;
  let attempt = 0;
  let retryTimer: number | undefined;
  let begun = false;
  const connect = () => {
    if (disposed) return;
    begun = true;
    safeFit();
    setConn(attempt ? 'retrying' : 'connecting');
    const sock = new WebSocket(live.on.wsUrl(windowId, t.cols, t.rows));
    sizeTold = sizeNow();
    sock.binaryType = 'arraybuffer';
    ws = sock;
    drawn = false;
    sock.onopen = () => {
      attempt = 0;
      // tmux repaints the whole screen on attach, so start from a clean slate.
      t.reset();
      // One taken while it opened.
      tellSize();
      setConn('open');
      // Only when nothing else has the keyboard: a split's other pane (or its
      // chooser), or a reconnect in the background, must not steal it.
      const idle = !document.activeElement || document.activeElement === document.body;
      if (idle && el.isConnected && keyboardFirst()) t.focus();
    };
    sock.onmessage = (e) => {
      if (typeof e.data === 'string') return answered(JSON.parse(e.data).in === true);
      // Before it's drawn: xterm's own answers to tmux are no keys of yours.
      if (!drawn && ws === sock) drawnFirst();
      t.write(new Uint8Array(e.data as ArrayBuffer));
    };
    sock.onclose = (e) => {
      if (ws === sock) ws = null;
      if (disposed) return;
      if (e.code === 4401) {
        // This device was signed out elsewhere: back to the lock screen.
        window.dispatchEvent(new Event('ah:unauthorized'));
        return;
      }
      if (e.code === 4404) {
        setConn('gone');
        live.on.gone();
        return;
      }
      attempt++;
      setConn('retrying');
      retryTimer = window.setTimeout(connect, Math.min(5000, 300 * 2 ** attempt));
    };
  };
  const wake = () => {
    if (document.visibilityState !== 'visible' || disposed) return;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      clearTimeout(retryTimer);
      attempt = 0;
      connect();
    }
  };
  // xterm measures its letters as it opens, then only at a change of size. With the page's own font still on its way that was another
  // font's height: the next size counted rows by it and drew them taller, the last ones under the edge. So they're measured again
  // with the font there, and the host is asked for the size that gives, unless it takes too long.
  const letters = `${t.options.fontSize}px ${terminalFont()}`;
  const first = () => {
    if (!begun) connect();
  };
  if (document.fonts?.check(letters) === false) {
    window.setTimeout(first, FONT_WAIT_MS);
    void document.fonts.load(letters).catch(() => {}).then(() => {
      if (disposed) return;
      // Only another name makes it measure.
      const font = terminalFont();
      t.options.fontFamily = `${font}, monospace`;
      t.options.fontFamily = font;
      safeFit();
      first();
    });
  } else connect();
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  window.addEventListener('focus', wake);

  live.dispose = () => {
    disposed = true;
    if (blind) lost(blind.words + blind.rest);
    clearTimeout(told?.timer);
    clearTimeout(retryTimer);
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
    window.removeEventListener('focus', wake);
    // A socket still connecting is closed once it opens: closing it mid-handshake is an error in the console.
    const sock = ws;
    if (sock) {
      sock.onmessage = null;
      sock.onclose = null;
      if (sock.readyState === WebSocket.CONNECTING) sock.onopen = () => sock.close();
      else sock.close();
    }
    ws = null;
    ro.disconnect();
    tall.disconnect();
    stopTheme();
    stopTouch();
    stopSelectionCopy();
    t.dispose();
    el.remove();
  };
  return live;
}

export const Terminal = forwardRef<TerminalHandle, Props>(function Terminal({ windowId, hidden, wsUrl, transformInput, onGone, onRowHeight }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef<Live | null>(null);
  const covered = useRef(0);
  const [conn, setConn] = useState<Conn>('connecting');
  const handlers: Handlers = { wsUrl, transform: transformInput, gone: onGone, conn: setConn, height: onRowHeight };
  if (live.current) live.current.on = handlers;

  // "Attaching…" only when it is slow: a local attach takes a few frames, and a pill that
  // flashes on every session switch reads as a hiccup.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (conn === 'open' || conn === 'gone') return;
    const t = window.setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(t);
  }, [conn]);

  useImperativeHandle(ref, () => ({
    send: (data) => {
      live.current?.typed(data);
      live.current?.send(data);
    },
    paste: (data) => {
      // xterm normalizes line endings and honors the app's bracketed-paste mode.
      // Clipboard content must not be changed by a pending one-shot modifier.
      const l = live.current;
      if (!l) return;
      l.pasting = true;
      try { l.t.paste(data); } finally { l.pasting = false; }
    },
    focus: () => live.current?.t.focus(),
    cover: (px) => {
      covered.current = px;
      live.current?.cover(px);
    },
    row: () => live.current?.row() ?? 0,
    selection: () => live.current?.t.getSelection() ?? '',
  }), []);

  // The window's live terminal: the one parked for it if it was just shown, else a new one.
  useLayoutEffect(() => {
    const target = host.current!;
    const was = adopt(wsUrl, windowId);
    const l = was ?? create(windowId, target, handlers);
    if (was) {
      target.appendChild(was.el);
      was.on = handlers;
      setConn(was.conn);
    }
    live.current = l;
    l.cover(covered.current);
    return () => {
      live.current = null;
      park(l);
    };
  }, [windowId]);

  return (
    <div className={`term-wrap ${hidden ? 'hidden' : ''}`}>
      <div ref={host} className="term" />
      {conn !== 'open' && (conn === 'gone' || slow) && (
        <div className="term-overlay">
          <span className={`pill ${conn}`}>
            {conn === 'connecting' ? 'Attaching…' : conn === 'retrying' ? 'Reconnecting…' : 'This window has closed'}
          </span>
        </div>
      )}
    </div>
  );
});

const FONT_KEY = 'ah.termFont';
const MIN_FONT = 8;
const MAX_FONT = 22;

/** This device's terminal font size: pinch-adjusted, else 12 on a phone, 14 elsewhere. */
export function storedFontSize(): number {
  try {
    const v = Number(localStorage.getItem(FONT_KEY));
    if (v >= MIN_FONT && v <= MAX_FONT) return v;
  } catch {}
  return window.matchMedia('(max-width: 600px)').matches ? 12 : 14;
}

/**
 * Touch: one finger scrolls tmux by exact lines, with momentum after a flick; two
 * fingers pinch the terminal's font size (kept per device) instead of zooming the page.
 * Scroll requests go to the server as line counts (see scrollLines in server/terminal.ts).
 */
function touchScroll(el: HTMLElement, t: XTerm, scroll: (lines: number, col: number, row: number) => void, refit: () => void) {
  let lastY: number | null = null;
  let lastAt = 0;
  let velocity = 0; // px per ms, finger-down positive
  let acc = 0;
  let cell: [number, number] = [1, 1];
  let glide: number | null = null;
  let pinch: { dist: number; size: number } | null = null;
  const lineHeight = () => el.clientHeight / t.rows;
  const distance = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  const flush = () => {
    const step = lineHeight();
    const lines = Math.trunc(acc / step);
    if (!lines) return;
    acc -= lines * step;
    scroll(lines, cell[0], cell[1]);
  };
  const stopGlide = () => {
    if (glide !== null) cancelAnimationFrame(glide);
    glide = null;
  };
  const start = (e: TouchEvent) => {
    stopGlide();
    if (e.touches.length === 2) {
      pinch = { dist: distance(e), size: t.options.fontSize ?? 12 };
      lastY = null;
      return;
    }
    pinch = null;
    if (e.touches.length !== 1) return (lastY = null);
    const touch = e.touches[0];
    const rect = el.getBoundingClientRect();
    cell = [Math.max(1, Math.ceil(((touch.clientX - rect.left) / rect.width) * t.cols)), Math.max(1, Math.ceil(((touch.clientY - rect.top) / rect.height) * t.rows))];
    lastY = touch.clientY;
    lastAt = e.timeStamp;
    velocity = 0;
    acc = 0;
  };
  const move = (e: TouchEvent) => {
    if (pinch && e.touches.length === 2) {
      const size = Math.round(Math.min(MAX_FONT, Math.max(MIN_FONT, pinch.size * (distance(e) / pinch.dist))));
      if (size !== t.options.fontSize) {
        t.options.fontSize = size;
        refit();
      }
      e.preventDefault();
      return;
    }
    if (lastY === null) return;
    const y = e.touches[0].clientY;
    const dt = Math.max(1, e.timeStamp - lastAt);
    velocity = 0.7 * velocity + 0.3 * ((y - lastY) / dt);
    acc += y - lastY;
    lastY = y;
    lastAt = e.timeStamp;
    flush();
    e.preventDefault();
  };
  const end = (e: TouchEvent) => {
    if (pinch && e.touches.length < 2) {
      try {
        localStorage.setItem(FONT_KEY, String(t.options.fontSize));
      } catch {}
      pinch = null;
      return;
    }
    if (lastY === null) return;
    lastY = null;
    // A flick keeps going and slows down, like native scrolling.
    if (Math.abs(velocity) < 0.25 || e.timeStamp - lastAt > 80) return;
    let prev = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(48, now - prev);
      prev = now;
      acc += velocity * dt;
      velocity *= Math.pow(0.995, dt);
      flush();
      glide = Math.abs(velocity) > 0.03 ? requestAnimationFrame(tick) : null;
    };
    glide = requestAnimationFrame(tick);
  };
  // Safari's own pinch would zoom the whole page instead.
  const gesture = (e: Event) => e.preventDefault();
  el.addEventListener('gesturestart', gesture);
  el.addEventListener('touchstart', start, { passive: true });
  el.addEventListener('touchmove', move, { passive: false });
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
  return () => {
    stopGlide();
    el.removeEventListener('gesturestart', gesture);
    el.removeEventListener('touchstart', start);
    el.removeEventListener('touchmove', move);
    el.removeEventListener('touchend', end);
    el.removeEventListener('touchcancel', end);
  };
}

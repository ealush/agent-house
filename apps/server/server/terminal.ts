// Bridges a browser WebSocket to a real tmux client running in a PTY.
//
// Every connection gets its own throwaway session grouped with the target
// session, so each device can look at a different window independently and
// tmux reaps the viewer as soon as the PTY goes away.
import { randomBytes } from 'node:crypto';
import type { WebSocket } from 'ws';
import { startPty } from './pty.ts';
import { takesWords } from './sessions.ts';
import { markCommand } from './terminalCommands.ts';
import { cleanEnv, endViewer, giveSizeBack, noteSize, tmux, TERMINAL_PREFIX, VIEWER_PREFIX, windowExists, setWindowOption } from './tmux.ts';

/** windowId → labels of the devices currently looking at it ("iPad", "Mac"), one per page. */
export const viewers = new Map<string, string[]>();
/** windowId → page (client id) → its label and how many of its connections are open. */
const pages = new Map<string, Map<string, { device: string; open: number }>>();

/** A page's id as sent with its connections, or null when missing or malformed. */
export function clientId(raw: string | null): string | null {
  return raw && /^[\w-]{1,40}$/.test(raw) ? raw : null;
}

/**
 * A device is looking at a window, in its terminal or its GUI: what it prints
 * meanwhile counts as read, and other devices see it as "also open on …".
 * One page counts once however many connections it holds (a GUI stream and a
 * terminal kept warm after switching views), so it never reads as another device
 * with the same name; a connection without a page id counts on its own.
 * The returned function ends the visit; whatever was on screen counts as read.
 */
export function addViewer(windowId: string, device: string, client: string | null = null): () => void {
  const page = client ?? `conn-${randomBytes(6).toString('hex')}`;
  const here = pages.get(windowId) ?? new Map<string, { device: string; open: number }>();
  pages.set(windowId, here);
  const entry = here.get(page);
  if (entry) entry.open++;
  else here.set(page, { device, open: 1 });
  syncViewers(windowId);
  let left = false;
  return () => {
    if (left) return;
    left = true;
    const e = here.get(page);
    if (e && --e.open <= 0) here.delete(page);
    if (!here.size && pages.get(windowId) === here) pages.delete(windowId);
    syncViewers(windowId);
    tmux('display-message', '-p', '-t', windowId, '#{window_activity}')
      .then((a) => setWindowOption(windowId, '@ah-seen', a.trim()))
      .catch(() => {});
  };
}

function syncViewers(windowId: string) {
  const here = pages.get(windowId);
  if (here?.size) viewers.set(windowId, [...here.values()].map((e) => e.device));
  else viewers.delete(windowId);
}

/** After its last terminal closes, before a window gets its size back: a page loaded again, or a phone back from another app, is there by then. */
const SIZE_BACK_MS = 3000;

const HIGH_WATER = 4 * 1024 * 1024;
const LOW_WATER = 512 * 1024;

/** `w`: words typed before the page had anything of the screen to show (web/Terminal.tsx); the answer, `{ t: 'w', in }`, says whether they went in. */
type ClientMessage = { t: 'i' | 'w'; d: string } | { t: 'r'; c: number; r: number } | { t: 's'; n: number; c?: number; r?: number };

/** What a page's terminal answers tmux by itself as it attaches (what it is, its colors). tmux takes one that comes late for keys. */
const ANSWER = /^\x1b(?:\[[?>=]?[\d;]*\$?[cnyRt]$|[\]P])/;

/**
 * Scrolls a window by exact lines (touch scrolling). Wheel reports would scroll
 * however many lines the tmux bindings say per notch (5 by default), so a finger
 * moved five times further than the text. Plain output scrolls tmux's history in
 * copy mode, which leaves on its own at the bottom; an app that took the mouse
 * (vim, htop) still gets wheel reports, one per three lines like a real wheel.
 */
export async function scrollLines(windowId: string, lines: number, wheel: (up: boolean) => void): Promise<boolean> {
  if (!lines) return false;
  const [inMode, mouse, alternate] = (await tmux('display-message', '-p', '-t', windowId, '#{pane_in_mode} #{mouse_any_flag} #{alternate_on}')).trim().split(' ');
  const up = lines > 0;
  if (inMode !== '1' && (mouse === '1' || alternate === '1')) {
    for (let i = 0; i < Math.max(1, Math.round(Math.abs(lines) / 3)); i++) wheel(up);
    return false;
  }
  if (!up && inMode !== '1') return false; // already at the bottom
  if (inMode !== '1') await tmux('copy-mode', '-e', '-t', windowId);
  await tmux('send-keys', '-t', windowId, '-X', '-N', String(Math.min(500, Math.abs(lines))), up ? 'scroll-up' : 'scroll-down');
  return true;
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
}

/**
 * What tmux is asked, in one line, to open a viewer on its window and to end it with that window.
 *
 * tmux runs the line in one go. Each command names what it's for: one that didn't would be done to
 * another session, ah's own, if the viewer were gone. And each that fails drops the rest, but for
 * those in an if-shell.
 *
 * The windows of a group are all its sessions', so tmux moved a viewer whose window closed on to the
 * next one: another session's agent got what was typed for the closed one, and its size. tmux runs
 * the hook in the step that moved the viewer, before it reads another key or gives the next window a
 * size, which nothing out here could. (The session goes, not only its client: one that is leaving
 * would still give its size.)
 *
 * A window you go to with tmux's own keys (prefix n) is yours to be on: `@ah-on` follows, and it's
 * that one's end that counts from there. You went if the one before is on the viewer's own list of
 * where it was; one that closed, or was moved to another place, isn't. (After a move the page opens
 * the window again, there.)
 *
 * A viewer that's the last to hold the windows (their own session was ended) never ends with them
 * in it: it's left without anybody on it.
 */
export function openingLine(session: string, viewer: string, windowId: string): string[] {
  const to = ['-t', `=${viewer}:`];
  const its = `'=${viewer}'`;
  const at = `'=${viewer}:'`; // set-option and if-shell want the colon
  const last = '#{==:#{session_group_size},1}';
  const went = '#{W:#{?#{&&:#{==:#{window_id},#{@ah-on}},#{||:#{window_active},#{window_stack_index}}},1,}}';
  const end = `if-shell -F -t ${at} '${last}' "set-option -t ${at} destroy-unattached off ; detach-client -s ${its}" "kill-session -t ${its}"`;
  return [
    // Closed, moved or renamed since we looked: nothing is opened. new-session would make a session of
    // its own instead, with a shell nobody asked for, and maybe a window of the same number.
    'has-session', '-t', `=${session}:${windowId}`,
    ';', 'new-session', '-t', `=${session}`, '-s', viewer,
    ';', 'set-option', ...to, 'destroy-unattached', 'on',
    ';', 'set-option', ...to, 'status', 'off',
    ';', 'set-option', ...to, 'mouse', 'on',
    // Let TUI apps copy to the browser clipboard via OSC 52: tmux forwards the
    // sequence to the viewer PTY, where xterm's ClipboardAddon writes it out.
    ';', 'set-option', '-s', 'set-clipboard', 'on',
    ';', 'set-option', ...to, '@ah-on', windowId,
    ';', 'if-shell', '-F', ...to, '1', `select-window -t '=${viewer}:${windowId}'`,
    ';', 'if-shell', '-F', ...to, `#{==:#{window_id},${windowId}}`, `set-option -t ${at} detach-on-destroy on`, end,
    // The page leaving doesn't end the last windows either, where tmux can tell.
    ';', 'if-shell', '-F', ...to, keepsLast(), `set-option -t ${at} destroy-unattached keep-last`,
    // Last: a tmux that doesn't know the hook still opens the terminal, on its own window.
    ';', 'set-hook', ...to, 'session-window-changed', `if-shell -F -t ${at} '${went}' "set-option -F -t ${at} @ah-on '#{window_id}'" "${end.replaceAll('"', '\\"')}"`,
  ];
}

/** Whether tmux knows `destroy-unattached keep-last`, as a format of its own: from 3.4 on, 3.10 and `next-3.9` too. */
export const keepsLast = (version = '#{version}') => `#{m/r:^(next-)?(3[.]([4-9]|[1-9][0-9])|[4-9][.]|[1-9][0-9]+[.]),${version}}`;

const attached = new Map<string, Set<WebSocket>>();
/**
 * The session in this window went on in another, and this one stays, a terminal of its own: whoever has it open as the
 * session's is told it's gone, and asks for the session's window again. A moment later, so they know the new one by then.
 */
export function leadOn(windowId: string, after = 1000): void {
  const those = [...(attached.get(windowId) ?? [])];
  setTimeout(() => {
    for (const ws of those) if (ws.readyState === ws.OPEN) ws.close(4404, 'the session went on in another window');
  }, after).unref();
}

export async function attach(ws: WebSocket, windowId: string, cols: number, rows: number, device: string, client: string | null = null): Promise<void> {
  // Held until it's listened to: keys typed while we look aren't lost.
  ws.pause();
  const target = await windowExists(windowId).then(async (found) => {
    if (found) await noteSize(windowId).catch(() => {});
    return found;
  }).finally(() => ws.resume());
  // Closed while we looked (a quick tab switch): its 'close' already fired, before the
  // handler below exists, so a tmux client and viewer started now would never be released.
  if (ws.readyState !== ws.OPEN) return;
  if (!target) {
    ws.close(4404, 'window not found');
    return;
  }

  const companion = target.session.startsWith(TERMINAL_PREFIX);
  const viewer = VIEWER_PREFIX + randomBytes(4).toString('hex');
  const term = startPty(
    'tmux',
    ['-u', ...openingLine(target.session, viewer, windowId)],
    {
      name: 'xterm-256color',
      cols: clamp(cols, 2, 1000, 80),
      rows: clamp(rows, 2, 500, 24),
      cwd: process.env.HOME,
      env: cleanEnv({ TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: process.env.LANG || 'C.UTF-8' }),
    },
  );

  const leave = addViewer(windowId, device, client);
  const beside = attached.get(windowId) ?? new Set();
  attached.set(windowId, beside.add(ws));
  let closed = false;

  // Coalesce output into fewer frames; full-screen TUIs emit many tiny writes.
  let pending: Buffer[] = [];
  let flushTimer: NodeJS.Timeout | null = null;
  // Backpressure: a slow client (phone on a bad network) pauses the tmux client instead
  // of letting output pile up in memory; tmux keeps the session state regardless.
  let paused = false;
  const flush = () => {
    flushTimer = null;
    if (pending.length && ws.readyState === ws.OPEN) ws.send(Buffer.concat(pending));
    pending = [];
    if (!paused && ws.bufferedAmount > HIGH_WATER) {
      paused = true;
      term.pause();
      const drain = setInterval(() => {
        if (ws.readyState !== ws.OPEN || ws.bufferedAmount < LOW_WATER) {
          clearInterval(drain);
          paused = false;
          term.resume();
        }
      }, 50);
    }
  };

  term.onData((data) => {
    pending.push(data);
    flushTimer ??= setTimeout(flush, 4);
  });

  term.onExit(() => {
    flush();
    cleanup();
    // Its window went (4404: a page doesn't ask for it again), or only this terminal did.
    void windowExists(windowId).catch(() => true).then((there) => {
      if (ws.readyState === ws.OPEN) there ? ws.close(1000, 'detached') : ws.close(4404, 'window not found');
    });
  });

  ws.on('message', (raw, isBinary) => {
    // Its terminal ended, and the page hasn't heard yet: nothing it says is for anyone.
    if (isBinary || closed || term.ended) return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.t === 'i' && typeof msg.d === 'string') {
      const d = msg.d;
      // Typing into history scrolled back by touch goes to the prompt, as in any terminal:
      // copy mode would take the first keys as its own commands. Only copy mode this viewer's
      // scrolling entered; one you entered yourself (prefix [) keeps its keys.
      // A Return to a companion shell: the line it ends is noted first, while it still
      // shows the command, so the command and its output can be read back for the chat.
      const command = companion && d === '\r';
      if ((!queued && !scrolledBack && !scrolling && !command) || (wordsWait && ANSWER.test(d))) term.write(d);
      else {
        queued++;
        keyCame();
        typing = typing
          .then(backToPrompt)
          .then(() => (command ? markCommand(windowId) : undefined))
          .then(() => !closed && term.write(d))
          .finally(() => queued--);
      }
    } else if (msg.t === 'w' && typeof msg.d === 'string') {
      // Never a key that acts, and nothing where something may be asked: a "1" would say yes to a command nobody has seen.
      const words = msg.d;
      if (!words || /[\x00-\x1f\x7f-\x9f]/.test(words)) return;
      queued++;
      wordsWait++;
      typing = typing
        .then(backToPrompt)
        .then(boxUp)
        .catch(() => false)
        .then((goes) => {
          if (closed) return;
          // As a paste: a request drawn since the look takes none for its answer.
          if (goes) term.write(`\x1b[200~${words}\x1b[201~`);
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'w', in: goes }));
        })
        .finally(() => (queued--, wordsWait--));
    } else if (msg.t === 'r') {
      term.resize(clamp(msg.c, 2, 1000, 80), clamp(msg.r, 2, 500, 24));
    } else if (msg.t === 's' && Number.isFinite(msg.n)) {
      // One scroll at a time per viewer, coalescing whatever arrives meanwhile.
      scrollDebt += Math.max(-500, Math.min(500, Math.trunc(msg.n)));
      // The cell under the finger, so a wheel report reaches the pane it is over.
      scrollAt = [clamp(Number(msg.c), 1, 1000, 1), clamp(Number(msg.r), 1, 500, 1)];
      if (!scrolling) void drainScroll();
    }
  });

  let scrollDebt = 0;
  let scrollAt: [number, number] = [1, 1];
  let scrolling: Promise<void> | null = null;
  let scrolledBack = false;
  let typing: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let wordsWait = 0;
  let keyCame = () => {};
  function drainScroll() {
    const run = (async () => {
      while (scrollDebt && !closed) {
        const n = scrollDebt;
        scrollDebt = 0;
        if (await scrollLines(windowId, n, (up) => term.write(`\x1b[<${up ? 64 : 65};${scrollAt[0]};${scrollAt[1]}M`)).catch(() => false)) scrolledBack = true;
      }
    })();
    scrolling = run;
    void run.finally(() => {
      if (scrolling === run) scrolling = null;
    });
  }
  /**
   * Looked for again for half a second: an agent draws itself anew for the size this terminal brought, and has no box meanwhile.
   * A key pressed by then is of somebody who sees the screen, and isn't held up: late, it could answer what's asked since.
   */
  async function boxUp() {
    for (let look = 0; !(await takesWords(windowId)); look++) {
      if (closed || look === 5 || queued > wordsWait) return false;
      await new Promise<void>((r) => {
        const again = setTimeout(r, 100);
        keyCame = () => (clearTimeout(again), r());
      });
    }
    return true;
  }
  async function backToPrompt() {
    if (scrolling) await scrolling;
    if (!scrolledBack || closed) return;
    scrolledBack = false;
    const inMode = await tmux('display-message', '-p', '-t', windowId, '#{pane_in_mode}').catch(() => '0');
    if (inMode.trim() === '1') await tmux('send-keys', '-t', windowId, '-X', 'cancel').catch(() => {});
  }

  ws.on('close', () => {
    cleanup();
    term.kill();
  });

  function cleanup() {
    if (closed) return;
    closed = true;
    leave();
    if (beside.delete(ws) && !beside.size && attached.get(windowId) === beside) attached.delete(windowId);
    endViewer(viewer).catch(() => {});
    setTimeout(() => void giveSizeBack(windowId).catch(() => {}), SIZE_BACK_MS).unref();
  }
}

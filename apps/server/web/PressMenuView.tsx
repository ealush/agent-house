import { useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { Entry, FeedPage, FeedPrompt } from '../server/feed/schema.ts';
import { plain, wordsOf, WRAPPER } from '../server/said.ts';
import type { Win } from './api.ts';
import { age, look } from './agents.ts';
import { CUT_LINE, readAsk } from './askView.ts';
import { clock } from './dates.ts';
import { Icon } from './icons.tsx';
import { SessionActionsContext, type PressItem } from './PressMenu.tsx';
import { SessionMark } from './SessionMark.tsx';
import { lastActive } from './sessionOrder.ts';

/** The screen's insets, as CSS resolves them (env() can't be read from script). */
function insets(): { top: number; bottom: number } {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:var(--safe-top);bottom:var(--safe-bottom, 0px);left:0;width:0';
  document.body.append(probe);
  const s = getComputedStyle(probe);
  const out = { top: parseFloat(s.top) || 0, bottom: parseFloat(s.bottom) || 0 };
  probe.remove();
  return out;
}

const GAP = 10;
const EDGE = 12;
const PEEK_SIDE = 14;
const PEEK_H = 348;
const PEEK_MIN_H = 200;
const FEED_LIMIT = 40;
const CAPTURE_LINES = 60;

type Turn = { text: string; at: number };
type Loaded = { kind: 'agent'; user: Turn | null; agent: Turn | null } | { kind: 'shell'; text: string };
type PeekAsk = { title: string; text: string; mono: boolean };

const who = (agent: string | null) => (agent === 'claude' ? 'Claude' : look(agent).name);
const byLine = (name: string, at?: number) => (at ? `${name} · ${clock(at)}` : name);

/** The last message you wrote and the last words the agent said, using the server's own plain/wrapper rules. */
function lastTurns(entries: Entry[]): { user: Turn | null; agent: Turn | null } {
  let user: Turn | null = null;
  let agent: Turn | null = null;
  for (let i = entries.length - 1; i >= 0 && (!user || !agent); i--) {
    const e = entries[i];
    const raw = e && wordsOf(e);
    if (raw === null || raw === undefined) continue;
    const text = plain(raw);
    if (!text) continue;
    if (!user && e.role === 'user') user = { text, at: e.at };
    else if (!agent && e.role === 'assistant') agent = { text, at: e.at };
  }
  return { user, agent };
}

/** The newest non-wrapper prompt from `/api/sessions/:uid/feed/prompts`, when a long turn pushed yours past the 40-entry tail. */
function lastPrompt(prompts: FeedPrompt[]): Turn | null {
  for (let i = prompts.length - 1; i >= 0; i--) {
    const p = prompts[i];
    if (!p || typeof p.text !== 'string') continue;
    const raw = p.text.trim();
    if (!raw || WRAPPER.test(raw)) continue;
    const text = plain(raw);
    if (text) return { text, at: p.at };
  }
  return null;
}

/** Trailing whitespace trimmed from a shell capture while preserving indentation of the lines shown. */
function shellLines(raw: string): string {
  const cleaned = raw.replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
  return cleaned.trim() ? cleaned : '';
}

/** What a waiting session asks of you, in the preview's own box (never with answer buttons). */
function previewAsk(w: Win): PeekAsk | null {
  if (w.status !== 'waiting') return null;
  if (w.ask && !w.ask.gate) {
    const a = readAsk(w.ask, w.detail, w.agent);
    if (a.cut) return { title: a.kind, text: CUT_LINE, mono: false };
    if (a.command || a.approves) return { title: a.kind, text: (a.approves ?? a.command)!, mono: true };
    if (a.question) return { title: a.kind, text: a.question, mono: false };
    if (w.detail) return { title: a.kind, text: w.detail.startsWith('$ ') ? w.detail.slice(2) : w.detail, mono: w.detail.startsWith('$ ') };
    return { title: a.kind, text: '', mono: false };
  }
  if (w.detail) {
    if (w.detail.startsWith('$ ')) return { title: 'Wants to run a command', text: w.detail.slice(2), mono: true };
    return { title: 'Waiting for you', text: w.detail, mono: false };
  }
  return w.ask ? { title: 'Waiting for you', text: '', mono: false } : null;
}

function Bones() {
  return (
    <div className="press-peek-said press-peek-bones" aria-hidden="true">
      <span className="press-peek-bone" style={{ width: '26%' }} />
      <span className="press-peek-bones-lines">
        <span className="press-peek-bone" style={{ width: '88%' }} />
        <span className="press-peek-bone" style={{ width: '61%' }} />
      </span>
    </div>
  );
}

function SessionPeek({ w, loaded }: { w: Win; loaded: Loaded | null }) {
  const when = age(lastActive(w));
  const isShell = !w.agent;
  const initUser = !isShell && w.reply?.role === 'user' && w.reply.text.trim() ? { text: plain(w.reply.text), at: w.reply.at } : null;
  const initAgent = !isShell && w.reply?.role === 'assistant' && w.reply.text.trim() ? { text: plain(w.reply.text), at: w.reply.at } : null;
  const user = loaded?.kind === 'agent' ? loaded.user : initUser;
  const agent = loaded?.kind === 'agent' ? (loaded.agent ?? initAgent) : initAgent;
  const ask = !isShell ? previewAsk(w) : null;
  const showBones = isShell ? loaded === null : loaded === null && !initUser;
  const empty = isShell ? loaded?.kind === 'shell' && !loaded.text : loaded?.kind === 'agent' && !user && !agent && !ask;

  return (
    <>
      <div className="press-peek-head">
        <SessionMark w={w} />
        <b className="press-peek-title" dir="auto">{w.title}</b>
        {when && <small className="press-peek-age">{when}</small>}
      </div>
      {isShell ? (
        showBones ? (
          <Bones />
        ) : loaded?.kind === 'shell' && loaded.text ? (
          <div className="press-peek-shell">
            <pre>{loaded.text}</pre>
          </div>
        ) : (
          <span className="press-peek-empty">Nothing said yet</span>
        )
      ) : (
        <>
          {showBones ? (
            <Bones />
          ) : (
            user && (
              <div className="press-peek-said you">
                <span className="press-peek-by">{byLine('You', user.at)}</span>
                <span className="press-peek-words you" dir="auto">{user.text}</span>
              </div>
            )
          )}
          {agent && (
            <div className="press-peek-said agent">
              <span className="press-peek-by">{byLine(who(w.agent), agent.at)}</span>
              <span className="press-peek-words" dir="auto">{agent.text}</span>
            </div>
          )}
          {ask && (
            <div className="press-peek-wants">
              <span className="press-peek-by">{ask.title}</span>
              {ask.text && (ask.mono ? <code>{ask.text}</code> : <span className="press-peek-wants-text" dir="auto">{ask.text}</span>)}
            </div>
          )}
          {empty && <span className="press-peek-empty">Nothing said yet</span>}
          {w.queued > 0 && <span className="press-peek-foot">{w.queued === 1 ? '1 message waits to be sent' : `${w.queued} messages wait to be sent`}</span>}
        </>
      )}
    </>
  );
}

/**
 * Clones `anchor` wrapped in display:contents ancestor shells up to `host`, so every ancestor-scoped
 * stylesheet rule (.mission-inbox, .rows, .history-list, .list-row, @container page …) lays out the
 * lifted copy identically to the original row in its list.
 */
function liftCopy(anchor: HTMLElement, host: Element, r: DOMRect): HTMLElement {
  const copy = anchor.cloneNode(true) as HTMLElement;
  copy.setAttribute('aria-hidden', 'true');
  copy.tabIndex = -1;
  copy.classList.add('press-copy');
  for (const n of [copy, ...copy.querySelectorAll<HTMLElement>('[id], [data-flip]')]) {
    n.removeAttribute('id');
    n.removeAttribute('data-flip');
  }
  Object.assign(copy.style, { width: `${r.width}px`, height: `${r.height}px`, margin: '0', pointerEvents: 'none', borderBottom: '0' });

  let node: HTMLElement = copy;
  for (let el = anchor.parentElement; el && el !== host; el = el.parentElement) {
    const shell = document.createElement(el.tagName);
    shell.className = el.className ? `${el.className} press-shell` : 'press-shell';
    for (const a of el.attributes) {
      if (a.name.startsWith('data-') && a.name !== 'data-flip') shell.setAttribute(a.name, a.value);
    }
    for (let i = 0; i < el.style.length; i++) {
      const prop = el.style[i];
      if (prop.startsWith('--')) shell.style.setProperty(prop, el.style.getPropertyValue(prop));
    }
    const cs = getComputedStyle(el);
    if (cs.containerType && cs.containerType !== 'normal') {
      const contentW = Math.max(0, el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
      shell.classList.add('press-shell-box');
      shell.style.width = `${contentW}px`;
      shell.style.containerType = cs.containerType;
      if (cs.containerName && cs.containerName !== 'none') shell.style.containerName = cs.containerName;
    }
    shell.append(node);
    node = shell;
  }
  return node;
}

export function PressMenu({ anchor, items, session, onClose }: { anchor: HTMLElement; items: PressItem[]; session?: Win | false; onClose: () => void }) {
  const actions = useContext(SessionActionsContext);
  const lift = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const win = session || null;
  // The finger that opened it lifts onto the page: that lift's click isn't a tap to close.
  const armed = useRef(false);
  const close = (then?: () => void) => {
    if (closing) return;
    setClosing(true);
    window.setTimeout(() => {
      onClose();
      then?.();
    }, 160);
  };

  const openSession = () => {
    if (!win) return;
    if (actions) actions.open(win);
    else items.find((i) => i.label === 'Open')?.run();
  };

  // Fetch the session's feed (agent) or terminal capture (shell) while the preview is open.
  // Slow or failed answers leave the card untouched with no error words; closing aborts in flight.
  useEffect(() => {
    if (!win) return;
    setLoaded(null);
    const ctrl = new AbortController();
    const base = actions?.client?.(win.host)?.base ?? '';
    const uid = encodeURIComponent(win.uid);
    if (!win.agent) {
      fetch(`${base}/api/sessions/${uid}/capture?lines=${CAPTURE_LINES}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.text() : null))
        .then((text) => {
          if (text === null || ctrl.signal.aborted) return;
          setLoaded({ kind: 'shell', text: shellLines(text) });
        })
        .catch(() => {});
    } else {
      fetch(`${base}/api/sessions/${uid}/feed?limit=${FEED_LIMIT}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then(async (page: Partial<FeedPage> | null) => {
          if (!page || !Array.isArray(page.entries) || ctrl.signal.aborted) return;
          const turns = lastTurns(page.entries);
          if (!turns.user && page.hasOlder) {
            // A long turn can put >40 tool entries after your message; ask the already-warm prompts list.
            const got = await fetch(`${base}/api/sessions/${uid}/feed/prompts`, { signal: ctrl.signal })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => null);
            if (ctrl.signal.aborted) return;
            if (Array.isArray(got?.prompts)) turns.user = lastPrompt(got.prompts);
          }
          if (!ctrl.signal.aborted) setLoaded({ kind: 'agent', ...turns });
        })
        .catch(() => {});
    }
    return () => ctrl.abort();
  }, [win?.uid, win?.host, win?.agent]);

  const peek = !!win;
  useLayoutEffect(() => {
    const box = lift.current;
    const menu = list.current;
    if (!box || !menu) return;
    const r = anchor.getBoundingClientRect();

    const vh = window.visualViewport?.height ?? window.innerHeight;
    const vw = window.innerWidth;
    const { top: safeTop, bottom: safeBottom } = insets();
    const room = vh - safeTop - safeBottom - 2 * EDGE;

    if (peek) {
      // One fixed size for every session: screen width minus 14 px each side, 348 px tall,
      // lowered only when card and menu can't both fit, never under 200 px, never resized once up.
      const cardW = vw - 2 * PEEK_SIDE;
      const naturalMenuH = menu.scrollHeight;
      const cardH = Math.max(PEEK_MIN_H, Math.min(PEEK_H, room - GAP - naturalMenuH));
      const menuH = Math.min(naturalMenuH, Math.max(88, room - GAP - cardH));
      menu.style.maxHeight = `${menuH}px`;
      const totalH = cardH + GAP + menuH;
      let top = Math.min(r.top, vh - safeBottom - EDGE - totalH);
      top = Math.max(top, safeTop + EDGE);
      const menuTop = top + cardH + GAP;
      menu.style.transformOrigin = 'top left';
      Object.assign(box.style, { top: `${top}px`, left: `${PEEK_SIDE}px`, width: `${cardW}px`, height: `${cardH}px` });
      box.style.setProperty('--from-x', `${r.left - PEEK_SIDE}px`);
      box.style.setProperty('--from-y', `${r.top - top}px`);
      box.style.setProperty('--from-sx', `${Math.min(1, r.width / cardW)}`);
      box.style.setProperty('--from-sy', `${Math.min(1, r.height / cardH)}`);
      const w = Math.min(260, vw - 2 * PEEK_SIDE);
      Object.assign(menu.style, { top: `${menuTop}px`, left: `${PEEK_SIDE}px`, width: `${w}px` });
    } else {
      // The row itself, lifted: a copy wrapped in its ancestor shells so it keeps its exact list layout,
      // and the original left hidden in the list.
      const host = box.closest('.app') ?? document.body;
      box.replaceChildren(liftCopy(anchor, host, r));

      const menuH = Math.min(menu.scrollHeight, Math.max(160, room - r.height - GAP));
      menu.style.maxHeight = `${menuH}px`;
      const below = r.bottom + GAP + menuH <= vh - safeBottom - EDGE;
      const above = r.top - GAP - menuH >= safeTop + EDGE;
      // Under the row; over it near the bottom; else the row moves up until both fit, as iOS does.
      let top = r.top;
      let menuTop: number;
      if (below || !above) {
        top = Math.min(r.top, vh - safeBottom - EDGE - menuH - GAP - r.height);
        top = Math.max(top, safeTop + EDGE);
        menuTop = top + r.height + GAP;
        menu.style.transformOrigin = 'top left';
      } else {
        menuTop = r.top - GAP - menuH;
        menu.style.transformOrigin = 'bottom left';
      }
      Object.assign(box.style, { top: `${top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
      box.style.setProperty('--from', `${r.top - top}px`);
      const w = Math.min(260, vw - 2 * EDGE);
      Object.assign(menu.style, { top: `${menuTop}px`, left: `${Math.min(Math.max(EDGE, r.left), vw - EDGE - w)}px`, width: `${w}px` });
    }
    anchor.style.visibility = 'hidden';
    return () => {
      anchor.style.visibility = '';
    };
  }, [anchor, peek]);

  // Before it's painted: a hold's timer opens it, and an effect that waits would miss the first Escape.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div
      className={`press-menu ${closing ? 'closing' : ''}`}
      onPointerDown={() => (armed.current = true)}
      onClick={(e) => {
        if (armed.current && !(e.target as HTMLElement).closest('.press-list, .press-peek')) close();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {win ? (
        <div
          className="press-lift press-peek"
          ref={lift}
          role="button"
          tabIndex={0}
          aria-label={`Open ${win.title}`}
          style={{ '--agent': look(win.agent).color } as CSSProperties}
          onClick={(e) => {
            e.stopPropagation();
            if (armed.current || e.detail === 0) close(openSession);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              close(openSession);
            }
          }}
        >
          <SessionPeek w={win} loaded={loaded} />
        </div>
      ) : (
        <div className="press-lift" ref={lift} />
      )}
      <div className="press-list" ref={list} role="menu">
        {items.map((it) => (
          <button
            key={it.label}
            role="menuitem"
            className={it.danger ? 'danger' : ''}
            onClick={(e) => {
              // Only a press made in the menu (or a key, detail 0) chooses. The finger that opened it
              // lifts where the menu may now be: the row moved up to fit, or the list re-sorted mid-hold.
              if (armed.current || e.detail === 0) close(it.run);
            }}
          >
            <span className="grow">{it.label}</span>
            {it.icon && <Icon name={it.icon} size={18} />}
          </button>
        ))}
      </div>
    </div>
  );
}

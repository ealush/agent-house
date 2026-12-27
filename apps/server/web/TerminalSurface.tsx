import { forwardRef, useCallback, useContext, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { showError, showNotice } from './ask.tsx';
import { clipboardFiles } from './clipboard.ts';
import { readClipboard } from './clipboardRead.ts';
import { shellQuote } from './api.ts';
import { useStanding } from './standing.ts';
import { RESTS, useMayAnswer, useRests } from './askGuard.ts';
import { useStill } from './still.ts';
import { Terminal, type TerminalHandle } from './Terminal.tsx';
import { KeyBar } from './KeyBar.tsx';
import { cardRoom } from './terminalLook.ts';
import { inSight, steadily } from './inSight.ts';
import { applyModifiers } from './terminalKeys.ts';
import type { SurfaceHandle, SurfaceProps } from './surface.ts';
import { shortcutTitle } from './shortcuts.tsx';
import { AskPanel, AskSummary, DenyOnly, useKeyboardBack, type AskHandle } from './AskPanel.tsx';
import { useFileDrop } from './useFileDrop.ts';
import { HostFeaturesContext } from './ModelPicker.tsx';
import { noFilesFor } from './machines.ts';
import { toast } from './toast.tsx';
import { useAsked } from './asked.ts';
import { Icon } from './icons.tsx';

/** What answers a request on its card, and the keys that only move you there. */
const ANSWERS = '.ask-option, .actions .btn:not([data-harmless])';
const MOVES = /^(Tab|Escape|Arrow.*|Shift|Control|Alt|Meta)$/;

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** The session as its own TUI: xterm.js attached to the tmux window, plus the
 *  touch key bar, file paste/drop, and the screen-scraped permission banner. */
export const TerminalSurface = forwardRef<SurfaceHandle, SurfaceProps>(function TerminalSurface({ w, client, hidden, showKeys, onAnswer, onReply, onQuestions, refresh }, ref) {
  const questions = useAsked(w).open.length;
  const term = useRef<TerminalHandle>(null);
  const [ctrl, setCtrl] = useState(false);
  const [alt, setAlt] = useState(false);
  const [shift, setShift] = useState(false);
  const [pasting, setPasting] = useState(false);
  const askRef = useRef<AskHandle>(null);
  const askHeld = useRef(false);
  useKeyboardBack(askHeld, w.status === 'waiting' && !!w.ask, () => term.current?.focus());
  const may = useMayAnswer(w);
  const rests = useRests(w);
  const standing = useStanding(w);
  const actions = useRef<HTMLDivElement>(null);
  useStill(actions, w);

  useImperativeHandle(ref, () => ({
    insert: (text) => {
      term.current?.send(text);
      term.current?.focus();
    },
    focus: () => term.current?.focus(),
    focusAsk: () => askRef.current?.focus() ?? false,
    seesAsk: () => sees.current(),
    selection: () => term.current?.selection() ?? '',
  }));

  const transform = useCallback(
    (d: string) => {
      if (!ctrl && !alt && !shift) return d;
      setCtrl(false);
      setAlt(false);
      setShift(false);
      return applyModifiers(d, ctrl, alt, shift);
    },
    [ctrl, alt, shift],
  );

  const noFiles = noFilesFor(w, useContext(HostFeaturesContext)(w.host));
  // Pasted or dropped files are uploaded to the host and their paths typed in.
  async function sendFiles(files: FileList | File[]) {
    const list = Array.isArray(files) ? files : [...files];
    if (!list.length) return;
    if (noFiles) return void toast(noFiles);
    try {
      const paths = await Promise.all(list.map((f) => client.upload(f)));
      term.current?.send(paths.map(shellQuote).join(' ') + ' ');
      term.current?.focus();
    } catch (e) {
      showError(e, "Couldn't upload");
    }
  }

  const drop = useFileDrop(sendFiles);
  // The agent's own picker is in the terminal, with the keyboard on it: nothing under it to say so again.
  const pickAbove = w.ask?.kind === 'choice' && !w.ask.options?.length && !w.ask.gate && !((w.ask.questions?.length || w.ask.dialog) && coarse());

  const asking = questions > 0 && !!onQuestions;
  const card = w.status === 'waiting' && !!w.ask && !pickAbove;
  const room = useRef<HTMLDivElement>(null);
  const over = useRef<HTMLDivElement>(null);
  const asked = useRef<string | null | undefined>(null);
  const sees = useRef((): boolean => true);
  // No answer to what you can't see: a notice, a menu, a phone's keyboard, whatever is over it. Looked at as you press, and
  // now and then for how the answers look.
  useLayoutEffect(() => {
    const foot = over.current;
    if (!foot || !card) return;
    const steady = steadily(() => {
      const said = foot.querySelector('.ask-command');
      return !said || inSight(said, foot);
    });
    const look = () => {
      const read = steady();
      foot.classList.toggle('unseen', !read);
      return read;
    };
    sees.current = look;
    /** As the pointer came down: that press may be what took it away. */
    let blind = false;
    const down = () => void (blind = !look());
    const stop = (e: Event) => {
      const key = e instanceof KeyboardEvent;
      if (key ? MOVES.test(e.key) : !(e.target as Element).closest(ANSWERS)) return;
      if (look() && !(blind && (e as MouseEvent).detail > 0)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    foot.addEventListener('pointerdown', down, true);
    foot.addEventListener('click', stop, true);
    foot.addEventListener('keydown', stop, true);
    const timer = window.setInterval(look, 150);
    return () => {
      sees.current = () => true;
      foot.classList.remove('unseen');
      foot.removeEventListener('pointerdown', down, true);
      foot.removeEventListener('click', stop, true);
      foot.removeEventListener('keydown', stop, true);
      window.clearInterval(timer);
    };
  }, [card, w.askId]);
  useLayoutEffect(() => {
    const [box, foot] = [room.current, over.current];
    if (!box || !foot || !card) return term.current?.cover(0);
    // Another request begins at its beginning, wherever the one before it was scrolled to.
    if (asked.current !== w.askId) foot.scrollTop = 0;
    asked.current = w.askId;
    let put = foot.scrollTop;
    /** More of its answers is below: a fade over its edge says so. */
    const sign = () => foot.classList.toggle('more-below', foot.scrollTop < foot.scrollHeight - foot.clientHeight - 4);
    const measure = () => {
      const all = foot.firstElementChild as HTMLElement;
      const said = foot.querySelector<HTMLElement>('.ask-command');
      const answers = [...foot.querySelectorAll<HTMLElement>('.ask-option, .ask-banner .actions .btn')];
      const moved = Math.abs(foot.scrollTop - Math.min(put, foot.scrollHeight - foot.clientHeight)) > 1;
      const was = foot.scrollTop;
      if (said && answers.length) {
        // As it all stands with room for it: then what of it gives way.
        foot.scrollTop = 0;
        foot.classList.remove('no-room');
        const at = (e: Element) => e.getBoundingClientRect();
        const summary = said.closest('.ask-summary')!;
        const first = at(summary.querySelector(':scope > :not(.card-kind)')!).top;
        const [top, end] = [at(all).top, at(summary).bottom];
        const line = parseFloat(getComputedStyle(said).lineHeight);
        const open = said.classList.contains('open');
        const fits = cardRoom({
          room: box.clientHeight,
          rows: 2 * (term.current?.row() ?? 0) + parseFloat(getComputedStyle(box.querySelector('.term-wrap')!).paddingTop),
          heading: first - top,
          kept: end - first - at(said).height, // not its rounded offsetHeight: what's set from it would change it, frame after frame
          one: at(answers[0]).bottom - end + 4,
          all: at(all).bottom - end,
          line,
          words: Math.min(said.scrollHeight, open ? innerHeight * 0.6 : 8 * line),
          open,
        });
        // What it asks stays as the answers scroll under it; the heading over it doesn't.
        foot.style.setProperty('--asks-at', `${at(summary).top - first}px`);
        foot.classList.toggle('no-room', !fits);
        box.style.setProperty('--ask-room', `${fits?.command ?? 2 * line}px`);
        box.style.setProperty('--last-rows', `${fits?.free ?? 0}px`);
        foot.style.scrollPaddingTop = `${end - first}px`;
        // It begins with what it asks where there's no room for all of it.
        put = Math.min(first - top, foot.scrollHeight - foot.clientHeight);
        foot.scrollTop = moved ? was : put;
      } else for (const own of ['--ask-room', '--last-rows']) box.style.removeProperty(own);
      sign();
      term.current?.cover(foot.offsetHeight - parseFloat(getComputedStyle(box).paddingBottom));
    };
    measure();
    foot.addEventListener('scroll', sign, { passive: true });
    const seen = new ResizeObserver(measure);
    seen.observe(foot.firstElementChild!);
    seen.observe(foot);
    seen.observe(box);
    // "Show all" where the command has all the room it may have changes no size: then what may give way for it does.
    const opened = new MutationObserver(measure);
    opened.observe(foot, { subtree: true, attributeFilter: ['aria-expanded'] });
    return () => {
      seen.disconnect();
      opened.disconnect();
      foot.removeEventListener('scroll', sign);
      // The next request's card begins at the agent's last words again.
      term.current?.cover(0);
    };
  }, [card, asking, w.askId]);

  async function pasteClipboard() {
    if (pasting) return;
    setPasting(true);
    try {
      // Start the read directly from the click to retain browser user activation.
      const { text, files } = await readClipboard(navigator.clipboard);
      if (files.length) await sendFiles(files);
      else if (text) term.current?.paste(text);
    } catch {
      showNotice('Clipboard unavailable', 'Clipboard access was denied or unavailable. Use the keyboard’s Paste action, or allow clipboard access and try again.');
    } finally {
      setPasting(false);
    }
  }

  return (
    <div
      className={`surface ${hidden ? 'hidden' : ''}`}
      onPasteCapture={(e) => {
        const pasted = clipboardFiles(e.clipboardData);
        if (pasted.length) {
          e.preventDefault();
          e.stopPropagation();
          sendFiles(pasted);
        }
      }}
      {...drop.handlers}
    >
      <div className={`term-room ${asking ? 'asking' : ''}`} ref={room}>
        <Terminal ref={term} key={w.key} hidden={hidden} windowId={w.id} wsUrl={client.wsUrl} transformInput={transform} onGone={refresh} />
        {/* Over the terminal's lower part, and no row of it: its height is the size the host is told, and the host reads the request off that window. */}
        {(asking || card) && (
          <div className="term-foot" ref={over}>
            <div>
              {/* What it asks you itself is answered in its chat. Over the request's own bar, which stays where it is. */}
              {asking && (
                <button type="button" className="asks-line" onClick={onQuestions}>
                  <Icon name="flag" size={14} />
                  <span>{questions === 1 ? 'It asks you something' : `It asks you ${questions} things`}</span>
                  <Icon name="chevron-right" size={14} />
                </button>
              )}

              {card && w.ask && (
                <div className="ask-banner">
                  <p className="no-room-words">No room here to show what it asks beside its answers. Answer it in the terminal, or make this window taller.</p>
                {/* The same summary as the Inbox and the GUI; the screen itself is right above. */}
                  {w.ask.kind !== 'choice' && <AskSummary w={w} key={w.askId ?? ''} />}
                  {w.ask.options?.length || w.ask.gate || ((w.ask.questions?.length || w.ask.dialog) && coarse()) ? (
                    // A phone can't comfortably drive a picker through the key bar: answer it here.
                    <AskPanel ref={askRef} held={askHeld} w={w} client={client} onAnswer={onAnswer} compact head />
                  ) : (
                    <div ref={actions} {...standing}>
                      {w.denies ? <DenyOnly w={w} key={w.askId ?? ''} may={may} onDeny={() => onAnswer(w, 'deny')} /> : <div className="actions">
                        {w.answerable ? (
                          <>
                            <button className="btn primary" {...(rests && RESTS)} title={shortcutTitle('Approve', 'approve')} onClick={() => may() && onAnswer(w, 'approve')}>
                              Approve
                            </button>
                            <button className="btn" {...(rests && RESTS)} title={shortcutTitle('Deny', 'deny')} onClick={() => may() && onAnswer(w, 'deny')}>
                              Deny
                            </button>
                          </>
                        ) : (
                          <button className="btn primary" data-harmless title={shortcutTitle('Reply', 'reply')} onClick={onReply}>
                            Reply
                          </button>
                        )}
                      </div>}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {drop.over && <div className="drop-hint">{noFiles ?? `Drop to upload to ${w.runsOn?.name ?? w.host} and insert the path`}</div>}

      {showKeys && (
        <KeyBar
          ctrl={ctrl} alt={alt} shift={shift} pasting={pasting}
          setCtrl={setCtrl} setAlt={setAlt} setShift={setShift}
          send={(d) => term.current?.send(d)} onPaste={pasteClipboard}
          onKeyboard={() => term.current?.focus()}
        />
      )}
    </div>
  );
});

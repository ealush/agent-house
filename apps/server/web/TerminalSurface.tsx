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
import { applyModifiers } from './terminalKeys.ts';
import type { SurfaceHandle, SurfaceProps } from './surface.ts';
import { shortcutTitle } from './shortcuts.tsx';
import { AskPanel, AskSummary, DenyOnly, useKeyboardBack, type AskHandle } from './AskPanel.tsx';
import { useFileDrop } from './useFileDrop.ts';
import { HostFeaturesContext } from './ModelPicker.tsx';
import { noFilesFor } from './machines.ts';
import { toast } from './toast.tsx';
import { useAsked } from './asks.ts';
import { Icon } from './icons.tsx';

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
  useLayoutEffect(() => {
    const [box, foot] = [room.current, over.current];
    if (!box || !foot || !card) return term.current?.cover(0);
    let put = 0;
    const measure = () => {
      // What it asks gives way in a low window, not its answers, nor the terminal's last rows.
      const said = foot.querySelector<HTMLElement>('.ask-command');
      if (said) box.style.setProperty('--ask-room', `calc(${box.clientHeight - (foot.firstElementChild!.scrollHeight - said.offsetHeight)}px - var(--last-rows))`);
      // With no room for all of a card, it starts at what it asks: a yes is never in sight without that, or without the sign that there's more of it.
      const asks = foot.querySelector('.ask-summary > :not(.card-kind)') ?? foot.querySelector('.ask-banner');
      if (asks && Math.abs(foot.scrollTop - Math.min(put, foot.scrollHeight - foot.clientHeight)) <= 1) {
        foot.scrollTop += asks.getBoundingClientRect().top - foot.getBoundingClientRect().top;
        put = foot.scrollTop;
      }
      term.current?.cover(foot.offsetHeight - parseFloat(getComputedStyle(box).paddingBottom));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(foot.firstElementChild!);
    seen.observe(foot);
    seen.observe(box);
    return () => seen.disconnect();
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
                  {/* The same summary as the Inbox and the GUI; the screen itself is right above. */}
                  {w.ask.kind !== 'choice' && <AskSummary w={w} />}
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

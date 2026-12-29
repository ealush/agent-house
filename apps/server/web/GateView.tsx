import { useState, type FormEvent } from 'react';
import type { Gate, HostApi, Win } from './api.ts';
import { showError } from './ask.tsx';
import { answered } from './askGuard.ts';
import { Linked } from './Coded.tsx';
import { shortLink } from './links.ts';
import { unframed } from './screenText.ts';
import { unwrap } from './unwrap.ts';
import { copyText } from './selection.ts';
import { useBriefly } from './useBriefly.ts';

// A screen an agent draws in front of its own prompt (its folder-trust question, a
// sign-in, setup), shown off the terminal: its words with their links and its code
// in place, a button to open its link, a box for what it asks to have typed, and
// Back where Esc goes back. A message sent meanwhile waits in the queue.

/**
 * A terminal's own key hints ("Press esc to cancel", "↑↓ navigate  enter select",
 * "(escape/ctrl+c to cancel)", "c copy code • u copy url"): the card has buttons for those.
 * "Enter the authorization code:" asks for something, so it stays.
 */
const HINT = /^\(?(?:press (?:enter|esc|[a-z])\b|enter (?:to )?(?:continue|confirm|select|save|submit|choose|validate|copy)\b|esc(?:ape)?\b|ctrl\+|[↑↓]|[a-z] copy\b|use up\/down\b)/i;

/** Why a folder you know asks again. */
export const ANOTHER_COPY = 'You trusted a project at this path before. This is another copy of it.';

/** The screen's words, its links as links and its code where it stands. */
export function GateText({ text, gate }: { text: string; gate: Gate }) {
  const lines = unwrap(unframed(text))
    .map((l) => l.trim())
    .filter((l) => l && !(HINT.test(l) && l.length < 90));
  return (
    <div className="gate-text">
      {lines.map((l, i) =>
        gate.code && l === gate.code ? (
          <CodeChip key={i} code={gate.code} line={/\s/.test(gate.code)} />
        ) : (
          <p key={i}>
            <Linked text={l} />
          </p>
        ),
      )}
      {gate.another && <p>{ANOTHER_COPY}</p>}
    </div>
  );
}

/** `line`: not a code to read off, but a line to enter in the terminal. */
function CodeChip({ code, line }: { code: string; line: boolean }) {
  const [copied, setCopied] = useBriefly<'Copied'>(1500);
  return (
    <div className={`gate-code${line ? ' line' : ''}`}>
      <code aria-label={line ? 'What to enter' : 'One-time code'}>{code}</code>
      <button
        type="button"
        className="btn ghost small"
        data-room="Copied"
        onClick={async () => setCopied((await copyText(code)) ? 'Copied' : null)}
      >
        {copied ?? 'Copy'}
      </button>
    </div>
  );
}

/** This page is open on the agent's own machine, where a link back to 127.0.0.1 lands. */
const onHost = () => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname);

/** The link to open, and the box for what the screen asks to have typed. */
export function GateActions({ w, client, gate }: { w: Win; client: HostApi; gate: Gate }) {
  const first = gate.links?.[0];
  // A page that hands back to the host's own browser (127.0.0.1) stops short here. With
  // its address pasted back, the host finishes it; without one, it's not the way to go.
  const away = !!gate.local && !onHost();
  const stuck = away && !gate.callback;
  return (
    <>
      {first && (
        <div className="actions">
          <a className={`btn ${stuck ? '' : 'primary'}`} href={first} target="_blank" rel="noopener noreferrer">
            {gate.kind === 'signin' ? 'Open the sign-in page' : `Open ${shortLink(first)}`}
          </a>
        </div>
      )}
      {away && gate.callback && <CallbackPaste key={gate.callback} w={w} client={client} callback={gate.callback} />}
      {stuck && (
        <p className="muted small gate-note">
          That page hands back to a browser on {w.host}, so it can only finish there.{gate.back ? ' Go back for another way in, like a code to enter here.' : ''}
        </p>
      )}
      {gate.input && <GateInput key={gate.input} w={w} client={client} prompt={gate.input} />}
    </>
  );
}

/**
 * The address a browser here stopped on after signing in (127.0.0.1 on this device,
 * where nothing listens), handed to the host, which opens it where the agent does.
 */
function CallbackPaste({ w, client, callback }: { w: Win; client: HostApi; callback: string }) {
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const where = callback.replace(/^https?:\/\//, '');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || state === 'sending') return;
    setState('sending');
    try {
      answered(w);
      await client.answerGate(w.uid, { callback: text.trim() });
      setText('');
      setState('sent');
    } catch (err) {
      setState('idle');
      showError(err, "Couldn't finish the sign-in");
    }
  };
  return (
    <>
      <p className="muted small gate-note">
        After you sign in, your browser stops on a page that won&rsquo;t load ({where}…). Copy that page&rsquo;s address and paste it here: {w.host} finishes the sign-in.
      </p>
      <form className="gate-input" onSubmit={submit}>
        <input
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="The address your browser stopped on"
          placeholder={`http://${where}?code=…`}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (state === 'sent') setState('idle');
          }}
        />
        <button type="submit" className="btn primary" disabled={!text.trim() || state === 'sending'}>
          {state === 'sending' ? 'Finishing…' : 'Finish signing in'}
        </button>
        {state === 'sent' && <span className="muted small">Sent: {w.host} is finishing it.</span>}
      </form>
    </>
  );
}

function GateInput({ w, client, prompt }: { w: Win; client: HostApi; prompt: string }) {
  const [text, setText] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  // A key or a token is a secret: it shows as dots and stays out of autofill.
  // "OPENROUTER_API_KEY (or Enter to cancel):" too.
  const secret = /key|token|secret|password/i.test(prompt);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || state === 'sending') return;
    setState('sending');
    try {
      answered(w);
      await client.answerGate(w.uid, { text: text.trim() });
      setText('');
      setState('sent');
    } catch (err) {
      setState('idle');
      showError(err, "Couldn't send that");
    }
  };
  return (
    <form className="gate-input" onSubmit={submit}>
      <input
        type={secret ? 'password' : 'text'}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-label={prompt}
        placeholder={secret ? 'Paste it here' : 'Type or paste it here'}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (state === 'sent') setState('idle');
        }}
      />
      <button type="submit" className="btn primary" disabled={!text.trim() || state === 'sending'}>
        {state === 'sending' ? 'Sending…' : 'Send'}
      </button>
      {state === 'sent' && <span className="muted small">Sent.</span>}
    </form>
  );
}

/** Esc, where the screen says it goes back. */
export function GateBack({ w, client, rests }: { w: Win; client: HostApi; /** What it carries while the request rests (askGuard.ts). */ rests?: object }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn ghost small"
      disabled={busy}
      {...rests}
      onClick={async () => {
        setBusy(true);
        try {
          answered(w);
          await client.answerGate(w.uid, { back: true });
        } catch (err) {
          showError(err, "Couldn't go back");
        } finally {
          setBusy(false);
        }
      }}
    >
      Back
    </button>
  );
}

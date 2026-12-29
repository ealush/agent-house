import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { AhMenu, type MenuAction } from './AhMenu.tsx';
import { anchorFor } from './anchor.ts';
import { secretIn } from '../server/migrate/secretText.ts';
import { ApiError, type HostApi, type SetupView, type Win } from './api.ts';
import { errorText } from './errors.ts';
import { Icon } from './icons.tsx';
import { SetupPage, variables } from './SetupPage.tsx';
import { Sheet } from './sheet.tsx';
import { setupCalls, type SetupSaid } from './setupCalls.ts';
import { reason, type SetupSays } from './setupSays.ts';
import { variablesIn } from './setupWords.ts';
import { restUnder, useStood } from './sighted.tsx';

/** A command that would run or did, or the variables it runs with: six rows of it. A longer one fades out where it's cut, and the rest of it is a press away. */
function Command({ as: Tag, of, className, label, children }: { as: 'code' | 'pre'; /** What it says, to know another one by. */ of: string; className?: string; label?: string; children?: ReactNode }) {
  const at = useRef<HTMLElement & HTMLPreElement>(null);
  const [cut, setCut] = useState(false);
  const [all, setAll] = useState(false);
  useLayoutEffect(() => {
    const el = at.current!;
    const look = () => setCut(el.scrollHeight > el.clientHeight + 1);
    look();
    const watch = new ResizeObserver(look);
    watch.observe(el);
    return () => watch.disconnect();
  }, [of, all]);
  return (
    <>
      <Tag ref={at} className={`setup-runs-line mono ${className ?? ''}`} data-cut={cut ? '' : undefined} data-all={all ? '' : undefined} aria-label={label}>{children ?? of}</Tag>
      {(cut || all) && <button type="button" className="linkish setup-runs-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : 'Show all of it'}</button>}
    </>
  );
}

/**
 * What can be done about it: the first of these in sight in any window. The others stand beside it, or where that's too low or
 * too narrow for a row of buttons, in a menu (styles.css).
 */
function Acts({ acts, rest }: { /** `answers`: it does something, and isn't pressed while it `rest`s. */ acts: Array<{ id: string; label: string; does: (from: HTMLElement) => void; off?: boolean; opens?: boolean; answers?: boolean }>; rest?: ReturnType<typeof useStood>['rest'] }) {
  const more = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [main, ...others] = acts;
  if (!main) return null;
  const items: MenuAction[] = others.map((a) => ({ id: a.id, label: a.label, disabled: a.off, onAction: () => a.does(more.current!) }));
  return (
    <div className="setup-note-do">
      {acts.map((a) => <button key={a.id} type="button" className={`btn small ${a === main ? '' : 'ghost setup-note-other'}`} disabled={a.off} {...(a.answers && rest)} aria-haspopup={a.opens ? 'dialog' : undefined} onClick={(e) => a.does(e.currentTarget)}>{a.label}</button>)}
      {others.length > 0 && (
        <>
          <button ref={more} type="button" className="icon-btn small setup-note-more" aria-label="More about this setup" title="More about this setup" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="more" size={16} /></button>
          <AhMenu label="More about this setup" trigger={more} open={open} onOpenChange={setOpen} sheet={matchMedia('(max-width: 760px)').matches} items={items} />
        </>
      )}
    </div>
  );
}

/**
 * Under a session's header when its setup didn't go well (docs/spec/18-checkouts.md, CHK-7): why, and what can be done
 * about it, with the line you agree to now beside the button that runs it: the whole of it there or a press away, which
 * is "See what it said" where that's the line that ran. `at`: it, for the keyboard to go to. `onTerminal`: where it runs then.
 */
export function SetupNote({ at, client, w, says, onTerminal, onClose, refresh }: { at: RefObject<HTMLElement | null>; client: HostApi; w: Win; says: SetupSays; onTerminal: () => void; onClose: () => void; refresh: () => void }) {
  /** Undefined until its host has answered: the last answer stays while there's no newer one. Null: it has none for this session. */
  const [said, setSaid] = useState<SetupSaid | null>();
  /** It couldn't be asked just now. */
  const [lost, setLost] = useState(false);
  const [asks, setAsks] = useState(0);
  const [vars, setVars] = useState(false);
  const [reading, setReading] = useState(false);
  const [changing, setChanging] = useState<{ view: SetupView; at: CSSProperties } | null>(null);
  const over = reading || !!changing;
  // The second of two quick presses on Save is on what the page lay over, once it's gone: the chat's Send.
  useLayoutEffect(() => (over ? restUnder : undefined), [over]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const again = !!w.setup?.again;
  // Its own machine alone has what it said, and runs it.
  const there = w.runsOn?.name;
  const here = !there;
  const ran = !!w.setup?.command && here;
  useEffect(() => {
    if (!here || again) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const anew = () => setAsks((n) => n + 1);
    // How it ended is known without it.
    setupCalls(client).said(w.uid).then(
      (s) => live && (setSaid(s), setLost(false)),
      (e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status < 502) return setSaid(null), setLost(false);
        setLost(true);
        // Until its host is back.
        timer = setTimeout(anew, 5000);
      },
    );
    window.addEventListener('online', anew);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener('online', anew);
    };
  }, [client, w.uid, w.setup?.at, again, here, asks]);
  const reasoned = !again && says.bad && said?.said ? reason(said.said) : '';
  // This opens by itself, for whoever sees the screen: a line that looks as if it holds a key waits for a press.
  const kept = secretIn(reasoned);
  const why = kept ? '' : reasoned;
  const code = says.failed && !why && (said !== undefined || lost || !ran) ? ` with exit code ${w.setup?.exit}` : '';

  const rest = `${says.note}${ran && says.bad && w.setup?.state !== 'without' && said && !said.said ? ' What it said isn’t kept any more.' : ''}${kept ? ' Its last words look like they hold a key, so they aren’t shown here.' : ''}${there ? ` It ran on ${there}: what it said is there.` : ''}${said && !said.command && said.now.command ? ' That’s answered by now: new sessions get it.' : ''}`;

  const look = () => setupCalls(client).said(w.uid).then((s) => (setSaid(s), setLost(false)), () => setLost(true));
  /** `still`: its button stays one, so that the keyboard finds it again. */
  async function doing(what: () => Promise<unknown>, still = false) {
    if (!still) setBusy(true);
    try {
      await what();
    } catch (e) {
      setError(errorText(e));
      // Another line is agreed to by now, or none: that's what stands here then.
      await look();
    } finally {
      setBusy(false);
    }
  }
  const line = said?.now.command ?? null;
  const env = said?.now.env;
  // What stands here to be pressed, and where: the note itself or what it opens, whatever went or came in it.
  const stood = useStood(JSON.stringify([w.uid, w.setup?.at, again, line, env?.id, said?.now.why, error, why, lost, reading, !!changing]));
  const run = () =>
    stood.takes() && void doing(async () => {
      await setupCalls(client).again(w.uid, line!, env?.id ?? null);
      setError('');
      setReading(false);
      refresh();
    });
  // At its button, as in New session. What went wrong stays until something is changed, so nothing moves under it.
  const project = said?.now.project ?? null;
  const change = (button: HTMLElement) => {
    const at = anchorFor(button, true);
    void doing(async () => setChanging({ view: await setupCalls(client).view(project!), at }), true);
  };
  // One that started without a setup has nothing to run again. What its project's is can be seen from here all the same.
  const runnable = !!said?.command && line !== null;
  // What ran stands above it there already.
  const shown = reading && line === said?.command;
  const names = env?.names.length ?? 0;
  const runs = here && !again && said && (runnable || (said.command && !error && said.now.why)) && (
    <div className="setup-note-runs">
      {!runnable ? <p>{said.now.why}</p> : !shown && (line === said.command && said.said ? <code className="mono short" title={line!} aria-label="What it runs">{line}</code> : <Command as="code" of={line!} label="What it runs" />)}
      {runnable && said.now.root && <span className="setup-runs-in">in <span className="mono">{said.now.root}</span></span>}
      {runnable && names > 0 && <span className="setup-runs-in">with {names} variable{names === 1 ? '' : 's'} <button type="button" className="linkish" aria-expanded={vars} aria-label={vars ? 'Hide the variables' : 'Show the variables'} onClick={() => setVars(!vars)}>{vars ? 'Hide' : 'Show'}</button></span>}
      {runnable && env && vars && <Command as="code" of={env.id ?? ''} className="setup-runs-with" label="The variables it runs with">{variables(variablesIn(env))}</Command>}
    </div>
  );
  const acts = !here || again || !said ? [] : [
    ...(runnable ? [{ id: 'run', label: line === said.command ? 'Run again' : 'Run this one', does: run, off: busy, answers: true }] : []),
    ...(project ? [{ id: 'change', label: runnable ? 'Change it' : 'Look at its setup', does: change, off: busy, opens: true }] : []),
    ...(said.said && !reading ? [{ id: 'said', label: 'See what it said', does: () => setReading(true), opens: true }] : []),
  ];
  return (
    <section ref={at} tabIndex={-1} className="setup-note" aria-label="Setup" data-failed={says.failed && !again ? '' : undefined}>
      <div className="setup-note-says">
        <p role="status">{again ? <><strong>The setup is running again.</strong> The agent goes on beside it.</> : <><strong>{says.says}{code}.</strong>{!says.failed ? ` ${rest}` : why && <> <span className="setup-note-why mono">{why}</span></>}</>}</p>
        {!again && says.failed && <p className="setup-note-rest">{rest}</p>}
        {why && !says.failed && <p className="setup-note-why mono">{why}</p>}
        {error && !reading && <p className="form-error" role="alert">{error}</p>}
        {lost && here && !again && <p className="setup-note-rest" role="status">{said ? 'Its machine can’t be reached just now: this is what it said last.' : 'What it said couldn’t be read.'} <button type="button" className="linkish" onClick={() => setAsks((n) => n + 1)}>Try again</button></p>}
        {!reading && runs}
      </div>
      {again && here ? <Acts acts={[{ id: 'watch', label: 'Watch it', does: onTerminal }]} /> : !reading && <Acts acts={acts} rest={stood.rest} />}
      <button type="button" className="icon-btn small setup-note-close" aria-label="Hide this" title="Hide this" {...stood.rest} onClick={() => stood.takes() && onClose()}><Icon name="close" size={14} /></button>
      {reading && said?.command && said.said && (
        <Sheet label="What the setup said" className="setup-said" onClose={() => setReading(false)}>
          <div className="setup-said-body">
            <h2>What the setup said</h2>
            <Command as="pre" of={said.command} className="setup-said-line" />
            {said.cut && <p className="hint">The end of it. The rest wasn’t kept.</p>}
            <pre className="setup-said-text mono" tabIndex={0}>{said.said.trimEnd()}</pre>
            {says.failed && <p className="hint">{`It ended with exit code ${w.setup?.exit}.`}</p>}
            {error && <p className="form-error" role="alert">{error}</p>}
            {runs}
            <div className="setup-said-do">
              <Acts acts={acts} rest={stood.rest} />
              <button type="button" className="btn small ghost setup-said-close" onClick={() => setReading(false)}>Close</button>
            </div>
          </div>
        </Sheet>
      )}
      {changing && (
        <Sheet label="Setup" title="Setup" className="composer-options below" style={changing.at} onClose={() => setChanging(null)}>
          <div className="composer-options-head">
            <h2>Setup</h2>
            <button type="button" className="icon-btn" aria-label="Close Setup" onClick={() => setChanging(null)}><Icon name="close" /></button>
          </div>
          <div className="composer-options-body">
            <SetupPage client={client} cwd={project!} view={changing.view} onAnswered={() => { setError(''); void look(); }} onDone={() => setChanging(null)} onClose={() => setChanging(null)} />
          </div>
        </Sheet>
      )}
    </section>
  );
}

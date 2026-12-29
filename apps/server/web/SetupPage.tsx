import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, type HostApi, type SetupView } from './api.ts';
import { secretIn } from '../server/migrate/secretText.ts';
import { ConfirmButton } from './ConfirmButton.tsx';
import { errorText } from './errors.ts';
import { ANOTHER_COPY } from './GateView.tsx';
import { setupCalls } from './setupCalls.ts';
import { firstLine, holds, onlyVariables, savedMeanwhile, seen, setupOpens, sinceShown, ticksOf, variablesIn } from './setupWords.ts';
import { STANDS_MS } from './readSoFar.ts';
import { useAfter, useSighted, useStood, type Sighted } from './sighted.tsx';
import './setup.css';

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

/** The host's own words, as a sentence. */
const sentence = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`;

type Shown = NonNullable<SetupView['command']>;
/** To the letter, with a mark for whatever can't be seen in it. */
const letters = (line: Shown) => line.drawn.map((p, i) => ('mark' in p ? <mark key={i} title="A character that can’t be seen">{p.mark}</mark> : <span key={i}>{p.text}</span>));

/** What a line runs with, each variable from the edge on and the rest of a long one set in, so that none passes for the next. */
export const variables = (lines: readonly Shown[], end?: (line: string) => ReactNode) => lines.map((l) => (
  <span key={l.line} className="setup-var">{letters(l)}{l.secret && <span className="setup-secret"> Looks like it holds a key</span>}{end?.(l.line)}</span>
));

const ofLine = (line: string) => `line ${line}`;
const ofVar = (line: string) => `var ${line}`;
const ofGone = (line: string) => `gone ${line}`;
const NO_VARS = 'no vars';
/** What of its variables has to be read, each by itself, so that one that changes is the one to look at: those it has now, and those that are gone since. */
const ofVars = ({ env, wasEnv }: Pick<SetupView, 'env' | 'wasEnv'>): string[] => {
  const gone = wasEnv?.shown ? variablesIn(wasEnv).filter((_, i) => !env?.names.includes(wasEnv.names[i])).map((l) => ofGone(l.line)) : [];
  const all = [...gone, ...(env ? variablesIn(env).map((l) => ofVar(l.line)) : [])];
  return all.length || (!env && !wasEnv) ? all : [NO_VARS];
};

/** A line all of it, however long. `sight`: whether it has been read, all of it, counts. */
function Line({ line, label, sight, children }: { line: Shown; label: string; sight?: Sighted; children?: ReactNode }) {
  return (
    <div className="setup-line">
      <span className="setup-line-name">{label}{children}</span>
      <code data-line={sight && line.line} tabIndex={sight && -1} aria-label={sight && `${label}: ${line.line}`}>{letters(line)}{sight?.end(ofLine(line.line))}</code>
      {line.secret && <span className="setup-secret">Looks like it holds a key</span>}
    </div>
  );
}

/** What the project sets for the line, which can have the same line run another program: agreed to with it, so shown with it. */
function Variables({ name, v, sight }: { name: string; v: SetupView; sight: Sighted }) {
  const [now, was] = [v.env ? variablesIn(v.env) : [], v.wasEnv];
  const beside = was?.shown === true;
  const [these, them] = now.length > 1 ? ['these variables', 'them'] : ['this variable', 'it'];
  const has = ofVars(v);
  const end = (key: string) => has.includes(key) && sight.end(key);
  const list = (label: string, lines: readonly Shown[], of: (line: string) => string) => (
    <div className="setup-line">
      {beside && <span className="setup-line-name">{label}</span>}
      {lines.length ? <code aria-label={beside ? `${label}, the variables` : 'The variables'}>{variables(lines, (line) => end(of(line)))}</code> : <span className="dim">None{of === ofVar && end(NO_VARS)}</span>}
    </div>
  );
  return (
    <div className="setup-proposed setup-vars" tabIndex={-1} role="group" aria-label="Its variables">
      <p>
        {now.length ? `It runs with ${these}, set in the .ah/workspace.json of ${name}.` : `${name} sets no variables for it now.`}
        {was && !beside && !now.length && ' It isn’t known which it had when you agreed to the command.'}
        {now.length > 0 && ` New sessions have ${them} with or without a setup.`}
        {!beside && !now.length && end(NO_VARS)}
      </p>
      {beside && list('Before', variablesIn(was), ofGone)}
      {(beside || now.length > 0) && list('Now', now, ofVar)}
    </div>
  );
}

/**
 * How the new checkouts of a project are set up (docs/spec/18-checkouts.md, CHK-7), for you to say: the line that
 * runs in each before its agent, and the ignored files it gets. `v` is what was shown when it opened; what's saved
 * answers exactly that, so a proposal that has changed since comes back to be looked at.
 */
export function SetupPage({ client, cwd, view, machine, onAnswered, onDone, onClose }: { client: HostApi; cwd: string; view: SetupView; /** A joined host's name: each keeps its own. */ machine?: string; onAnswered: (v: SetupView) => void; onDone: () => void; /** Left as it is. */ onClose: () => void }) {
  const [v, setV] = useState(view);
  const [{ line, from }, setLine] = useState(() => firstLine(view));
  // The command as it stood when what's proposed now was shown, once that differs from what you were asked before.
  const [stood, setStood] = useState(() => (view.state === 'changed' && !onlyVariables(view) ? (view.command?.line ?? '') : null));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(ticksOf(view)));
  /** What was saved while this stood open: by somebody else, with what's different by name, or by you before you wrote on. */
  const [newer, setNewer] = useState<{ line: SetupView['command']; says: string | null }>();
  const sight = useSighted();
  const [busy, setBusy] = useState(false);
  const slow = useAfter(busy);
  /** One answer at a time, also for two Enters before this is drawn again. */
  const saving = useRef(false);
  /** Save as this is drawn now, for a press that had to wait. */
  const latest = useRef<(of: string) => void>(() => {});
  /** Takes you to what hasn't been read, of what stands here then. */
  const toUnread = useRef<() => void>(() => {});
  /** What stands here by now, and whether this page is still there, for an answer that comes late. */
  const here = useRef<object | null>(null);
  const written = useRef({ line, ticked });
  written.current = { line, ticked };
  useEffect(() => {
    here.current = {};
    return () => void (here.current = null);
  }, []);
  const [error, setError] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  // As tall as all of it: a line is agreed to whole, so none of it is out of sight. Its panel is laid out after this
  // is drawn, and as wide as the window lets it: measured again at each width it gets.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    };
    fit();
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [line]);
  // Its sheet is as tall as this is, and placed by that (styles.css): said again whenever it changes.
  const form = useRef<HTMLFormElement>(null);
  /** The buttons need two rows, for good: as the words on one of them change, no other comes to stand where it was. */
  const [apart, setApart] = useState(false);
  useLayoutEffect(() => {
    if (apart || !form.current) return;
    const all = form.current.querySelectorAll<HTMLElement>('.actions > .btn');
    if (all.length > 1 && all[0].offsetTop < all[all.length - 1].offsetTop) setApart(true);
  });
  useLayoutEffect(() => {
    const [el, sheet] = [form.current, form.current?.closest<HTMLElement>('dialog')];
    if (!el || !sheet) return;
    const say = () => sheet.style.setProperty('--setup-tall', `${Math.ceil([...el.children].reduce((n, c) => n + c.scrollHeight, 0) + sheet.offsetHeight - el.offsetHeight)}px`);
    say();
    const watch = new ResizeObserver(say);
    for (const c of [...el.children, ...(el.firstElementChild?.children ?? [])]) watch.observe(c);
    return () => watch.disconnect();
  });
  const none = !line.trim();
  const vars = none ? [] : ofVars(v);
  // What's proposed, unless it has been taken as it is: then it's the command.
  const proposed = (v.state === 'set' || onlyVariables(v)) && v.command?.line === v.proposal?.line ? null : v.proposal;
  const hidden = proposed && !seen(proposed);
  // Your yes is to all of it, and yours instead of what's proposed answers that too: what hasn't been read as it is now, first.
  const unseen = (l: string | undefined) => l !== undefined && sight.has(ofLine(l)) === false;
  const unread = vars.filter((key) => sight.has(key) === false);
  const first = none ? null : unseen(line) ? 'line' : proposed && !hidden && unseen(proposed.line) ? 'proposed' : unread.length ? 'vars' : null;
  const bring = () => sight.bring(first === 'vars' ? vars : first ? [ofLine(first === 'line' ? line : proposed!.line)] : []);
  toUnread.current = bring;
  // What an answer here is to, but for the line in the box: that one changes by your own hand alone.
  const yes = useStood(JSON.stringify([v, newer, error, first]));
  if (!v.project) return null;
  const name = v.project.name;
  if (!v.trusted) return <p className="hint setup-page">{`${v.another ? `${ANOTHER_COPY} ` : ''}You haven’t trusted ${name} yet, so nothing of it is run or copied. Its first agent asks you; after that you can set it up here.`}</p>;

  // What's offered, and what you ticked before that isn't at the top any more: that can be unticked.
  const files = [...v.offered, ...v.files.filter((f) => !v.offered.some((o) => o.path === f.path)).map((f) => ({ ...f, bytes: null, large: false }))];
  const secret = files.filter((f) => f.secret).map((f) => f.path);
  const tick = (path: string, on: boolean) => {
    // Come up while this stood open, a row may be where another was.
    if (v !== view && !yes.takes()) return;
    setTicked((now) => {
      const next = new Set(now);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  async function answer(command: string | null, paths: string[]) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    const saved = (now: SetupView) => {
      onAnswered(now);
      // Closed meanwhile: what's open by now is another's.
      if (!here.current) return;
      if (written.current.line === line && written.current.ticked === ticked) return onDone();
      // What you wrote while it was saved isn't: it stays, to be saved too.
      setV(now);
      setStood(null);
      setNewer({ line: now.command, says: null });
    };
    try {
      saved(await setupCalls(client).answer({ cwd, command, files: paths, secrets: paths.filter((p) => secret.includes(p)), proposal: v.proposal?.id ?? null, env: command === null ? null : (v.env?.id ?? null), at: v.at }));
    } catch (e) {
      // No word of it is no word that it wasn't saved: looked at, and then it's known.
      const now = await setupCalls(client).view(cwd).catch(() => null);
      if (now && now.at !== v.at && holds(now, command, paths)) return saved(now);
      setError(`${sentence(errorText(e))}${!now && !(e instanceof ApiError) ? ' It may have been saved: the next Save looks first.' : ''}`);
      // Something there isn't as it was shown: what it is now, and what you wrote and ticked stays, but for what looks like a secret only now.
      if (now) {
        if (now.proposal?.id !== v.proposal?.id) setStood(line);
        const says = savedMeanwhile(v, now);
        if (says) setNewer({ line: now.command, says });
        const since = now.offered.filter((f) => f.secret && !secret.includes(f.path)).map((f) => f.path);
        setTicked((t) => (since.some((p) => t.has(p)) ? new Set([...t].filter((p) => !since.includes(p))) : t));
        setV(sinceShown(v, now));
        onAnswered(now);
        // Once all of it stands where it will.
        setTimeout(() => here.current && toUnread.current(), STANDS_MS + 100);
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const paths = files.map((f) => f.path).filter((p) => ticked.has(p));
  latest.current = save;
  /** `of`: the line it was pressed on. Written on since, that press saves nothing: half a line is no answer. */
  function save(of = line) {
    if (of !== line) return;
    const page = form.current!.querySelector<HTMLElement>('.setup-page')!;
    const at = (l: string) => [...page.querySelectorAll<HTMLElement>('code[data-line]')].find((el) => el.dataset.line === l);
    // Nobody could tell yet, for a frame after it's drawn or written on: asked again once somebody can.
    if (!none && [ofLine(line), ...vars].some((key) => sight.has(key) === undefined)) return void requestAnimationFrame(() => requestAnimationFrame(() => form.current && latest.current(of)));
    if (first) {
      // The keyboard goes along, and a screen reader.
      ((first === 'vars' ? page.querySelector<HTMLElement>('.setup-vars') : at(first === 'line' ? line : proposed!.line)) ?? area.current!).focus({ preventScroll: true });
      return bring();
    }
    if (!yes.takes()) return;
    if (!none || paths.length) return void answer(none ? null : line, paths);
    setError(v.state === 'none' ? 'Write a command, or tick a file to copy. There’s no setup now.' : `Write a command, or tick a file to copy. For neither, choose “${without}”.`);
    area.current?.focus();
  }

  // While what's proposed is another line than yours, the button says which one it leaves here: yours, until you take that one or write another.
  const mine = proposed !== null && line === stood && line !== proposed.line;
  // What stands here runs already. Until then it's the first thing to know that nothing does.
  const other = !!newer?.line && line !== newer.line.line;
  const asked = v.state === 'ask' || v.state === 'changed';
  const without = v.state === 'set' ? 'Remove setup' : 'No setup for this project';
  const opens = setupOpens(v, { line, newer: other, on: machine });
  const lists = ofVars(v).length > 0 && (!none || (!!proposed && !hidden));
  const shownVars = lists && <Variables name={name} v={v} sight={sight} />;
  return (
    <form
      ref={form}
      className="setup-form"
      data-confirm
      aria-label={`Setup of ${name}`}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="setup-page">
      <p>
        {opens.first && <strong>{opens.first}</strong>}{opens.first && ' '}{opens.rest}
      </p>
      {proposed && (
        <div className="setup-proposed">
          <p>{v.was ? `What ${name} proposes has changed.` : `${name} proposes this one, in its .ah/workspace.json.`}</p>
          {v.was && <Line label="Before" line={v.was} />}
          <Line label={v.was ? 'Now' : 'Proposed'} line={proposed} sight={hidden ? undefined : sight}>
            {!hidden && (
              <button type="button" className="linkish" disabled={line === proposed.line} onClick={() => setLine({ line: proposed.line, from: null })}>
                {line === proposed.line ? 'In use below' : 'Use this line'}
              </button>
            )}
          </Line>
          {hidden && <p className="warn">It has characters that can’t be seen, marked above, so it can’t be run as it is.</p>}
        </div>
      )}
      {newer && (
        <div className="setup-proposed">
          {newer.says && <p>{`Saved meanwhile, on another page or device. ${newer.says}`}</p>}
          {newer.line && (
            <Line label={newer.says ? 'Saved meanwhile' : 'Saved'} line={newer.line} sight={sight}>
              <button type="button" className="linkish" disabled={line === newer.line.line} onClick={() => setLine({ line: newer.line!.line, from: null })}>
                {line === newer.line.line ? 'In use below' : 'Use this line'}
              </button>
            </Line>
          )}
        </div>
      )}
      {/* Right under the command they're for: the one proposed, or else the one in the box. */}
      {proposed && !hidden && shownVars}
      <label className="field">
        <span>Command</span>
        <textarea
          ref={area}
          className="mono setup-command"
          rows={1}
          value={line}
          placeholder="pnpm install"
          onChange={(e) => setLine({ line: e.target.value, from: null })}
          onKeyDown={(e) => {
            // It's one line: Enter saves it, as in any field of one.
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby="setup-command-says"
        />
        {!none && sight.end(ofLine(line))}
      </label>
      {!(proposed && !hidden) && shownVars}
      <p id="setup-command-says" className="hint">
        {from && `${from} `}
        It runs the scripts that lie in that checkout: its branch’s, or a moved session’s unfinished ones. Agents here can read the command, so keep keys out.
      </p>
      {secretIn(line) && <p className="warn" role="status">This looks like it holds a key. Every agent in this project could read it.</p>}
      {files.length > 0 && (
        <fieldset className="setup-files">
          <legend>Copy from the main checkout</legend>
          {files.map((f) => (
            <label key={f.path} className="check">
              <input type="checkbox" checked={ticked.has(f.path)} disabled={f.large && !ticked.has(f.path)} onChange={(e) => tick(f.path, e.target.checked)} />
              <span className="setup-file">
                <span className="mono">{f.path}</span>
                {f.secret && <span className="setup-secret">{v.files.some((a) => a.path === f.path && !a.secret) ? 'Looks like a secret now' : 'Looks like a secret'}</span>}
                <span className="dim">{f.large ? 'Too large to copy' : f.bytes === null ? 'Not at the top of the project now' : size(f.bytes)}</span>
              </span>
            </label>
          ))}
          <p className="hint">Git ignores these, so a new checkout lacks them. An agent can read what you tick, and could commit it.</p>
        </fieldset>
      )}
      </div>
      <div className="actions" data-apart={apart ? '' : undefined}>
        {error && <p className="form-error" role="alert">{error}</p>}
        {slow ? <p className="hint setup-foot" role="status">It may still be saved if you close this.</p> : asked && <p className="hint setup-foot">Until you answer, new sessions start without a setup, and you’re asked again.</p>}
        {asked && <button type="button" className="btn ghost" onClick={onClose}>{slow ? 'Close' : 'Not now'}</button>}
        {/* An answer too, kept as one, and what's written above goes. */}
        {v.state !== 'none' && <button type="button" className="btn" disabled={busy} {...yes.rest} onClick={() => yes.takes() && void answer(null, [])}>{without}</button>}
        <ConfirmButton type="submit" className="btn primary" disabled={busy} {...(!first && yes.rest)}>
          {slow ? 'Saving…' : first === 'line' || first === 'proposed' ? 'Look at the whole command first' : first === 'vars' ? `Look at the variable${unread.length === 1 ? '' : 's'} first` : none && paths.length ? 'Save the files only' : mine && !none ? 'Keep mine' : 'Save'}
        </ConfirmButton>
      </div>
    </form>
  );
}

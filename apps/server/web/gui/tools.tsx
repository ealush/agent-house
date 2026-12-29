import { toolDetail, toolDuration, testTarget } from '../toolWords.ts';
// Tool calls as objects: the dispatch router picks a view by tool name, with a
// default for everything else. A new visualization is a new entry in TOOLS; the
// server already carries name, id, args and result, so nothing else changes.
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ToolCall, ToolResult } from '../../server/feed/schema.ts';
import { Coded } from '../Coded.tsx';
import { uncoded } from '../codeSpans.ts';
import { DiffView } from './DiffView.tsx';
import { patchLines, replaceLines, structuredLines } from './diff.ts';
import type { EditKind } from './turnEdits.ts';
import { Checklist } from './widgets.tsx';
import { CodeBlock } from './CodeBlock.tsx';
import { Markdown } from './Markdown.tsx';
import { useGui } from './context.ts';
import { useStepsHidden } from './steps.ts';
import { WorkingTime } from '../WorkingTime.tsx';
import { type CallsAsked, NO_CALLS } from './callsAsked.ts';
import { Pictures } from './Gallery.tsx';

export type ToolProps = { call: ToolCall; result: ToolResult | undefined };

/** The calls a permission prompt is or may be asking about, while it waits: drawn open, marked as waiting for you. */
export const AwaitingTool = createContext<CallsAsked>(NO_CALLS);
/** False once the session is neither working nor waiting: a call still without a result never got one (denied, interrupted). */
export const TurnLive = createContext(true);

type ToolView = {
  /** What the agent did, in words anyone reads: "Ran a command", "Edited". */
  label: string | ((call: ToolCall) => string);
  /** The same while it's going: "Running a command". */
  now?: string | ((call: ToolCall) => string);
  /** The same as what it wants to do, while it waits for you, or never got to: "Run a command". */
  ask?: string | ((call: ToolCall) => string);
  /** The one thing that identifies this call: a command, a path, a query. */
  summary: (call: ToolCall, result?: ToolResult) => string;
  /** Expanded content; defaults to the arguments and the output. */
  Body?: (p: ToolProps) => ReactNode;
  /** Expanded without a click (a plan is the point of the call). */
  open?: boolean;
  /** A line of its own, never one of a run of steps folded together. */
  own?: boolean;
};

const s = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p;
const firstLine = (t: string, max = 120) => {
  const l = t.trim().split('\n')[0] ?? '';
  return l.length > max ? l.slice(0, max - 1) + '…' : l;
};

function Output({ result, empty = 'No output' }: { result: ToolResult | undefined; empty?: string }) {
  if (!result) return null;
  return (
    <>
      {result.text.trim() ? <CodeBlock className={`code-block ${result.isError ? 'error' : ''}`}>{result.text.replace(/\n+$/, '')}</CodeBlock> : <p className="muted small">{empty}</p>}
      {!!result.images?.length && (
        <div className="tool-images">
          <Pictures pictures={result.images.map((src, i) => ({ src, name: `Picture ${i + 1}` }))} natural />
        </div>
      )}
    </>
  );
}

function FileLink({ path }: { path: string }) {
  const gui = useGui();
  const url = gui.fileUrl(gui.resolvePath(path));
  return (
    <a className="mono file-link" href={url || undefined} target="_blank" rel="noreferrer noopener" title={path}>
      {/* A long path breaks after a slash, not mid-name, on a phone. */}
      {gui.displayPath(path).split('/').map((part, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              /<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </a>
  );
}

const command = (c: ToolCall) => s(c.args.command ?? c.args.cmd);
/** "a command", "3 commands", or "a script" when what it runs can't be told from it (Codex). */
const runs = (c: ToolCall) => (typeof c.args.commands === 'number' ? `${c.args.commands} commands` : command(c) || !s(c.args.input) ? 'a command' : 'a script');

const Shell: ToolView = {
  label: (c) => `Ran ${runs(c)}`,
  // The command itself says it all; what it's for doesn't say that it's a command.
  now: (c) => (command(c) && !s(c.args.description) && c.args.commands === undefined ? 'Running' : `Running ${runs(c)}`),
  ask: (c) => `Run ${runs(c)}`,
  // What it's for when the agent said, else the command; a script's own text is a tap away.
  summary: (c) => firstLine(s(c.args.description) || command(c)),
  Body: ({ call, result }) => {
    const cmd = command(call);
    const script = s(call.args.input);
    return (
      <>
        {cmd && (
          <CodeBlock className="code-block command" text={cmd} runnable>
            $ {cmd}
          </CodeBlock>
        )}
        {script && !cmd && <CodeBlock className="code-block">{script}</CodeBlock>}
        <Output result={result} empty={result?.running ? 'Nothing printed yet' : undefined} />
        {script && cmd && (
          <details className="tool-script">
            <summary>As the agent called it</summary>
            <CodeBlock className="code-block">{script}</CodeBlock>
          </details>
        )}
      </>
    );
  },
};

/** Codex looking in on a command that's still running, when that command isn't in view to carry it. */
const Waiting: ToolView = { label: 'Waited for a command', now: 'Waiting for a command', ask: 'Wait for a command', summary: () => '' };

const Edit: ToolView = {
  label: 'Edited',
  now: 'Editing',
  ask: 'Edit',
  summary: (c) => base(s(c.args.file_path ?? c.args.path)),
  Body: ({ call, result }) => {
    const lines = structuredLines(result?.data?.structuredPatch) ?? replaceLines(s(call.args.old_string), s(call.args.new_string));
    return (
      <>
        <FileLink path={s(call.args.file_path ?? call.args.path)} />
        <DiffView lines={lines} />
        {result?.isError && <Output result={result} />}
      </>
    );
  },
};

const Write: ToolView = {
  label: 'Wrote',
  now: 'Writing',
  ask: 'Write',
  summary: (c) => base(s(c.args.file_path ?? c.args.path)),
  Body: ({ call, result }) => {
    const patch = structuredLines(result?.data?.structuredPatch);
    return (
      <>
        <FileLink path={s(call.args.file_path ?? call.args.path)} />
        {patch ? <DiffView lines={patch} /> : <DiffView lines={replaceLines('', s(call.args.content))} />}
        {result?.isError && <Output result={result} />}
      </>
    );
  },
};

const Patch: ToolView = {
  label: 'Edited',
  now: 'Editing',
  ask: 'Edit',
  summary: (c) => {
    const files = patchLines(s(c.args.input ?? c.args.patch)).filter((l) => l.kind === 'file').map((l) => base(l.text));
    return files.length ? files.join(', ') : 'files';
  },
  Body: ({ call, result }) => (
    <>
      <DiffView patch={s(call.args.input ?? call.args.patch)} />
      {result && result.isError && <Output result={result} />}
    </>
  ),
};

const Read: ToolView = {
  label: 'Read',
  summary: (c) => base(s(c.args.file_path ?? c.args.path)),
  Body: ({ call, result }) => (
    <>
      <FileLink path={s(call.args.file_path ?? call.args.path)} />
      <Output result={result} />
    </>
  ),
};

const Search: ToolView = {
  label: 'Searched',
  now: 'Searching',
  ask: 'Search',
  summary: (c) => s(c.args.pattern ?? c.args.query),
  Body: ({ call, result }) => (
    <>
      {s(call.args.path) && <p className="muted small">in {s(call.args.path)}</p>}
      <Output result={result} empty="No matches" />
    </>
  ),
};

const Web: ToolView = {
  label: 'Fetched',
  now: 'Fetching',
  ask: 'Fetch',
  summary: (c) => s(c.args.url ?? c.args.query),
  Body: ({ call, result }) => (
    <>
      {s(call.args.url) && <Markdown text={`<${s(call.args.url)}>`} />}
      {s(call.args.prompt) && <p className="muted small">{s(call.args.prompt)}</p>}
      <Output result={result} />
    </>
  ),
};

const WebSearch: ToolView = { ...Web, label: 'Searched the web', now: 'Searching the web', ask: 'Search the web', summary: (c) => s(c.args.query) };

/** Claude's TodoWrite and Codex's update_plan are the same idea: a live checklist. */
const Todos: ToolView = {
  label: 'Updated the plan',
  now: 'Updating the plan',
  ask: 'Update the plan',
  summary: (c) => {
    const items = (c.args.todos ?? c.args.plan) as any[] | undefined;
    const done = items?.filter((t) => t?.status === 'completed').length ?? 0;
    return items ? `${done}/${items.length} done` : '';
  },
  open: true,
  Body: ({ call }) => {
    const items = ((call.args.todos ?? call.args.plan) as any[] | undefined) ?? [];
    return (
      <Checklist
        items={items.map((t) => ({
          text: s(t?.status === 'in_progress' ? (t.activeForm ?? t.content ?? t.step) : (t?.content ?? t?.step)),
          state: t?.status === 'completed' ? 'done' : t?.status === 'in_progress' ? 'active' : 'todo',
        }))}
      />
    );
  },
};

/** While open, the questions are answered in the form under the feed; afterwards this shows the answers. */
const answersOf = (r?: ToolResult) => Object.values((r?.data?.answers ?? {}) as Record<string, unknown>).map((a) => (Array.isArray(a) ? a.map(s).join(', ') : s(a))).filter(Boolean);

const Question: ToolView = {
  label: 'Asked',
  // Answered, what you said is the line; what it asked and the other options are a click away.
  summary: (c, r) => uncoded(answersOf(r).join(', ')) || firstLine(uncoded(s((c.args.questions as any[] | undefined)?.[0]?.question)), 80),
  own: true,
  Body: ({ call, result }) => {
    if (!result) return <p className="muted small">Waiting for your answer below.</p>;
    const qs = (call.args.questions as any[] | undefined) ?? [];
    const answers = (result?.data?.answers ?? {}) as Record<string, unknown>;
    return (
      <div className="questions">
        {qs.map((q, i) => (
          <div key={i} className="question">
            <strong><Coded text={s(q?.question)} /></strong>
            <ul>
              {(q?.options ?? []).map((o: any, j: number) => (
                <li key={j} className={s(answers[s(q?.question)]).split(', ').includes(s(o?.label)) ? 'picked' : ''}>
                  <Coded text={s(o?.label)} />
                  {o?.description && <span className="muted"> — <Coded text={s(o.description)} /></span>}
                </li>
              ))}
            </ul>
            {answers[s(q?.question)] !== undefined && <p className="small">Answer: <Coded text={s(answers[s(q?.question)])} /></p>}
          </div>
        ))}
      </div>
    );
  },
};

const Agent: ToolView = {
  label: 'Delegated',
  now: 'Delegating',
  ask: 'Delegate',
  summary: (c) => s(c.args.description ?? c.args.subagent_type),
  Body: ({ call, result }) => <AgentBody call={call} result={result} />,
};

/** What was delegated and what came back, and the subagent's own conversation one click away. */
function AgentBody({ call, result }: { call: ToolCall; result?: ToolResult }) {
  const { openSubagent } = useGui();
  return (
    <>
      {s(call.args.prompt) && <Markdown text={s(call.args.prompt)} />}
      {result && <Markdown text={result.text} />}
      {openSubagent && (
        <button type="button" className="btn ghost small open-subagent" onClick={() => openSubagent(call.id)}>
          Open subagent ↗
        </button>
      )}
    </>
  );
}

/** Anything without its own view: name, status, arguments and output. */
const Default: ToolView = {
  label: '',
  summary: (c) => {
    const first = Object.values(c.args).find((v) => typeof v === 'string');
    return firstLine(s(first ?? ''), 80);
  },
  Body: ({ call, result }) => (
    <>
      {Object.keys(call.args).length > 0 && <CodeBlock className="code-block">{JSON.stringify(call.args, null, 2)}</CodeBlock>}
      <Output result={result} />
    </>
  ),
};

export const TOOLS: Record<string, ToolView> = {
  // Claude Code
  Bash: Shell,
  Edit,
  MultiEdit: Edit,
  NotebookEdit: Edit,
  Write,
  Read,
  Grep: Search,
  Glob: Search,
  WebFetch: Web,
  WebSearch,
  TodoWrite: Todos,
  AskUserQuestion: Question,
  Task: Agent,
  Agent,
  // Codex
  shell: Shell,
  exec: Shell,
  exec_command: Shell,
  local_shell: Shell,
  wait: Waiting,
  apply_patch: Patch,
  update_plan: Todos,
  web_search: WebSearch,
  // Grok, Gemini, Muse and opencode tool names. Anything not listed here
  // still renders through the default view; these are the common file and
  // shell tools whose arguments match the existing views.
  run_terminal_command: Shell,
  run_shell_command: Shell,
  bash: Shell,
  read_file: Read,
  read: Read,
  write_file: Write,
  write: Write,
  search_replace: Edit,
  replace: Edit,
  edit: Edit,
  grep: Search,
  grep_search: Search,
  glob: Search,
  web_fetch: Web,
  // Gemini in agy (whose arguments also come under the names these views read)
  run_command: Shell,
  view_file: Read,
  edit_file: Edit,
  replace_file_content: Edit,
  find_by_name: Search,
  search_web: WebSearch,
  read_url_content: Web,
  // Hermes
  terminal: Shell,
  search_files: Search,
  web_extract: { ...Web, summary: (c) => s((c.args.urls as unknown[] | undefined)?.join(', ') ?? c.args.url) },
  // Goose (developer extension)
  developer__shell: Shell,
  developer__text_editor: Edit,
};

/** `mcp__server__some_tool` → "some tool (server)"; a tool's name as words otherwise. */
function displayName(name: string) {
  const m = name.match(/^mcp__(.+?)__(.+)$/);
  return (m ? `${m[2]} (${m[1]})` : name).replace(/_+/g, ' ').trim();
}

const worded = (label: string | ((call: ToolCall) => string) | undefined, call: ToolCall) => (typeof label === 'function' ? label(call) : label);

/** How a call stands, in words: its mark has a shape for each, never only a colour. */
const STATUS = { awaiting: 'Waiting for you', stopped: 'Didn’t finish', refused: 'Refused', running: 'Running', error: 'Failed', done: 'Done' } as const;
type Status = keyof typeof STATUS;
const Mark = ({ status }: { status: Status }) => <span className={`tool-dot ${status}`} role="img" aria-label={STATUS[status]} />;

/** Something the agent did, or what it thought before doing it. */
export type Step = ToolCall | { id: string; thought: string };
const isCall = (step: Step): step is ToolCall => 'name' in step;

/** What it thought, by its first words on one line (the app's reasoning preview): they say more than the word would. */
export function Reasoning({ id = '', text, onOpen }: { id?: string; text: string; onOpen?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  // Thinking is a step too: with steps hidden it isn't drawn at all.
  if (useStepsHidden()) return null;
  const peek = text.replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim();
  return (
    <div className={`reasoning ${open ? 'open' : ''}`}>
      <button className="reasoning-head" title="Thinking" aria-label={open ? 'Thinking' : `Thinking: ${peek}`} onClick={() => { if (!open) onOpen?.(id); setOpen(!open); }} aria-expanded={open}>
        {open || !peek ? <span>Thinking</span> : <span className="reasoning-peek" dir="auto">{peek}</span>}
        <span aria-hidden>›</span>
      </button>
      {open && <Markdown text={text} />}
    </div>
  );
}

/** An open step's details. They unfold when you open them (`pressed`) or as the step comes in while you watch (gui.css), once:
 *  drawn again with the conversation, or shown again after its terminal, they're simply there. */
function StepBody({ pressed, children }: { pressed: boolean; children: ReactNode }) {
  const [done, setDone] = useState(false);
  return (
    <div className={`tool-body${done ? '' : pressed ? ' pressed' : ' arrives'}`} onAnimationEnd={(e) => e.target === e.currentTarget && setDone(true)}>
      {children}
    </div>
  );
}

/** `onOpen`: a row someone opened stays where they opened it. `thoughts`: what came before it, first in its details.
 *  `since`: it's the last thing in a turn at work since then, so it's the line that says so too. */
export function ToolRow({ call, result, onOpen, thoughts = [], since }: ToolProps & { onOpen?: (id: string) => void; thoughts?: string[]; since?: number }) {
  const view = TOOLS[call.name] ?? Default;
  const [open, setOpen] = useState(!!view.open);
  const [pressed, setPressed] = useState(false);
  // A command that handed back what it had so far is still going.
  const running = !result || !!result.running;
  const asks = useContext(AwaitingTool);
  const awaiting = asks.has(call.id) && running;
  const turnLive = useContext(TurnLive);
  const stopped = running && !awaiting && !turnLive;
  // What it wants to do is the question: show it (an edit as its diff) without a click.
  // Answered, a question folds into the line of what you said.
  const [folded, setFolded] = useState(false);
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (awaiting && view !== Shell) setOpen(true);
    if (asked.current && !awaiting && view === Question) {
      setOpen(false);
      setFolded(true);
    }
    asked.current = awaiting;
  }, [awaiting, view]);
  const answered = view === Question && answersOf(result).length > 0;
  const status: Status = awaiting ? 'awaiting' : stopped ? 'stopped' : running ? 'running' : result!.refused ? 'refused' : result!.isError ? 'error' : 'done';
  const tests = view === Shell && !call.args.description ? testTarget(command(call)) : null;
  const outcome = tests && status === 'done' ? 'Passed' : STATUS[status];
  // The mark says done, and the words beside it ("Running a command") say running: a word is for the rest.
  const state = status === 'running' || (status === 'done' && !tests) ? null : outcome;
  // How long it took is a detail: in the line once it's open. Nothing at all is not a time.
  const took = (status === 'done' || status === 'error') && result?.ms != null && result.ms >= 100 ? toolDuration(result.ms) : null;
  const testLabel = tests && (status === 'running' ? 'Testing' : status === 'done' || status === 'error' ? 'Ran tests' : null);
  const summary = tests ?? toolDetail(view.summary(call, result), view === Question);
  const Body = view.Body ?? Default.Body!;
  // A command that waits for your yes isn't running, and its card says all of it.
  if (awaiting && view === Shell && asks.get(call.id)) return null;
  return (
    <div className={`tool ${status} ${open ? 'open' : ''} ${folded ? 'folded' : ''}`}>
      <button className="tool-head" onClick={() => { if (!open) onOpen?.(call.id); setPressed(true); setOpen(!open); }} aria-expanded={open}>
        <Mark status={since && status === 'done' ? 'running' : status} />
        <span className="tool-label">{testLabel || (answered && 'Asked:') || worded(status === 'running' ? view.now : awaiting || stopped || status === 'refused' ? (view.ask ?? view.now) : undefined, call) || worded(view.label, call) || displayName(call.name)}</span>
        <span className={`tool-summary ${answered ? 'answers' : view === Shell && call.args.description ? '' : 'mono'}`} dir="auto">{summary}</span>
        {state && <span className="tool-state">{state}</span>}
        {result?.truncated && <span className="tool-state">trimmed</span>}
        {open && took && <span className="tool-state tool-took">{took}</span>}
        {/* Not in the button's name: it would be read out every second (GuiSurface's status says it once). */}
        {!!since && <span className="tool-now" aria-hidden><WorkingTime since={since / 1000} /></span>}
        <span className="tool-caret" aria-hidden>
          ›
        </span>
      </button>
      {open && (
        <StepBody pressed={pressed}>
          {thoughts.map((t, i) => <div key={i} className="tool-thought"><Markdown text={t} /></div>)}
          <Body call={call} result={result} />
        </StepBody>
      )}
    </div>
  );
}

/** How a tool edits files, by its name (turnEdits.ts); null for any other. */
export const editKind = (name: string): EditKind | null => {
  const v = TOOLS[name];
  return v === Edit ? 'edit' : v === Write ? 'write' : v === Patch ? 'patch' : null;
};

/** What a run of finished steps came to, in the order each kind first came: "Ran 3 commands, read 2 files". */
function tally(calls: ToolCall[]): string {
  const kinds = new Map<string, number>();
  for (const c of calls) {
    const v = TOOLS[c.name];
    const kind = v === Shell || v === Waiting ? 'ran' : v === Edit || v === Write || v === Patch ? 'edited' : v === Read ? 'read' : v === Search ? 'searched' : v === Web ? 'fetched' : v === WebSearch ? 'web' : v === Agent ? 'delegated' : 'other';
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const some = (n: number, one: string, many = `${one}s`) => (n === 1 ? `a ${one}` : `${n} ${many}`);
  const said: Record<string, (n: number) => string> = {
    ran: (n) => `ran ${some(n, 'command')}`,
    edited: (n) => (n === 1 ? 'made an edit' : `made ${n} edits`),
    read: (n) => `read ${some(n, 'file')}`,
    searched: (n) => (n === 1 ? 'searched once' : `searched ${n} times`),
    fetched: (n) => `fetched ${some(n, 'page')}`,
    web: (n) => (n === 1 ? 'searched the web' : `searched the web ${n} times`),
    delegated: (n) => `delegated ${some(n, 'task')}`,
    other: (n) => (kinds.size === 1 ? `${n} step${n === 1 ? '' : 's'}` : `${n} other step${n === 1 ? '' : 's'}`),
  };
  const words = [...kinds].map(([k, n]) => said[k](n)).join(', ');
  return words[0].toUpperCase() + words.slice(1);
}

/** A run of steps as one line; a click lists them under it. */
function Fold({ steps, results, running = false }: { steps: Step[]; results: Record<string, ToolResult>; running?: boolean }) {
  const [open, setOpen] = useState(false);
  const calls = steps.filter(isCall);
  // What was refused never ran: it's counted by itself, not in what was done nor as a failure.
  const did = calls.filter((c) => !results[c.id]?.refused);
  const refused = calls.length - did.length;
  const failed = did.filter((c) => results[c.id]?.isError).length;
  return (
    <>
      <button className={`tool-fold ${open ? 'open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
        <Mark status={running ? 'running' : failed ? 'error' : did.length ? 'done' : 'refused'} />
        <span className="tool-fold-words">{did.length ? tally(did) : `${refused} step${refused === 1 ? '' : 's'}`}</span>
        {failed > 0 && <span className="tool-fold-failed">{failed} failed</span>}
        {refused > 0 && <span className="tool-fold-refused">{refused} refused</span>}
        <span className="tool-caret" aria-hidden>
          ›
        </span>
      </button>
      {open && (
        <div className="tool-fold-steps">
          {steps.map((s) => (isCall(s) ? <ToolRow key={s.id} call={s} result={results[s.id]} /> : <Reasoning key={s.id} text={s.thought} />))}
        </div>
      )}
    </>
  );
}

/** What the agent thought and did between two things it said. Finished steps in a row are one line, with what it
 *  thought on the way inside it; one that failed, is still going, is asking you or is
 *  worth reading by itself (a plan, a question you answered) stays a row of its own, where it happened. The newest
 *  step of a turn that's still going stays too, until something follows it. With steps hidden the whole run is one
 *  line, unless something in it is asking you. `since`: see ToolRow, for its last step. */
export function ToolGroup({ steps, results, newest, since }: { steps: Step[]; results: Record<string, ToolResult>; newest?: boolean; since?: number }) {
  const stepsHidden = useStepsHidden();
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const keep = (id: string) => setOpened((s) => new Set(s).add(id));
  const awaiting = useContext(AwaitingTool);
  const turnLive = useContext(TurnLive);
  const calls = steps.filter(isCall);
  const asking = calls.some((c) => awaiting.has(c.id) || (TOOLS[c.name] === Question && !results[c.id] && turnLive));
  if (stepsHidden && !asking) {
    const said = calls.filter((c) => TOOLS[c.name] === Question);
    const rest = calls.filter((c) => TOOLS[c.name] !== Question);
    if (!calls.length) return null;
    return (
      <div className="tool-group">
        {rest.length > 0 && <Fold steps={rest} results={results} running={turnLive && rest.some((c) => !results[c.id] || results[c.id].running)} />}
        {said.map((c) => (
          <ToolRow key={c.id} call={c} result={results[c.id]} />
        ))}
      </div>
    );
  }
  const quiet = (s: Step, i: number) => {
    if (opened.has(s.id) || (newest && i === steps.length - 1)) return false;
    if (!isCall(s)) return true;
    const r = results[s.id];
    return !!r && !r.running && !r.isError && !awaiting.has(s.id) && !TOOLS[s.name]?.open && !TOOLS[s.name]?.own;
  };
  const runs: Step[][] = [];
  steps.forEach((s, i) => {
    if (i > 0 && quiet(s, i) && quiet(steps[i - 1], i - 1)) runs[runs.length - 1].push(s);
    else runs.push([s]);
  });
  const line = (run: Step[]) => {
    const did = run.filter(isCall);
    if (did.length > 1) return <Fold key={run[0].id} steps={run} results={results} />;
    const thoughts = run.flatMap((s) => (isCall(s) ? [] : [s]));
    // One step says what it was; what was thought around it is in its details.
    if (did.length) return <ToolRow key={run[0].id} call={did[0]} result={results[did[0].id]} thoughts={thoughts.map((t) => t.thought)} onOpen={keep} since={did[0] === steps.at(-1) ? since : undefined} />;
    return thoughts.map((t) => <Reasoning key={t.id} id={t.id} text={t.thought} onOpen={keep} />);
  };
  return (
    <div className="tool-group">
      {/* Keyed by its first step: a run that grows is the same line, open or not. */}
      {runs.map(line)}
    </div>
  );
}

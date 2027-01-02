// Turns raw tmux windows into the model the UI shows: which agent is running,
// which project it belongs to, and whether it is working, waiting on you or done.
// Every window is registered (F3), so it can be found and resumed from anywhere.
import type { ScmView } from './scm.ts';
import { createHash } from 'node:crypto';
import type { RecoveryView } from './recovery/engine.ts';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { continuedOf, type Continued } from './continued.ts';
import { interruptedOf, type Interrupted } from './interruptions.ts';
import { movedOf } from './ending.ts';
import { imagePieces } from './imagePaths.ts';
import { moves, PROGRESS_ROW, steady, steadyGate, noticeSteady } from './steady.ts';
import { captureAsking, captureHistory, capturePane, captureScreen, forgetWants, keepTold, listWindows, markOver, paneCommand, serverSeen, setWindowOption, takesPastes, TERMINAL_PREFIX, type Over, type RawWindow, type Rows } from './tmux.ts';
import { Registry, forkMetaOf, type SessionRecord } from './registry.ts';
import { procTree, withArgv, descendants, onTerminal, processStarted, type Proc } from './procs.ts';
import { claudeTranscriptOf, discover, type Transcript } from './discovery.ts';
import type { SubagentSummary } from './subagents/model.ts';
import type { QueueHold } from './queue.ts';
import { rowSetup, setupDetail, setupGate, type RowSetup } from './checkouts/setupModel.ts';
import { forgetSetupSaid, setupSaid, setupSaidNow, underSetup, withOver, type Left } from './setupSaid.ts';
import type { Config, Preset } from './config.ts';
import { screenAudit } from './audit.ts';
import { PART_NOTE, REPORT, asksLeave, drawnWhole, hasTwin, isUnread, leaveStands, onlyBegun, readPermission, someAsked, stillTold, tellOf, toldOf, type Permission } from './permission.ts';
import { asksNothing, asksOverBox, boxDrawn, viewOpen, compileGates, inputBoxUp, mayBeAsking, mayHaveScrolled, ownBoxUp, pickerAtBottom, pickerLast, readGate, type Gate } from './agentgate.ts';
import { menuFoot, modelOffer, beginsOn, screenLines, agyWriting, answersOf, approves, approving, asksHowToResume, asksModelSwitch, dialogStyle, isAgyQuestion, isV2QuestionDialog, isV2Review, parseAgyQuestion, parsePicker, onlyDenies, parseQuestionDialog, pickerAtStart, promptAbove, v2Review, type Question, type Begins, type Screen, type AgyAsked, type ScreenOption, type ScreenQuestion } from './choices.ts';
import { agyAsking } from './feed/adapters/agy.ts';
import { hookOnlyEnds, turnRowShows } from './codexTurn.ts';
import { wholeQuestion } from './wholeQuestion.ts';
import { wholeOf } from './askWords.ts';
import { forgetWhole, withWhole } from './wholeCommand.ts';
import { supervisionOf, type Supervision } from './supervision.ts';
import { yoursFromMeta } from './yours.ts';
import { waitedSince, type Request } from './waitClock.ts';
import { limitSeen } from './limitWords.ts';

// busy: working · waiting: needs your input/permission · attention: finished since
// you last looked · idle: nothing new. When unsure we say done/idle, never "waiting".
export type Status = 'busy' | 'idle' | 'waiting' | 'attention';

export type AttachedTerminal = { id: string; cwd: string; command: string; busy: boolean };

/** Another host of this House a session runs on (server/hosts), and whether it answers now. */
export type SessionHost = { id: string; name: string; online: boolean; lastSeenAt: number | null };

export type WindowView = {
  /**
   * Where it runs, when that isn't this machine (docs/spec/20-one-house.md): its `id` is then a
   * number only this ah knows, and its paths are that host's. `online: false`: as last seen.
   */
  host?: SessionHost | null;
  terminal?: AttachedTerminal | null;
  id: string;
  session: string;
  index: number;
  name: string;
  /** Best human title: the conversation's own title when the window name is generic. */
  title: string;
  uid: string;
  agent: string | null;
  harnessId: string | null;
  model: string | null;
  /** Where the status came from: agent hooks, terminal rules, or output activity. */
  statusSource: 'hook' | 'screen' | 'activity';
  command: string;
  cwd: string;
  project: string;
  projectPath: string;
  /**
   * The Space the session is in (docs/spec/17-spaces.md): the one it was put in (`ah.space`), else
   * the Space its project is attached to; absent when it's in none.
   */
  space?: string | null;
  branch: string | null;
  worktree: boolean;
  status: Status;
  /** One line of what's happening: hook activity, or the last line on screen. */
  detail: string | null;
  /** The agent hit its plan's usage limit: "Session limit · resets 12am", until that time passes. */
  limit: string | null;
  /** When that limit resets (epoch seconds), when the notice says. */
  limitResetsAt?: number | null;
  /** What a waiting session is blocked on, for the Inbox card. */
  ask: Ask | null;
  /** Whether one-tap Approve/Deny applies: a permission prompt, where the agent's approve keys are a plain yes (`approves`). */
  answerable: boolean;
  /** Not `answerable`, for Approve wouldn't be a plain yes, or can't be seen to be; Deny can only say no, and does. */
  denies?: true;
  /**
   * The prompt it's waiting on, as an opaque fingerprint of `ask` (null when not waiting).
   * A notification's Approve/Deny carries the one it showed; a different one now refuses it.
   */
  askId: string | null;
  viewers: number;
  /** Labels of the devices currently viewing ("iPad", "Mac"). */
  devices: string[];
  activity: number;
  createdAt: number;
  panes: number;
  pinned: boolean;
  queued: number;
  /** Messages typed in that its conversation never showed: listed with the queue, flagged `unsent`. */
  unsent: number;
  /**
   * The message typed in last, while its conversation doesn't show it yet: no longer queued, not
   * there either. Its words, cut to what a list shows. Null when there is none.
   */
  delivering: { id: string; text: string; at: number } | null;
  /**
   * Why what's queued isn't going in now (server/queue.ts, `queueHeld`), and since when the
   * oldest of it has waited (epoch seconds). `by`: the program that covers its agent. Null when nothing is queued, or it's going in.
   */
  queueHeld?: { reason: QueueHold; since: number; by?: string } | null;
  /** How its new checkout was set up, its project having a setup; `running`: its agent starts once that's over (setupRun.ts). */
  setup?: RowSetup | null;
  /** Manual sidebar order (F43): sparse `ah.order` key, null when never arranged. */
  order: number | null;
  /** Launch summary (F42): "Opus · Skip permissions", from `ah.launch.*` meta. */
  launch: string | null;
  /** Raw launch choices (ids), for the composer's model/effort chip. */
  launchModel: string | null;
  launchEffort: string | null;
  launchMode: string | null;
  /** Transcript adapter for the GUI view (server/feed), null for terminal-only agents. */
  feed: string | null;
  /** Fork lineage (F36): this session is a fork, and how many forks it has. Null when neither. */
  fork: { parentUid: string; parentTitle: string; rootUid: string; forks: number } | null;
  /** Portable lineage: this session continues another conversation (server/portable). Null when it doesn't. */
  continued: Continued | null;
  /** Something went wrong and ah is (or could be) keeping it going (server/recovery). */
  recovery?: RecoveryView | null;
  /**
   * The last thing said in its conversation (the agent's reply, or the person's message
   * while it works on it), plain and clipped, for lists to show as a chat shows its last
   * message. Null until its transcript has been read, or for agents without one.
   */
  reply?: { role: 'assistant' | 'user'; text: string; at: number; userAt?: number } | null;
  /**
   * Text left unsent in its composer (server/drafts.ts), plain and clipped, for lists to show
   * as "Draft: …" the way a chat app does once you've stepped out of the conversation. Null
   * when its box is empty (`draftPreview`).
   */
  draft?: { text: string; at: number } | null;
  /**
   * The agents its agent spawned (server/subagents): counts over the whole tree, nested ones
   * too, and `rev`, which changes with anything in it. Absent for a harness ah can't read
   * subagents of; zeros until it spawns one. The tree itself: GET /api/sessions/:uid/subagents.
   */
  subagents?: SubagentSummary | null;
  /**
   * Its checkout in source control (server/scm.ts): files uncommitted, and its branch's pull
   * request with how its checks went. Null outside a repository, before it's been read, or with
   * `sourceControl: false` in the config.
   */
  scm?: ScmView | null;
  /** Supervision role, manager uid, alert muting and tags (server/supervision.ts). Present when configured. */
  supervision?: Supervision | null;
  /** Epoch seconds when a person first started, wrote to, or answered it (`features.yourSessions`); absent when nobody signed in ever did. */
  yours?: number;
  /** The Chief that manages it, by uid, said beside `yours` so a person's copy can name it without standing under it. */
  chief?: string;
  /** Epoch seconds when the session entered `busy` (for stall watchdogs). Present while `busy`. */
  busySince?: number | null;
  /**
   * Epoch seconds when the turn that runs began: from the message that started it, through its
   * steps, its waits and its questions (server/turnClock.ts). Null between turns and for shells.
   */
  turnSince?: number | null;
  /** Epoch seconds when what it asks you came (server/waitClock.ts). Only there while it's `waiting`. */
  waitingSince?: number;
  /** Epoch seconds when it last asked you something, or that was answered or went; later each time (server/waitClock.ts). Absent until it asks. */
  lastAskAt?: number;
  /** Epoch seconds when visible screen content last changed (for stall watchdogs). */
  contentAt?: number;
  /** Nothing is at `cwd` any more: its folder was deleted or moved away. Only there while that's so. */
  cwdGone?: true;
};

export { continuedOf, type Continued };

export type Ask = {
  kind: 'command' | 'tool' | 'question' | 'screen' | 'choice';
  text: string;
  /** Read off the screen: whether the beginning of `text` may be missing (it had scrolled away). Unsaid where it can't tell what of `text` is the command. */
  cut?: boolean;
  /** Not all of it is in sight, or ah can't tell: only its owner says yes, by its own row and with that said over it. Never Approve's key, nor anyone else (supervision.ts). */
  unseen?: true;
  /** A hook's command: `text` is it to the letter, nothing cut off but plain space at its end. An older hook doesn't say. */
  exact?: boolean;
  /** One line that says all a yes would run, where the screen proves it (permission.ts): what an alert may put Approve beside. */
  whole?: string;
  /** `choice`: the agent's multiple-choice questions (Claude's AskUserQuestion), answerable from the GUI. */
  questions?: Question[];
  /** A numbered picker on screen ("1. Yes / 2. Yes, don't ask again / 3. No"); each one is a key to type. */
  options?: ScreenOption[];
  /** The agent's startup folder-trust prompt (Preset.trust); `accept` is the option that trusts the folder. */
  trust?: { accept: string };
  /**
   * A screen in front of the agent's prompt (its trust question, a sign-in, setup):
   * a message waits in the queue until it's answered. Its links, code and input box.
   */
  gate?: Gate;
  /** `choice` without usable `questions`: the one question the dialog shows now, answered a step at a time. */
  dialog?: ScreenQuestion;
};

/**
 * What it was waiting on isn't on its screen, read right before its keys are typed: they'd go into
 * the agent's input box. A request its hook reported is a dialog, and has to be seen as one.
 */
export function requestGone(ask: Ask | null, screen: string[]): boolean {
  if (ask?.gate) return false;
  return ownBoxUp(screen) || (asksLeave(ask) && !parsePicker(screen));
}

/**
 * A short, stable fingerprint of what a waiting session asks: the same prompt on screen
 * gives the same id, a change to its words or choices a new one, whatever they look like. What's
 * ticked in it isn't part of the question, nor is where its cursor is. `still`: its text, with what
 * moves outside of what is asked standing still (readRequest: a countdown's notice, an agent at work). `asked`: the questions the agent's hook gave, whatever the screen shows
 * of them. `since`: when the hook reported the request: Claude Code says each once, so another
 * agent's in the same words is another one. Opaque to clients.
 */
export function askFingerprint(ask: Ask | null, asked?: Question[], since?: number, still = ask?.text): string | null {
  if (!ask) return null;
  const options = (ask.options ?? []).map((o) => `${o.key}=${o.label}${o.description ? `\u0002${o.description}` : ''}`).join('\u0001');
  const rows = ask.kind === 'choice' ? askRows(ask, asked) : '';
  return createHash('sha256').update(`${ask.kind}\u0000${still}\u0000${options}${rows && `\u0000${rows}`}${since ? `\u0000${since}` : ''}`).digest('hex').slice(0, 16);
}

/**
 * What a waiting session asks, for its clock (server/waitClock.ts): stricter than `askId` on what
 * makes it another one, which a narrower window's line breaks do there. `hook`: what the agent's
 * hook reported, and when. A permission is each its own report; a question is its words, reported
 * twice (as the tool starts, then as a notification). `still`: as in `askFingerprint`.
 */
export function requestOf(ask: Ask, hook: { ask: Ask | null; at: number } | null, still = ask.text): Request {
  // Nor the lines of the box it's drawn in, as long as its window is wide, or a hint there's only room for in a wide one.
  const bare = (...words: string[]) => words.flatMap((w) => w.split('\n')).map((l) => l.replace(REPORT, '')).join('').replace(/[\s\u2500-\u257f▔▁]+/g, '');
  if (ask.gate) return { key: `gate:${ask.gate.kind}`, drawn: true };
  if (hook) return { key: `hook:${asksLeave(hook.ask) ? hook.at : bare(hook.ask?.text ?? '', ...(hook.ask?.questions ?? []).map((q) => q.question))}`, at: hook.at };
  const words = ask.dialog ? [ask.dialog.question, ...ask.dialog.options.map((o) => o.label)] : [still];
  return { key: bare(...words), drawn: true, ...(ask.cut ? { cut: true } : {}) };
}

/** The same, from a screen just read (`readRequest`). */
export function requestIn(read: Read, hook: { ask: Ask | null; at: number } | null): Request {
  return { ...requestOf(read.asks, hook, read.still), ...(hook ? { asDrawn: () => { const drawn = read.drawn?.(); return drawn ? requestOf(drawn.asks, null, drawn.still) : null; } } : {}) };
}

/**
 * The rows an answer's numbers stand for. The hook's questions, all of them, when the one on
 * screen is theirs: they stay the same while it's answered and however small the pane is.
 * Else the rows on screen, which are read whole or not at all (parseQuestionDialog). Without
 * spaces and with the line under each: a narrower pane wraps a label into it.
 */
function askRows({ questions, dialog }: Ask, asked = questions): string {
  const bare = (s: string) => s.replace(/\s+/g, '');
  const theirs = asked?.length && (!dialog || asked.some((q) => bare(q.question) === bare(dialog.question)));
  const shown = theirs ? asked : dialog ? [dialog] : [];
  return shown.map((q) => [q.question, ...q.options.map((o) => `${o.label}${o.description ?? ''}`)].map(bare).join('\u0001')).join('\u0002');
}

/**
 * Claude Code's question dialog: its footer, and the free-text row only that dialog has; or,
 * with option previews, the notes hint its footer carries instead.
 */
const QUESTION_DIALOG = /Enter to select/;
/** The dialog's last step: a review with "1. Submit answers / 2. Cancel". */
const isQuestionReview = (tail: string[]) => {
  const text = tail.join('\n');
  return (/Ready to submit your answers\?/.test(text) && /^\s*❯\s*\d\.\s+(Submit answers|Cancel)/m.test(text)) || isV2Review(tail);
};
export const isQuestionDialog = (tail: string[]) => {
  const text = tail.join('\n');
  return (QUESTION_DIALOG.test(text) && (/Type something/.test(text) || /n to add notes/.test(text))) || dialogBottom(tail) || isV2QuestionDialog(tail) || isAgyQuestion(tail);
};
/**
 * The dialog's own bottom rows: its numbered "Chat about this" under the options, and the footer
 * as the screen's last line. A pane too short for the whole dialog (a phone's terminal, the
 * keyboard up) scrolls the options, and "Type something" with them, but always keeps these.
 * Only as the last rows: a conversation that merely quotes them stays a conversation.
 */
const dialogBottom = (tail: string[]) => {
  const rows = tail.filter((l) => l.trim()).slice(-4);
  return /^\s*Enter to select\b.*Esc to cancel/.test(rows.at(-1) ?? '') && rows.slice(0, -1).some((l) => /^\s*(?:❯\s*)?\d{1,2}\.\s+Chat about this\s*$/.test(l));
};

/**
 * The questions agy's dialog is asking, from its conversation: what names the question once a
 * short pane has cut the dialog's header off (parseAgyQuestion).
 */
export async function agyAskingFor(config: Config, agent: string, harnessId: string | null | undefined): Promise<AgyAsked[] | null> {
  const feed = config.presets.find((p) => p.id === agent)?.feed;
  if (!harnessId || feed !== 'gemini') return null;
  const file = (await discover().catch(() => [])).find((t) => t.harness === feed && t.harnessId === harnessId)?.file;
  return file ? agyAsking(file) : null;
}

export type HistoryItem = {
  /** Registry id for sessions ah ran, `harness:harnessId` for discovered ones. */
  ref: string;
  kind: 'ended' | 'saved';
  harness: string;
  harnessId: string | null;
  title: string;
  cwd: string;
  project: string;
  /** The Space it was in (as WindowView.space); absent when none. */
  space?: string | null;
  model: string | null;
  at: number;
  pinned: boolean;
  worktree: string | null;
  /** Fork lineage (F36): the title of the session this one was forked from. */
  fork: { parentTitle: string } | null;
  /** Portable lineage: the conversation this one continues (see WindowView.continued). */
  continued: Continued | null;
  /** Moved to another host (server/migrate): the conversation goes on there; this copy stays as it was. */
  moved?: { host: string; uid: string; at: number } | null;
  /** A crash or failure ah is (or could be) recovering from (server/recovery). */
  recovery?: RecoveryView | null;
  /** It didn't end, it was cut off: the tmux server stopped, the host restarted, its window closed mid-turn (server/interruptions). */
  interrupted?: Interrupted | null;
  /** It hasn't ended: it's on its way to another machine of the House, by name (hosts/move.ts). Resume is refused until it's there, or the move failed. */
  moving?: { to: string } | null;
  /** The other host it ran on (see WindowView.host): Resume runs it there. */
  host?: SessionHost | null;
};

const HOME = homedir();

// ---------- git

type Repo = { root: string; main: string; project: string; branch: string | null; worktree: boolean };
const repoCache = new Map<string, { found: { root: string; gitDir: string; main: string } | null; at: number }>();
/** A folder that wasn't a repository is asked again after this: `git init` makes it one. */
const NO_REPO_TTL = 5_000;

function findRepo(dir: string) {
  const hit = repoCache.get(dir);
  // Kept: a repository while its .git is there, and "none" for a few seconds.
  if (hit && (hit.found ? existsSync(join(hit.found.root, '.git')) : Date.now() - hit.at < NO_REPO_TTL)) return hit.found;
  let found: { root: string; gitDir: string; main: string } | null = null;
  for (let cur = dir; cur && cur !== '/'; cur = dirname(cur)) {
    const dotgit = join(cur, '.git');
    if (!existsSync(dotgit)) continue;
    let gitDir = dotgit;
    let main = cur;
    try {
      if (statSync(dotgit).isFile()) {
        // Linked worktree: ".git" is a file pointing at <main>/.git/worktrees/<name>.
        gitDir = resolve(cur, readFileSync(dotgit, 'utf8').replace(/^gitdir:\s*/, '').trim());
        const i = gitDir.indexOf('/.git/worktrees/');
        if (i >= 0) main = gitDir.slice(0, i);
      }
    } catch {}
    found = { root: cur, gitDir, main };
    break;
  }
  repoCache.set(dir, { found, at: Date.now() });
  return found;
}

export function repoInfo(dir: string): Repo | null {
  const r = findRepo(dir);
  if (!r) return null;
  let branch: string | null = null;
  try {
    const head = readFileSync(join(r.gitDir, 'HEAD'), 'utf8').trim();
    branch = head.startsWith('ref: refs/heads/') ? head.slice(16) : head.slice(0, 7);
  } catch {}
  return { root: r.root, main: r.main, project: basename(r.main), branch, worktree: r.main !== r.root };
}

/**
 * Collapses a managed worktree path (`<parent>/.worktrees/<repo>/<slug>[/sub]`) back to its
 * main repository (`<parent>/<repo>`), even after the worktree directory has been deleted.
 */
export function canonicalProjectDir(dir: string): string {
  const m = dir.match(/^(.*)\/\.worktrees\/([^/]+)\/[^/]+(?:\/.*)?$/);
  return m ? `${m[1]}/${m[2]}` : dir;
}

/** Whether nothing is at `p`. A folder this ah may not look into is still there. */
export function folderGone(p: string): boolean {
  if (!isAbsolute(p)) return false;
  try {
    return !statSync(p, { throwIfNoEntry: false });
  } catch {
    return false;
  }
}

export function shortPath(p: string): string {
  return p === HOME ? '~' : p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p;
}

/** Display summary from stored `ah.launch.*` meta: "Opus · Skip permissions". */
export function launchSummary(rec: SessionRecord, preset?: Preset): string | null {
  const modeId = rec.meta['ah.launch.mode'];
  const modelId = rec.meta['ah.launch.model'];
  const effort = rec.meta['ah.launch.effort'];
  const parts: string[] = [];
  if (typeof modelId === 'string') {
    const m = preset?.models?.find((x) => x.id === modelId);
    parts.push(m ? m.name : modelId);
  }
  if (typeof effort === 'string') parts.push(effort);
  if (typeof modeId === 'string') {
    const m = preset?.modes?.find((x) => x.id === modeId);
    parts.push(m ? m.name : modeId);
  }
  return parts.length ? parts.join(' · ') : null;
}

export function projectOf(dir: string): { project: string; projectPath: string } {
  const repo = repoInfo(dir);
  if (repo) {
    // A worktree stands for its main repository, never its ephemeral worktree folder.
    return { project: repo.project, projectPath: shortPath(repo.main) };
  }
  const canonical = canonicalProjectDir(dir);
  if (canonical !== dir) {
    const mainRepo = repoInfo(canonical);
    const path = mainRepo?.main ?? canonical;
    return { project: mainRepo?.project ?? basename(path), projectPath: shortPath(path) };
  }
  // Home is a place, not a folder name: "~" read as a dash in small caps in the sidebar.
  return { project: dir === HOME ? 'Home' : basename(dir), projectPath: shortPath(dir) };
}

// ---------- agent detection

function compileMatchers(presets: Preset[]): Array<[string, RegExp]> {
  return presets
    .filter((p) => p.command)
    .map((p) => [p.id, new RegExp(p.match ?? `^${escape(basename(p.command.split(/\s+/)[0]))}$`)]);
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** What runs a script it's given: the options that take a word of their own, and those after which there's code or nothing instead of a script. */
type Runner = { is: RegExp; takes: RegExp; none: RegExp };
const INTERPRETERS: Runner[] = [
  { is: /^(ba|z|da|fi|k|mk|a)?sh$/, takes: /^([-+]o|--rcfile|--init-file|--init-command)$/, none: /^-[a-zA-Z]*[cs]$/ },
  { is: /^(node(js)?[\d.]*|bun|deno)$/, takes: /^(-r|--require|--import|--(experimental-)?loader|-C|--conditions|--env-file)$/, none: /^(-e|--eval|-p|-pe|--print)$/ },
  { is: /^(python|pypy)[\d.]*$/, takes: /^-[WX]$/, none: /^-[a-zA-Z]*c$/ },
  { is: /^(ruby|perl|php|lua)[\d.]*$/, takes: /^-[Ird]$/, none: /^-[a-zA-Z]*[eE]$/ },
];
/** What runs a program it's given, with that program's own words after it. */
const LAUNCHERS: Runner[] = [
  { is: /^env$/, takes: /^(-u|--unset|-C|--chdir)$/, none: /^$/ },
  { is: /^(sudo|doas)$/, takes: /^(-[ughpCrtTUDR]|--(user|group|host|prompt|chdir|chroot|role|type|other-user|close-from|command-timeout))$/, none: /^(-[lveK]|--(list|validate|edit))$/ },
  { is: /^nice$/, takes: /^(-n|--adjustment)$/, none: /^$/ },
  { is: /^(npx|bunx|uvx)$/, takes: /^(-p|--package|--from|--with)$/, none: /^(-c|--call)$/ },
  // An emulator, or the system's own loader.
  { is: /^(nohup|setsid|rosetta|qemu-[\w-]+|ld-(linux|musl)[\w.-]*)$/, takes: /^$/, none: /^$/ },
];
/** The words from the first that's no option on. */
const past = (r: Runner, words: string[]): string[] => {
  for (let i = 0; i < words.length; i++) {
    if (r.none.test(words[i])) return [];
    if (r.takes.test(words[i])) i++;
    else if (words[i] === '--') return words.slice(i + 1);
    else if (!/^[-+]/.test(words[i])) return words.slice(i);
  }
  return [];
};

/**
 * The names a process goes by, for telling which agent it is: its program, and what it runs when
 * that's an interpreter's script ("node --max-old-space-size=14440 …/bundle/gemini.js", Gemini CLI
 * 0.64; it answers to its name without the extension) or a program it was given ("sudo -u dev
 * claude"). Any other word it was given is only a word: `vim claude` is no agent.
 */
export function processNames(argv: string[]): string[] {
  const exe = basename(argv[0] ?? '');
  const by = exe.replace(/^-/, '');
  const interpreter = INTERPRETERS.find((r) => r.is.test(by));
  if (interpreter) {
    let words = argv.slice(1);
    const module = /^py/.test(by) ? words.findIndex((x) => /^-[a-zA-Z]*m$/.test(x)) : -1;
    // `python -m hermes.cli`, unless a script comes before it: then it's that script's option.
    if (module >= 0 && !past(interpreter, words.slice(0, module)).length) return [exe, ...(words[module + 1] ? [words[module + 1].split('.')[0]] : [])];
    words = past(interpreter, words);
    if (/^(bun|deno)$/.test(by) && /^(run|x)$/.test(words[0] ?? '')) words = past(interpreter, words.slice(1));
    if (!words.length) return [exe];
    const script = basename(words[0]).replace(/^(node|bun|deno)/.test(by) ? /\.[cm]?[jt]s$/ : /$^/, '');
    // npx is itself a script.
    return [exe, ...(LAUNCHERS.some((r) => r.is.test(script)) ? processNames([script, ...words.slice(1)]) : [script])];
  }
  const launcher = LAUNCHERS.find((r) => r.is.test(by));
  if (!launcher) return [exe];
  let words = past(launcher, argv.slice(1));
  while (/^\w+=/.test(words[0] ?? '')) words = past(launcher, words.slice(1));
  // A package by its name, without its scope and its version.
  if (/^(npx|bunx|uvx)$/.test(by) && words[0]) words = [words[0].replace(/(?<=.)@[^/@]*$/, ''), ...words.slice(1)];
  return words.length ? [exe, ...processNames(words)] : [exe];
}

/**
 * A window started as a shell, whose last agent is gone (its prompt is back) and never had a
 * conversation: one typed and left at its first screen, or a command taken for one. It's a shell
 * again, for all that goes by its record (Fork, a session kept away from another machine's shells).
 */
function shellAgain(w: RawWindow, prev: SessionRecord | undefined): boolean {
  return !!prev && !prev.harnessId && (w.agentTag || prev.meta['ah.launchedAs']) === 'shell' && shellPromptCommand(w.command);
}

function detectAgent(w: Pick<RawWindow, 'panePid'>, procs: Awaited<ReturnType<typeof procTree>>, matchers: Array<[string, RegExp]>) {
  // Shell wrappers often exec the agent, replacing the pane's root process.
  for (const proc of descendants(procs, w.panePid, true)) {
    const names = processNames(proc.argv);
    for (const [id, re] of matchers) {
      if (names.some((n) => re.test(n))) return { id, pid: proc.pid, process: processKey(proc) };
    }
  }
  return null;
}

/** How soon (s) after the agent a program under it is still part of its start: what its launcher runs. */
const WITH_ITS_START = 3;
/** Editors and pagers are nobody's launcher: one is over the agent however soon it's opened. (No age for them: a Mac tells starts in whole seconds, so 3.9 s can read as 3, and by a clock that can be set back.) */
const OVER_IT = /^(?:n?vim?|n?vim[.-][\w.-]+|view|r?nano|pico|emacs(?:client)?(?:[.-][\w.-]+)?|helix|hx|micro|kak|joe|jed|mcedit|less|more|most|man)$/;

/**
 * The program an agent has handed its terminal to, by name, and null while the agent itself is in front: the editor it opens
 * for what you write (Ctrl+G in Claude Code, Codex and Gemini CLI), a pager, a shell. It's a child in the agent's own process
 * group, so tmux still names the agent; what tells it from the servers and tools an agent runs is that the terminal is its
 * input and its output. The agent itself may be such a child: under a launcher that goes by its name too, or that ran it as
 * it started. Put aside (Ctrl+Z), it has whatever you run from its shell in front of it, since whenever; that shell at its prompt
 * isn't said here. A command the agent runs in a terminal of its own (Codex, a dev server) isn't over it.
 * One look; throws when that can't tell, which isn't "nobody" (`lookOver`).
 */
export async function programOver(panePid: number, presets: Preset[], tree = procTree(), reads = onTerminal, began = processStarted): Promise<string | null> {
  const procs = await withArgv(await tree, [panePid]);
  if (!procs.size) throw new Error('no list of processes');
  const matchers = compileMatchers(presets);
  const agent = detectAgent({ panePid }, procs, matchers);
  if (!agent) return null;
  const is = matchers.find(([id]) => id === agent.id)![1];
  const its = descendants(procs, panePid, true).find((p) => p.pid === agent.pid);
  const aside = its?.fg === false;
  const under = descendants(procs, aside ? panePid : agent.pid).filter((p) => p.fg && p.tty === its?.tty && !processNames(p.argv).some((n) => is.test(n) || (aside && SHELLS.test(n))));
  const there = await reads(under.map((p) => p.pid));
  if (!there.size) return null;
  for (const p of under.reverse()) {
    if (!there.has(p.pid)) continue;
    const name = processNames(p.argv).at(-1) ?? '';
    if (!aside && !OVER_IT.test(name)) {
      const after = seconds(await began(p.pid)) - seconds(await began(agent.pid));
      if (Number.isNaN(after)) throw new Error('no start time');
      // Before the agent that runs it: the clock was set back.
      if (after >= 0 && after <= WITH_ITS_START) continue;
    }
    return name.replace(/^-|[^\w.+-]/g, '').slice(0, 30) || 'a program';
  }
  return null;
}

/** A look that took longer (ms) may have missed what was opened meanwhile. */
const LATE_LOOK = 300;

/** programOver's `look`, taken again when it failed or came late with nobody: three at most, none begun after 3 s. Throws when the last can't tell either. */
export async function lookOver(look: () => Promise<string | null>): Promise<string | null> {
  const from = performance.now();
  for (let left = 2; ; left--) {
    const t0 = performance.now();
    const last = () => !left || performance.now() - from > 3000;
    try {
      const by = await look();
      if (by !== null || performance.now() - t0 <= LATE_LOOK || last()) return by;
    } catch (err) {
      if (last()) throw err;
    }
  }
}

/** When a process began (procs.ts processStarted), in seconds: the kernel's ticks, a hundred each, or the date `ps` says. */
const seconds = (started: string | undefined) => (/^\d+$/.test(started ?? '') ? Number(started) / 100 : Date.parse(started ?? '') / 1000);

const processKey = (p: Proc) => `${p.pid}:${p.started ?? ''}`;

/**
 * Whether the process an agent was seen as still runs in its window, whatever it's called now: a
 * launcher that ends in `exec node …` stays the same process under another name. One that has
 * become a bare shell is no agent any more.
 */
function stillRuns(w: RawWindow, procs: Awaited<ReturnType<typeof procTree>>, seenAs: unknown): boolean {
  if (!seenAs) return false;
  const proc = descendants(procs, w.panePid, true).find((p) => processKey(p) === seenAs);
  return !!proc && !processNames(proc.argv).every((n) => SHELLS.test(n));
}

// ---------- status

export type StatusInput = {
  now: number;
  activity: number;
  seen: number;
  viewers: number;
  idleAfter: number;
  /** Hook state, only when the hooked agent is still the one running. */
  hook: { state: string; at: number; /** When a turn last ended; none has without it. */ doneAt?: number } | null;
  /** True when a terminal rule says the agent is asking something (non-hooked agents). */
  screenWaiting: boolean;
  /** A question dialog is drawn: unambiguous, so it needs no quiet period. */
  dialog?: boolean;
  /** A live shell command below the agent, even when it prints no output. */
  toolRunning?: boolean;
  /**
   * Precomputed quiet (no new output AND no visible screen change for
   * `idleAfter`). tmux activity alone cannot prove work, because agent TUIs
   * repaint on a timer even while idle at their prompt. When set, it replaces
   * the activity-based check.
   */
  quiet?: boolean;
};

/**
 * Nothing printed for `idleAfter` seconds. tmux's activity is whole seconds (output at 99.9
 * reads 99), so it counts from the end of that second: from its start, a window printing every
 * 100 ms read as quiet for a moment after each second turned, and took a message mid-turn.
 */
export const outputQuiet = (now: number, activity: number, idleAfter: number) => now - (activity + 1) >= idleAfter;

export function computeStatus(s: StatusInput): { status: Status; source: WindowView['statusSource'] } {
  const quiet = s.quiet ?? outputQuiet(s.now, s.activity, s.idleAfter);
  const unread = (t: number) => t > s.seen && s.viewers === 0;
  if (s.hook) {
    const { state, at, doneAt = 0 } = s.hook;
    if (state === 'waiting') return { status: 'waiting', source: 'hook' };
    // An interrupted turn may never send Stop; long silence overrides "working".
    if (state === 'working') return { status: s.toolRunning || s.now - Math.max(s.activity, at) < 30 ? 'busy' : unread(s.activity) ? 'attention' : 'idle', source: 'hook' };
    // A finished turn stays finished: trailing tmux output is the TUI repainting
    // its idle screen, not more work (its next turn opens with a fresh hook).
    if (state === 'done') return { status: unread(at) ? 'attention' : 'idle', source: 'hook' };
    // Started, cleared or resumed: that itself is nothing to read. An answer from before it is.
    if (state === 'idle') return { status: unread(doneAt) ? 'attention' : 'idle', source: 'hook' };
  }
  if (s.dialog || (quiet && s.screenWaiting)) return { status: 'waiting', source: 'screen' };
  if (s.toolRunning) return { status: 'busy', source: 'activity' };
  if (!quiet) return { status: 'busy', source: 'activity' };
  return { status: s.seen > 0 && unread(s.activity) ? 'attention' : 'idle', source: 'activity' };
}

/**
 * A shell under the agent is its turn's tool, unless the agent's footer says it's at its
 * prompt (`turnFooter`, see Preset): then that shell is a background task it left running,
 * and the session would otherwise read as working for as long as the task lives. A screen
 * that couldn't be read says neither: the shells decide.
 */
export function turnToolWork(procs: Awaited<ReturnType<typeof procTree>>, agentPid: number, tail: string[], turnFooter?: RegExp): boolean {
  if (turnFooter && tail.length > 0 && !turnFooter.test(tail.at(-1)!)) return false;
  return hasToolWork(procs, agentPid);
}

/** Tool shells are evidence of work; persistent MCP servers alone are not. */
export function hasToolWork(procs: Awaited<ReturnType<typeof procTree>>, agentPid: number): boolean {
  return descendants(procs, agentPid).some((p) =>
    /^(ba|da|z|fi|k)?sh$/.test(basename(p.argv[0] ?? '')) &&
    p.argv.slice(1).some((a) => /^-[^-]*c/.test(a)),
  );
}

/** Terminal rules (F18): does the bottom of the screen look like a question? */
/** A dangerous mode its agent's footer never names: set by a launch flag, not left by cycling modes. */
export function flagOnlyMode(preset: Pick<Preset, 'modes' | 'modeCycle'> | undefined, mode: unknown): boolean {
  if (typeof mode !== 'string' || !preset?.modeCycle) return false;
  const { detect, unnamed, prompt } = preset.modeCycle;
  return !!preset.modes?.some((m) => m.id === mode && m.dangerous) && !(mode in detect) && unnamed?.mode !== mode && !(prompt && mode in prompt);
}

/**
 * The permission mode an agent's footer says is on ("⏵⏵ accept edits on"), from its
 * bottom lines only, where the conversation above can't put the same words. A footer
 * too narrow to name it (agy's, on a phone) leaves the prompt box's hint, if any.
 */
export function footerMode(tail: string[], detect: Record<string, string>, unnamed?: { mode: string; footer: string }, prompt?: Record<string, string>): string | null {
  const bottom = tail.filter((l) => l.trim()).slice(-8).reverse();
  for (const line of bottom) for (const [id, text] of Object.entries(detect)) if (line.includes(text)) return id;
  if (unnamed && bottom.some((l) => new RegExp(unnamed.footer).test(l))) return unnamed.mode;
  if (prompt) for (const line of bottom) for (const [id, re] of Object.entries(prompt)) if (new RegExp(re).test(line)) return id;
  return null;
}

/** A prompt the terminal rules know is drawn: the question dialog, its review, or a rule over a picker. */
/**
 * Whether a screen has something up that waits for an answer, in an agent without hooks: the one
 * reading a pass and the look right before a key (askingNow) both go by. `drawn` is unmistakable (a dialog,
 * its review, a rule's words over rows to pick); `asks` counts once the screen has gone quiet.
 */
const screenWaits = (tail: string[], rules: RegExp[]) => ({
  drawn: rules.length > 0 && promptDrawn(tail, rules),
  asks: (rules.length > 0 && screenAsks(tail, rules)) || (pickerAtBottom(tail) && !ownBoxUp(tail)),
});
/** A request no hook speaks of is on the screen: read from there, whatever its hook said last. */
const asksUntold = (preset: Pick<Preset, 'id' | 'feed'> | undefined, tail: string[]) => (preset?.feed ?? preset?.id) === 'claude' && (asksHowToResume(tail) || asksModelSwitch(tail)) && !ownBoxUp(tail) && !isQuestionDialog(tail);
/** A question its hook reported has gone from the screen: cancelling it with Esc sends no hook. */
const questionGone = (asked: Ask | null, tail: string[]) => asked?.kind === 'choice' && !asksOverBox(tail) && !isQuestionDialog(tail) && !isQuestionReview(tail) && dialogStyle(tail) !== 'v2';
const promptDrawn = (tail: string[], rules: RegExp[]) => isQuestionDialog(tail) || isQuestionReview(tail) || (screenAsks(tail, rules) && !!parsePicker(tail));

/**
 * Something on the agent's screen takes what's typed as its answer: a message must not go in. Read
 * right before typing (Core.typeInto), for an agent whose hook wouldn't have said so. So does an
 * agent that isn't up yet (a cold start, a busy machine: it hasn't taken the terminal for pastes,
 * or has and drawn nothing): the terminal keeps what's typed, and whatever the agent draws first
 * gets it. Its update offer took the Enter of a session's first message as "Update now", and
 * Codex updated and quit with the message gone.
 */
export async function promptUp(windowId: string, preset: Pick<Preset, 'waitingPatterns'>, o: { new?: boolean; launched?: string } = {}): Promise<boolean> {
  // Whether it's up is asked of a new session only (`o.new`): one that has run for minutes is,
  // however its terminal is set, and its messages must not wait on a flag it never raises.
  const [screen, takes] = await Promise.all([capturePane(windowId, 0).catch(() => null), o.new ? takesPastes(windowId).catch(() => null) : null]);
  // Not read (its window went meanwhile): the paste itself says so.
  if (screen === null) return false;
  const tail = screen.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-TAIL);
  return (o.new && notUp(tail, takes, o.launched)) || !tail.length || menuFoot(tail) >= 0 || pickerAtBottom(tail) || pickerLast(tail) || promptDrawn(tail, (preset.waitingPatterns ?? []).map((s) => new RegExp(s, 'm')));
}

/** agy's question, with nothing on screen that names it: its conversation does (agyAskingFor). */
const unnamed = (tail: string[]) => isAgyQuestion(tail) && !parseQuestionDialog(tail) && !parseAgyQuestion(tail);

/** What its hook's last permission notice asks, and when that was (`@ah-wants`). */
const noticeOf = (wants: string): { ask: Ask; at: number } | null => {
  const [, at, said] = /^(\d+) (.*)$/s.exec(wants) ?? [];
  const ask = parseJson<Ask>(said ?? '');
  return ask && { ask, at: Number(at) };
};
/**
 * A request told before its hook's last word, and still drawn: the main agent goes on while a subagent waits, and what it says is
 * of itself. Null: none is. One its agent asked after that notice isn't it: its own is still to come.
 */
function standing(o: { screen: Screen; agent: string | null; begins: Begins | null; wants: string; told: string }): { ask: Ask; at: number } | null {
  const hook = noticeOf(o.wants);
  const tail = o.screen.lines.slice(-TAIL);
  if (!hook || !leaveStands(tail) || isQuestionDialog(tail) || isQuestionReview(tail)) return null;
  const entry = toldOf(readRequest({ ...o, gate: null, hook, asked: null }).ask)?.entry;
  return entry && Number(entry.split(':')[3]) > hook.at ? null : hook;
}

/** Only Claude Code's hooks tell what is asked; what one left that was killed isn't about the agent that came after it. */
const toldBy = (config: Config, agent: string | null, told: string) => (agent === 'claude' || config.presets.find((p) => p.id === agent)?.feed === 'claude' ? told : '');

/** How many of a screen's last lines tell what its agent is doing: what it asks may begin above them. */
const TAIL = 40;

type Read = { ask: Ask; /** What it asks, without what ah says about it: its clock goes by this. */ asks: Ask; /** Its words with what moves outside of them standing still: its id and its clock go by these. */ still: string; /** Told by a hook: the same read off its screen alone. */ drawn?: () => Read; permission: Permission | null; askId: string | null };

/**
 * What a waiting window asks, and its id: from its screen and what its hook reported, nothing else. `begins`: how what's to
 * be approved shows here that it begins in sight; null where no such way is known, and then it has no yes.
 */
export function readRequest(o: { screen: Screen; agent: string | null; begins: Begins | null; gate: ReturnType<typeof readGate>; hook: { ask: Ask | null; at: number } | null; told?: string; asked: AgyAsked[] | null }): Read {
  const { agent, gate, hook, begins } = o;
  const tail = o.screen.lines.slice(-TAIL);
  // A request to approve is read from its beginning, however tall it is, once its answers are found at the bottom.
  const all = parsePicker(tail) ? o.screen.lines : tail;
  const { told = '' } = o;
  const whole = !!told && drawnWhole(all, o.screen.width, told);
  // Its hook says something needs permission; what, only its screen does (permission.ts).
  const permission = !gate && hook?.ask && asksLeave(hook.ask) && !isQuestionDialog(tail) ? readPermission(all, hook.ask, begins ?? undefined, { width: o.screen.width, said: told }) : null;
  let ask: Ask;
  /** Where it isn't its text to the letter. */
  let still: string | undefined;
  if (gate) {
    ask = {
      kind: 'screen',
      text: gate.text || (gate.gate.kind === 'trust' ? 'Trust this folder?' : 'Sign in'),
      ...(gate.options ? { options: gate.options } : {}),
      gate: gate.gate,
      ...(gate.accept ? { trust: { accept: gate.accept } } : {}),
    };
    // Nothing to approve on a sign-in, and its spinner turns beside its words.
    if (gate.gate.kind !== 'trust') still = steadyGate(ask.text);
  } else if (permission) {
    ({ ask, still } = permission);
  } else if (hook?.ask?.kind === 'choice' && asksOverBox(tail)) {
    // Its question, without a form or rows: they'd be typed into the words in the box.
    ask = { kind: 'choice', text: hook.ask.text };
  } else {
    const prompt = hook ? null : promptAbove(tail);
    ask = prompt ? { kind: 'screen', text: prompt.context, cut: prompt.cut } : (hook!.ask ?? { kind: 'question', text: 'Waiting for your input' });
    still = prompt?.still;
    const review = agent ? v2Review(tail) : null;
    if (review) {
      // Not its questions again: they're answered, and what's left is to send them or not.
      ask = { kind: 'screen', text: review.context, options: review.options, cut: false };
      still = undefined;
    } else if (agent && isQuestionDialog(tail)) {
      // Answered from the questions, never by its first row's digit. The hook's
      // full set answers in one go while the dialog is untouched; otherwise the
      // question on screen is answered on its own, and the next one follows.
      const dialog = parseQuestionDialog(tail) ?? parseAgyQuestion(tail) ?? (isAgyQuestion(tail) ? parseAgyQuestion(tail, o.asked) : null);
      const whole = ask.kind === 'choice' && ask.questions?.length && pickerAtStart(tail.join('\n'), ask.questions) ? ask.questions : undefined;
      ask = { kind: 'choice', text: dialog?.question ?? (ask.kind === 'choice' ? ask.text : 'Asked a question'), ...(whole ? { questions: whole } : {}), ...(dialog ? { dialog } : {}) };
      still = undefined;
    } else if (agent) {
      const picker = parsePicker(all, 8, begins ?? undefined);
      // What the picker is about (the command, a dialog's summary) beats the hook's one-liner.
      if (picker) {
        ask = { ...ask, options: picker.options, text: wholeQuestion(picker.context) || ask.text, cut: picker.cut && !(whole && picker.from !== undefined) };
        still = wholeQuestion(noticeSteady(picker.context.split('\n')).join('\n')) || ask.text;
      }
    }
  }
  // Not all of it is in sight, or ah can't tell, whatever a hook tells of a command that may be another agent's: its
  // answers all stay, for its owner to decide with that said over them. Without answers in sight there's no yes (`approves`).
  const yes = ask.options?.length ? approving(ask.options) : !!permission && !permission.unread;
  // Its id goes by what is asked: whether ah can tell that all of it is there may change while it stands, and it's still the same request, answered once.
  const plain = ask;
  // Nor where its hooks tell, and what they told isn't all there, whatever signs stand in its place (`cut`, tellOf).
  if (!gate && ask.kind !== 'choice' && ask.kind !== 'question') ask = tellOf(ask, all, o.screen.width, hook?.ask ?? null, told);
  // A plan is seldom all on the screen: its yes stays, with a note that part of it may be missing. The owner's alone: anyone
  // else's is refused for `cut` (supervision.ts).
  const plan = !!ask.options?.length && !!begins?.plan?.(parsePicker(all)?.start ?? -1);
  const unseen = yes && !ask.gate && ask.kind !== 'question' && ask.kind !== 'choice' && (!begins || (!!ask.cut && !plan));
  if (unseen) {
    // In a pane too short for its answers, those in sight: no part of its id, which stays as the cursor moves.
    const picker = parsePicker(all);
    const options = picker && (picker.clipped || ask.options?.length) ? answersOf(picker, all) : ask.options;
    // What ah can't tell of is said in words too: installed apps know `cut`, and nothing of `unseen`.
    const doubt = ask.cut ? {} : { kind: ask.kind === 'command' ? ('tool' as const) : ask.kind, text: `${PART_NOTE}\n${ask.text}`, cut: true };
    ask = stillTold(ask, { ...ask, ...doubt, unseen: true, ...(options ? { options } : {}) });
  }
  still ??= plain.text;
  // As it was read before its hook told of it: the same request, in the words its screen has.
  const drawn = hook && (gate || promptAbove(tail)) ? () => readRequest({ ...o, hook: null }) : undefined;
  return { ask, asks: plain, still, ...(drawn ? { drawn } : {}), permission, askId: askFingerprint(plain, hook?.ask?.questions, permission ? hook!.at : undefined, still) };
}

/** What of Approve and Deny a request can be given from outside its terminal. */
export function offered(ask: Ask | null, tail: string[], preset: Pick<Preset, 'approveKeys' | 'denyKeys'> | undefined): { answerable: boolean; denies?: true } {
  if (!ask || ask.kind === 'question' || ask.kind === 'choice' || ask.gate || !preset?.approveKeys?.length) return { answerable: false };
  const words = rowsOf(ask, tail);
  if (approves(tail, words, preset.approveKeys, ask).yes) return { answerable: true };
  return { answerable: false, ...(words.length && onlyDenies(preset.denyKeys) ? { denies: true as const } : {}) };
}

/**
 * The rows of a screen that say what is asked: its words and its answers, the highlighted one as such.
 */
function rowsOf(ask: Ask, drawn: string[]): string[] {
  const bare = (s: string) => s.replace(/[│\s]+/g, '');
  const said = bare([ask.text, ask.dialog?.question ?? ''].join('\n'));
  const answers = bare([...(ask.options ?? []), ...(ask.dialog?.options ?? [])].map((o) => `${o.label}\n${'description' in o ? (o.description ?? '') : ''}`).join('\n'));
  return drawn.filter((l) => {
    const row = bare(l);
    const answer = row.replace(/^[❯›>▶●⟩]?\d{1,2}[.)]?(?:\[[^\]]?\])?/, '').replace(/\(\w\)$/, '');
    return row.length > 1 && (said.includes(row) || (!!answer && answers.includes(answer)));
  });
}

/** A row that is only a rule or a box's top, at the screen's edge: an agent draws its dialogs under one. */
const TOP_EDGE = /^ ?[─━╭┌▔]{3,}/;

/**
 * Where a request stands on its screen, for the look right before a key: every row from its top edge to its foot, the
 * empty ones too. With its top edge out of sight that's from the screen's first row. What stands over it, and an agent
 * at work under it, move without making it another one.
 */
export function requestRows(ask: Ask, begins: Begins | null, shown: Screen, { screen, drawn }: { screen: string; drawn: string[] }): Rows | null {
  const { lines, at } = shown;
  if (!rowsOf(ask, drawn).length) return null;
  const bare = (s: string) => s.replace(/\s+/g, '');
  // A line of the screen is one row or, where the window broke it, more.
  const first: number[] = [];
  let row = 0;
  for (const line of screen.split('\n')) {
    first.push(row);
    for (let left = bare(line).length - bare(drawn[row++] ?? '').length; left > 0 && row < drawn.length; row++) left -= bare(drawn[row]).length;
  }
  const picker = ask.dialog ? null : parsePicker(lines, 8, begins ?? undefined);
  let from = picker?.from === undefined ? 0 : first[at[picker.from]];
  if (!picker && ask.kind === 'choice') {
    const words = bare(ask.dialog?.question ?? ask.questions?.[0]?.question ?? ask.text);
    const says = drawn.findLastIndex((l) => bare(l).length > 1 && words.startsWith(bare(l)));
    from = Math.max(0, drawn.slice(0, Math.max(0, says)).findLastIndex((l) => TOP_EDGE.test(l)));
  }
  const last = drawn.findLastIndex((l) => l.trim());
  const end = picker ? (first[at[picker.end] + 1] ?? drawn.length) - 1 : drawn.findLastIndex((l) => l.trim() && !moves(l));
  let to = Math.max(from, Math.min(end, last));
  while (to < last && !moves(drawn[to + 1])) to++;
  while (!drawn[to].trim() && to > from) to--;
  return { from, to };
}

/** What a short window has scrolled off its top, but for what a setup printed there. */
const scrolledUp = async (windowId: string, setup: readonly string[]): Promise<string[]> => {
  const { text, over } = await captureHistory(windowId, 40).catch(() => ({ text: '', over: null }));
  return setup.length ? underSetup(withOver(screenLines(text), over), setup).lines : text.split('\n');
};

export type AskingNow = { screen: string; lines: string[]; askId: string | null; /** The same as `askId`, but for what only agy's conversation says of it: ah may have found that since. */ unnamedId: string | null; ask: Ask | null; /** What its hook reported. */ hook: Ask | null; /** The screen as drawn and the hook's report as tmux has them, and where on it the request stands. Null: none of it does. */ drawn: string[]; report: string[]; rows: Rows | null; /** The rows that say what is asked. */ words: string[] };

/**
 * What a window asks at this moment, read as a pass reads it (its `askId` compares), for a key about to
 * be typed: the screen and the hook's report come in one answer from tmux, and nothing waits after it.
 * `ask` null: it isn't waiting on anything any more.
 */
export async function askingNow(w: Pick<WindowView, 'id' | 'agent' | 'harnessId' | 'ask'>, config: Config): Promise<AskingNow> {
  const preset = config.presets.find((p) => p.id === w.agent);
  const asked = preset?.questions === 'agy' && w.ask?.kind === 'choice' ? await agyAskingFor(config, preset.id, w.harnessId) : null;
  const its = setupSaidNow(w.id);
  const above = w.ask?.gate ? await scrolledUp(w.id, its) : [];
  const { screen, over, width, drawn, report, hook: said } = await captureAsking(w.id);
  const shown = underSetup(withOver(screenLines(screen, Infinity, width), over), its);
  const lines = shown.lines.slice(-TAIL);
  const begins = beginsOn(preset, shown);
  const untold = asksUntold(preset, lines);
  const hook = !untold && said.state && said.state !== 'ended' && said.harness === w.agent && !hookOnlyEnds(w.agent) ? { ask: parseJson<Ask>(said.ask), at: said.at } : null;
  const told = toldBy(config, w.agent, said.told);
  const stands = hook && said.state !== 'waiting' ? standing({ screen: shown, agent: w.agent, begins, wants: said.wants, told }) : null;
  if (hook && stands) Object.assign(hook, stands);
  const gate = preset ? readGate(lines, compileGates(preset), above, { hooked: !!hook }) : null;
  const rules = (preset?.waitingPatterns ?? []).map((p) => new RegExp(p, 'm'));
  const shows = hook ? null : screenWaits(lines, rules);
  const waits = gate || untold || (hook ? !!stands || (said.state === 'waiting' && !questionGone(hook.ask, lines)) : shows!.drawn || shows!.asks);
  const request = waits ? readRequest({ screen: shown, agent: w.agent, begins, gate, hook, told, asked }) : null;
  return { screen, lines, askId: request?.askId ?? null, unnamedId: asked && request ? readRequest({ screen: shown, agent: w.agent, begins, gate, hook, told, asked: null }).askId : null, ask: request?.ask ?? null, hook: hook?.ask ?? null, drawn, report, rows: request ? requestRows(request.ask, begins, shown, { screen, drawn }) : null, words: request ? rowsOf(request.ask, drawn) : [] };
}

/** Which question keys go to: its words, and how many of the numbered rows are its options (the next is for words of your own). */
export type Asked = { question: string; options: number };

const NUMBERED = /^\s*(?:[↑↓]\s*)?(?:[❯›>]\s*)?(\d{1,2})\.\s+(?:\[[^\]]?\]\s+)?(.*)$/;
/** A row's own words: without the box of a preview drawn beside them. */
const besides = (l: string) => l.split(/\s{2,}|[┌│└]/)[0].trim();

/**
 * The question's own rows on a screen: its words, and its options by their number, whatever is ticked or
 * highlighted. In a pane too short for its words, its options say which it is. Null: it isn't there.
 */
function questionRows(drawn: string[], q: Asked): { rows: string[]; words: string; options: Map<number, string> } | null {
  const bare = (s: string) => s.replace(/[│\s]+/g, '');
  const whole = bare(q.question);
  // agy counts its questions in front of their words.
  const said = (l: string) => bare(l.replace(/^\s*Question \d+\/\d+:/, ''));
  const isWords = (l: string) => !NUMBERED.test(l) && said(l).length > 1 && whole.includes(said(l));
  // The last place that says it, its rows together: the conversation above may quote it.
  const end = drawn.findLastIndex(isWords);
  const words = end < 0 ? [] : drawn.slice(drawn.findLastIndex((l, i) => i < end && !isWords(l)) + 1, end + 1);
  const options = new Map<number, string>();
  const rows = [...words];
  for (const l of drawn.slice(end + 1)) {
    const m = NUMBERED.exec(l);
    if (!m || Number(m[1]) > q.options) continue;
    options.set(Number(m[1]), besides(m[2]));
    rows.push(l);
  }
  return rows.length ? { rows, words: words.map(said).join(''), options } : null;
}

/**
 * The rows a further key of an answer holds on to: those of its question, as they were when its first key
 * went in (`first`) but for the ticks and the cursor. Null: another request, or none, stands there now.
 */
export function stillAsked(first: AskingNow, now: AskingNow, q: Asked): string[] | null {
  const report = ({ hook }: AskingNow) => (hook?.kind === 'choice' ? JSON.stringify(hook) : null);
  const writing = agyWriting(now.drawn);
  if ((now.ask?.kind !== first.ask?.kind && !writing.length) || report(first) !== report(now)) return null;
  const [was, is] = [questionRows(first.drawn, q), questionRows(now.drawn, q)];
  // A short pane shows agy's line for your words and none of the rest.
  if (writing.length && !is?.words && !is?.options.size) return writing;
  if (!was || !is || was.words !== is.words) return null;
  if (!was.words && ![...is.options.keys()].some((n) => was.options.has(n))) return null;
  for (const [n, label] of is.options) if (was.options.has(n) && was.options.get(n) !== label) return null;
  return is.rows;
}

/**
 * The row for words of your own, the one after the question's options, once it's open: Claude Code highlights it as the key for it
 * lands, in every pane ah has recorded (2.1.358, down to 49x9). Typed before that, words go to the list: a digit there picks a row.
 * `rows`: the question's own (stillAsked), which it stands under, its number in the column of the options'; a description or the
 * conversation above may hold such a row too. A low pane scrolls the options away by then: their column is known from `first`,
 * the screen as the answer began, or not at all. Null: it isn't open, as far as can be seen.
 */
export function fieldOpen(first: string[], drawn: string[], rows: string[], q: Asked): string | null {
  const numbered = (l: string) => ({ n: Number(NUMBERED.exec(`${l} `)?.[1]), at: l.search(/\d/) });
  const columns = [...rows, ...(questionRows(first, q)?.rows ?? [])].map(numbered).filter(({ n }) => n >= 1 && n <= q.options).map(({ at }) => at);
  return drawn.slice(drawn.lastIndexOf(rows.at(-1)!) + 1).find((l) => {
    const { n, at } = numbered(l);
    return /^\s*(?:[↑↓]\s*)?❯/.test(l) && n === q.options + 1 && (!columns.length || columns.includes(at));
  }) ?? null;
}

/** How much of a long text's end has to stand there, when a short pane has scrolled its start away. */
const TYPED_END = 24;
/** The rows the words just typed stand in, new since `before`: the question and its options may say the same. Null: they aren't there. */
export function typedRows(before: string[], now: string[], text: string): string[] | null {
  const bare = (s: string) => s.replace(/[│\s]+/g, '');
  const old = new Set(before);
  const from: number[] = [];
  let all = '';
  now.forEach((l, i) => { const b = bare(l); all += b; for (const _ of b) from.push(i); });
  const chars = [...all].length === from.length ? [...all] : [];
  for (const want of [...new Set([bare(text), [...bare(text)].slice(-TYPED_END).join('')])].map((w) => [...w])) {
    if (!want.length) continue;
    for (let at = chars.length - want.length; at >= 0; at--) {
      if (!want.every((c, i) => chars[at + i] === c)) continue;
      const rows = [...new Set(from.slice(at, at + want.length))].map((i) => now[i]);
      if (rows.some((l) => !old.has(l))) return rows;
    }
  }
  return null;
}

/** A dialog is up in an agent whose hook hasn't said so yet: the last thing on its screen, in its input box's place. `preset`: also one that only a message's Enter would be held for (takesEnter). */
export async function requestUp(windowId: string, preset?: Pick<Preset, 'waitingPatterns'>): Promise<boolean> {
  const tail = (await capturePane(windowId, 0).catch(() => '')).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40);
  return (pickerLast(tail) && !inputBoxUp(tail)) || (!!preset && takesEnter(tail, preset));
}

export type MessageBlock = 'list' | 'maybe' | 'covered' | 'unread' | null;

/**
 * What stands in the way of a message, from a single look at the pane, `width` columns wide. Claude Code can report idle for
 * minutes with its box covered and no picker to recognise. `covered`: no box, and what lies there is a view of its own. `unread`:
 * neither is known. That's no proof of either, so it only holds a message for a while (queue.ts UNREAD_SECONDS): a box drawn in a
 * way ah has never seen would hold it for ever. Other agents can be line readers.
 */
export function messageBlock({ text: screen, width }: { text: string; width: number }, preset: Pick<Preset, 'waitingPatterns' | 'feed' | 'midTurnInput'>): MessageBlock {
  const lines = screen.replace(/\n$/, '').split('\n').map((l) => l.trimEnd());
  const tail = lines.filter((l) => l.trim()).slice(-40);
  if (takesEnter(tail, preset)) return 'list';
  const boxless = preset.feed === 'claude' && preset.midTurnInput && !ownBoxUp(lines) && !boxDrawn(lines, width);
  // Send Now can override a possible picker only where the agent can take a message.
  if (mayBeAsking(lines)) return boxless ? 'list' : 'maybe';
  return !boxless ? null : viewOpen(lines, width) ? 'covered' : 'unread';
}

/** Its screen may be asking something, in a way ah doesn't know (mayBeAsking). */
export async function mayAsk(windowId: string): Promise<boolean> {
  return mayBeAsking((await capturePane(windowId, 0).catch(() => '')).split('\n').map((l) => l.trimEnd()));
}

/** A window's screen, to tell whether it's still the same: its words. Not its numbers, nor what turns by itself (a clock, a spinner). */
export async function screenWords(windowId: string): Promise<string> {
  return steady((await capturePane(windowId, 0)).split('\n').map((l) => l.trimEnd()).filter(Boolean).join('\n')).replace(/\d+/g, '0');
}

/**
 * Words typed by somebody who couldn't see the screen may go in, as a paste: an agent's own input box is up, or a shell waits
 * for a command. Asked this way round, as a request is drawn in many ways (a phone's width folds its last rows, Grok's has no
 * numbers), and one not known for one must not get a "1". Any other program, and a screen that can't be read, take none.
 */
export async function takesWords(windowId: string): Promise<boolean> {
  const tail = (await capturePane(windowId, 0)).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40);
  const pastes = await takesPastes(windowId);
  if (ownBoxUp(tail)) return pastes !== false;
  // A shell asks for pastes in brackets only at its prompt: not while its own `read` waits for a "y".
  return pastes === true && !!tail.length && !pickerLast(tail) && shellPromptCommand(basename(await paneCommand(windowId)));
}

/** What stands in front of what's typed, in a field that says nothing else or shows words of its own there ("› Ask Codex to do anything"); and a border it may have on both sides. */
const FIELD_SIGN = /^\s*(?:[│┃|]\s*)?[❯›>](?=\s|$)/;
const SIDES = /^\s*[│┃|]|[│┃|]\s*$/g;

/**
 * An agent's screen without `text` in its field, where ah knows no input box of its: the field is where it stood on `before`, the
 * screen right before the text went in, and holds the text from its beginning to its end, one row after another. It's that one by
 * the rows over it or the one under it, or by the message's own first words, where those aren't what a request may say itself.
 * Anything else stays: a request drawn there may have every word of a message that passes one on. Null: the field isn't found.
 */
export function withoutField(tail: string[], before: string[], text: string): string[] | null {
  const bare = (s: string) => s.replace(/\s+/g, '');
  // A picture's path becomes "[Image #1]" there.
  const said = bare(text);
  const pictured = bare((imagePieces(text) ?? []).map((p) => (p.images ? '[Image #]'.repeat(p.images) : p.text)).join(''));
  if (!said) return null;
  const opening = text.trim().split('\n')[0]!.trim();
  const itsOwn = !/^\d{1,2}[.)]|[?？]$/.test(opening) && !(parsePicker(tail)?.options ?? []).some((o) => bare(o.label).startsWith(bare(opening)) || bare(opening).startsWith(bare(o.label)));
  for (const [i, row] of tail.entries()) for (const [k, was] of before.entries()) for (const label of new Set([was, FIELD_SIGN.exec(was)?.[0] ?? was])) {
    const inner = /^\s*[│┃|]/.test(label) ? (l: string) => bare(l.replace(SIDES, '')) : bare;
    const [sign, first] = [inner(label), inner(row)];
    if (!bare(label) || !first.startsWith(sign)) continue;
    for (const words of new Set([said, pictured])) {
      const at = (end: number) => tail.slice(i, end).map(inner).join('').slice(sign.length).replace(/\[Image#\d+\]/g, words === said ? '$&' : '[Image#]');
      let end = i + 1;
      if (!words || !at(end) || !words.startsWith(at(end))) continue;
      while (at(end).length < words.length && end < tail.length && words.startsWith(at(end + 1))) end++;
      if (at(end) !== words) continue;
      const over = i > 0 && k > 0 && tail[i - 1] === before[k - 1] && (k < 2 || i < 2 ? i === k : tail[i - 2] === before[k - 2]);
      if (over || (!!tail[end] && tail[end] === before[k + 1]) || (itsOwn && FIELD_SIGN.test(label))) return tail.toSpliced(i, end - i);
    }
  }
  return null;
}

/**
 * An agent's screen asks something that an Enter would answer: for the moment before a message's (tmux.ts, pressEnter).
 * The message may stand in its field by now and say anything ("Do you want to …", a list): there, and nowhere else, its words
 * aren't the agent's asking. Where they stand can't be told: then they are, and the message waits.
 */
export function takesEnter(tail: string[], preset: Pick<Preset, 'waitingPatterns'>, text = '', before: string[] = []): boolean {
  if (inputBoxUp(tail)) return false;
  const rest = (withoutField(tail, before, text) ?? tail).slice(-40);
  return menuFoot(rest) >= 0 || pickerLast(rest) || pickerAtBottom(rest) || screenAsks(rest, (preset.waitingPatterns ?? []).map((s) => new RegExp(s, 'm')));
}

/**
 * A new agent hasn't drawn yet: it hasn't asked for pastes in brackets (`takes`: what tmux says,
 * null before tmux 3.7, which can't), or the line that started it (`launched`, typed into the
 * window's shell) is still the last thing on its screen.
 */
export function notUp(tail: string[], takes: boolean | null, launched?: string): boolean {
  return takes === false || (!!launched?.trim() && endsWithLine(tail, launched));
}

/**
 * How long an agent ah started may take to draw anything before it's taken to be up (seconds). Short:
 * one that never prints until it's spoken to (`cat`) gets its first message only after it.
 */
const DRAW_WAIT = 8;

const bare = (x: string) => x.replace(/\s+/g, '');

/**
 * The screen ends with the line that started the agent (`launched`), however the window wrapped it. Typed
 * before the shell was ready, it's drawn again at the prompt; where that prompt just filled a row, bash
 * leaves the line's last letter in one cell of it ("…/fixtureb …6e1b" for "…/fixtures …6e1b"). So one
 * letter may be wrong, and only by being that one.
 */
function endsWithLine(tail: string[], launched: string): boolean {
  const text = bare(tail.join(''));
  const line = launched.trim();
  for (let i = line.length - 1, after = ''; i >= 0 && text.endsWith(after); i--) {
    if (text.endsWith(line.at(-1) + after) && text.slice(0, -1 - after.length).endsWith(bare(line.slice(0, i)))) return true;
    after = line[i].trim() + after;
  }
  return false;
}

/**
 * Nothing of the agent's own on its screen yet: it's empty, or ends with the line that started it
 * (`launched`). Loading isn't idle: read by output alone, a slow start was idle after `idleAfter`
 * seconds and working as it drew, with nobody having asked anything.
 */
export function undrawn(tail: string[], launched: string): boolean {
  return !tail.some((l) => l.trim()) || endsWithLine(tail, launched);
}

export function screenAsks(lines: string[], patterns: RegExp[]): boolean {
  // Its words over the agent's input box are in the conversation (a message about another session's request).
  if (ownBoxUp(lines)) return false;
  const shown = lines.filter((l) => l.trim());
  const tail = shown.slice(-12).join('\n');
  if (patterns.some((re) => re.test(tail))) return true;
  // A picker a narrow window (a phone) wrapped pushes its question above those lines:
  // when one is at the bottom, what it is about is read from just above its rows.
  const picker = parsePicker(shown);
  return !!picker && shown.length - 1 - picker.end <= 6 && patterns.some((re) => re.test(picker.context));
}

/**
 * When the screen's visible text last changed, per window. tmux activity alone
 * cannot prove work: agent TUIs repaint on a timer while idle at their prompt,
 * so a finished session keeps looking "recent". A screen whose text has not
 * changed for `idleAfter` is quiet even while its activity ticks.
 */
const contentClock = new Map<string, { text: string; at: number }>();
/** When each busy window continuously entered `busy` (epoch seconds), for stall detection. */
const busyClock = new Map<string, number>();
/** By window: what was told (`RawWindow.told`) as a request was last seen drawn, and which of those told it was. */
const drawnTold = new Map<string, { said: string; entry?: string }>();
/** Since when its input box stands there with nothing over it. */
const boxSince = new Map<string, number>();
/** When a window's request was last seen to stand, while its notice is kept (`standing`). */
const stoodAt = new Map<string, number>();

export function trackContent(prev: { text: string; at: number } | undefined, text: string, activity: number, now: number): { text: string; at: number } {
  // tmux's whole seconds: from the end of that one, as in `outputQuiet`. From its start, an agent still
  // drawing read as idle when a second turned, and its first message was typed into it before its prompt.
  if (!prev) return { text, at: Math.min(activity + 1, now) };
  if (prev.text === text) return prev;
  return { text, at: now };
}

const SHELLS = /^-?(bash|zsh|fish|sh|dash|ksh|mksh|tcsh|nu|xonsh|elvish)$/;
/** A pane's foreground command is a shell's own (it has its prompt, or a builtin of its). */
export const shellPromptCommand = (command: string) => SHELLS.test(command);

/**
 * Is the pane's shell sitting at its prompt? It is when it holds the
 * terminal's foreground and runs no script (`bash -c …` is a program, not a
 * prompt). Without a process table (not Linux), a quiet shell counts as idle.
 */
export function atShellPrompt(command: string, procs: Awaited<ReturnType<typeof procTree>>, panePid: number, quiet: boolean): boolean {
  if (!SHELLS.test(command)) return false;
  const root = descendants(procs, panePid, true).find((p) => p.pid === panePid);
  if (!root || root.fg === undefined) return quiet;
  return root.fg && !root.argv.slice(1).some((a) => /^-\w*c\w*$/.test(a));
}

/**
 * A shell's command that is still running stays working between the lines it prints, for
 * three quiet periods: one printing every few seconds otherwise flipped between working
 * and new output each tick, its row hopping between Inbox sections. Back at its prompt,
 * a shell is idle on the usual quiet period.
 */
export function commandBusy(atPrompt: boolean, now: number, activity: number, idleAfter: number): boolean {
  return !atPrompt && now - activity < idleAfter * 3;
}

/**
 * A shell's one-liner: its latest output while a command runs, or, at the
 * prompt, the command it last ran ("$ git status") — never the prompt itself.
 * The previous prompt line carries what was typed at it; a prompt that changed
 * since (a new git state, a clock) matches by its first word and final symbol.
 */
export function shellDetail(lines: string[], atPrompt: boolean): string | null {
  if (!lines.length) return null;
  const prompt = lines[lines.length - 1].trim();
  if (!atPrompt) return clip(prompt);
  const first = prompt.split(/\s+/)[0];
  const symbol = prompt.split(/\s+/).pop()!;
  for (let i = lines.length - 2; i >= 0; i--) {
    const line = lines[i].trim();
    let typed: string | null = null;
    if (line.startsWith(`${prompt} `)) typed = line.slice(prompt.length);
    else if (prompt.includes(' ') && line.startsWith(`${first} `)) {
      const at = line.indexOf(` ${symbol} `);
      if (at >= 0) typed = line.slice(at + symbol.length + 2);
    }
    if (typed?.trim()) return clip(`$ ${typed.trim()}`);
  }
  return null;
}

/**
 * The scrollback a shell's last command is looked for in. Kept apart from
 * screenTail on purpose: status reads only the visible screen, so an old
 * prompt in the scrollback can never make a session look like it needs you.
 */
const promptScroll = stillScreen((windowId) => captureScreen(windowId, 200));

/**
 * A window's non-empty lines, captured again only when it printed something since. Its activity
 * has one-second resolution: a capture asked for in the same second as the last output may have
 * missed the rest of it, so it is only kept once it was asked for later. Asked for, not answered:
 * on a busy machine the answer took a second, a question drawn meanwhile was missed, and nothing
 * printed after it to have the screen read again. Nor is one kept from before its window had this `width`: its rules are read by it.
 */
export function stillScreen(capture: (windowId: string) => Promise<string | { text: string; width: number; /** Not null once a setup's line has been typed there. */ over?: Over | null; /** What its agent's hooks had told as the screen stood so. */ told?: string }>, last = Infinity) {
  const kept = new Map<string, { activity: number; asked: number; told?: string } & Left>();
  const read = async (windowId: string, activity: number, wide?: number): Promise<string[]> => {
    const hit = kept.get(windowId);
    if (hit?.activity === activity && (!wide || hit.width === wide) && hit.asked > activity + 1) return hit.lines.slice(-last);
    const asked = Date.now() / 1000;
    const said = await capture(windowId).catch(() => null);
    // tmux didn't answer: nothing is known of the screen, so nothing is kept of it.
    if (said === null) return [];
    const { text, width, over, told } = typeof said === 'string' ? { text: said, width: 0 } : said;
    // All of it is kept: a request may be taller than the lines that tell whether there is one.
    const screen = screenLines(text, Infinity, width);
    kept.set(windowId, withOver({ activity, asked, told, ...screen }, over));
    return screen.lines.slice(-last);
  };
  return Object.assign(read, { kept });
}

/**
 * The bottom of its visible screen. More than screenAsks reads: a permission prompt's options
 * sit under its preview, and a question dialog with descriptions runs to ~30 lines.
 */
const screenTail = stillScreen(captureScreen, TAIL);

function parseJson<T>(s: string): T | null {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

const clip = (s: string, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// ---------- windows

/**
 * `launching`: sessions whose window tmux is opening (core.launch). It's theirs from its first
 * moment, but has no record yet: it's left out of a pass until it has.
 * `launchLine`: the line ah typed to start each window's agent.
 */
/**
 * One read of tmux into windows at a time. Reading registers what it finds — a window
 * without a uid gets one, the registry learns who's live and who ended — so two reads
 * overlapping (a pass, and Send now or an answer reading inside the input lock) could
 * give one new window two uids and end the record of whichever lost. Callers queue;
 * each gets a read that started after the one before it finished. (Never called with
 * the input lock's waits inside it, so queueing here can't hold that lock up.)
 */
let reading: Promise<unknown> = Promise.resolve();
/** The tmux server whose windows the registry has: the last finished read's (its pid; 0 before the first). */
let lastRead = 0;

/** The agent has answered since the usage-limit notice on its screen, first seen at `at`: it isn't at that limit any more (RecoveryEngine.answeredAfter). */
type WentOn = (uid: string, notice: string, at: number) => Promise<boolean>;

export function buildWindows(config: Config, viewerMap: Map<string, string[]>, registry: Registry, launching: ReadonlySet<string> = new Set(), launchLine: ReadonlyMap<string, string> = new Map(), wentOn: WentOn = async () => false): Promise<WindowView[]> {
  const run = reading.then(() => readWindows(config, viewerMap, registry, launching, launchLine, wentOn));
  reading = run.catch(() => {});
  return run;
}

async function readWindows(config: Config, viewerMap: Map<string, string[]>, registry: Registry, launching: ReadonlySet<string>, launchLine: ReadonlyMap<string, string>, wentOn: WentOn): Promise<WindowView[]> {
  const [raw, tree] = await Promise.all([listWindows(), procTree()]);
  const server = serverSeen().pid;
  const sameServer = server > 0 && server === lastRead;
  const procs = await withArgv(tree, raw.map((w) => w.panePid));
  const forkCounts = new Map<string, number>();
  for (const r of registry.all()) {
    const f = forkMetaOf(r);
    if (f) forkCounts.set(f.parentUid, (forkCounts.get(f.parentUid) ?? 0) + 1);
  }
  const matchers = compileMatchers(config.presets);
  const waitingRules = new Map(config.presets.map((p) => [p.id, (p.waitingPatterns ?? []).map((s) => new RegExp(s, 'm'))]));
  const gateRules = new Map(config.presets.map((p) => [p.id, compileGates(p)]));
  const turnFooters = new Map(config.presets.flatMap((p) => (p.turnFooter ? [[p.id, new RegExp(p.turnFooter)] as const] : [])));
  const now = Date.now() / 1000;
  const alive = new Set<string>();
  const waitingEpisodes = new Set<string>();

  const views = await Promise.all(
    raw.map(async (w): Promise<WindowView | null> => {
      if (w.session.startsWith(TERMINAL_PREFIX)) return null;
      const devices = viewerMap.get(w.windowId) ?? [];
      const viewers = devices.length;
      // Anything printed while someone is looking counts as read.
      let seen = w.seen;
      if (viewers > 0 && w.activity > seen) {
        seen = w.activity;
        await setWindowOption(w.windowId, '@ah-seen', String(seen)).catch(() => {});
      }

      const detected = detectAgent(w, procs, matchers);
      const agent = detected?.id ?? null;
      // Hook state is trusted only while that agent is still running in the window.
      const reported = !!w.hookState && w.hookState !== 'ended' && agent === w.harness;
      // One that says only when a turn ended (Codex's) says nothing of the turn after it, nor that
      // it asks: the screen is read for those as it is for an agent without hooks.
      const onlyEnds = hookOnlyEnds(agent);
      const before = screenTail.kept.get(w.windowId);
      const drawn = await screenTail(w.windowId, w.activity, w.width);
      // A request told of and drawn since the windows were listed would stand there with nothing told of it, as if its
      // agent's hooks couldn't: a screen read now comes with what was told by then. One kept from before is the older of the two.
      const read = screenTail.kept.get(w.windowId);
      if (read && read !== before && read.told !== undefined) w.told = read.told;
      // Without what a setup printed there: that's nobody's to have but who opens the window.
      let said = await setupSaid(w);
      // Its line went in since the windows were listed.
      const meanwhile = (of: typeof screenTail) => !w.setUp && !!of.kept.get(w.windowId)?.over;
      if (meanwhile(screenTail)) said = null;
      const shown = said ? underSetup(screenTail.kept.get(w.windowId) ?? { lines: drawn, at: [], width: 0 }, said) : { lines: [], at: [], width: 0 };
      const tail = said && !said.length ? drawn : shown.lines.slice(-TAIL);
      const untold = asksUntold(config.presets.find((p) => p.id === agent), tail);
      const hooked = reported && !onlyEnds && !untold;
      // A repaint without a visible change is not work: the clock advances only
      // when the text does, so an idle TUI's timer repaints go quiet on time.
      const content = trackContent(contentClock.get(w.windowId), drawn.join('\n'), w.activity, now);
      contentClock.set(w.windowId, content);
      const quiet = outputQuiet(now, w.activity, config.idleAfter) || now - content.at >= config.idleAfter;
      let hookAsk = hooked ? parseJson<Ask>(w.hookAsk) : null;
      let hookAt = w.hookAt;
      // A question recorded at PreToolUse counts as waiting only while its dialog is
      // drawn: cancelling it with Esc sends no hook, and must not leave "needs you" stuck.
      let hookState = w.hookState;
      // A 2.1.346 footer at the bottom is enough here: the hook already says a question is up,
      // and Esc takes the footer away with the dialog.
      if (hooked && hookState === 'waiting' && questionGone(hookAsk, tail)) hookState = 'working';
      const begins = beginsOn(config.presets.find((p) => p.id === agent), shown);
      if (hooked && w.wants) {
        let stands = hookState === 'waiting' ? null : standing({ screen: shown, agent, begins, wants: w.wants, told: toldBy(config, agent, w.told) });
        if (stands || (hookState === 'waiting' && hookAsk?.kind !== 'choice')) stoodAt.set(w.windowId, now);
        // Neither it nor the box that comes after it: its screen is being drawn again.
        else if (now - (stoodAt.get(w.windowId) ?? 0) < 2 && !inputBoxUp(tail) && !parsePicker(tail)) stands = noticeOf(w.wants);
        if (stands) [hookState, hookAsk, hookAt] = ['waiting', stands.ask, stands.at];
      }
      // Words in its box as it came: it's drawn over them, and waits like any other.
      const overBox = hooked && hookState === 'waiting' && asksOverBox(tail);
      // A permission prompt ends without a word: a yes to a subagent's is heard only from the
      // subagent (whose events aren't the session's), a no to anyone's from nobody. The screen says
      // so, and only by proof: the agent's input box, where the dialog was, a moment after the hook
      // spoke. A dialog that can't be read is still one. Quiet proves nothing either way:
      // a subagent at work moves the footer every second.
      const boxed = hooked && hookState === 'waiting' && (hookAsk?.kind === 'tool' || hookAsk?.kind === 'command') && !overBox && inputBoxUp(tail);
      if (boxed && now - hookAt >= 1) hookState = !quiet && tail.some((l) => PROGRESS_ROW.test(l)) ? 'working' : 'done';
      const rules = agent ? (waitingRules.get(agent) ?? []) : [];
      // A screen in front of the prompt (trust, sign-in, setup) is read hooks or not:
      // an agent's hooks don't run before its folder is trusted or it's signed in.
      const gates = gateRules.get(agent ?? '') ?? { rules: [] };
      let gate = agent ? readGate(tail, gates, [], { hooked }) : null;
      // A short window (a phone's keyboard up, the card under it) may have scrolled the
      // sign-in's link off the screen, leaving its footer: the scrollback has it.
      if (agent && !gate && mayHaveScrolled(tail)) gate = readGate(tail, gates, await scrolledUp(w.windowId, said ?? []), { hooked });
      // Before there's an agent, its checkout's setup may wait for you.
      gate ??= setupGate(registry.get(w.uid)?.meta['ah.setup'], w.settingUp);
      // Any other picker drawn at the bottom of a hookless agent's screen is a question
      // too (an update offer, a first-run choice): its rules may not know it, and a
      // message typed into it would be lost the same way.
      const waits = !hooked && !!agent ? screenWaits(tail, rules) : null;
      const asks = !!waits?.asks && quiet;
      // A prompt the hook reports is a free test of the screen rules hookless sessions use
      // (server/audit.ts). Its first moments are skipped: the TUI may not have drawn it yet.
      // One over the agent's box is left out: there those rules take the box for proof that nothing asks.
      if (hooked && agent && hookState === 'waiting' && !overBox && now - hookAt >= 1.5) {
        const key = `${w.windowId}:${hookAt}`;
        const sees = rules.length > 0 && (isQuestionDialog(tail) || isQuestionReview(tail) || (screenAsks(tail, rules) && !!parsePicker(tail)) || (quiet && screenAsks(tail, rules)));
        screenAudit.observe(key, agent, sees, hookAsk?.kind ?? 'prompt', tail.join('\n'));
        waitingEpisodes.add(key);
      }
      // A drawn picker is unambiguous, so it needs no quiet period (Claude redraws
      // a permission prompt every second, which would otherwise read as working):
      // the question dialog, its review step, or a prompt rule over a numbered picker.
      const dialog = !!gate || untold || !!waits?.drawn;
      const inTurn = onlyEnds && turnRowShows(tail, now - content.at);
      // Started and still loading: working, as the start of a turn is. Its hooks, once they speak, know better.
      const line = agent && !reported && now - w.createdAt < DRAW_WAIT ? launchLine.get(w.windowId) : undefined;
      const loading = line !== undefined && undrawn(tail, line);
      const { status, source } = computeStatus({
        now,
        activity: w.activity,
        seen,
        viewers,
        idleAfter: config.idleAfter,
        quiet,
        hook: reported && !gate && !untold && !(onlyEnds && (dialog || asks || inTurn)) ? { state: hookState, at: hookAt, doneAt: w.doneAt } : null,
        screenWaiting: asks,
        dialog,
        // Codex's own row says whether a turn runs; a shell under it without one is a background
        // terminal the turn left (its interrupted turns report no end).
        toolRunning: loading || w.settingUp > 0 || (onlyEnds && tail.length > 0 ? inTurn : detected ? turnToolWork(procs, detected.pid, tail, hooked ? undefined : turnFooters.get(detected.id)) : commandBusy(atShellPrompt(w.command, procs, w.panePid, quiet), now, w.activity, config.idleAfter)),
      });

      // Register every window, shells included (F3).
      let uid = w.uid;
      if (uid && launching.has(uid)) {
        // One that goes on in a new window hasn't ended while that is opened.
        alive.add(uid);
        return null;
      }
      if (!uid) {
        // One a running session is in keeps that session's uid: a new one would end the session,
        // and its conversation and queue with it.
        uid = registry.inWindow(w, sameServer) ?? registry.freshId();
        await setWindowOption(w.windowId, '@ah-uid', uid).catch(() => {});
      }
      alive.add(uid);
      const prev = registry.get(uid);
      const harness = agent ?? (w.harness || (shellAgain(w, prev) ? 'shell' : prev?.harness) || (w.agentTag && w.agentTag !== 'shell' ? w.agentTag : 'shell'));
      const harnessId = w.harness === harness && w.harnessId ? w.harnessId : prev?.harness === harness ? prev?.harnessId : undefined;
      const model = w.harness === harness && w.model ? w.model : undefined;
      registry.live(uid, {
        harness,
        harnessId,
        cwd: w.path,
        model,
        title: w.name,
        // Codex offers a cheaper model at its limit, at rest: ended there, it wasn't cut off in the middle of anything.
        status: status === 'waiting' && modelOffer(tail) ? 'attention' : status,
        tmux: { session: w.session, windowId: w.windowId },
        activity: w.activity,
        createdAt: w.createdAt || undefined,
      });

      const repo = repoInfo(w.path);
      // What ah started the window as (its @ah-agent), kept with the session: a shell stays a
      // shell after an agent ran in it (Core.agentSession).
      if (w.agentTag && registry.get(uid)?.meta?.['ah.launchedAs'] !== w.agentTag) registry.setMeta(uid, 'ah.launchedAs', w.agentTag);
      const rec = registry.get(uid)!;
      // An agent added by hand without a `match` is known by its command's name, which a launcher
      // changes: the process it was seen as is kept while it lives (Core.agentGone).
      const launched = config.presets.find((p) => p.id === rec.meta['ah.launchedAs']);
      const seenAs = rec.meta['ah.agentProcess'];
      const runsAs = !launched?.command || launched.match ? undefined : detected ? detected.process : stillRuns(w, procs, seenAs) ? seenAs : undefined;
      if (runsAs !== seenAs) registry.setMeta(uid, 'ah.agentProcess', runsAs);
      const hookDetail = hooked ? parseJson<Ask>(w.hookDetail) : null;
      const asked = status === 'waiting' && agent && !gate && unnamed(tail) ? await agyAskingFor(config, agent, rec.harnessId) : null;
      const request = status === 'waiting' ? readRequest({ screen: shown, agent, begins, gate, hook: hooked ? { ask: hookAsk, at: hookAt } : null, told: toldBy(config, agent, w.told), asked }) : null;
      const permission = request?.permission ?? null;
      const ask = request && permission ? await withWhole(request.ask, { windowId: w.windowId, rows: shown.lines, width: shown.width, told: toldBy(config, agent, w.told), file: async () => (rec.harnessId ? claudeTranscriptOf(rec.harnessId, w.path) : null) }) : (request?.ask ?? null);
      // Its input box is back with nothing over it, so what it asked is over (a no in the terminal tells no hook). No request in sight is no proof: a view may lie over it. Not one told this very moment, unless it was drawn already: it may not be yet.
      // The box has to stand there without a break, told of or not: one seen, gone and back starts again.
      if (!asksNothing(tail, w.width)) boxSince.delete(w.windowId);
      if ((someAsked(w.told) || w.wants) && tail.length) {
        if (parsePicker(tail) && (status === 'waiting' || !inputBoxUp(tail))) {
          // They're drawn one after another, so the one that was drawn before is over.
          const [was, entry] = [drawnTold.get(w.windowId)?.entry, toldOf(ask)?.entry];
          if (was && entry && was !== entry && w.told.toLowerCase().includes(was) && !hasTwin(w.told, was)) markOver(w.windowId, was).catch(() => {});
          drawnTold.set(w.windowId, { said: w.told, entry: entry ?? was });
          boxSince.delete(w.windowId);
        } else if (asksNothing(tail, w.width)) {
          // It may show for a moment between two requests, so it has to stay.
          const since = boxSince.get(w.windowId) ?? Date.now();
          boxSince.set(w.windowId, since);
          const old = drawnTold.get(w.windowId)?.said === w.told || !(Date.now() / 1000 - Number(/ (?:main|sub|MAIN|SUB)[^ ]*:(\d+)(?: |$)/.exec(w.told)?.[1]) <= 2);
          if (Date.now() - since >= 1000 && now - (noticeOf(w.wants)?.at ?? now) >= 2) forgetWants(w.windowId, w.wants).catch(() => {});
          if (someAsked(w.told) && old && Date.now() - since >= 1000) keepTold(w.windowId, w.told, onlyBegun(w.told)).catch(() => {});
        }
      }
      const preset = agent ? config.presets.find((p) => p.id === agent) : undefined;
      // The mode on screen beats the launch flag: Shift+Tab in the terminal, or a
      // default mode from the agent's own settings, changes it without ah.
      const liveMode = preset?.modeCycle && status !== 'waiting' ? footerMode(tail, preset.modeCycle.detect, preset.modeCycle.unnamed, preset.modeCycle.prompt) : null;
      // …except a dangerous mode the footer can't show: a launch flag (agy's YOLO, whose
      // footer reads "auto") that cycling doesn't leave, so the session keeps it.
      if (liveMode && liveMode !== (rec.meta['ah.launch.mode'] ?? 'default') && !flagOnlyMode(preset, rec.meta['ah.launch.mode'])) registry.setMeta(uid, 'ah.launch.mode', liveMode === 'default' ? undefined : liveMode);
      // Agents' own TUIs make poor one-liners; for them only hook activity is shown.
      // A limit notice is what a stopped agent is waiting on. When ah first saw it is kept on disk.
      let limit: string | null = null;
      let limitResetsAt: number | null = null;
      if (agent) {
        const was = rec.meta['ah.limitSeen'] as { text: string; at: number } | undefined;
        // One that ah runs under another name (a preset of your own) words it as the agent it is.
        const { seen, notice } = limitSeen(preset?.feed ?? agent, tail, was, status === 'busy', now);
        if (seen !== was) registry.setMeta(uid, 'ah.limitSeen', seen);
        // The notice stands there on after it has gone on.
        const at = notice && status !== 'busy' && status !== 'waiting' && !(await wentOn(uid, notice.label, seen!.at)) ? notice : null;
        limit = at?.label ?? null;
        limitResetsAt = at?.resetsAt ?? null;
      }
      const prompt = !agent && !hookDetail && atShellPrompt(w.command, procs, w.panePid, quiet);
      const setup = rowSetup(rec.meta['ah.setup'], w.settingUp);
      const atPrompt = async () => {
        const lines = await promptScroll(w.windowId, w.activity);
        return !said || meanwhile(promptScroll) ? [] : underSetup(promptScroll.kept.get(w.windowId) ?? { lines, at: [], width: 0 }, said).lines;
      };
      // One whose setup didn't go well says so until somebody has entered a command there.
      const setupSays = w.settingUp || (w.setUp && !agent) ? setupDetail(setup) : undefined;
      const detail = setupSays
        ? (!w.settingUp && (prompt ? shellDetail(await atPrompt(), true) : !shellPromptCommand(w.command) && shellDetail(tail, false))) || setupSays
        : limit && status !== 'busy' && status !== 'waiting'
        ? limit
        // What it last did isn't what it asks now: clients take this for the command to approve.
        : permission
        ? (ask && wholeOf(ask) ? `$ ${wholeOf(ask)}` : !ask?.cut && permission.command ? `$ ${permission.command}` : null)
        : hookDetail
        ? hookDetail.kind === 'command' ? `$ ${hookDetail.text}` : hookDetail.text
        : agent ? null : shellDetail(prompt ? await atPrompt() : tail, prompt);
      const launch = launchSummary(rec, preset);
      const supervision = supervisionOf(rec.meta as Record<string, unknown>);
      if (status === 'busy') {
        if (!busyClock.has(w.windowId)) busyClock.set(w.windowId, Math.floor(now));
      } else {
        busyClock.delete(w.windowId);
      }
      const busySince = status === 'busy' ? (busyClock.get(w.windowId) ?? Math.floor(now)) : null;
      const waitingSince = waitedSince(registry, uid, status === 'waiting' && request ? requestIn(request, hooked ? { ask: hookAsk, at: hookAt } : null) : null, w.createdAt);
      return {
        id: w.windowId,
        session: w.session,
        index: w.index,
        name: w.name,
        title: w.name,
        uid,
        agent,
        harnessId: rec.harnessId ?? null,
        model: agent ? (rec.model ?? null) : null,
        statusSource: source,
        command: w.command,
        cwd: shortPath(w.path),
        ...(folderGone(w.path) ? { cwdGone: true as const } : {}),
        ...projectOf(w.path),
        branch: repo?.branch ?? null,
        worktree: repo?.worktree ?? false,
        status,
        detail,
        limit: status === 'busy' || status === 'waiting' ? null : limit,
        limitResetsAt: status === 'busy' || status === 'waiting' ? null : limitResetsAt,
        ask,
        // Approve / Deny type the preset's keys: never into a sign-in or trust screen.
        ...offered(status === 'waiting' && !permission?.unread ? ask : null, tail, preset),
        askId: request?.askId ?? null,
        viewers,
        devices,
        activity: w.activity,
        // `@ah-created` is the launch time. A window ah found already running
        // has none, so the registry's first-seen time keeps opening order stable.
        createdAt: w.createdAt || rec.createdAt,
        panes: w.panes,
        pinned: !!rec.meta['ah.pinned'],
        queued: (rec.meta['ah.queue'] as unknown[] | undefined)?.length ?? 0,
        unsent: 0,
        delivering: null,
        queueHeld: null,
        setup,
        order: typeof rec.meta['ah.order'] === 'number' ? (rec.meta['ah.order'] as number) : null,
        launch,
        launchModel: typeof rec.meta['ah.launch.model'] === 'string' ? (rec.meta['ah.launch.model'] as string) : null,
        launchEffort: typeof rec.meta['ah.launch.effort'] === 'string' ? (rec.meta['ah.launch.effort'] as string) : null,
        launchMode: typeof rec.meta['ah.launch.mode'] === 'string' ? (rec.meta['ah.launch.mode'] as string) : null,
        feed: preset?.feed ?? null,
        fork: (() => {
          const f = forkMetaOf(rec);
          const forks = forkCounts.get(uid) ?? 0;
          if (!f && !forks) return null;
          return {
            parentUid: f?.parentUid ?? '',
            parentTitle: f ? (registry.get(f.parentUid)?.title ?? f.rootTitle) : '',
            rootUid: f?.rootUid ?? uid,
            forks,
          };
        })(),
        continued: continuedOf(rec),
        ...(supervision ? { supervision } : {}),
        ...(yoursFromMeta(rec.meta) !== undefined ? { yours: yoursFromMeta(rec.meta) } : {}),
        ...(supervision?.managedBy ? { chief: supervision.managedBy } : {}),
        ...(chosenSpace(rec.meta) ? { space: chosenSpace(rec.meta) } : {}),
        ...(busySince !== null ? { busySince } : {}),
        ...(waitingSince !== null ? { waitingSince } : {}),
        ...(typeof rec.meta['ah.lastAsk'] === 'number' ? { lastAskAt: rec.meta['ah.lastAsk'] } : {}),
        contentAt: Math.floor(content.at),
      };
    }),
  );
  registry.reconcile(alive);
  lastRead = server;
  screenAudit.sweep(waitingEpisodes);
  // Screens of dead windows never change again; drop their clocks.
  const liveIds = new Set(raw.map((w) => w.windowId));
  for (const id of contentClock.keys()) if (!liveIds.has(id)) contentClock.delete(id);
  for (const id of busyClock.keys()) if (!liveIds.has(id)) busyClock.delete(id);
  for (const id of drawnTold.keys()) if (!liveIds.has(id)) drawnTold.delete(id);
  for (const id of stoodAt.keys()) if (!liveIds.has(id)) stoodAt.delete(id);
  forgetWhole(liveIds);
  for (const id of boxSince.keys()) if (!liveIds.has(id)) boxSince.delete(id);
  for (const id of screenTail.kept.keys()) if (!liveIds.has(id)) screenTail.kept.delete(id);
  for (const id of promptScroll.kept.keys()) if (!liveIds.has(id)) promptScroll.kept.delete(id);
  forgetSetupSaid((id) => liveIds.has(id));
  const visible = views.filter((v): v is WindowView => v !== null);
  for (const v of visible) {
    const terminal = raw.find((w) => w.session === TERMINAL_PREFIX + v.uid);
    v.terminal = terminal ? terminalView(terminal, procs) : null;
    if (v.setup && terminal?.settingUp) v.setup.again = terminal.settingUp;
  }
  return visible;
}

export function terminalView(w: RawWindow, procs: Awaited<ReturnType<typeof procTree>>): AttachedTerminal {
  return { id: w.windowId, cwd: shortPath(w.path), command: w.command, busy: w.settingUp > 0 || !atShellPrompt(w.command, procs, w.panePid, true) };
}

// ---------- transcript adoption (F10): live agent windows without hooks learn their conversation id

/**
 * Pairs live agent windows that don't know their conversation id with the transcript
 * they're most likely writing: same harness and directory, touched since the window
 * started (or around its last output, for windows ah didn't create). Hooks, when
 * present, always win over this guess.
 */
/** ah's copy a fork's agent was given to open as a conversation of its own (`ah.forkCopy`, Muse). */
export function forkCopyOf(meta: Record<string, unknown> | undefined): string[] {
  const id = meta?.['ah.forkCopy'];
  return typeof id === 'string' && id ? [id] : [];
}

export function adoptTranscripts(windows: WindowView[], transcripts: Transcript[], registry: Registry) {
  const byId = new Map(transcripts.map((t) => [t.harnessId, t]));
  const generic = (w: WindowView) => !w.name || w.name === w.agent || w.name === w.command || /^(claude|codex|gemini|agy|grok|muse|hermes|opencode|shell|bash|zsh|fish|node)$/.test(w.name);
  // A conversation belongs to exactly one session: ids another record already
  // owns (e.g. an ended session in the same directory) are never re-adopted,
  // so a fresh window without hooks (muse) cannot steal its history and show
  // it as its own GUI transcript while the terminal shows the live session.
  const claimed = new Set(windows.map((w) => w.harnessId).filter(Boolean));
  try {
    for (const r of registry.all?.() ?? []) for (const id of [r.harnessId, ...forkCopyOf(r.meta)]) if (id) claimed.add(id);
  } catch {}
  const cwdOf = (w: WindowView) => (w.cwd.startsWith('~') ? HOME + w.cwd.slice(1) : w.cwd);
  const knownAtLaunch = (uid: string): string[] | null => {
    const meta = registry.get?.(uid)?.meta?.['ah.knownTranscripts'];
    return Array.isArray(meta) && meta.every((s) => typeof s === 'string') ? (meta as string[]) : null;
  };
  // A transcript born long before the window cannot be its conversation;
  // without this floor an older hungry window steals a newer window's
  // transcript (both are novel to it, and discover order is newest-first).
  const BIRTH_SLOP = 120;
  for (const w of windows) {
    if (!w.agent || w.harnessId) continue;
    const known = knownAtLaunch(w.uid);
    const cands = transcripts.filter((t) => {
      if (t.harness !== w.agent || t.cwd !== cwdOf(w) || claimed.has(t.harnessId)) return false;
      // A thread the agent spawned is born after its window, in its directory, and novel:
      // without this a window still waiting for its own id took its first subagent's.
      if (t.spawned) return false;
      if (known) {
        // Session-bound: only a conversation id that did not exist when this
        // session launched can be its transcript. Set membership, no clocks —
        // plus a birth floor, so a window whose own transcript is not visible
        // yet (no prompt submitted) cannot claim a newer window's.
        if (known.includes(t.harnessId)) return false;
        if (t.birthAt != null && w.createdAt && t.birthAt < w.createdAt - BIRTH_SLOP) return false;
        return true;
      }
      // Best-effort recency for windows ah did not launch (no launch snapshot):
      // the transcript must have been touched after the window started, or
      // around its last output when the window's age is unknown.
      return w.createdAt ? t.updatedAt >= w.createdAt : Math.abs(t.updatedAt - w.activity) < 300;
    });
    // Earliest-born first: a window binds the transcript born closest after
    // its own creation. Transcripts without a birth keep discover order
    // (newest first), as before.
    cands.sort((a, b) => {
      if (a.birthAt == null || b.birthAt == null) return 0;
      const ka = a.birthAt >= w.createdAt ? a.birthAt - w.createdAt : Infinity;
      const kb = b.birthAt >= w.createdAt ? b.birthAt - w.createdAt : Infinity;
      return ka === kb ? 0 : ka - kb;
    });
    const match = cands[0];
    if (!match) continue;
    claimed.add(match.harnessId);
    w.harnessId = match.harnessId;
    w.model ??= match.model ?? null;
    registry.adopt(w.uid, match.harnessId, match.model);
  }
  for (const w of windows) {
    const t = w.harnessId ? byId.get(w.harnessId) : undefined;
    if (t && generic(w)) w.title = t.title;
  }
}

// ---------- history (F10): ended registry records ∪ discovered transcripts, deduped by harness id

/** `keep`: which items to show (forgotten ones, removed Spaces' are not), decided before the list is cut to `limit`. */
/**
 * A session's own Space choice (`ah.space`): a Space's name, `null` when it was taken out of
 * every Space (stored as ''), `undefined` when it never chose (its project's Space applies).
 */
export function chosenSpace(meta: Record<string, unknown> | undefined): string | null | undefined {
  const v = meta?.['ah.space'];
  if (typeof v !== 'string') return undefined;
  return v || null;
}

/** `place`: the Space a conversation is in, from its own choice and its folder (Core's spaceFor). */
export async function buildHistory(
  registry: Registry,
  windows: WindowView[],
  keep: (h: HistoryItem) => boolean = () => true,
  limit = 150,
  place: (chosen: string | null | undefined, cwd: string) => string | null = (chosen) => chosen ?? null,
): Promise<HistoryItem[]> {
  const transcripts = await discover();
  const running = new Set(windows.map((w) => w.harnessId).filter(Boolean));
  const byHarnessId = new Map<string, Transcript>(transcripts.map((t) => [t.harnessId, t]));
  // ah's copy of a conversation a fork's agent opened as one of its own (Muse): the fork's.
  const claimed = new Set<string>(registry.all().flatMap((r) => forkCopyOf(r.meta)));
  // One that moved to another machine of the House is listed there, by its session: its file here,
  // until that's put away, isn't a second conversation.
  for (const r of registry.everywhere()) if (r.harnessId && !registry.isLocal(r)) claimed.add(r.harnessId);
  const items: HistoryItem[] = [];

  for (const r of registry.all()) {
    if (r.lifecycle !== 'ended') continue;
    if (r.harnessId && running.has(r.harnessId)) continue; // resumed elsewhere already
    const t = r.harnessId ? byHarnessId.get(r.harnessId) : undefined;
    if (r.harnessId) claimed.add(r.harnessId);
    const item = fromRecord(r, t);
    const space = place(chosenSpace(r.meta), r.cwd);
    if (space) item.space = space;
    items.push(item);
  }
  for (const t of transcripts) {
    if (running.has(t.harnessId) || claimed.has(t.harnessId)) continue;
    // A spawned thread is part of the conversation that started it (server/subagents), not one of its own.
    if (t.spawned) continue;
    // One conversation can span several files (Codex writes a new rollout on resume): newest wins.
    claimed.add(t.harnessId);
    const space = place(undefined, t.cwd);
    items.push({
      ...(space ? { space } : {}),
      ref: `${t.harness}:${t.harnessId}`,
      kind: 'saved',
      harness: t.harness,
      harnessId: t.harnessId,
      title: t.title,
      cwd: shortPath(t.cwd),
      project: projectOf(t.cwd).project,
      model: t.model ?? null,
      at: t.updatedAt,
      pinned: false,
      worktree: null,
      fork: null,
      continued: null,
    });
  }
  return items.filter(keep).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at).slice(0, limit);
}

function fromRecord(r: SessionRecord, t?: Transcript): HistoryItem {
  const wt = r.meta['ah.worktree'] as { path: string } | undefined;
  const fork = forkMetaOf(r);
  return {
    ref: r.id,
    kind: 'ended',
    harness: r.harness,
    harnessId: r.harnessId ?? null,
    // The window name is often just "claude"; the harness's own title is better.
    title: t && (r.title === r.harness || !r.title) ? t.title : r.title || t?.title || r.harness,
    cwd: shortPath(r.cwd),
    project: projectOf(r.cwd).project,
    model: r.model ?? t?.model ?? null,
    at: r.endedAt ?? r.lastActivityAt,
    pinned: !!r.meta['ah.pinned'],
    worktree: wt?.path ? shortPath(wt.path) : null,
    fork: fork ? { parentTitle: fork.rootTitle } : null,
    continued: continuedOf(r),
    moved: movedOf(r),
    interrupted: interruptedOf(r),
  };
}


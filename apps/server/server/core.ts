import type { UploadCollect } from './uploadScan.ts';
import { Owned } from './uploadReferences.ts';
// The host daemon's brain: a ticker that re-derives everything from tmux, the
// registry and the harnesses' own stores, plus the few verbs that change things
// (launch, resume, send). HTTP, SSE and the CLI are all thin views over this.
import type { ReviewState } from './review/service.ts';
import type { JobsState } from './jobs/scheduler.ts';
import type { Went } from './jobs/turn.ts';
import type { RecoveryView } from './recovery/engine.ts';
import { endMark, endedBy, INTERRUPTED } from './ending.ts';
import { hostName } from './host.ts';
import { readFileSync, existsSync } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, basename } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { withInterruptions, type InterruptionsState } from './interruptions.ts';
import { LastReplies, type ReplyTarget } from './replies.ts';
import { SourceControl, type ScmTarget } from './scm.ts';
import { ahCommand, linkHints, sessionsNamed, withoutLinkHints } from './sessionLinks.ts';
import { turnSaid, TurnClocks } from './turnClock.ts';
import { SubagentService, type Root as SubagentRoot } from './subagents/service.ts';
import { parseClaudeRef, type Harness as SubagentHarness, type SubagentTree } from './subagents/model.ts';
import { hookOnlyEnds } from './codexTurn.ts';
import { devlog } from './devlog.ts';
import { mayAsk, messageBlock, programOver, type MessageBlock, screenWords, agyAskingFor, askingNow, lookOver, fieldOpen, stillAsked, typedRows, type Asked, type AskingNow, buildWindows, buildHistory, adoptTranscripts, shellPromptCommand, shortPath, chosenSpace, repoInfo, flagOnlyMode, footerMode, isQuestionDialog, requestGone, projectOf, promptUp, requestUp, takesEnter, type WindowView, type HistoryItem } from './sessions.ts';
import { Registry, type StartUndo, forkMetaOf, type ForkMeta, type SessionRecord } from './registry.ts';
import { copyTranscript, forkUnavailableReason, removeCopiedTranscript, ForkError, FORK_OPENS_ANEW } from './fork.ts';
import { PromptStore } from './prompts.ts';
import { claudeTranscriptOf, discover, discoverOne } from './discovery.ts';
import { joinPaths, shellPath } from './shellPath.ts';
import { expandHome, isExecutableOnPath, type Config, type Preset } from './config.ts';
import { buildLaunch, customModel, loosens, modelSwitch, resolvePermissionMode, resumesConversation, resumeSelection, LaunchError } from './launch.ts';
import { withCatalog } from './catalog.ts';
import { Harnesses, adjust, suggestions } from './harnesses.ts';
import { boxHolds } from './imagePaths.ts';
import { freshShell, keepPrompt, notFree, typeAlone } from './freePrompt.ts';
import * as t from './tmux.ts';
import { descendants, procTree } from './procs.ts';
import { settledWithin, stoppingNow } from './stopping.ts';
import { restoreSnapshot as restoreSnapshotFiles, createWorktree, headInfo, listWorktrees, mainRepo, removeWorktree, removeWorktreesBulk, sameFolderIn, GitError, type Worktree } from './git.ts';
import { invalidateSize } from './size.ts';
import { SnapshotStore, type SnapshotInfo } from './snapshots.ts';
import { TurnSnapshots } from './turnSnapshots.ts';
import { queuedForGood, queueSaved } from './queued.ts';
import type { ExternalDelivery } from './external/ledger.ts';
import { deliverExternal } from './external/delivery.ts';
import { boxHoldsOnly, leftStands, showsEnd, QueueManager, starting, type LaunchChange, type QueueItem } from './queue.ts';
import { confirms, conversationAnswered, copiesBefore, findLanded, lastPrompt, lastSaidMayComeBack, markConversation, mayComeBack, type ConversationMark, type Landing, type Sought } from './feed/landed.ts';
import { picked } from './feed/picked.ts';
import { asks } from './askLine.ts';
import { Push } from './push.ts';
import { omarchyStamp } from './omarchy.ts';
import { asksLeave, hasTwin, isUnread, onlyAsked, PART_NOTE, toldOf } from './permission.ts';
import { callbackFor, compileGates, readGate, holdsOwn, holdsText, rowAbove, takesStill, type Gate, type GateKind } from './agentgate.ts';
import { agyDialogSteps, agyTook, answersOf, chatSteps, claudeQuestionGroups, cursorKeys, modelOffer, approves, readsAsNo, dialogAt, dialogStyle, dialogSteps, movedOnly, onlyYours, parseAgyQuestion, parsePicker, readsAsYes, parseQuestionDialog, v2Review, type Answer, type ScreenOption, type Step, waysToResume, switchesModel } from './choices.ts';
import { decision, namedByHub, yoursOnly } from './hosts/decision.ts';
import type { HostView } from './hosts/hub.ts';
import type { Peers } from './peers.ts';
import type { Apns } from './apns.ts';
import type { PushRelay } from './pushRelay.ts';
import { StateStream } from './stateStream.ts';
import { effectiveYours, markYours, personState, withYoursMeta, yoursFromMeta } from './yours.ts';
import { AnswerGuard } from './answers.ts';
import { fileURLToPath } from 'node:url';
import { renderRolePlaybook, type McpRole } from './mcp.ts';
import { ensureMcpConfigFile } from './mcpConfig.ts';
import {
  PERSON_ONLY,
  guarded,
  checkSessionControl,
  checkSupervisionMutation,
  chiefClaims,
  claimedBy,
  mergeSupervision,
  spaceOwners,
  supervisionGraph,
  supervisionOf,
  houseRole,
  toldRole,
  type ControlAction,
  type Supervision,
} from './supervision.ts';
import { fingerprint } from './env.ts';
import { features } from './features.ts';
import type { NoticesState } from './notices/store.ts';
import { projectOfFolder, type KnownProjects } from './knownProjects.ts';
import { approvals, approvedLine, approvedWhat, byName, withApproval } from './approved.ts';
import { given, givenLine, noted, projectFolder, type Given } from './trusted.ts';
import { addedFolder, ADDS_FOLDER } from './wholeQuestion.ts';
import { isSpaceFolder, seenFolder, type KnownSpaces, type SeenFolder, type SpaceFolder } from './knownSpaces.ts';
import type { NotesState } from './notes/store.ts';
import type { SpacesState } from './spaces/model.ts';
import type { CheckoutsState } from './checkouts/model.ts';
import { sameYes, settingUp, setupFailedWords, type Agreed } from './checkouts/setupModel.ts';
import { keptSetUp, type GivenSetUp } from './checkouts/copyIn.ts';
import { setupBack, setupDue } from './copied.ts';
import type { TypeIn } from './attachedTerminal.ts';
import { SetupRuns, type Said } from './setupRun.ts';
import type { AcquiredCheckout, AcquiredResume, AcquireLaunchInput, ResumeAcquireInput } from './checkouts/service.ts';
import type { TranscriptSource } from './search.ts';
import { claimedIcon, claimedName, clipped, namedSession, titleAmong } from './names.ts';
import { avatarPath, claimedIntent, claimedType } from './avatars.ts';
import { DomainError } from './errors.ts';
import { jobSession, ahSays, isUnknown, SENDER_UNKNOWN, unknownSender, unwrapMessage, wrapMessage, type Hints, type MessageFrom, type Says, type Sender } from './envelope.ts';

export type { LaunchChange, QueueItem } from './queue.ts';

export type Host = { name: string; self: boolean; online: boolean };

/** Bumped when the state shape or API routes change, so a newer page can tell an older server apart. */
export const API_VERSION = 28;

export type State = {
  api: number;
  hostname: string;
  hosts: Host[];
  home: string;
  defaultSession: string;
  sessions: string[];
  windows: WindowView[];
  history: HistoryItem[];
  /** `hidden`: kept out of New session on this host (Settings → Agents). */
  presets: Array<Preset & { available: boolean; hidden?: boolean }>;
  /** The desktop's Omarchy theme (name and change time), for clients that follow it. */
  omarchy: { name: string; at: number; font: string | null } | null;
  /** The session you were last using, and on which device: other devices offer to continue it. */
  focus: Focus | null;
  /** Stack review (server/review): Inbox alerts, sessions fixing findings, and which branches are layers. */
  review: ReviewState | null;
  /** What this host supports, one version per feature (server/features.ts). `api` stays put for shipped clients. */
  features: Record<string, number>;
  /** Scheduled work (server/jobs): what's next, what's running, what needs your decision. */
  jobs?: JobsState | null;
  /** Sessions cut off mid-flight, to restore (server/interruptions). */
  interruptions?: InterruptionsState | null;
  /** Scratchpads (server/notes): when `cursor` moves, `GET /api/notes?since=` has what changed. */
  notes?: NotesState | null;
  /** Spaces (server/spaces): when `revision` moves, `GET /api/spaces` has a new list. */
  spaces?: SpacesState | null;
  /** Checkouts (server/checkouts): active workspaces, file overlaps, and reclaimable storage. */
  checkouts?: CheckoutsState | null;
  /** Fleet coordination (server/fleet): when `revision` moves, Space tasks / mailbox changed. */
  fleet?: { revision: number } | null;
  /** What agents want you to know (server/notices), until you dismiss it. */
  notices?: NoticesState | null;
  /**
   * The machines sessions run on (server/hosts), once another joined this one; null before. Not
   * `hosts`, which are this ah and its peers.
   */
  executionHosts?: HostView[] | null;
};

/** `key` is the client's session key (a uid, or "<host>/<uid>" for a peer's session). */
/** What the contexts built on sessions show in the state stream (each a cheap read of its own state). */
export type CoreViews = {
  review: () => ReviewState | null;
  jobs: () => JobsState | null;
  notes: () => NotesState | null;
  spaces: () => SpacesState | null;
  checkouts?: () => CheckoutsState | null;
  fleet?: () => { revision: number } | null;
  notices?: () => NoticesState;
  /** Undefined: there has only been this one. */
  executionHosts?: () => HostView[] | null | undefined;
  /** Sessions on this House's other hosts (server/hosts/elsewhere.ts). Only what's published has them: `current()` is this machine. */
  elsewhere?: () => { windows: WindowView[]; history: HistoryItem[]; interruptions: InterruptionsState };
  /** Which of History's conversations to show this pass: a removed Space's are hidden (server/spaces). */
  historyFilter: (live: Array<{ space?: string | null; createdAt: number }>) => (h: HistoryItem) => boolean;
  /**
   * Which Space a session is in (server/spaces): its own choice (`ah.space`; null: none), else the
   * Space its project (short path) is attached to, else none.
   */
  spaceFor?: (chosen: string | null | undefined, projectPath: string | null) => string | null;
  /** Whether a Space by that name is on this host now. */
  hasSpace?: (name: string) => Promise<boolean>;
  /** What a Space is called now: a session started before a rename has its old name. */
  spaceNameNow?: (name: string) => string;
  /** The Space whose own folder this is (short path), if any: the folder keeps its first name through a rename. */
  ownSpace?: (projectPath: string) => string | null;
  /** A Space's id and its own folder (absolute), when it's one listed now. */
  spaceFolder?: (name: string) => SpaceFolder | null;
  interruptions: () => InterruptionsState | null;
  /** A session's recovery, if any (server/recovery). */
  recoveryOf: (s: { uid: string; agent?: string | null; harness?: string; harnessId: string | null }) => RecoveryView | null;
  /** When its agent may go on, while it's at a usage limit; null when it isn't (RecoveryEngine.limitedUntil). */
  limitedUntil: (w: WindowView) => number | null;
  /** Its agent has answered since the limit's notice on its screen (RecoveryEngine.answeredAfter). */
  wentOn: (uid: string, notice: string, at: number) => Promise<boolean>;
};

/** Narrow port Core uses for checkout ownership, fork worktrees, and resume recreation. */
export type CoreCheckoutPort = {
  acquireForLaunch: (input: AcquireLaunchInput) => Promise<AcquiredCheckout>;
  ensureForResume: (input: ResumeAcquireInput) => Promise<AcquiredResume>;
  transferOwner: (fromUid: string, toUid: string) => Promise<void>;
};

/** Everything Core is handed by the composition root (Core.connect). */
export type CoreConnections = {
  harnesses: Harnesses;
  peers: Peers;
  /** Native push beside Web Push. */
  apns: Apns;
  relay: PushRelay;
  launchEnv: () => Promise<Record<string, string>>;
  views: CoreViews;
  /** The projects you've trusted on this machine (server/knownProjects.ts). */
  projects: Pick<KnownProjects, 'has' | 'another' | 'add'>;
  /** The Spaces whose own folder you've trusted on this machine (server/knownSpaces.ts). */
  trustedSpaces: Pick<KnownSpaces, 'has' | 'add'>;
  checkouts?: CoreCheckoutPort;
  /** A transcript ah copied for a fork: usage counts it from here on. */
  copied: (file: string) => void;
  /** A session ended (its window is gone): interruptions and recovery look at why. */
  ended: (r: SessionRecord, lastStatus: string) => void;
  /** Called when relaunch replaces `oldUid` with `newUid` so fleet tasks, mail, and jobs rekey atomically. */
  onRekey?: (oldUid: string, newUid: string) => Promise<void> | void;
  /** Prepares Space context snapshot, AH_SPACE* env vars, and harness launch flags for resume/fork. */
  prepareSpaceContext?: (
    spaceName: string,
    cwd: string,
    opts?: { explicit?: boolean },
  ) => Promise<{
    env: Record<string, string>;
    contextDir: string;
    contextFile: string;
    pointer: string;
    shouldAddDir: boolean;
    shouldInjectPrompt: boolean;
    added: string | null;
  } | null>;
  /** Actual listening loopback port (when started on an ephemeral/override port). */
  port?: () => number;
  /** Called when a Chief session starts, resumes, or is promoted to ensure Space event wakes exist. */
  /** Says something to a session on another host of this House (server/hosts/elsewhere.ts). */
  sayElsewhere?: (uid: string, m: { text: string; /** Who said it, when it wasn't you. */ from: MessageFrom | null; enter: boolean; id?: string; /** The request it answers. */ prompt?: string; /** Sessions it names that this House knows (server/sessionLinks.ts). */ sessions?: string[]; actor: string | null; mode: 'control' | 'upward_communicate'; person?: true; device?: string; unattended?: true }) => Promise<SendResult>;
  onChiefActive?: (o: { uid: string; space: string | null }) => Promise<void> | void;
  /** A session went on in a new window, and its old one stays: whoever watches it there is to be led on. */
  onWindowLeft?: (windowId: string) => void;
  /** Called when a Chief session is demoted so its auto-subscribed wakes are cancelled. */
  onChiefInactive?: (uid: string) => Promise<void> | void;
  /** The command a person has agreed to for the checkouts of the project `root` is in, right now, with its variables; null: none. */
  setupNow?: (root: string) => Promise<Agreed | null>;
};

export type Focus = { key: string; device: string; client: string; at: number };

/** `starting`: queued only because the agent just launched; it goes in once its UI is up. */
/**
 * `held`: queued only because a screen is in front of the agent's prompt (its trust
 * question, a sign-in, setup) or a picker or question dialog is up; it goes in once that's
 * answered.
 * `trust` is the same for the trust question, for clients that only know that one.
 */
export type SendResult = { outcome: 'delivered' | 'queued'; windowId: string; resumed: boolean; queued: number; queueId?: string; starting?: boolean; trust?: boolean; held?: GateKind | 'picker' };

/** Send now, while its screen asks something. */
const ANSWER_FIRST = 'answer the prompt on screen first; the message stays queued';
/** Send now, while its terminal asks something no card shows: the page must not say "on screen". */
const ANSWER_IN_TERMINAL = 'its terminal is asking something ah can’t show here: answer it in the terminal first; the message stays queued';
const MAYBE_IN_TERMINAL = 'its terminal may be asking something ah can’t show here: look in the terminal first; the message stays queued';
const NOT_SAVED = 'ah can’t save right now (its disk is full, or another program has its database): the message stays queued, and goes in once it can';
/** What a send now says when a screen is in front of the prompt. */
const GATE_FIRST: Record<GateKind, string> = {
  trust: 'answer the folder-trust prompt first',
  signin: 'sign in first',
  setup: 'answer the screen in front of its prompt first',
};

/** Whether a message is one key, as a row is picked by. */
const oneKey = (text: string) => /^[0-9a-z]$/i.test(text.trim());

/** The picker row a message names by its key ("2", "y"); a cursor list's rows by their number. */
export function pickerRow(options: ScreenOption[] | undefined, text: string): ScreenOption | undefined {
  const typed = text.trim().toLowerCase();
  if (!options?.length || !oneKey(typed)) return undefined;
  return options.find((o, i) => o.key === typed || (o.key.startsWith('nav:') && String(i + 1) === typed));
}

export type ForkInfo = {
  canFork: boolean;
  reason: string | null;
  harness: string;
  title: string;
  suggestedName: string;
  branch: string | null;
  head: string | null;
  dirty: number;
  busy: boolean;
  mode: string | null;
  model: string | null;
  effort: string | null;
  dangerous: boolean;
};

export type ForkResult = {
  uid: string;
  id: string;
  /**
   * The copy's conversation id when ah made one; '' when the agent forks its own (Codex)
   * and the fork's conversation is known only once it appears (the window's `harnessId`).
   */
  harnessId: string;
  worktree: string;
  branch: string;
  base: string;
  prompt: SendResult['outcome'] | null;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Has the window's visible screen held still for `quietMs` (within `ms`)? A
 * working agent's spinner and clock keep it moving; `quietMs` outlasts a
 * once-a-second clock, for agents whose spinner holds still (reduced motion).
 */
async function screenSettles(target: string, quietMs: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  let last: string | null = null;
  let since = Date.now();
  while (Date.now() < until) {
    const text = await t.tmux('capture-pane', '-p', '-t', target).catch(() => null);
    if (text === null) return false;
    if (text !== last) [last, since] = [text, Date.now()];
    else if (Date.now() - since >= quietMs) return true;
    await sleep(100);
  }
  return false;
}

/** A transcript written within this long is one the agent may be mid-turn in. */
const WRITING_MS = 2000;
/** How old a look for conversation files may be when one a message went into is waited for: a new one's file is found late. */
const FOUND_LATE_MS = 4000;
/** How long a Stop waits for a send in progress to finish typing before it goes in anyway. */
const STOP_WAIT_MS = 1000;
/** How long Send Now waits for a prompt its stop hands back to be drawn, where nothing says it won't be (handedBack). */
const HAND_BACK_MS = 5000;


/** Nothing typed: the session's agent had exited, its shell left in the window (ah's look, or tmux's). */
const AgentExited = t.ShellBehind;
/** Nothing typed: the agent reports idle but there's nowhere to type a message. */
const BOX_COVERED = "the agent's message box isn't visible in its terminal";
class BoxCovered extends t.PromptUp {
  /** `by`: a program that lies over the agent. */
  constructor(by?: string) {
    super();
    this.message = by ? `${by} is open in its terminal, over the agent` : BOX_COVERED;
  }
}
class CantTellOver extends BoxCovered {
  constructor() {
    super();
    this.message = 'ah can’t tell whether another program is open over the agent';
  }
}
/** How long (s) a new agent session may take to come up before it's typed into regardless (sessions.ts promptUp). */
const SLOW_START = 120;

export class CoreError extends DomainError {}

/** `left`: the window it was in, still open as a plain terminal, where it goes on in a new one. */
type Resumed = { uid: string; windowId: string; resumed: boolean; left?: string };

const STATE_DIR = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah');
const HIDDEN_FILE = join(STATE_DIR, 'hidden.json');
const AH_BIN_PATH = fileURLToPath(new URL('../bin/ah.js', import.meta.url));

const TICK_MS = 1500;
const now = () => Math.floor(Date.now() / 1000);

export type { Sender } from './envelope.ts';

/** Whether a project's own packages have a program by this name, from `dir` up: then `npx` fetches none (deeds.ts). */
function hasProgram(dir: string, name: string): boolean {
  if (!isAbsolute(dir) || !/^(?:@[\w.-]+\/)?\w[\w.-]*$/.test(name)) return false;
  for (let at = dir, up = 0; up < 40; up++, at = dirname(at)) {
    if (existsSync(join(at, 'node_modules', '.bin', basename(name)))) return true;
    if (at === dirname(at)) return false;
  }
  return false;
}

/** "Trust the folder automatically" was on as it started: `true`, or `used` once its project's question was answered with it. */
const answersTrust = (meta: Record<string, unknown> | undefined) => meta?.['ah.launch.trust'] === true || meta?.['ah.launch.trust'] === 'used';
/**
 * For the next start of a session whose project's question ah has answered: an agent that keeps no yes asks again (Claude Code
 * in your home folder, at every start). By what ah gave, not by `used` alone: a fork has that too, and its question is yours.
 */
const trustAgain = (meta: Record<string, unknown> | undefined) => (meta?.['ah.launch.trust'] === 'used' && given(meta).some((g) => g.kind === 'project') ? { 'ah.launch.trust': true } : {});

/** What goes with a message. `by` is asked for: whose words these are is never guessed (envelope.ts `Says`). */
export type SendOptions = {
  id?: string;
  remember?: boolean;
  /** The session whose reach is checked, when it isn't `by`'s own; null when that was settled before. */
  actorUid?: string | null;
  /** A person signed in said it, on `device` (`choose`). */
  person?: boolean;
  device?: string | null;
  /** The request its sender saw (`askId`): as an answer it's for that one and no other. */
  prompt?: string;
  /** Said by a program (a job, a continuation): whoever's words they are, nobody sees what it meets there. */
  unattended?: boolean;
  /** Sessions of the House it names, by its hub's word: one that isn't here gets its line all the same (`linkHints`). */
  sessions?: string[];
} & ({ by: Says } | { /** From this host's hub: who said it, or null for the owner. */ said: MessageFrom | null; /** The hub says the owner asks. */ owner: boolean });

/** A request to approve, not a question nor a screen in front of the agent's prompt. */
const toApprove = (ask: WindowView['ask']) => !!ask && ask.kind !== 'choice' && ask.kind !== 'question' && !ask.gate;

/** Whether the owner answers: `unattended`, by something of theirs that runs with nobody there. */
type Owner = boolean | 'unattended';

const saysOf = (o: SendOptions): Says => ('by' in o ? o.by : 'owner');
/** Whose reach over the session is checked: the one said, or the session whose own words these are. */
const actorOf = (o: SendOptions): string | null => {
  if (o.actorUid !== undefined) return o.actorUid;
  const by = saysOf(o);
  return typeof by === 'string' || by.by === 'ah' || isUnknown(by) ? null : by.session;
};
/** Your own words: no session's, not the host's, and not from who knows where. */
const yours = (o: SendOptions) => saysOf(o) === 'owner' && !o.actorUid && !('said' in o && o.said);

/** A queued message as lists show it: the words of one ah wrapped, and who it's from; not the lines under a session's link, the agent's alone. */
function shownItem(q: QueueItem): QueueItem {
  const { since: _since, past: _past, ...item } = q;
  const m = unwrapMessage(q.text);
  return { ...item, text: withoutLinkHints(m ? m.body : q.text, !m), ...(m ? { from: m.from } : {}) };
}

/** What picks a picker's option: its key, or for a cursor list the moves and Enter. */
const pickKeys = (picker: { cursor?: number }, key: string) => (key.startsWith('nav:') ? cursorKeys(picker.cursor ?? 0, Number(key.slice(4))) : [key]);

/** Why Approve isn't taken for a request that isn't all in sight (Ask.unseen): its own row is. */
const unseen = (ask: WindowView['ask']) => `${ask?.cut && !ask.text.startsWith(PART_NOTE) ? 'only part of this request is on its screen' : "ah can't tell whether all of this request is on its screen"}: open it and pick its own yes, or answer it in its terminal`;

/** Keys that go in together, once the screen is `ready` for them (Core.typeChecked). */
type KeyGroup = { steps: Step[] | (() => Step[]); ready: (screen: string) => boolean; /** The question they go to, once `ready`. */ asks: () => Asked; stale: string; tries?: number };

/** The last step of several questions, by the words of its rows. */
const REVIEW: Asked = { question: 'Review your answers Ready to submit your answers? Submit answers', options: 2 };

/** How much of a note goes on an alert, after what's asked. */
const NOTE_ROOM = 140;

export class Core {
  readonly registry: Registry;
  /** Durable prompt queue (F22): state and flush policy live in server/queue.ts. */
  private queues: QueueManager;
  readonly push = new Push();
  readonly viewers: Map<string, string[]>;
  private state: State | null = null;
  /** The setups that run in new checkouts, their agents not started yet. */
  private setups = new SetupRuns(join(STATE_DIR, 'setups'), {
    withInput: (uid, fn) => this.withInput(uid, fn),
    agreed: async (root, yes) => !this.setupNow || sameYes(yes, await this.setupNow(root)),
    starting: (w, then) => this.startsAfterSetup(w, then),
    runs: async (uid) => !!(await this.tick()).windows.find((w) => w.uid === uid)?.agent || (this.agentSession(uid) ? false : null),
    over: (w, then, exit, said, ran) => (then.again ? this.setupRanAgain(w, then.setup, exit, said, ran) : this.setupEnded(w, exit, said)),
    held: (w, held) => this.registry.setMeta(w.uid, 'ah.setup', { ...(this.registry.get(w.uid)?.meta['ah.setup'] as object), held: held ?? undefined }),
  });
  /** Which prompt each session was just answered on: one answer per prompt (answers.ts). */
  private answers = new AnswerGuard({
    get: (uid) => Number(this.registry.get(uid)?.meta['ah.answered'] ?? 0),
    set: (uid, n) => void (this.registry.get(uid) && this.registry.setMeta(uid, 'ah.answered', n || undefined)),
  });
  /** Subscribers get the whole state once, then what each pass changed (stateStream.ts). */
  private stream = new StateStream();
  /**
   * The signed-in person's own copy (yours.ts), shared by all their devices: one
   * stream, so its full, patch and slim frames are diffed against its own last state
   * and never mix with the shared view, also when a session becomes theirs between
   * two patches.
   */
  private personStream = new StateStream();
  private tmuxPath = process.env.PATH ?? '';
  /** What the user's own shell adds to it in a session (server/shellPath.ts), once it has said. */
  private shellPath: string | null = null;
  private ticking: Promise<State> | null = null;
  /** The pass queued behind the one in flight, for callers that changed something during it. */
  private again: Promise<State> | null = null;
  /** Sessions launch() is opening a window for: see buildWindows. */
  private launching = new Set<string>();
  /** Sessions whose agent ah has seen running in their window (kept as ah.agentSeen too). */
  private agentSeen = new Set<string>();
  private stopped = false;
  private hidden = new Set<string>();
  private prompts: Array<{ text: string; at: number }> = [];
  private promptStore: PromptStore;
  private config: Config;
  private resuming = new Map<string, Promise<Resumed>>();
  private inputs = new Map<string, Promise<unknown>>();
  private sentAt = new Map<string, number>();
  /** When something was last typed into a session (epoch seconds). */
  private askedAt = new Map<string, number>();
  /** When Stop was last pressed in a session. */
  private stoppedAt = new Map<string, number>();
  /** Sessions whose trust prompt ah is answering right now. */
  private trusting = new Set<string>();
  /** Text that ah typed into a sign-in's field, its Enter withheld (`typeAtGate`), by session, and the screen it went into. In memory alone, for ten minutes: it's a code or a key. */
  private unsentAtGate = new Map<string, { text: string; before: string[] }>();
  private snapshots: TurnSnapshots;
  /** Told of each snapshot capture here, as it lands (a joined host pushes it to its hub). */
  onSnapshotCaptured: ((uid: string, snapshotId: number) => void) | null = null;
  /** Best-effort hook after a message is delivered or queued (refreshes mentioned uploads' times). */
  onSent: ((text: string) => void) | null = null;
  private lastPrune = 0;
  private peers: Peers | null = null;
  /** Each agent CLI's current choices, and the host's hidden and added agents. */
  private harnesses: Harnesses | null = null;
  /** The presets as written (config or built in), before each CLI's current version adjusts them. */
  private basePresets: Preset[];
  /** Variables each new session window starts with (Settings → Environment). */
  private launchEnv: () => Promise<Record<string, string>> = async () => ({});
  private views: CoreViews = { review: () => null, jobs: () => null, notes: () => null, spaces: () => null, checkouts: () => null, historyFilter: () => () => true, interruptions: () => null, recoveryOf: () => null, limitedUntil: () => null, wentOn: async () => false };
  private checkoutPort: CoreCheckoutPort | null = null;
  private projects: CoreConnections['projects'] = { has: () => false, another: () => false, add: () => {} };
  private trustedSpaces: CoreConnections['trustedSpaces'] = { has: () => false, add: () => {} };
  /** A transcript ah just made as a copy (a fork): usage counts only what's written to it from now. */
  private copied: (file: string) => void = () => {};
  private onRekey: ((oldUid: string, newUid: string) => Promise<void> | void) | null = null;
  private prepareSpaceContext: CoreConnections['prepareSpaceContext'] | null = null;
  private portFn: (() => number) | null = null;
  private sayElsewhere: CoreConnections['sayElsewhere'] | null = null;
  private onChiefActive: CoreConnections['onChiefActive'] | null = null;
  private setupNow: CoreConnections['setupNow'] | null = null;
  private onWindowLeft: CoreConnections['onWindowLeft'] | null = null;
  private onChiefInactive: CoreConnections['onChiefInactive'] | null = null;
  private relaunching = new Set<string>();
  /** The id each will go on under, from before that can be seen until what's kept of it has followed. */
  private following = new Map<string, string>();
  /** What a relaunched session goes on as, where its old record goes (another machine's): a save on its way still names the old one. */
  private wentOnAs = new Map<string, string>();
  private connected = false;

  /**
   * Plugs in what the sessions context reports about, and hands to, the contexts built on
   * it: once, from the composition root, before start(). Every connection is required, so
   * a forgotten one is a type error rather than a silent default. (Until then, and in unit
   * tests that never connect, the state shows none of them.)
   */
  connect(c: CoreConnections) {
    if (this.connected) throw new Error('Core is already connected');
    this.connected = true;
    this.harnesses = c.harnesses;
    this.peers = c.peers;
    this.push.apns = c.apns;
    this.push.relay = c.relay;
    this.launchEnv = c.launchEnv;
    this.views = c.views;
    this.projects = c.projects;
    this.trustedSpaces = c.trustedSpaces;
    this.checkoutPort = c.checkouts ?? null;
    this.copied = c.copied;
    this.onRekey = c.onRekey ?? null;
    this.prepareSpaceContext = c.prepareSpaceContext ?? null;
    this.portFn = c.port ?? null;
    this.sayElsewhere = c.sayElsewhere ?? null;
    this.onChiefActive = c.onChiefActive ?? null;
    this.onWindowLeft = c.onWindowLeft ?? null;
    this.onChiefInactive = c.onChiefInactive ?? null;
    this.setupNow = c.setupNow ?? null;
    this.registry.onEnd = c.ended;
    this.applyHarnesses();
  }

  /**
   * The id a session's draft is under. While a relaunch is on, both of its ids are the old one's, here or on another
   * machine: one written under the new id as soon as it's seen would take the place of yours, or be left behind.
   */
  draftId(id: string): string {
    const rec = this.registry.get(id);
    if (!rec || !this.registry.isLocal(rec)) id = this.wentOnAs.get(id) ?? id;
    for (const [old, next] of this.following) if (id === old || id === next) return old;
    const replaces = (uid: string) => this.registry.get(uid)?.meta['ah.replaces'];
    const old = replaces(id);
    if (typeof old === 'string') return old;
    const on = this.registry.goesOnAs(id);
    return replaces(on) === id ? id : on;
  }

  /** True while `uid` is being hot-swapped via `relaunch()` (prevents premature teardown in `ended`). */
  isRelaunching(uid: string): boolean {
    return this.relaunching.has(uid);
  }

  /** Secret-free launch options that wire the built-in `ah mcp` server into MCP-capable harnesses. */
  mcpLaunchOptions(preset: Preset): { configFile?: string; nodePath?: string; ahBinPath?: string; allowTools?: boolean } | undefined {
    if (!preset.mcp) return undefined;
    const configFile = preset.mcp.configArgs?.length ? ensureMcpConfigFile(STATE_DIR, AH_BIN_PATH, process.execPath) : undefined;
    return {
      ...(configFile ? { configFile } : {}),
      nodePath: process.execPath,
      ahBinPath: AH_BIN_PATH,
      allowTools: true,
    };
  }

  /** On a joined host: the Space its hub put a session in. The Space's files are on the hub, so it's read through `ah`. */
  housePointer(meta: Record<string, unknown> | undefined): string | null {
    const space = houseRole(meta?.['ah.house'])?.space;
    return space ? `# Agent House Space: ${space}\n\nThis session is in the Space "${space}", kept on another machine (this House's hub). Read its preferences, shared memory and artifacts with the \`space_context\` tool or \`ah space context ${space}\` before you start; its files aren't on this machine.` : null;
  }

  /** Combines Space context pointer with role-scoped playbook (Chief vs worker) for prompt injection. */
  composeLaunchPointer(o: {
    spacePointer?: string | null;
    supervision?: Supervision | null;
    spaceName?: string | null;
    hasMcp?: boolean;
  }): string | undefined {
    const parts: string[] = [];
    if (o.spacePointer?.trim()) parts.push(o.spacePointer.trim());
    const role: McpRole = o.supervision?.role ?? 'default';
    if (role !== 'default') {
      const playbook = renderRolePlaybook({
        role,
        space: o.supervision?.space ?? o.spaceName ?? null,
        managedBy: o.supervision?.managedBy ?? null,
        hasMcp: o.hasMcp,
      });
      if (playbook) parts.push(playbook);
    }
    return parts.length ? parts.join('\n\n') : undefined;
  }

  /**
   * Run after every pass with its state (portable links settling, the scheduler, recovery):
   * each must be cheap or guard its own overlap; a failure in one never stops the pass.
   */
  readonly afterTick = new Set<(state: State) => void | Promise<void>>();

  constructor(config: Config, viewers: Map<string, string[]>, registry = new Registry(), prompts = new PromptStore(), snapshots = new SnapshotStore()) {
    this.registry = registry;
    this.clocks = new TurnClocks(registry);
    this.promptStore = prompts;
    this.snapshots = new TurnSnapshots(registry, snapshots, () => this.config, STATE_DIR);
    this.snapshots.captured = (uid, info) => this.onSnapshotCaptured?.(uid, info.id);
    this.config = config;
    this.basePresets = config.presets;
    this.viewers = viewers;
    this.queues = new QueueManager(this.registry, {
      withInput: (uid, fn) => this.withInput(uid, fn),
      justSent: (uid) => this.justSent(uid),
      markSent: (uid) => this.markSent(uid),
      notSent: (uid) => void this.sentAt.delete(uid),
      asksFirst: async (w) => {
        const block = await this.asksFirst(w).then((b) => (b === 'unsure' ? 'unread' : b));
        if (!block || block === 'covered' || block === 'unread' || typeof block === 'object') return block;
        // Codex's look says so of an agent that isn't up yet, too: nothing asks there.
        return hookOnlyEnds(w.agent) && this.comingUp(w) && !(await requestUp(w.id, this.preset(w.agent!))) && !(await mayAsk(w.id)) ? 'starting' : 'terminal';
      },
      words: (windowId) => screenWords(windowId),
      clearWay: (w) => this.clearWay(w),
      captureTurnStart: (uid, text) => {
        this.clocks.begin(uid);
        return this.snapshots.turnStart(uid, text);
      },
      paste: (windowId, text, enter, w, id) => (w ? this.typeInto(w, text, enter, id) : t.pasteText(windowId, text, enter)),
      applyLaunchChange: (uid, change) => this.applyLaunchChange(uid, change),
      transcriptMark: (w, text) => this.transcriptMark(w, text),
      landed: (uid, sought) => this.landed(uid, sought),
      limited: (w) => this.atLimit(w),
      writing: async (w) => {
        const file = await this.transcriptFile(w.uid, w.harnessId);
        // A SQLite store (Antigravity) writes its write-ahead log first.
        const at = file ? Math.max(...(await Promise.all([file, `${file}-wal`].map((f) => stat(f).then((s) => s.mtimeMs, () => 0))))) : 0;
        return Date.now() - at < WRITING_MS;
      },
      inputBox: (windowId) => this.inputBox(windowId),
      holding: (windowId) => t.holding(windowId),
      still: (windowId) => screenSettles(windowId, 1200, 3000),
      clearInput: (windowId) => t.clearInput(windowId, 1000, this.boxReader(windowId)),
      press: (w, text) => t.pressEnter(w.id, (tail) => takesEnter(tail, this.preset(w.agent!), text), { text }),
      agentGone: (w) => this.agentGone(w),
      // Typed into in its terminal, by hand: its conversation has begun since.
      comingUp: async (w) => {
        if (!this.comingUp(w)) return false;
        const file = await this.transcriptFile(w.uid, w.harnessId);
        return !file || (await stat(file).then((s) => s.mtimeMs, () => 0)) < w.createdAt * 1000;
      },
      midTurn: (w) => !!w.agent && !!this.config.presets.find((p) => p.id === w.agent)?.midTurnInput,
      maxWait: () => this.config.queue?.maxWait ?? 0,
      asks: (windowId) => requestUp(windowId),
      stopping: () => this.stopped,
      // Said as it happens, not on the next pass: between the two a message would be in no place.
      moved: (uid) => {
        const w = this.state?.windows.find((x) => x.uid === uid);
        if (!w || !this.placeMessages(w)) return;
        // Why it waits is the next pass's to say, but for a start: until then a client says "when this turn ends".
        const since = this.queues.oldest(uid);
        if (since !== null && w.status !== 'waiting' && this.comingUp(w)) w.queueHeld ??= { reason: 'starting', since };
        // Working from the same word that says it went in, or the box would wait for a turn the row doesn't show.
        this.holdBusy(w);
        this.republish();
      },
    });
    try {
      if (existsSync(HIDDEN_FILE)) this.hidden = new Set(JSON.parse(readFileSync(HIDDEN_FILE, 'utf8')));
    } catch {}
  }

  start() {
    void this.refreshShellPath();
    this.stopped = false;
    const loop = () => {
      if (this.stopped) return;
      // The schedule joins a pass in flight rather than queueing another behind it.
      (this.ticking ?? this.tick()).catch((err) => console.error('tick failed:', err)).finally(() => setTimeout(loop, TICK_MS));
    };
    loop();
  }

  /** Stop scheduling ticks (shutdown). An in-flight tick finishes on its own. */
  stop() {
    this.stopped = true;
    this.setups.stop();
  }

  /**
   * Nothing is being typed into a session any more, or `ms` have passed (shutdown): a message
   * already in an agent's box gets its Enter, and whoever sent it an answer.
   */
  async typingDone(ms: number): Promise<void> {
    await settledWithin(() => this.inputs.values(), ms);
  }

  /** Current state, recomputed if nothing has been computed yet. */
  async current(): Promise<State> {
    return this.state ?? this.tick();
  }

  /** The state clients get: this machine's, and the sessions on this House's other hosts. */
  async published(): Promise<State> {
    return this.onTheirWay(this.everywhere(this.withHosts(await this.current())));
  }

  /** The same, as the signed-in person's devices get it (yours.ts). */
  async publishedForPerson(): Promise<State> {
    return personState(await this.published());
  }

  private publishBoth(state: State): void {
    this.stream.publish(state);
    this.personStream.publish(personState(state));
  }

  /** The hosts as they are now, not as of the last pass. */
  private withHosts(state: State): State {
    const executionHosts = this.views.executionHosts?.();
    return executionHosts === undefined ? state : { ...state, executionHosts };
  }

  private everywhere(state: State): State {
    const there = this.views.elsewhere?.();
    if (!there || (!there.windows.length && !there.history.length)) return state;
    // One handed to another host since the pass that found it here is there, and only there.
    const left = new Set([...there.windows.map((w) => w.uid), ...there.history.map((h) => h.ref)]);
    const history = [...state.history.filter((h) => !left.has(h.ref)), ...there.history].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at).slice(0, 150);
    const interruptions = state.interruptions && there.interruptions.count ? withInterruptions(state.interruptions, there.interruptions) : state.interruptions;
    return { ...state, windows: [...state.windows.filter((w) => !left.has(w.uid)), ...there.windows], history, interruptions };
  }

  /** One between machines is in History while it runs on neither: it says where it's going, as of now and not of the last pass. */
  private onTheirWay(state: State): State {
    if (!state.history.some((h) => this.movingTo(h.ref))) return state;
    return { ...state, history: state.history.map((h) => { const to = this.movingTo(h.ref); return to ? { ...h, moving: { to } } : h; }) };
  }

  /** Tells the clients what changed outside a pass (another host's sessions, a message that went in). */
  republish(): void {
    if (!this.state) return;
    this.publishBoth(this.onTheirWay(this.everywhere(this.withHosts(this.state))));
  }

  /** A running session on any host, as clients see it. */
  async windowAnywhere(uid: string): Promise<WindowView | undefined> {
    return (await this.published()).windows.find((w) => w.uid === uid);
  }

  /** `fn(full, patch)`: the whole state once at subscribe (patch null), then each change as a patch of changed fields. */
  /**
   * `patch` has every top-level field that changed; `slim` is the same with `windows` as a
   * delta (the windows that changed, and every window's uid in order), for streams that ask
   * for it (?delta=1): one working session no longer resends them all every tick.
   */
  subscribe(fn: (json: string, patch: string | null, slim: string | null) => void): () => void {
    return this.stream.subscribe(fn);
  }

  /** The person's copy of the stream: every device of theirs shares this one. */
  subscribePerson(fn: (json: string, patch: string | null, slim: string | null) => void): () => void {
    return this.personStream.subscribe(fn);
  }

  /**
   * One pass: tmux → windows → registry → history → queue delivery → push to subscribers.
   * Asked mid-pass (a window was just created, a key just sent), the pass in flight read
   * tmux before the change: the caller gets the next one, queued right after it and shared
   * by everyone who asks meanwhile, instead of a state up to a whole tick stale.
   */
  tick(): Promise<State> {
    if (this.ticking) {
      return (this.again ??= this.ticking
        .catch(() => {})
        .then(() => {
          this.again = null;
          return this.tick();
        }));
    }
    this.ticking = (async () => {
      const windows = await this.windowsNow();
      // Kept with the session, once: an ah restart doesn't forget it (Codex's review of the fixes).
      for (const w of windows) {
        if (!w.agent || this.agentSeen.has(w.uid)) continue;
        this.agentSeen.add(w.uid);
        if (this.registry.get(w.uid)?.meta['ah.agentSeen'] !== true) this.registry.setMeta(w.uid, 'ah.agentSeen', true);
      }
      // A just-started agent's transcript appears within seconds; look for it sooner
      // than the usual rescan so its title and GUI view don't lag behind.
      const fresh = windows.some((w) => w.agent && !w.harnessId && Date.now() / 1000 - w.createdAt < 120);
      const transcripts = await discover(fresh ? 2000 : 15_000);
      adoptTranscripts(windows, transcripts, this.registry);
      // The last thing said in each session (lists show it as a chat shows its last message):
      // read in the background when a transcript grows, picked up by the next pass.
      const targets: ReplyTarget[] = [];
      for (const w of windows) {
        const adapter = w.agent ? this.config.presets.find((p) => p.id === w.agent)?.feed : undefined;
        // One discovery's last scan hasn't seen yet (a quick first turn): found by its id, as for
        // subagents below.
        const listed = adapter && w.harnessId ? transcripts.find((t) => t.harness === adapter && t.harnessId === w.harnessId)?.file : undefined;
        const file = listed ?? (adapter === 'claude' && w.harnessId ? await claudeTranscriptOf(w.harnessId, expandHome(w.cwd)) : null);
        if (adapter && file) targets.push({ uid: w.uid, file, adapter });
        w.reply = this.replies.peek(w.uid);
        w.draft = this.draftOf?.(w.uid) ?? null;
      }
      void this.replies.refresh(targets).catch(() => false);
      // The same for what each one's agent spawned: read in the background, carried by the next pass.
      const roots: SubagentRoot[] = [];
      for (const w of windows) {
        const harness = subagentHarness(w.agent ? this.config.presets.find((p) => p.id === w.agent)?.feed : undefined);
        if (!harness) continue;
        w.subagents = this.subagents.peek(w.uid) ?? { total: 0, active: 0, completed: 0, failed: 0, rev: '0' };
        if (!w.harnessId) continue;
        // Claude's children are found beside its transcript; Codex's by discovery, which needs none.
        const file = transcripts.find((t) => t.harness === harness && t.harnessId === w.harnessId && !t.spawned)?.file ?? (harness === 'claude' ? await claudeTranscriptOf(w.harnessId) : '');
        if (file !== null) roots.push({ harness, harnessId: w.harnessId, file, title: w.title, uid: w.uid, live: { live: true, since: w.createdAt }, busy: w.status === 'busy' });
      }
      void this.subagents.refresh(roots).catch(() => {});
      // Where each checkout stands in git and on GitHub: read in the background, carried by the next pass.
      if (this.config.sourceControl) {
        const scm: ScmTarget[] = [];
        for (const w of windows) {
          const repo = repoInfo(expandHome(w.cwd));
          const target = repo ? { uid: w.uid, root: repo.root, main: repo.main, branch: w.branch } : null;
          w.scm = target ? this.scm.peek(target) : null;
          if (target) scm.push(target);
        }
        void this.scm.refresh(scm).catch(() => {});
      } else for (const w of windows) w.scm = null;
      // A submit can precede the agent's next hook/output. Protect that interval
      // so a second device or queued prompt cannot submit another turn into it.
      /** What the agents say themselves of those that work only by a message still on its way. */
      const own = new Map<WindowView, WindowView['status']>();
      for (const w of windows) {
        // And so it ends, if its window closes now: cut off mid-turn (an interruption).
        // So too where this pass found its agent gone already: the window was listed as it closed.
        const cut = this.cutShort(w);
        const { status } = w;
        const held = this.holdBusy(w);
        if (held && !this.justSent(w.uid)) own.set(w, status);
        if (held || cut) this.registry.held(w.uid);
        w.unsent = this.queues.unsent(w.uid).length;
      }
      for (const w of windows) {
        // Its hook's word that the turn is over (or that it isn't) is the agent's own.
        if (w.agent) w.turnSince = this.clocks.tick(w.uid, w.status === 'busy' || w.status === 'waiting', w.statusSource === 'hook');
      }
      const alive = new Set(windows.map((w) => w.uid));
      this.clocks.keep(alive);
      for (const uid of this.sentAt.keys()) if (!alive.has(uid)) this.sentAt.delete(uid);
      for (const uid of this.askedAt.keys()) if (!alive.has(uid)) this.askedAt.delete(uid);
      for (const uid of this.stoppedAt.keys()) if (!alive.has(uid)) this.stoppedAt.delete(uid);
      for (const uid of this.cutAt.keys()) if (!alive.has(uid)) this.cutAt.delete(uid);
      // Turn boundaries for snapshots (F39). The send path captures too (it knows the
      // prompt, and is the fallback for agents without hooks); one capture per turn.
      this.snapshots.observe(windows);
      if (now() - this.lastPrune > 3600) {
        this.lastPrune = now();
        void this.snapshots.prune().catch((err) => console.error('snapshot prune failed:', err));
      }
      this.answers.forget(alive);
      this.acceptTrust(windows);
      this.acceptSpace(windows);
      // Whether a message is there, or is typed again, goes by the agent's own word.
      for (const [w, status] of own) w.status = status;
      await this.queues.confirmDeliveries(windows);
      for (const w of own.keys()) if (!this.holdBusy(w)) w.turnSince = this.clocks.tick(w.uid, false, w.statusSource === 'hook');
      await this.queues.deliverDue(windows);
      for (const w of windows) this.placeMessages(w);
      // One that just stopped working: its answer read now rather than on the next pass, so its
      // "finished" alert and its Live Activity's last line are that answer, not what came before.
      // So too one that settled straight from a prompt: its turn ended (a Chief's idle event).
      const stopped = targets.filter((t) => {
        const status = windows.find((w) => w.uid === t.uid)?.status;
        return (this.busyBefore.has(t.uid) && status !== 'busy') || (this.waitingBefore.has(t.uid) && (status === 'idle' || status === 'attention'));
      });
      if (stopped.length) {
        await this.replies.readNow(stopped).catch(() => {});
        for (const w of windows) if (stopped.some((t) => t.uid === w.uid)) w.reply = this.replies.peek(w.uid);
      }
      this.busyBefore = new Set(windows.filter((w) => w.status === 'busy').map((w) => w.uid));
      this.waitingBefore = new Set(windows.filter((w) => w.status === 'waiting').map((w) => w.uid));
      this.push.observe([...windows, ...(this.views.elsewhere?.().windows ?? [])], (id) => this.config.presets.find((p) => p.id === id)?.name ?? id, this.config.queue?.maxWait ?? 0);
      for (const w of windows) {
        if (w.agent) w.recovery = this.views.recoveryOf(w);
        else if (this.agentGone(w)) {
          // Its agent crashed, and it waits for you: it couldn't be started again, or isn't to be by itself. So the session says why.
          const { harness, harnessId } = this.registry.get(w.uid)!;
          const held = this.views.recoveryOf({ uid: w.uid, harness, harnessId: harnessId ?? null });
          if (held?.reason === 'process_exit' && ['needs_user', 'failed', 'recoverable'].includes(held.state)) w.recovery = held;
        }
      }
      for (const w of windows) {
        const space = this.placeSpace(chosenSpace(this.registry.get(w.uid)?.meta), w.projectPath);
        if (space) w.space = space;
        else delete w.space;
        w.project = this.views.ownSpace?.(w.projectPath) ?? w.project;
      }
      // Where a conversation is, from its choice and folder: asked again for every ended one below.
      const placed = new Map<string, string | null>();
      const placeDir = (chosen: string | null | undefined, cwd: string) => {
        const k = `${chosen === undefined ? '\u0001' : (chosen ?? '')}\u0000${cwd}`;
        if (!placed.has(k)) placed.set(k, this.placeSpace(chosen, projectOf(expandHome(cwd)).projectPath));
        return placed.get(k)!;
      };
      this.claimForChiefs(windows, placeDir);
      // Yours, and whose: the record, else when the person last wrote in it, written down
      // then so a cleared conversation or a restart moves nothing (server/yours.ts).
      for (const w of windows) {
        const yours = effectiveYours(this.registry.get(w.uid)?.meta['ah.yours'], w);
        if (yours !== undefined) {
          if (yoursFromMeta(this.registry.get(w.uid)?.meta) === undefined) markYours(this.registry, w.uid, yours);
          w.yours = yours;
        } else delete w.yours;
        if (w.supervision?.managedBy) w.chief = w.supervision.managedBy;
        else delete w.chief;
      }
      const inSpace = this.views.historyFilter(windows);
      const history = await buildHistory(this.registry, windows, (h) => !this.hidden.has(h.ref) && inSpace(h), 150, placeDir);
      for (const h of history) if (h.cwd) h.project = this.views.ownSpace?.(shortPath(h.cwd)) ?? h.project;
      for (const h of history) if (h.kind === 'ended') h.recovery = this.views.recoveryOf({ uid: h.ref, harness: h.harness, harnessId: h.harnessId });
      const executionHosts = this.views.executionHosts?.();
      const state: State = {
        api: API_VERSION,
        hostname: hostName(),
        hosts: [
          { name: hostName(), self: true, online: true },
          ...(this.peers?.list() ?? []).map((p) => ({ name: p.name, self: false, online: p.online })),
        ],
        home: homedir(),
        defaultSession: this.config.defaultSession,
        // Every tmux session has a window, and list-windows -a goes session by session in
        // list-sessions' order: no second tmux call per tick for the same names.
        sessions: [...new Set(windows.map((w) => w.session))],
        windows,
        history,
        presets: await Promise.all(
          this.config.presets.map(async (p) => ({ ...(await withCatalog(p)), available: isExecutableOnPath(p.command, this.tmuxPath), ...(this.harnesses?.hidden(p.id) ? { hidden: true } : {}) })),
        ),
        omarchy: omarchyStamp(),
        focus: this.focus,
        review: this.views.review(),
        features: features(),
        jobs: this.views.jobs(),
        interruptions: this.views.interruptions(),
        notes: this.views.notes(),
        spaces: this.views.spaces(),
        checkouts: this.views.checkouts?.() ?? null,
        fleet: this.views.fleet?.() ?? null,
        notices: this.views.notices?.() ?? null,
        ...(executionHosts !== undefined ? { executionHosts } : {}),
      };
      this.state = state;
      this.publishBoth(this.onTheirWay(this.everywhere(state)));
      for (const fn of this.afterTick) {
        try {
          void Promise.resolve(fn(state)).catch((err) => console.error('after-tick hook failed:', err));
        } catch (err) {
          console.error('after-tick hook failed:', err);
        }
      }
      return state;
    })().finally(() => (this.ticking = null));
    return this.ticking;
  }

  /** The presets as each CLI's installed version describes them, then the agents added on this host. */
  applyHarnesses() {
    const h = this.harnesses;
    if (!h) return;
    this.config.presets = [...this.basePresets.map((p) => adjust(p, h.probe(p.id, p.command))), ...h.custom().map(Harnesses.preset)];
  }

  /** Settings → Agents: every agent this host knows, built in or added, with what its CLI said last. */
  harnessList() {
    const agents = this.config.presets
      .filter((p) => p.command.trim())
      .map((p) => {
        const probe = this.harnesses?.probe(p.id, p.command);
        return {
          id: p.id,
          name: p.name,
          command: p.command,
          custom: !!this.harnesses?.custom().some((c) => c.id === p.id),
          installed: isExecutableOnPath(p.command, this.tmuxPath),
          hidden: !!this.harnesses?.hidden(p.id),
          version: probe?.version ?? null,
          checkedAt: probe?.checkedAt ?? null,
          changes: probe?.changes ?? [],
        };
      });
    return { agents, suggestions: suggestions(this.config.presets, (c) => isExecutableOnPath(c, this.tmuxPath)) };
  }

  /** Asks each installed agent CLI its version, reading a new one's --help (server/harnesses.ts). */
  async checkHarnesses(force = false) {
    const h = this.harnesses;
    if (!h) return;
    await this.refreshShellPath();
    const all = [...this.basePresets, ...h.custom().map(Harnesses.preset)];
    await h.check(all, { ...process.env, PATH: this.tmuxPath }, (p) => isExecutableOnPath(p.command, this.tmuxPath), force);
    this.applyHarnesses();
    await this.tick();
    // What each CLI said it is, for the conformance suite to run a new one through (server/conformance.ts).
    this.onAgentVersions?.(Object.fromEntries(this.harnessList().agents.map((a) => [a.id, a.version ?? null])));
  }

  /** Set by main.ts: the versions each check read. */
  onAgentVersions?: (versions: Record<string, string | null>) => void;
  /** Each session's unsent composer text, as lists show it (`WindowView.draft`; server/drafts.ts). */
  draftOf?: (uid: string) => { text: string; at: number } | null;

  async refreshTmuxPath() {
    // Agents launch inside tmux shells, so check availability against tmux's PATH.
    try {
      const out = await t.tmux('show-environment', '-g', 'PATH');
      this.tmuxPath = joinPaths(out.trim().replace(/^PATH=/, ''), process.env.PATH, this.shellPath);
    } catch {}
  }

  /** Asks the shell sessions start what PATH the user's profile gives them: it may take seconds, so at the start and when agents are checked, never as a session starts. */
  async refreshShellPath() {
    await this.refreshTmuxPath();
    const shell = await t.tmux('show-options', '-gv', 'default-shell').then((s) => s.trim(), () => '');
    const said = await shellPath(shell || process.env.SHELL || '/bin/sh', { ...process.env, PATH: this.tmuxPath });
    if (said) this.shellPath = said;
    await this.refreshTmuxPath();
  }

  /** The agents this host knows, as each CLI's version describes them. */
  presets(): Preset[] {
    return this.config.presets;
  }

  /** Whether an agent's command is on the PATH sessions have. */
  presetAvailable(id: string): boolean {
    const p = this.config.presets.find((x) => x.id === id);
    return !!p && isExecutableOnPath(p.command, this.tmuxPath);
  }

  preset(id: string): Preset {
    const p = this.config.presets.find((p) => p.id === id);
    if (!p) throw new CoreError(400, `unknown harness: ${id}`);
    return p;
  }

  /** Whether `ref` (`harness:conversation:agent`) is a subagent whose transcript is on this machine. */
  async hasSubagent(ref: string): Promise<boolean> {
    return !!(await this.subagents.source(ref));
  }

  /**
   * Which transcript the GUI view reads for `ref` (a live uid, a registry id, or
   * `harness:harnessId`). `file` is null until the agent has written one.
   */
  async feedSource(ref: string, maxAgeMs = 15_000): Promise<{ adapter: string; harness: string; file: string | null; from?: number } | 'no-adapter' | null> {
    const state = await this.current();
    const live = state.windows.find((w) => w.uid === ref);
    const rec = this.registry.get(ref);
    let harness: string | null = live?.agent ?? rec?.harness ?? null;
    let harnessId: string | null = live ? live.harnessId : (rec?.harnessId ?? null);
    if (!live && !rec) {
      // A subagent's own transcript (server/subagents), found under the conversation that spawned it.
      const child = await this.subagents.source(ref);
      if (child) return { adapter: child.adapter, harness: child.harness, file: child.file, ...(child.from ? { from: child.from } : {}) };
      const i = ref.indexOf(':');
      if (i <= 0) return null;
      [harness, harnessId] = [ref.slice(0, i), ref.slice(i + 1)];
    }
    if (!harness) return 'no-adapter';
    const adapter = this.config.presets.find((p) => p.id === harness)?.feed;
    if (!adapter) return 'no-adapter';
    if (!harnessId) return { adapter, harness, file: null };
    // Of a session here, it may have begun since the last look.
    const found = live || rec ? await discoverOne(adapter, harnessId, maxAgeMs) : (await discover(maxAgeMs)).find((t) => t.harness === adapter && t.harnessId === harnessId);
    return { adapter, harness, file: found?.file ?? null };
  }

  /** ah's own lines in a session's conversation: each folder question it answered for you, and what another session approved. */
  saidIn(ref: string): Array<{ at: number; text: string }> {
    const meta = this.registry.get(this.registry.uidOf(ref) ?? ref)?.meta;
    return [...given(meta).map((g) => ({ at: g.at, text: givenLine(g) })), ...approvals(meta).map((a) => ({ at: a.at, text: approvedLine(a) }))].sort((a, b) => a.at - b.at);
  }

  /**
   * Types another session's yes, written down first, as `sayYes` does. Yours needs no line. Answers what it was judged by, for
   * the audit log: the command its hook proved, or what its screen showed.
   */
  private async approving(uid: string, ask: WindowView['ask'], actorUid: string | null | undefined, send: () => Promise<unknown>): Promise<'proven' | 'screen' | undefined> {
    if (!actorUid) return void (await send());
    const told = toldOf(ask);
    const judged = told?.proven ? 'proven' : 'screen';
    if (!asksLeave(ask ?? null)) return await send(), judged;
    const mine = { at: Date.now(), by: byName(this.registry.get(actorUid)?.title), what: approvedWhat(ask, told) };
    this.registry.setMeta(uid, 'ah.approved', withApproval(this.registry.get(uid)?.meta, mine));
    try {
      await send();
    } catch (err) {
      this.registry.setMeta(uid, 'ah.approved', approvals(this.registry.get(uid)?.meta).filter((a) => a.at !== mine.at));
      throw err;
    }
    return judged;
  }

  /**
   * Says a yes of yours for you (`send`), written down with the session first: what the agent writes
   * on it then has the line in front of it, also for who is looking on. Not sent, it wasn't said.
   */
  private async sayYes(uid: string, g: Omit<Given, 'at'>, send: () => Promise<void>): Promise<void> {
    const mine = { at: Date.now(), ...g };
    this.registry.setMeta(uid, 'ah.trusted', noted(this.registry.get(uid)?.meta, mine));
    try {
      await send();
    } catch (err) {
      this.registry.setMeta(uid, 'ah.trusted', given(this.registry.get(uid)?.meta).filter((x) => x.at !== mine.at));
      throw err;
    }
  }

  // ---------- launch / resume

  /** Starts under way (shutdown finishes them). */
  readonly starts = new Set<Promise<unknown>>();
  private stopping = false;
  /** ah is stopping: no session is brought back or restarted any more. */
  stopStarting(): void {
    this.stopping = true;
  }

  launch(o: Parameters<Core['launchNow']>[0]): ReturnType<Core['launchNow']> {
    const start = this.launchNow(o).finally(() => this.starts.delete(start));
    this.starts.add(start);
    return start;
  }

  private async launchNow(o: {
    preset: Preset;
    cwd: string;
    session: string;
    name: string;
    command: string;
    uid?: string;
    /** Told the id it goes by, before anything can see it. */
    chose?: (uid: string) => void;
    harnessId?: string;
    /** Resumed by an agent that can't resume: it starts a conversation of its own (Core.resume). */
    newConversation?: boolean;
    pendingResume?: boolean;
    meta?: Record<string, unknown>;
    /** Extra per-session environment variables (e.g., Checkout ports/temp dir), merged over Settings → Environment. */
    env?: Record<string, string>;
    /** The Space whose folder the command gives the agent beside its own, by id (prepareSpaceContext). */
    addedSpace?: string | null;
    /** How the checkout made for this very start is set up. No other start says it: resumed or restarted there, nothing is run again. */
    setup?: GivenSetUp | null;
    /** Runs once the window exists and is registered, just before the command is typed. */
    beforeCommand?: () => Promise<void>;
    /** The session's window, its agent gone: started there, in a fresh shell. Where that can't be, in a new one, and this stays open as a terminal of its own; unless it's to be `only` there. */
    into?: Pick<WindowView, 'id' | 'title'> & { only: boolean };
  }): Promise<{ uid: string; windowId: string; left?: string }> {
    if (o.session.startsWith(t.TERMINAL_PREFIX)) throw new CoreError(400, 'reserved terminal session name');
    const uid = o.uid ?? this.registry.freshId();
    o.chose?.(uid);
    let meta = o.setup ? { ...o.meta, 'ah.setup': keptSetUp(o.setup) } : o.meta;
    // A new agent conversation has no id yet: snapshot the transcript ids that
    // already exist so adoption binds by novelty (session identity), never by
    // recency. Taken before the agent starts, so its own transcript is novel.
    // Ids the caller already knows aren't this conversation (one it let go of) count too:
    // their transcript may not be written, or seen, yet.
    if (!o.harnessId && o.preset.feed) {
      const given = meta?.['ah.knownTranscripts'];
      const known = Array.isArray(given) ? given.filter((x): x is string => typeof x === 'string') : [];
      try {
        known.push(...(await discover()).filter((x) => x.harness === o.preset.id).map((x) => x.harnessId));
      } catch {}
      meta = { ...meta, 'ah.knownTranscripts': [...new Set(known)] };
    }
    // What the window starts with, and its fingerprint so Settings can tell
    // which running sessions predate a change. A store failure launches
    // without it rather than not at all.
    const baseEnv = await this.launchEnv().catch((err) => {
      console.error('session environment unavailable:', err);
      return {};
    });
    const sessionToken =
      typeof meta?.['ah.sessionToken'] === 'string' && meta['ah.sessionToken']
        ? (meta['ah.sessionToken'] as string)
        : randomBytes(24).toString('base64url');
    meta = { ...meta, 'ah.env': fingerprint(baseEnv), 'ah.sessionToken': sessionToken };
    const explicitSpace = chosenSpace(meta) ?? undefined;
    let sup = supervisionOf(meta);
    // Started in a Space with a Chief: the Chief's from the start, so it knows whom it reports to.
    if (o.preset.id !== 'shell' && sup?.role !== 'chief' && !sup?.managedBy) {
      const chosen = chosenSpace(meta);
      const chief = this.chiefOwning(chosen !== undefined ? chosen : this.spaceOfDir(o.cwd));
      if (chief && chief !== uid) {
        sup = claimedBy(sup, chief);
        meta = { ...meta, 'ah.supervision': sup };
      }
    }
    const told = toldRole(meta);
    const space = explicitSpace || houseRole(meta?.['ah.house'])?.space;
    const listenPort = this.portFn?.() ?? this.config.port;
    const env = {
      ...baseEnv,
      ...(o.env ?? {}),
      AH_PORT: String(listenPort),
      AH_SESSION_UID: uid,
      AH_SESSION_TOKEN: sessionToken,
      ...(space ? { AH_SPACE: space } : {}),
      ...(told?.role ? { AH_ROLE: told.role } : {}),
      ...(told?.managedBy ? { AH_MANAGED_BY: told.managedBy } : {}),
    };
    const setup = o.setup && 'command' in o.setup ? o.setup.command : undefined;
    // A setup is the whole checkout's; its agent goes to its own folder after it.
    const root = o.env?.AH_WORKSPACE_ROOT ?? o.cwd;
    const setsUp = setup ? await this.setups.prepare(uid, setup, { root, cwd: o.cwd, agent: o.command }) : null;
    // tmux has the window before ah hears which it is: until its record is written, no pass lists it.
    this.launching.add(uid);
    let windowId: string;
    let started: StartUndo | null = null;
    let left: { id: string; uid: string; back: string[][] } | null = null;
    let fresh: { prompt: string } | null = null;
    try {
      const ts = String(now());
      const options = {
        '@ah-uid': uid,
        '@ah-agent': o.preset.id,
        '@ah-created': ts,
        '@ah-seen': ts,
        ...(o.harnessId ? { '@ah-harness': o.preset.id, '@ah-harness-id': o.harnessId } : {}),
      };
      if (o.into) {
        // What sets a checkout up is typed only into a window just opened.
        const got = setsUp ? null : await freshShell(o.into.id, o.command, { cwd: o.cwd, env, options });
        if (got && 'prompt' in got) fresh = got;
        else if (got && (got.why === 'program' || o.into.only)) throw new CoreError(409, got.text, 'window_not_free');
        else left = { id: o.into.id, uid: this.registry.freshId(), back: await t.asItStands(o.into.id) };
      }
      windowId = fresh ? o.into!.id : await t.createWindow({
        session: o.session,
        cwd: setup ? root : o.cwd,
        name: o.name,
        env,
        options: { ...options, ...(o.command || setup ? { [t.STARTING]: uid } : {}), ...(setsUp ? t.afterSetup(setsUp) : {}) },
        // In the step the new one opens in: no pass sees two windows of the session, nor none.
        ...(left ? { leaves: t.asTerminal(left.id, left.uid, `${o.into!.title} (old terminal)`) } : {}),
      });
    } catch (err) {
      if (setsUp) await this.setups.drop(setsUp);
      throw err;
    } finally {
      this.launching.delete(uid);
    }
    try {
      this.sentAt.delete(uid);
      started = this.registry.starting(uid, {
        harness: o.preset.id,
        harnessId: o.harnessId,
        newConversation: o.newConversation,
        cwd: o.cwd,
        title: o.name,
        tmux: { session: o.session, windowId },
        pendingResume: o.pendingResume,
        // Of this start alone: a session resumed keeps the rest of its record.
        meta: { ...meta, 'ah.launchedAs': o.preset.id, 'ah.launch.space': o.addedSpace ?? undefined },
      });
      // Before the old agent of a relaunch is stopped: refused here, it goes on.
      if (o.command && !setsUp) await t.readyForLine(windowId, o.command);
      await o.beforeCommand?.();
      if (setsUp) {
        await this.setups.begin({ id: windowId, uid }, setsUp, { command: setup!, env: o.setup!.env ?? {} });
        // The one line ah types there: its agent is started by a file the shell reads.
        void keepPrompt(windowId, setsUp.typed.trim()).catch(() => {});
      } else if (o.command) {
        this.launchLine.set(windowId, o.command);
        const held = fresh ? await typeAlone(windowId, o.command, fresh.prompt) : await t.sendStartLine(windowId, o.command);
        if (held) throw new CoreError(409, held.text, 'window_not_free');
        // Known in a window it had before; read again, an agent's last words ("To go on, run codex resume …") could pass for it.
        if (!fresh) void keepPrompt(windowId, o.command).catch(() => {});
      }
      // Answer with the window already in the state, so the page that asked shows it at once
      // instead of polling for the next scheduled pass.
      await this.tick().catch(() => {});
      return { uid, windowId, ...(left ? { left: left.id } : {}) };
    } catch (err) {
      // One it had before stays, with the shell it has now.
      await (fresh ? t.renewCutShort(windowId) : t.killWindow(windowId)).catch(() => {});
      if (left) {
        await t.together(left.back).catch(() => {});
        this.registry.remove(left.uid);
      }
      if (setsUp) await this.setups.drop(setsUp);
      // Undo exactly what the start changed: a session being resumed keeps its record,
      // its queue and its links (it used to be deleted here, with all of them).
      if (started) this.registry.abandonStart(started);
      else if (!o.uid) this.registry.remove(uid);
      throw err;
    }
  }

  /** Its checkout is set up, or as far as it will be, and its agent about to start. Conversations begun while that ran aren't its own (launch). */
  private async startsAfterSetup(w: { id: string; uid: string }, then: t.AfterSetup): Promise<void> {
    this.launchLine.set(w.id, then.line);
    const { 'ah.knownTranscripts': known, 'ah.launchedAs': harness } = this.registry.get(w.uid)?.meta ?? {};
    if (!Array.isArray(known)) return;
    const since = (await discover().catch(() => [])).filter((x) => x.harness === harness).map((x) => x.harnessId);
    this.registry.setMeta(w.uid, 'ah.knownTranscripts', [...new Set([...known, ...since])]);
  }

  private setupCommand(uid: string): string | null {
    return (this.registry.get(uid)?.meta['ah.setup'] as { command?: string } | undefined)?.command ?? null;
  }

  /** How its setup ended (null: nobody can say) and the end of what it said, for one that didn't go well: kept, and its agent told when it failed. In the input lock. */
  private async setupEnded(w: { id: string; uid: string }, exit: number | null, said: Said | null): Promise<void> {
    const setup = this.registry.get(w.uid)?.meta['ah.setup'] as { ended?: number } | undefined;
    // Kept by the last ah, which didn't come to the rest.
    if (setup?.ended !== undefined) return;
    if (exit !== 0) await t.keepSetupSaid(w.id, said).catch((err) => console.error(`what the setup in ${w.id} said:`, err));
    this.registry.setMeta(w.uid, 'ah.setup', { ...setup, exit, ended: now(), ...(exit ? { untold: true } : {}) });
    if (this.queues.items(w.uid).length) this.tellSetup(w.uid);
  }

  /**
   * What a session's setup said when it didn't go well, its last part: null when that's not kept (its window is another by now, or
   * it had nothing to say). No `command`: it started without a setup, its project's not being answered for, say.
   */
  async setupSaid(uid: string): Promise<{ command: string | null; said: string | null; cut: boolean }> {
    const command = this.setupCommand(uid);
    if (!this.registry.get(uid)?.meta['ah.setup']) throw new CoreError(404, 'This session has no setup.');
    if (!command) return { command, said: null, cut: false };
    const id = this.registry.get(uid)?.tmux?.windowId;
    const said = id ? await t.setupSaidOf(id) : null;
    return { command, said: said?.text ?? null, cut: said?.cut ?? false };
  }

  /** Runs a setup once more for a session, `line` by now. `agreed` throws when it's not the one agreed to, and says with which variables. `open`: has a shell of the session's at its prompt, and calls back to type there, telling whether it's just `opened` for this, and with which environment (attachedTerminal.ts); its agent has the window the first one ran in. */
  async setUpAgain(uid: string, line: string, top: string, agreed: () => Promise<Record<string, string>>, open: (type: TypeIn) => Promise<unknown>): Promise<void> {
    const w = (await this.tick()).windows.find((x) => x.uid === uid);
    if (!this.setupCommand(uid) || !w?.setup) throw new CoreError(404, 'This session has no setup to run again.');
    if (settingUp(w) || w.setup.again) throw new CoreError(409, 'The setup is running.', 'setup_running');
    if (this.moving(uid)) throw new CoreError(409, 'it’s being moved to another machine', 'session_moving');
    await agreed();
    await open(async (id, opened, env) => {
      // Its terminal took a while to be ready.
      const held = await this.setups.again({ id, uid }, { command: line, env: await agreed() }, top, opened ? null : env, agreed);
      if (held) throw new CoreError(409, held, 'window_not_free');
    });
    await this.tick().catch(() => {});
  }

  /** A setup run once more is over: that line, and how it ended, is how the checkout is set up now. Not `ran`: that's as it was. */
  private async setupRanAgain(w: { id: string; uid: string }, command: string, exit: number | null, said: Said | null, ran: boolean): Promise<void> {
    const rec = ran ? this.registry.get(w.uid) : undefined;
    const { untold, ...kept } = (rec?.meta['ah.setup'] ?? {}) as { untold?: boolean };
    // Not heard of the first one yet, its agent needn't hear of it at all once it's cured.
    if (rec) this.registry.setMeta(w.uid, 'ah.setup', { ...kept, command, exit, ended: now(), ...(exit && untold ? { untold } : {}) });
    if (rec?.tmux) await t.keepSetupSaid(rec.tmux.windowId, exit === 0 ? null : said).catch(() => {});
    await t.setupAgainOver(w.id);
    this.tick().catch(() => {});
  }

  /** Puts in front of what its agent is sent that its checkout's setup failed: once, and with its first message, so nothing begins a turn of its own. `past`: its message goes in at a usage limit, and this with it. Answers whether it did. */
  private tellSetup(uid: string, past: { past?: true } = {}): boolean {
    const setup = this.registry.get(uid)?.meta['ah.setup'] as { command?: string; exit?: number; untold?: boolean } | undefined;
    if (!setup?.untold || !setup.command || !setup.exit || !this.launchedAgent(uid)) return false;
    const { untold: _, ...told } = setup;
    this.registry.setMeta(uid, 'ah.setup', told);
    const from = ahSays(uid, { kind: 'event', event: 'setup-failed' });
    this.queues.enqueue(uid, { id: randomUUID().slice(0, 8), text: wrapMessage(from, setupFailedWords(setup.command, setup.exit), this.senderHints(from)), enter: true, at: now(), from, ...past }, true);
    return true;
  }

  /**
   * Before this ah's first pass: the starts the last one was killed in the middle of. Their window has a
   * shell and no agent, and none is coming. A shell nobody touched is closed, with the record made for it;
   * any other is somebody's by now, and stays. Answers the uids whose agent never started.
   */
  async undoStartsCutShort(): Promise<string[]> {
    await this.setups.sweep().catch((err) => console.error('the folders of setups:', err));
    await t.renewCutShort().catch((err) => console.error('a shell half replaced:', err));
    const cut = await t.startsCutShort();
    if (!cut.length) return [];
    const procs = await procTree();
    for (const w of cut) {
      // Its checkout's setup is the next start's, in a window of its own.
      const setup = await t.afterSetupOf(w.windowId);
      if (setup) await setupBack(setup.root).catch((err) => console.error(`the setup of ${setup.root}:`, err));
      // Something runs in it: as good as printed on.
      const went = await t.closeUntouched(procs.get(w.panePid)?.length ? { ...w, activity: Infinity } : w).catch((err) => console.error(`start cut short (${w.windowId}):`, err));
      if (!went) continue;
      // A session it was to resume has an older record: that one stays, ended, as it was.
      const rec = this.registry.get(w.uid);
      if (rec && rec.lifecycle === 'starting' && Math.abs(rec.createdAt - w.created) <= 2) this.registry.remove(w.uid);
    }
    return cut.map((w) => w.uid);
  }

  /**
   * Brings a session back. `ref` is a registry id or `harness:harnessId` from discovery.
   * Live sessions are returned as-is: callers never need to know which case they hit.
   */
  /**
   * The agents a conversation's agent spawned, nested ones too (server/subagents). `ref` is
   * any session ref (a live uid, an ended record, `harness:id`) or a child's own, which
   * answers its whole tree with `self` naming it.
   */
  /** The conversation a subagent works for; null when that ref is no subagent here. */
  async rootOfSubagent(ref: string): Promise<string | null> {
    return (await this.subagents.rootOf(ref))?.harnessId ?? null;
  }

  async subagentTree(ref: string): Promise<SubagentTree & { self: string | null }> {
    const state = await this.current();
    let harness: SubagentHarness | null;
    let harnessId: string | null;
    let self: string | null = null;
    const up = await this.subagents.rootOf(ref);
    if (up) {
      ({ harness, harnessId } = up);
      self = ref;
    } else {
      const live = state.windows.find((w) => w.uid === ref);
      const rec = live ? undefined : this.registry.get(ref);
      if (live || rec) {
        const agent = live ? live.agent : rec!.harness;
        harness = subagentHarness(agent ? this.config.presets.find((p) => p.id === agent)?.feed : undefined);
        harnessId = live ? live.harnessId : (rec!.harnessId ?? null);
      } else {
        const i = ref.indexOf(':');
        if (i <= 0) throw new CoreError(404, 'session not found', 'session_not_found');
        harness = subagentHarness(ref.slice(0, i));
        harnessId = ref.slice(i + 1);
      }
    }
    if (!harness) throw new CoreError(404, "this session's agent has no subagents ah can read", 'no_subagents');
    const window = harnessId ? state.windows.find((w) => w.harnessId === harnessId && subagentHarness(w.agent ? this.config.presets.find((p) => p.id === w.agent)?.feed : undefined) === harness) : undefined;
    const t = harnessId ? (await discover(3000)).find((x) => x.harness === harness && x.harnessId === harnessId && !x.spawned) : undefined;
    const title = window?.title ?? t?.title ?? harness;
    if (!harnessId || !t) return { root: { ref: harnessId ? `${harness}:${harnessId}` : ref, uid: window?.uid ?? null, title, live: !!window }, nodes: [], self };
    const tree = await this.subagents.tree({ harness, harnessId, file: t.file, title, uid: window?.uid ?? null, live: { live: !!window, since: window?.createdAt ?? 0 } });
    if (self && !tree.nodes.some((n) => n.ref === self)) throw new CoreError(404, 'session not found', 'session_not_found');
    return { ...tree, self };
  }

  /**
   * `stillWanted` throws when it shouldn't start after all (an interruption dismissed meanwhile):
   * checked once its checkout and Space are ready, right before the launch.
   */
  /** `inPlace`: a live session whose agent has exited gets it started again in its window (asked for: Resume, never a send). */
  async resume(ref: string, o: { stillWanted?: () => void; inPlace?: boolean; /** By ah itself, after a crash. */ alone?: boolean; /** By the move itself, which holds it until it runs. */ moved?: boolean } = {}): Promise<Resumed> {
    // A Claude subagent runs inside its parent's process: there is nothing of its own to start.
    if (parseClaudeRef(ref)) throw new CoreError(409, "a subagent can't run on its own: its parent agent runs it", 'subagent_read_only');
    if (this.stopping) throw stoppingNow();
    const rec = this.registry.get(ref);
    this.here(rec);
    if (rec && !o.moved && this.moving(rec.id)) throw new CoreError(409, 'it’s being moved to another machine', 'session_moving');
    const key = rec?.harnessId ? `${rec.harness}:${rec.harnessId}` : ref;
    const pending = this.resuming.get(key);
    if (pending) return pending;
    const task = this.resumeOnce(ref, o.stillWanted, o.inPlace, o.alone);
    this.resuming.set(key, task);
    try {
      return await task;
    } finally {
      if (this.resuming.get(key) === task) this.resuming.delete(key);
    }
  }

  /**
   * Refuses a session on another host: its folder, window and conversation aren't here, and
   * started here it would be a second one. (Requests about one go to its host before this.)
   */
  private here(rec: SessionRecord | undefined): void {
    if (rec && !this.registry.isLocal(rec)) throw new CoreError(501, "that can't be done yet for a session on another host", 'unsupported_on_host');
  }

  private async resumeOnce(ref: string, stillWanted?: () => void, inPlace = false, alone = false): Promise<Resumed> {
    const state = await this.tick();
    let into: (WindowView & { only: boolean }) | undefined;
    const rec = this.registry.get(ref);
    if (rec && (rec.lifecycle === 'live' || rec.lifecycle === 'starting')) {
      const w = state.windows.find((w) => w.uid === rec.id);
      // Its agent gone, its shell left (agent_gone), and Resume asked for: the agent's own resume
      // of this conversation, in that window; what waited queued for it goes in once it's back. A
      // send never does this by itself (an agent quit on purpose stays quit until asked).
      if (inPlace && w && !settingUp(w) && this.agentGone(w)) {
        into = await this.resumesIn(w, rec, alone);
      }
      if (w && !into) return { uid: rec.id, windowId: w.id, resumed: false };
    }
    // The conversation already runs in another window (relaunched under a new uid, or
    // resumed from another device): that's where it is, not a second agent on it.
    if (rec?.harnessId) {
      // By the window's record, not by the process seen in it: a relaunched window is
      // the conversation's from the moment it's registered, before its agent is up.
      const running = state.windows.find((w) => {
        const r = w.uid !== rec.id ? this.registry.get(w.uid) : undefined;
        return !!r && (r.lifecycle === 'live' || r.lifecycle === 'starting') && r.harness === rec.harness && r.harnessId === rec.harnessId;
      });
      if (running) return { uid: running.uid, windowId: running.id, resumed: false };
    }

    let harness: string;
    let harnessId: string | undefined;
    let cwd: string;
    let title: string;
    let uid: string | undefined;
    let session = this.config.defaultSession;
    let meta: Record<string, unknown> | undefined;

    if (rec) {
      ({ harness, harnessId, cwd, title } = rec);
      uid = rec.id;
      if (rec.tmux?.session && (await t.hasSession(rec.tmux.session))) session = rec.tmux.session;
    } else {
      const [h, ...rest] = ref.split(':');
      const id = rest.join(':');
      const found = (await discover()).find((x) => x.harness === h && x.harnessId === id);
      if (!found) throw new CoreError(404, 'session not found', 'session_not_found');
      // A spawned thread goes on as a conversation of its own only once its tree has stopped:
      // while the agent that spawned it runs, it may still give it work.
      if (found.spawned) {
        if (found.spawned.kind !== 'spawn') throw new CoreError(409, 'the harness runs this thread itself', 'subagent_read_only');
        if (state.windows.some((w) => w.harnessId === found.spawned!.rootId || w.harnessId === found.spawned!.parentId)) {
          throw new CoreError(409, 'the agent that spawned this subagent is still running', 'subagent_running');
        }
      }
      ({ harness, harnessId, cwd, title } = found);
      title = shortTitle(title);
      meta = { 'ah.source': 'discovered' };
      // Already running somewhere (e.g. resumed from another device a moment ago)?
      const w = state.windows.find((w) => w.agent === harness && w.harnessId === harnessId);
      if (w) return { uid: w.uid, windowId: w.id, resumed: false };
    }

    const preset = await withCatalog(this.preset(harness));
    // An agent that can't open its conversation again starts a new one: ah follows that, not
    // the old id, whose transcript would never show what's sent now (and the chat would stop).
    const newConversation = !!harnessId && !resumesConversation(preset, harnessId);
    // The one it let go of is never its conversation again, written or not when it starts.
    const letGo = newConversation ? harnessId : undefined;
    const hadKnown = !harnessId || newConversation ? ((rec?.meta['ah.knownTranscripts'] as string[] | undefined) ?? []).filter((x) => typeof x === 'string') : [];
    if (newConversation) harnessId = undefined;
    const targetUid = uid ?? this.registry.freshId();
    const wtMeta = rec?.meta['ah.worktree'] as Worktree | undefined;
    // Recreate a reclaimed worktree at its original path and enforce exclusive writer ownership (CHK-2, CHK-5).
    const acquired = this.checkoutPort
      ? await this.checkoutPort.ensureForResume({ uid: targetUid, preset, cwd, worktreeMeta: wtMeta })
      : null;
    const resolvedCwd = acquired ? acquired.cwd : cwd;
    const dir = (await isDir(resolvedCwd)) ? resolvedCwd : homedir();
    const chosen = chosenSpace(rec?.meta);
    const explicitSpace = chosen ?? undefined;
    const spaceLookup = chosen === undefined ? this.spaceOfDir(dir) : chosen;
    const preparedSpace = spaceLookup && this.prepareSpaceContext
      ? await this.prepareSpaceContext(spaceLookup, dir, { explicit: true }).catch(() => null)
      : null;
    // Exact conversation when we know its id, else "most recent in this directory".
    // Previous launch mode/model are preserved (F42); flags that don't apply to
    // resume are dropped by the builder via `appliesTo`.
    const prevSel = rec ? resumeSelection((rec.meta ?? {}) as Record<string, unknown>) : {};
    const resumeSup = rec ? supervisionOf(rec.meta as Record<string, unknown>) : null;
    const resumePointer = this.composeLaunchPointer({
      spacePointer: preparedSpace?.shouldInjectPrompt ? preparedSpace.pointer : this.housePointer(rec?.meta),
      supervision: toldRole(rec?.meta),
      spaceName: spaceLookup,
      hasMcp: !!preset.mcp,
    });
    const resumeMcp = this.mcpLaunchOptions(preset);
    let command: string;
    let launchMeta: Record<string, unknown> | undefined = meta;
    try {
      const plan = buildLaunch(preset, {
        ...prevSel,
        resume: harnessId ?? true,
        ...(preparedSpace?.shouldAddDir || resumePointer
          ? {
              spaceContext: {
                ...(preparedSpace?.shouldAddDir ? { addDir: preparedSpace.contextDir } : {}),
                ...(resumePointer ? { pointer: resumePointer } : {}),
              },
            }
          : {}),
        ...(resumeMcp ? { mcp: resumeMcp } : {}),
      });
      command = plan.command;
      launchMeta = { ...plan.meta, ...meta };
    } catch {
      command = !preset.command ? '' : harnessId && preset.resumeId ? preset.resumeId.replace('{id}', harnessId) : (preset.resume ?? preset.command);
    }
    try {
      // Not wanted any more now that it's ready (dismissed while its checkout was made): nothing
      // starts, and the checkout made for it goes back (below).
      stillWanted?.();
      const out = await this.launch({
        preset,
        cwd: dir,
        session,
        name: title || preset.id,
        ...(into ? { into } : {}),
        command,
        uid: targetUid,
        harnessId,
        newConversation,
        pendingResume: true,
        env: { ...(acquired?.env ?? {}), ...(preparedSpace?.env ?? {}) },
        addedSpace: preparedSpace ? preparedSpace.added : null,
        meta: {
          ...launchMeta,
          // With the ones an earlier resume let go of: resumed again before its new conversation
          // has an id, it must still never take them back.
          ...(letGo || hadKnown.length ? { 'ah.knownTranscripts': [...new Set([...hadKnown, ...(letGo ? [letGo] : [])])] } : {}),
          ...(resumeSup ? { 'ah.supervision': resumeSup } : {}),
          ...(rec?.meta['ah.house'] ? { 'ah.house': rec.meta['ah.house'] } : {}),
          ...trustAgain(rec?.meta),
          ...(chosen !== undefined ? { 'ah.space': chosen ?? '' } : {}),
          ...(acquired?.checkoutId ? { 'ah.checkoutId': acquired.checkoutId } : {}),
        },
        setup: acquired?.setup,
      });
      if (resumeSup?.role === 'chief') {
        void Promise.resolve(this.onChiefActive?.({ uid: out.uid, space: resumeSup.space ?? spaceLookup ?? null })).catch(() => {});
      }
      if (out.left) {
        this.onWindowLeft?.(out.left);
        if (alone) this.registry.setMeta(out.uid, 'ah.wentBeside', true);
      }
      return { ...out, resumed: true };
    } catch (err) {
      await acquired?.rollback();
      throw err;
    }
  }

  // ---------- fork (F36): duplicate the conversation into its own worktree session

  /** The parent a fork would copy: a registry record, or a discovered conversation. */
  private async forkParent(ref: string): Promise<{ uid: string; rec?: SessionRecord; harness: string; harnessId?: string; cwd: string; title: string }> {
    const rec = this.registry.get(ref);
    if (rec) return { uid: rec.id, rec, harness: rec.harness, harnessId: rec.harnessId, cwd: rec.cwd, title: rec.title };
    const i = ref.indexOf(':');
    if (i > 0) {
      const found = (await discover()).find((x) => x.harness === ref.slice(0, i) && x.harnessId === ref.slice(i + 1));
      if (found) return { uid: ref, harness: found.harness, harnessId: found.harnessId, cwd: found.cwd, title: found.title };
    }
    throw new CoreError(404, 'session not found', 'session_not_found');
  }

  /** What the fork dialog needs to know before anything is created. */
  async forkInfo(ref: string): Promise<ForkInfo> {
    this.here(this.registry.get(ref));
    const parent = await this.forkParent(ref);
    const reason = forkUnavailableReason(parent.harness, parent.harnessId, !!this.config.presets.find((p) => p.id === parent.harness)?.fork);
    const head = await headInfo(expandHome(parent.cwd)).catch(() => null);
    const state = await this.current();
    const live = parent.rec ? state.windows.find((w) => w.uid === parent.rec!.id) : undefined;
    const sel = parent.rec ? resumeSelection(parent.rec.meta as Record<string, unknown>) : {};
    const preset = this.config.presets.find((p) => p.id === parent.harness);
    const mode = sel.mode ? preset?.modes?.find((m) => m.id === sel.mode) : undefined;
    // The title every screen shows ("Docs link audit"), not the record's window name ("claude").
    const title = live?.title || parent.title;
    return {
      canFork: !reason && !!head?.head,
      reason: reason ?? (head?.head ? null : 'forking needs a git repository with at least one commit: two sessions in one checkout would overwrite each other'),
      harness: parent.harness,
      title,
      suggestedName: `${title} (fork)`,
      branch: head?.branch ?? null,
      head: head?.head ? head.head.slice(0, 7) : null,
      dirty: head?.dirty ?? 0,
      busy: live?.status === 'busy',
      mode: sel.mode ?? null,
      model: sel.model ?? null,
      effort: sel.effort ?? null,
      dangerous: !!mode?.dangerous,
    };
  }

  /** Waits out a working session's turn, two minutes at most: a fork starts from what was said between turns. */
  private async betweenTurns(uid: string): Promise<void> {
    const deadline = Date.now() + 120_000;
    for (;;) {
      const live = (await this.current()).windows.find((w) => w.uid === uid);
      if (!live || live.status !== 'busy') return;
      if (Date.now() > deadline) throw new CoreError(409, 'the session is still working; a fork starts when its current turn ends, so try again shortly', 'busy');
      await sleep(500);
      await this.tick().catch(() => {});
    }
  }

  /**
   * Forks a session into a fresh worktree. The parent is never touched. An agent that
   * forks its own conversations (`Preset.fork`: Codex) is started on the parent's there
   * and the fork adopts the conversation it makes; for the rest ah copies the transcript
   * to a new conversation id homed in the worktree and resumes the copy.
   * A working parent is waited out (its transcript is mid-write); the copy,
   * the worktree and the launch roll back as one if anything fails midway.
   */
  async fork(ref: string, o: { name?: string; prompt?: string; /** Whose words its first message is. */ by: Says; model?: string; effort?: string; mode?: string; /** The owner asks (`ownerAsks`, http.ts). */ owner?: boolean; /** A person signed in forks it (`byPerson`, http.ts): the fork is theirs. */ person?: boolean } & ReturnType<typeof namedByHub>): Promise<ForkResult> {
    this.here(this.registry.get(ref));
    const parent = await this.forkParent(ref);
    const of = o.mode && !o.owner ? this.config.presets.find((p) => p.id === parent.harness) : undefined;
    const mode = of && resolvePermissionMode(of, o.mode);
    if (of && mode && loosens(of, parent.rec?.meta['ah.launch.mode'] as string | undefined, mode.id)) throw new CoreError(403, yoursOnly('let a session do more without asking'), PERSON_ONLY);
    const native = !!this.config.presets.find((p) => p.id === parent.harness)?.fork;
    const reason = forkUnavailableReason(parent.harness, parent.harnessId, native);
    if (reason) throw new CoreError(422, reason);

    // Wait for the live turn to end: the transcript is only consistent between turns.
    if (parent.rec) await this.betweenTurns(parent.rec.id);

    const preset = await withCatalog(this.preset(parent.harness));
    try {
      buildLaunch(preset, { mode: o.mode, model: o.model, effort: o.effort });
    } catch (err) {
      throw new CoreError(400, (err as Error).message);
    }
    await this.tick();
    const forkUid = o.uid ?? this.registry.freshId();
    // What it's forked from, at one moment between two turns: the commit, and how long the conversation was then.
    // Only that is asked in the parent's turn to be typed into. The checkout takes as long as the project's own hook
    // does, and the parent, and the pass over every session, which waits for that turn, go on meanwhile.
    const { head, name, source } = await this.withInput(parent.uid, async () => {
      const live = (await this.current()).windows.find((w) => w.uid === parent.uid);
      const found = (await discover()).find((x) => x.harness === parent.harness && x.harnessId === parent.harnessId);
      if (!found) throw new CoreError(422, 'no transcript found for this conversation; it may have been cleared or rotated');
      const head = await headInfo(expandHome(parent.cwd)).catch(() => null);
      if (!head?.head) throw new CoreError(422, 'forking needs a git repository with at least one commit: two sessions in one checkout would overwrite each other');
      if (live && (live.status === 'busy' || this.justSent(parent.uid))) throw new CoreError(409, 'the parent started another turn; try forking when it finishes');
      const name = (o.name?.trim() || `${live?.title || parent.title} (fork)`).slice(0, 80);
      return { head, name, source: { file: found.file, bytes: native ? 0 : (await stat(found.file)).size } };
    });

    const cwd = expandHome(parent.cwd);
    let wt: Worktree;
    /** Where in it the fork works: its parent's folder. */
    let at: string;
    let checkoutId: string | null = null;
    let checkoutEnv: Record<string, string> = {};
    let checkoutSetup: AcquiredCheckout['setup'] = null;
    let rollbackCheckout: () => Promise<void> = async () => {};
    try {
      if (this.checkoutPort) {
        const acq = await this.checkoutPort.acquireForLaunch({
          uid: forkUid,
          preset,
          cwd,
          name,
          explicitWorktree: true,
          fromRef: head.head,
        });
        wt = acq.worktree!;
        at = acq.cwd;
        checkoutId = acq.checkoutId;
        checkoutEnv = acq.env;
        checkoutSetup = acq.setup;
        rollbackCheckout = acq.rollback;
      } else {
        wt = await createWorktree(cwd, name, head.head);
        at = await sameFolderIn(wt.path, cwd);
        rollbackCheckout = async () => {
          await removeWorktree(wt.path, true).catch(() => {});
        };
      }
    } catch (err) {
      if (err instanceof GitError) throw new CoreError(400, err.message);
      throw err;
    }

    let copied: { harnessId: string; file: string } | null = null;
    try {
      // The agent forks its own (Codex): nothing to copy, the parent's conversation is what it's given. As it is
      // by then: a turn begun meanwhile is waited out too.
      if (native) {
        if (parent.rec) await this.betweenTurns(parent.rec.id);
      } else {
        copied = await copyTranscript(parent.harness, source.file, at, source.bytes);
        this.copied(copied.file);
      }
    } catch (err) {
      await rollbackCheckout();
      if (err instanceof ForkError) throw new CoreError(err.status, err.message);
      if (err instanceof CoreError) throw err;
      throw new CoreError(500, `fork failed while copying the conversation: ${(err as Error).message}`);
    }

    const parentChosen = parent.rec ? chosenSpace(parent.rec.meta) : undefined;
    const forkSpaceLookup = parentChosen === undefined ? this.spaceOfDir(at) : parentChosen;
    const preparedSpace = forkSpaceLookup && this.prepareSpaceContext
      ? await this.prepareSpaceContext(forkSpaceLookup, at, { explicit: true }).catch(() => null)
      : null;
    const inherited = parent.rec ? resumeSelection(parent.rec.meta as Record<string, unknown>) : {};
    const sel = { mode: o.mode ?? inherited.mode, model: o.model ?? inherited.model, effort: o.effort ?? inherited.effort };
    const forked = withYoursMeta(o.person === true, this.forkedMeta(parent));
    const forkPointer = this.composeLaunchPointer({
      spacePointer: preparedSpace?.shouldInjectPrompt ? preparedSpace.pointer : this.housePointer({ 'ah.house': o.house }),
      supervision: o.house ?? supervisionOf(forked),
      spaceName: forkSpaceLookup,
      hasMcp: !!preset.mcp,
    });
    const forkMcp = this.mcpLaunchOptions(preset);
    let command: string;
    let launchMeta: Record<string, unknown>;
    try {
      const plan = buildLaunch(preset, {
        ...sel,
        ...(copied ? { resume: copied.harnessId } : { fork: parent.harnessId }),
        ...(preparedSpace?.shouldAddDir || forkPointer
          ? {
              spaceContext: {
                ...(preparedSpace?.shouldAddDir ? { addDir: preparedSpace.contextDir } : {}),
                ...(forkPointer ? { pointer: forkPointer } : {}),
              },
            }
          : {}),
        ...(forkMcp ? { mcp: forkMcp } : {}),
      });
      command = plan.command;
      launchMeta = { ...plan.meta };
    } catch (err) {
      if (copied) await removeCopiedTranscript(copied.file);
      await rollbackCheckout();
      throw new CoreError(400, (err as Error).message);
    }
    let session = this.config.defaultSession;
    if (parent.rec?.tmux?.session && (await t.hasSession(parent.rec.tmux.session))) session = parent.rec.tmux.session;
    // The fork's conversation is the copy, resumed; or one the agent makes, adopted when it
    // appears: forking its own (Codex, from the parent's), or opening the copy as a new one
    // of its own (Muse). What it was given is known, never taken for it.
    const given = copied ? copied.harnessId : parent.harnessId!;
    const anew = !copied || FORK_OPENS_ANEW.has(parent.harness);
    let out: { uid: string; windowId: string };
    try {
      out = await this.launch({
        preset,
        cwd: at,
        session,
        name,
        command,
        uid: forkUid,
        ...(anew ? { newConversation: true } : { harnessId: given }),
        pendingResume: true,
        env: { ...(checkoutEnv ?? {}), ...(preparedSpace?.env ?? {}) },
        addedSpace: preparedSpace ? preparedSpace.added : null,
        meta: {
          ...launchMeta,
          'ah.worktree': wt,
          ...(checkoutId ? { 'ah.checkoutId': checkoutId } : {}),
          ...forked,
          ...(o.house ? { 'ah.house': o.house } : {}),
          ...(anew ? { 'ah.knownTranscripts': [given] } : {}),
          // ah's copy that Muse opened as a conversation of its own: the fork's, not History's.
          ...(copied && FORK_OPENS_ANEW.has(parent.harness) ? { 'ah.forkCopy': copied.harnessId } : {}),
        },
        setup: checkoutSetup,
      });
    } catch (err) {
      if (copied) await removeCopiedTranscript(copied.file);
      await rollbackCheckout();
      throw err;
    }

    let prompt: SendResult['outcome'] | null = null;
    if (o.prompt?.trim()) {
      prompt = await this.send(out.uid, o.prompt.trim(), true, undefined, { by: o.by, actorUid: null }).then((r) => r.outcome).catch(() => null);
    }
    this.tick().catch(() => {});
    // A fork whose conversation its agent makes (Codex forking its own, Muse opening the copy as
    // a new one) has none to name yet: '' (a string, as apps read it).
    return { uid: out.uid, id: out.windowId, harnessId: copied && !FORK_OPENS_ANEW.has(parent.harness) ? copied.harnessId : '', worktree: wt.path, branch: wt.branch, base: head.head.slice(0, 7), prompt };
  }

  /** What a fork has of its parent's: whose it is, its Space, and that it's one. A supervised session's fork is supervised too. */
  private forkedMeta(parent: { uid: string; title: string; rec?: SessionRecord }): Record<string, unknown> {
    const sup = supervisionOf(parent.rec?.meta);
    const inherited = sup?.managedBy ? { ...sup, role: sup.role === 'chief' ? 'worker' as const : sup.role } : sup?.space ? { space: sup.space } : null;
    const chosen = parent.rec ? chosenSpace(parent.rec.meta) : undefined;
    const before: ForkMeta | null = parent.rec ? forkMetaOf(parent.rec) : null;
    const fork: ForkMeta = {
      parentUid: parent.uid,
      rootUid: before?.rootUid ?? parent.uid,
      rootTitle: before?.rootTitle ?? parent.title,
      forkedAt: now(),
      forkSeq: this.registry.forksOf(parent.uid).length + 1,
    };
    return {
      ...(inherited ? { 'ah.supervision': inherited } : {}),
      ...(chosen !== undefined ? { 'ah.space': chosen ?? '' } : {}),
      // Its choice, for the Space's folder; the fork's own is its project's to ask about.
      ...(answersTrust(parent.rec?.meta) ? { 'ah.launch.trust': 'used' } : {}),
      'ah.order': this.nextOrder(),
      'ah.fork': fork,
    };
  }

  /** What this House keeps of a session that one on another host makes, or becomes (server/hosts/elsewhere.ts). */
  madeFrom(rec: SessionRecord, how: 'fork' | 'relaunch' | 'continue'): Record<string, unknown> {
    if (how === 'relaunch') return { ...rec.meta };
    if (how === 'fork') return this.forkedMeta({ uid: rec.id, title: rec.title, rec });
    const space = this.spaceOf(rec.id);
    const chief = this.chiefOwning(space);
    return { 'ah.order': this.nextOrder(), 'ah.space': space ?? '', ...(chief ? { 'ah.supervision': claimedBy(null, chief) } : {}) };
  }

  /** `oldUid` goes on as `newUid`: what others keep of it follows. */
  async replaced(oldUid: string, newUid: string): Promise<void> {
    // Preserve Chief / supervisor continuity across relaunch: rebind all managed workers' managedBy.
    for (const child of this.registry.everywhere()) {
      const sup = supervisionOf(child.meta as Record<string, unknown>);
      if (sup?.managedBy === oldUid) this.registry.setMeta(child.id, 'ah.supervision', { ...sup, managedBy: newUid });
    }
    // Its draft moves in this step, and its ids are read as they are from here.
    const followed = Promise.resolve(this.onRekey?.(oldUid, newUid));
    this.following.delete(oldUid);
    for (const [from, to] of this.wentOnAs) if (to === oldUid) this.wentOnAs.set(from, newUid);
    this.wentOnAs.set(oldUid, newUid);
    if (this.wentOnAs.size > 500) this.wentOnAs.delete(this.wentOnAs.keys().next().value!);
    await followed.catch(() => {});
  }

  // ---------- send (F8 alive/dead branch, F22 durable queue)

  /**
   * Delivers a prompt to a session wherever it is: typed in now if the agent is idle,
   * queued until its next idle moment if busy, and resumed first if it isn't running.
   */
  async send(ref: string, text: string, enter: boolean, launchChange: LaunchChange | undefined, o: SendOptions): Promise<SendResult> {
    const by = saysOf(o);
    const actorUid = actorOf(o);
    const said = 'said' in o ? o.said : undefined;
    /** ah's own word, or the session's or nobody's it's from: never the owner's. */
    const from0 = said ?? (typeof by === 'string' ? null : by);
    const owner = 'said' in o ? o.owner : by === 'owner' && !actorUid;
    text = t.typeable(text);
    if (!text) throw new CoreError(400, 'empty message', 'empty_message');
    const resolvedTarget = this.registry.uidOf(ref) ?? ref;
    const controlMode = this.assertControl(actorUid, resolvedTarget, 'send');
    if (controlMode === 'upward_communicate') {
      if (!enter) {
        throw new CoreError(403, 'unidirectional control: cannot type raw keystrokes (enter=false) into a supervisor session; use a normal message or `ah mail send`', 'upward_control_denied');
      }
      const liveNow = await this.windowAnywhere(resolvedTarget);
      if (!liveNow) {
        throw new CoreError(403, 'unidirectional control: a child session cannot resume a stopped supervisor; leave a message with `ah mail send`', 'upward_control_denied');
      }
      if (liveNow.status === 'waiting') {
        throw new CoreError(403, 'unidirectional control: cannot send directly while supervisor is waiting on a prompt; leave a message with `ah mail send`', 'upward_control_denied');
      }
    }
    // Asked again for a message it named: answered before anything else happens (no
    // resume, no picker row, not remembered twice) — wherever the conversation is now.
    const again = o.id ? this.namedAgain(ref, o.id) : null;
    if (again) return queuedForGood(this.registry, resolvedTarget, again);
    const there = this.registry.get(resolvedTarget);
    // Left in an agent's box, they'd go in with your next message, as yours.
    const left = () => yoursOnly('leave words in an agent’s message box');
    if (!enter && !owner && (there?.harness !== 'shell' || (await this.windowAnywhere(resolvedTarget))?.agent)) throw new CoreError(403, left(), PERSON_ONLY);
    if (there && this.moving(there.id)) throw new CoreError(409, 'it’s being moved to another machine: send it again in a moment', 'session_moving');
    if (there && !this.registry.isLocal(there)) {
      if (launchChange || !this.sayElsewhere) this.here(there);
      return this.sendElsewhere(there, text, enter, controlMode, o, actorUid, owner);
    }
    const target = await this.resume(ref);
    /** Not a message: what picks a row of the request its sender saw. Its screen is read now, not as it last was. */
    const picks = !!o.prompt && enter && oneKey(text);
    const state = target.resumed || picks ? await this.tick() : await this.current();
    // A message that is just one of the picker's keys ("2", "y") picks that row, as
    // typing it in the terminal would; anything else waits for the picker to go. Never what ah
    // says itself: your answer to one question ("2") isn't one to whatever it asks now.
    const shown = state.windows.find((w) => w.id === target.windowId);
    // One key for a request that's gone is no message either: it would wait in line, or start a turn of one letter.
    if (picks && (shown?.status !== 'waiting' || shown.askId !== o.prompt)) {
      throw shown?.status === 'waiting' ? new CoreError(409, 'it is asking something else now', 'prompt_changed') : new CoreError(409, 'it is no longer waiting', 'not_waiting');
    }
    const row = enter && from0?.by !== 'ah' && !target.resumed && shown?.agent && shown.status === 'waiting' ? pickerRow(shown.ask?.options, text) : undefined;
    if (row) {
      if (controlMode === 'upward_communicate') {
        throw new CoreError(403, 'unidirectional control: a child session cannot answer its supervisor\'s prompt', 'upward_control_denied');
      }
      await this.choose(shown!.uid, row.key, actorUid, o.prompt, o.person === true && !from0, o.device, owner && !from0 && (o.unattended ? 'unattended' : true));
      if (o.id) this.queues.noteDelivered(shown!.uid, o.id);
      return queuedForGood(this.registry, shown!.uid, { outcome: 'delivered', windowId: target.windowId, resumed: false, queued: 0 });
    }
    // An agent session whose agent isn't up yet (just launched, its window still a shell) is one
    // too: what's sent waits in its queue for the agent, and goes in as it was meant.
    const toAgent = !!shown?.agent || this.launchedAgent(target.uid);
    // Said by another session or by the host, not by you: it says so (server/envelope.ts).
    const from = !toAgent || !enter ? null : said !== undefined ? said : this.senderOf(from0, state, target.uid);
    if (o.remember !== false && yours(o)) this.remember(text);
    // A session's link in a message to an agent: which session it is, and how to read it.
    if (toAgent) text = linkHints(text, (uid) => state.windows.some((x) => x.uid === uid) || !!this.registry.get(uid) || !!o.sessions?.includes(uid), this.ahCommand);
    const words = text;
    if (from) text = wrapMessage(from, text, this.senderHints(from));
    const out = await this.withInput<SendResult>(target.uid, async () => {
      const w = state.windows.find((w) => w.id === target.windowId);
      const queued = this.queues.items(target.uid);
      // A caller that names its message (a continuation, a scheduled run) can ask again
      // after a crash or a retry: already waiting in the queue, it isn't queued twice.
      if (o.id && queued.some((q) => q.id === o.id)) {
        return { outcome: 'queued', windowId: target.windowId, resumed: target.resumed, queued: queued.length, queueId: o.id };
      }
      // …and already typed (directly, or from the queue), it isn't typed twice.
      if (o.id && this.queues.wasDelivered(target.uid, o.id)) {
        return { outcome: 'delivered', windowId: target.windowId, resumed: false, queued: queued.length };
      }
      // A waiting agent is blocked on your input: what you send now is the
      // answer to its question or approval prompt, so it is typed immediately
      // instead of queued behind the turn that asked. (The ticker never flushes
      // the queue into a waiting session, so queueing here would strand it.)
      // Shells take input immediately (a dev server is always "busy"); agents get queued while working.
      // A just-launched agent (a new session's first prompt) waits for the queue until
      // its UI is up: before that, Enter doesn't submit. Its process may not exist yet
      // (the window still looks like a shell), so the launch record says what it is.
      const settled = !!w?.agent && (w.status !== 'busy' || this.sentAt.has(w.uid));
      const fresh = !!w && (settingUp(w) || (starting(w) && !settled && (!!w.agent || this.launchedAgent(w.uid))));
      // A screen in front of the prompt (trust, sign-in, setup), a picker or a question
      // dialog is not a question this text answers: the TUI drops the paste and takes the
      // Enter as its highlighted row, so the text would vanish and the row be chosen for
      // you. It waits in the queue and goes in once that's answered and the agent is at
      // its prompt. (The dialog is answered with its own form: POST …/questions.) So does a
      // permission request, its rows listed or not: a pane too short for them lists none.
      let held: SendResult['held'] =
        w?.agent && w.status === 'waiting' ? (w.ask?.gate?.kind ?? (w.ask?.options?.length || w.ask?.kind === 'choice' || asksLeave(w.ask) ? 'picker' : undefined)) : undefined;
      // One answer per question, from any device (answers.ts): a second answer to the one
      // just answered would land as a new turn nobody asked for, so it's refused, as a
      // second approve is. Text typed without Enter answers nothing and claims nothing.
      const free = !target.resumed && !!w && !fresh;
      // An agent session with no agent in it any more (it crashed, it was quit, its command
      // failed) and its shell left behind: typed now, the message would run as a command
      // there. It waits in the queue for an agent in the window, or for the conversation to
      // be resumed, where the queue follows it.
      const gone = free && this.agentGone(w);
      const asking = free && !!w.agent && w.status === 'waiting' && !held;
      if (controlMode === 'upward_communicate' && w?.status === 'waiting') {
        throw new CoreError(403, 'unidirectional control: cannot send directly while supervisor is waiting on a prompt; leave a message with `ah mail send`', 'upward_control_denied');
      }
      if (w?.status === 'waiting') {
        if (actorUid === target.uid) throw new CoreError(403, 'a session cannot answer its own waiting prompt', 'self_control_denied');
        // Yours from the command line waits in line behind a picker, as ah's own does: only what would answer it now is refused.
        if (actorUid || (asking && from0?.by !== 'ah')) this.guard(w, actorUid, owner);
      }
      // Words are typed as the answer to what it asks: not to another question than the one they were written for.
      if (asking && enter && o.prompt && w.askId !== o.prompt) throw new CoreError(409, 'it is asking something else now', 'prompt_changed');
      if (asking && enter && !this.answers.claim(w.uid, w.askId ?? null, Date.now(), { counts: toApprove(w.ask) })) throw new CoreError(409, 'that question was just answered', 'already_answered');
      const answering = asking;
      // One not yet seen in the conversation goes first: this one waits its turn behind it.
      // At its usage limit it would refuse it: what another session or the host says waits in line for
      // the reset, as the queue does. What you say goes in now, past those, which stay as they are: you
      // see what it answers, and an answer is what lets them go. With one still to be seen, right after it.
      const limited = free && !gone && this.atLimit(w);
      const refused = limited && !owner && !launchChange;
      const past = owner && !!w?.agent && this.views.limitedUntil(w) !== null ? { past: true as const } : {};
      const told = toAgent && enter && !answering && this.tellSetup(target.uid, past);
      const ready = free && !gone && !refused && !told && (answering || queued.length === 0 || (limited && owner)) && (answering || !w.agent || (!this.justSent(w.uid) && !this.queues.watching(w.uid) && (w.status === 'idle' || w.status === 'attention')));
      // Looked at before it reads as working, which would be taken back.
      const block = ready && !answering ? await this.asksFirst(w) : null;
      if (block === 'list' || block === 'maybe') held = 'picker';
      if (ready && !block) {
        // Watched like a queued follow-up until the conversation shows it. An answer isn't:
        // it reaches the conversation as the agent's dialog records it, not as a message.
        const sent: QueueItem = { id: o.id ?? randomUUID().slice(0, 8), ...(o.id ? { named: true } : {}), text, enter, at: now(), ...past };
        const mark = w.agent && !answering ? await this.queues.markFor(w, sent) : null;
        if (w.agent) {
          this.markSent(w.uid);
          if (enter && !answering) this.clocks.begin(w.uid);
          // Snapshot before the prompt lands, so the turn starts from a known state (F39).
          if (enter) await this.snapshots.turnStart(target.uid, words);
        }
        let exited = false;
        // Watched from before it's typed, as one from the queue is: ah stopping halfway still owes it.
        if (mark) {
          this.queues.join(target.uid, sent, mark);
          // Yours goes in all the same: you wait for it, and nothing on disk owes it. Another session's, or ah's own (a job, a
          // continuation), is asked for again under its id by an ah that starts next, which couldn't know that it's in: it waits in line.
          if (!(await this.queues.kept(target.uid)) && !owner) {
            this.queues.leave(target.uid, sent);
            this.sentAt.delete(w.uid);
            exited = true;
          }
        }
        if (!exited) try {
          await this.typeInto(w, text, enter, sent.id, !enter && !owner);
        } catch (err) {
          if (err instanceof t.NotItsShell) throw new CoreError(403, left(), PERSON_ONLY);
          // Its sender is told that it failed.
          if (mark) this.queues.leave(target.uid, sent);
          const typedNothing = err instanceof t.PasteError && !err.typed;
          // Nothing for it to work on.
          if (typedNothing) this.sentAt.delete(w.uid);
          else if (w.agent) this.queues.mayBeLeft(target.uid, text);
          // Some of it landed: it counts as typed (never twice), and still fails here.
          if (o.id && !typedNothing) this.queues.noteDelivered(target.uid, o.id);
          // Nothing reached it: the question is still unanswered.
          if (answering && enter && typedNothing) this.answers.release(w.uid, w.askId ?? null);
          if (err instanceof t.BoxHeld) throw new CoreError(409, err.message);
          // Your answer goes in now or not at all: later it would be a message to whatever runs by then.
          if (answering && owner && err instanceof BoxCovered) throw new CoreError(409, `${err.message}; your answer wasn’t sent${err instanceof CantTellOver ? '. Send it again, and it goes in all the same' : ''}`);
          // Its agent exited meanwhile, or asks something now: queued like one sent after it had (below).
          if (!(err instanceof AgentExited || err instanceof t.PromptUp)) throw err;
          exited = true;
          if (err instanceof t.PromptUp && !(err instanceof BoxCovered)) held = 'picker';
        }
        if (!exited) {
          if (mark) this.queues.delivered(target.uid, sent, mark);
          else if (o.id) this.queues.noteDelivered(target.uid, o.id);
          if (launchChange) this.applyLaunchChange(target.uid, launchChange);
          return { outcome: 'delivered', windowId: target.windowId, resumed: false, queued: 0 };
        }
      }
      // Later, whatever runs there by then would have them.
      if (!enter && !owner) throw new CoreError(403, left(), PERSON_ONLY);
      const item: QueueItem = {
        id: o.id ?? randomUUID().slice(0, 8),
        ...(o.id ? { named: true } : {}),
        text,
        enter,
        at: now(),
        ...(launchChange ? { launchChange } : {}),
        ...past,
      };
      const queuedCount = this.queues.enqueue(target.uid, item);
      return { outcome: 'queued', windowId: target.windowId, resumed: target.resumed, queued: queuedCount, queueId: item.id, ...(fresh ? { starting: true } : {}), ...(held ? { held } : {}), ...(held === 'trust' ? { trust: true } : {}) };
    });
    // Out of the lock: a write under way holds up no key typed into the session.
    const res = await queuedForGood(this.registry, target.uid, out);
    this.onSent?.(words);
    return res;
  }

  private atLimit(w: WindowView): boolean {
    return !!w.agent && w.status !== 'busy' && w.status !== 'waiting' && this.views.limitedUntil(w) !== null;
  }

  /** Every record of `ref`'s conversation here: a relaunch goes on with it under a new uid. One elsewhere keeps its own account of what went in. */
  private recordsOf(ref: string): SessionRecord[] {
    const known = this.registry.uidOf(ref);
    const rec = known ? this.registry.get(known) : undefined;
    if (!rec || !this.registry.isLocal(rec)) return [];
    return rec.harnessId ? this.registry.all().filter((r) => r.harness === rec.harness && r.harnessId === rec.harnessId) : [rec];
  }

  /**
   * A named message asked for again: already typed into the conversation (under any of
   * its records — a relaunch moves it to a new uid), or still queued where it runs now.
   * A queued one on a stopped record is left to the send, whose resume delivers it.
   */
  private namedAgain(ref: string, id: string): SendResult | null {
    const records = this.recordsOf(ref);
    const answer = (r: SessionRecord, outcome: SendResult['outcome']): SendResult => {
      const queued = this.queues.items(r.id);
      return { outcome, windowId: r.tmux?.windowId ?? '', resumed: false, queued: queued.length, ...(outcome === 'queued' ? { queueId: id } : {}) };
    };
    const typed = records.find((r) => this.queues.wasDelivered(r.id, id));
    if (typed) return answer(typed, 'delivered');
    const waiting = records.find((r) => (r.lifecycle === 'live' || r.lifecycle === 'starting') && this.queues.items(r.id).some((q) => q.id === id));
    return waiting ? answer(waiting, 'queued') : null;
  }

  /** What became of the message its sender named `id`: waiting; being typed in, or watched for; in the conversation; or not here (never arrived, or taken out). A session that isn't this host's, it can't say that of. */
  messageNamed(ref: string, id: string): 'queued' | 'delivering' | 'delivered' | null {
    const records = this.recordsOf(ref);
    if (!records.length) throw new CoreError(404, 'session not found', 'session_not_found');
    if (records.some((r) => this.queues.inHand(r.id, id))) return 'delivering';
    const known = this.namedAgain(ref, id);
    return known && (known.outcome === 'queued' ? 'queued' : 'delivered');
  }

  /** Whether the message its sender named `id` is no turn yet: queued, being typed in, or typed in and not in the conversation so far. Not of another machine's session. */
  messageWaits(ref: string, id: string): boolean {
    return this.recordsOf(ref).some((r) => this.queues.waits(r.id, id));
  }

  /** Where that message stands in its conversation, as the queue that typed it saw; that it `waits` still; that it was `typed` in, with no line known; null: not known here. */
  messagePlace(ref: string, id: string): { file: string; turn: number } | 'waits' | 'typed' | null {
    const uids = this.recordsOf(ref).map((r) => r.id);
    // First: one a stop handed back waits again, wherever it stood.
    if (uids.some((uid) => this.queues.waits(uid, id))) return 'waits';
    return uids.map((uid) => this.queues.placeOf(uid, id)).find(Boolean) ?? (uids.some((uid) => this.queues.wentIn(uid, id)) ? 'typed' : null);
  }

  /** The conversation message `id` was typed into: its agent's id for it, its file once there is one, when it was typed, and how long that was then. Null when that isn't known. */
  async messageInto(ref: string, id: string): Promise<{ conversation: string; file: string | null; at: number; size: number } | null> {
    const [r, into] = this.recordsOf(ref).map((r) => [r, this.queues.intoOf(r.id, id)] as const).find(([, into]) => into) ?? [];
    return r && into?.conversation ? { ...into, conversation: into.conversation, file: await this.transcriptFile(r.id, into.conversation, FOUND_LATE_MS) } : null;
  }

  /** What's known here of how far message `id` got: whether it only waits, or may have reached the agent (`Went`). */
  messageWent(ref: string, id: string): Went {
    const records = this.recordsOf(ref);
    const waits = records.some((r) => this.queues.waits(r.id, id));
    if (!records.some((r) => this.queues.wentIn(r.id, id) || this.queues.placeOf(r.id, id))) return waits ? 'waits' : 'none';
    // Still seen to: the queue finds it, or says that it can't.
    if (waits) return 'sent';
    return records.some((r) => ((c) => !!c && !!r.harnessId && c !== r.harnessId)(this.queues.intoOf(r.id, id)?.conversation)) ? 'moved' : 'sent';
  }

  private applyLaunchChange(uid: string, change: LaunchChange) {
    if (change.model !== undefined) this.registry.setMeta(uid, 'ah.launch.model', change.model === 'default' ? undefined : change.model);
    if (change.effort !== undefined) this.registry.setMeta(uid, 'ah.launch.effort', change.effort === 'default' ? undefined : change.effort);
  }

  /**
   * Where a live window's line transcript ends now: to look for a delivery after it.
   * From the window itself, not feedSource (which reads the state a tick is building).
   */
  /**
   * Where the window's conversation ends before ah types into it, read the way its chat
   * view reads it (any harness with a feed); null for one ah can't read (a shell, a
   * custom agent), which nothing then confirms.
   */
  private async transcriptMark(w: WindowView, text?: string): Promise<ConversationMark | null> {
    const adapter = this.feedOf(w.uid, w.agent);
    if (!confirms(adapter)) return null;
    const conversation = w.harnessId ?? this.registry.get(w.uid)?.harnessId;
    const mark = { ...(await markConversation(adapter, await this.transcriptFile(w.uid, w.harnessId))), ...(conversation ? { conversation } : {}) };
    // How many turns were already these words. Every caller gets it, including a delivery from
    // outside the queue. A failed count leaves it off: a later rewrite then claims nothing.
    // Grok's prompt_index is recorded too: a rewrite moves the bytes and keeps the index.
    if (!mark.file) return mark;
    // The count first: a turn written between the two reads is then an older index and one copy
    // more, which claims nothing. The other way round it would be taken for this send.
    const prior = text ? await copiesBefore(mark.file, text, adapter).catch(() => null) : null;
    const prompt = adapter === 'grok' ? await lastPrompt(mark.file).catch(() => null) : null;
    return { ...mark, ...(typeof prior === 'number' ? { prior } : {}), ...(typeof prompt === 'number' ? { prompt } : {}) };
  }

  /** The file of the conversation a message was typed into; null while there's none. */
  private async fileOfMark(uid: string, mark: ConversationMark): Promise<string | null> {
    return mark.file ?? (mark.conversation ? await this.transcriptFile(uid, mark.conversation) : null) ?? (await this.transcriptFile(uid));
  }

  /** For each message ah typed into the session, whether its conversation has it after its mark. */
  private async landed(uid: string, sought: Sought[]): Promise<Landing[]> {
    // Its first message, and still no conversation once the agent settled: agents write theirs
    // when they take one, so it wasn't taken (Grok's start screen kept it in its box).
    const found = sought.map((): Landing => ({ landed: 'no' }));
    const look = async (files: Array<string | null>, take: (i: number, there: Landing) => void) => {
      for (const file of new Set(files)) {
        if (!file) continue;
        const at = files.flatMap((f, i) => (f === file ? [i] : []));
        const there = await findLanded(file, at.map((i) => sought[i]));
        at.forEach((i, k) => take(i, there[k]));
      }
    };
    const into = await Promise.all(sought.map((s) => this.fileOfMark(uid, s.mark)));
    await look(into, (i, there) => (found[i] = there));
    // The session has gone on in another conversation since: it may be there, or in the first one's file, not found yet.
    // One that's in neither may have been taken all the same: nobody can tell, so it's never typed again.
    const current = this.registry.get(uid)?.harnessId;
    const moved = sought.map(({ mark }, i) => !!current && !!mark.conversation && mark.conversation !== current && found[i].landed !== 'yes');
    if (moved.some(Boolean)) {
      const now = await this.transcriptFile(uid);
      moved.forEach((m, i) => m && (found[i] = { landed: 'unsure', elsewhere: true }));
      await look(moved.map((m, i) => (m && into[i] !== now ? now : null)), (i, there) => there.landed === 'yes' && (found[i] = there));
    }
    return found;
  }

  /** Whether the agent answered the first of `sought`, typed into it a moment ago with the rest (yes when nobody can tell). */
  private async answered(uid: string, sought: Sought[]): Promise<boolean> {
    const file = await this.fileOfMark(uid, sought[0].mark);
    return file ? conversationAnswered(file, sought) : true;
  }

  /**
   * How far the turn for message `id` is, by what's kept and what the agent's own hook said, however
   * short the turn was: it `waits` (queued, not in the conversation yet, or only just), it `ended`, or
   * null where that can't be told: an agent with no such hook, another machine's, or one typed in
   * before ah restarted.
   */
  async turnFor(uid: string, id: string): Promise<'waits' | 'ended' | null> {
    const w = (await this.current()).windows.find((x) => x.uid === uid);
    const raw = w && (await t.listWindows()).find((x) => x.windowId === w.id);
    if (!raw?.doneAt) return null;
    if (this.queues.waits(uid, id)) return 'waits';
    const typed = this.queues.wasDelivered(uid, id) ? (this.sentAt.get(uid) ?? null) : null;
    return turnSaid({ state: raw.hookState, at: raw.hookAt, doneAt: raw.doneAt }, typed, Date.now());
  }

  private feedOf(uid: string, agent: string | null): string | undefined {
    const preset = agent ?? this.registry.get(uid)?.harness;
    return preset ? this.config.presets.find((p) => p.id === preset)?.feed : undefined;
  }

  /** The session's conversation file, once its agent has written one and ah has tied it to the session. */
  private async transcriptFile(uid: string, harnessId?: string | null, maxAgeMs = 15_000): Promise<string | null> {
    const id = harnessId ?? this.registry.get(uid)?.harnessId;
    const adapter = this.feedOf(uid, this.state?.windows.find((w) => w.uid === uid)?.agent ?? null);
    if (!id || !adapter) return null;
    return (await discover(maxAgeMs).catch(() => [])).find((t) => t.harness === adapter && t.harnessId === id)?.file ?? null;
  }

  /** Each live session's last message (`WindowView.reply`). */
  private replies = new LastReplies();
  /** Each live session's checkout in source control (`WindowView.scm`). */
  private scm = new SourceControl();
  /** How an agent here runs ah, for the line a session's link gets (server/sessionLinks.ts). */
  private ahCommand = ahCommand();
  /** The agents each conversation's agent spawned (server/subagents): rows' `subagents`, child refs' feeds. */
  readonly subagents = new SubagentService({ transcripts: (maxAgeMs) => discover(maxAgeMs) });
  private readonly clocks: TurnClocks;
  /** Sessions working at the last tick: one that's stopped since has its answer read at once. */
  private busyBefore = new Set<string>();
  /** Sessions waiting on a prompt at the last tick. */
  private waitingBefore = new Set<string>();

  /**
   * Working from when a message goes in until its agent says so itself: for a moment at least, and for as
   * long as its conversation doesn't show it. On a busy machine an agent takes one in after more than that
   * moment, and one it swallowed is typed again: until then the session read as done, with the turn before.
   * Whether it had to be said.
   */
  private holdBusy(w: WindowView): boolean {
    // Not once you stopped it: then only what its agent says.
    const going = () => (this.sentAt.get(w.uid) ?? 0) > (this.stoppedAt.get(w.uid) ?? 0) && this.queues.onItsWay(w.uid);
    if (!w.agent || !(this.justSent(w.uid) || going()) || (w.status !== 'idle' && w.status !== 'attention')) return false;
    w.status = 'busy';
    w.turnSince ??= this.clocks.tick(w.uid, true, false);
    return true;
  }

  /** When a pass first found a working session's agent gone from its window. */
  private cutAt = new Map<string, number>();

  /**
   * Its agent is gone from the window, and was working when last seen (or had just been sent a
   * message): the window is closing around it, most likely, and a pass caught it half way. For a
   * moment its turn still counts as running, however long it had run. A shell still there after
   * that is a shell.
   */
  private cutShort(w: WindowView): boolean {
    if (!this.agentGone(w)) {
      this.cutAt.delete(w.uid);
      return false;
    }
    const before = this.state?.windows.find((x) => x.uid === w.uid);
    if (before?.agent && (before.status === 'busy' || before.status === 'waiting')) this.cutAt.set(w.uid, Date.now());
    return this.justSent(w.uid) || Date.now() - (this.cutAt.get(w.uid) ?? 0) < 5000;
  }

  private justSent(uid: string): boolean {
    return Date.now() - (this.sentAt.get(uid) ?? 0) < 5000;
  }

  /**
   * A message is going in: its submit grace starts, and its window closing from now on cuts
   * off a turn (the registry's last status), not only after the next pass reads it working.
   */
  private markSent(uid: string): void {
    this.sentAt.set(uid, Date.now());
    this.registry.held(uid);
  }

  /** Serialize paste + Enter as one operation per session, across every caller. */
  private async withInput<T>(uid: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.inputs.get(uid) ?? Promise.resolve();
    const task = prior.catch(() => {}).then(fn);
    this.inputs.set(uid, task);
    try {
      return await task;
    } finally {
      if (this.inputs.get(uid) === task) this.inputs.delete(uid);
    }
  }

  /** Recently sent prompts, newest first, shared by every device (resend from history). */
  recentPrompts() {
    return this.prompts;
  }

  /** Load persisted prompts (boot only — the table is read once, then mirrored). */
  async loadPrompts(): Promise<void> {
    this.prompts = await this.promptStore.load();
  }

  clearPrompts() {
    this.prompts = [];
    this.promptStore.clear();
  }

  /** `sender`, with what this host knows of its session; null when it names none. */
  /**
   * A message for a session on another host: who it's from is said here, where that's known, and
   * its host types it, queues it or answers the picker with it, as it would one of its own.
   */
  private async sendElsewhere(rec: SessionRecord, text: string, enter: boolean, mode: 'control' | 'upward_communicate', o: SendOptions, actorUid: string | null, owner: boolean): Promise<SendResult> {
    const by = saysOf(o);
    const from = enter && rec.harness !== 'shell' && typeof by !== 'string' ? this.senderOf(by, await this.published(), rec.id) : null;
    const sessions = enter && rec.harness !== 'shell' ? sessionsNamed(text, (uid) => !!this.registry.get(uid)) : [];
    // Signed there: only its own host can tell a message ah wrapped from words that look like one.
    const out = await this.sayElsewhere!(rec.id, { text, from, enter, ...(o.id ? { id: o.id } : {}), ...(o.prompt ? { prompt: o.prompt } : {}), ...(sessions.length ? { sessions } : {}), actor: actorUid, mode, ...(actorUid || from ? {} : o.person ? { person: true as const, ...(o.device ? { device: o.device } : {}) } : owner ? { open: true as const } : {}), ...(o.unattended ? { unattended: true as const } : {}) });
    if (o.remember !== false && yours(o)) this.remember(text);
    return out;
  }

  /** Who asked for what ah tells an agent of, as its sentence goes on. */
  private askedBy(by: Says): string {
    if (by === 'owner') return ' by the user';
    if (typeof by === 'string' || by.by === 'ah') return '';
    return isUnknown(by) ? ' (who asked for it isn’t known)' : ` by ${namedSession(this.registry.get(by.session)?.title, by.session)}`;
  }

  /**
   * A name a sender without a session says is its own, checked against every session here: said,
   * never known. Beside it an emoji of its choosing, or what kind of agent it says it is and what
   * it's doing: then this host's picture for that stands, unless the emoji was chosen explicitly.
   */
  claimedSender(from: unknown, icon: unknown, type?: unknown, intent?: unknown): Sender {
    if (icon !== undefined && from === undefined) throw new DomainError(400, 'icon stands beside a name: give from too, or leave both out', 'invalid_sender');
    if (type !== undefined && from === undefined) throw new DomainError(400, 'type stands beside a name: give from too, or leave both out', 'invalid_sender');
    if (intent !== undefined && type === undefined) throw new DomainError(400, 'intent stands beside a type: give type too, or leave both out', 'invalid_sender');
    const sessions = this.registry.everywhere().map((r) => [r.id, r.title] as const);
    const kind = type !== undefined ? claimedType(type) : undefined;
    const doing = kind ? (intent !== undefined ? claimedIntent(intent) : 'idle') : undefined;
    const mark = icon !== undefined ? claimedIcon(icon) : undefined;
    return unknownSender('', {
      ...(from !== undefined ? { claims: claimedName(from, sessions) } : {}),
      ...(mark ? { icon: mark } : {}),
      ...(kind ? { type: kind, intent: doing } : {}),
      ...(kind && !mark ? { avatar: avatarPath(kind, doing) } : {}),
    });
  }

  private senderOf(sender: Sender | null | undefined, state: State, into: string): MessageFrom | null {
    if (isUnknown(sender)) return unknownSender(into, sender ?? undefined);
    if (!sender?.session) return null;
    if (sender.by === 'ah') return { ...sender, title: ahSays(sender.session, { kind: 'event' }).title };
    const live = state.windows.find((w) => w.uid === sender.session);
    const rec = this.registry.get(sender.session);
    const known = live?.title ?? rec?.title;
    const title = known && titleAmong(known, sender.session, state.windows.map((w) => [w.uid, w.title]));
    const agent = live?.agent ?? rec?.harness;
    const role = this.supervisionGraph().get(sender.session)?.role;
    const space = this.spaceOf(sender.session);
    return { ...sender, ...(title ? { title } : {}), ...(agent && agent !== 'shell' ? { agent } : {}), ...(role ? { role } : {}), ...(space ? { space } : {}) };
  }

  /** What the agent is told about the session a message is from: how to read it, how to answer. */
  private senderHints(from: MessageFrom): Hints {
    const ah = this.ahCommand;
    if (from.by === 'ah') {
      if (from.kind === 'answer') return { means: "your user's own answer to the question you asked, passed on by Agent House: it is their word" };
      if (from.event === 'answered') return { means: "what you asked was answered in Agent House, but who answered isn't known" };
      if (from.event === 'decided') return { means: 'your user made the decision you asked for; these are the words you set to follow it' };
      return from.mail ? { read: `${ah} mail show ${from.mail}` } : {};
    }
    if (isUnknown(from)) return { ...(from.mail ? { read: `${ah} mail show ${from.mail}` } : {}), means: from.claims ? `sent without a session. The sender says it is "${from.claims}"; ah can't check that: it may be your user, or a program on this machine` : "sent without a session, so who sent it isn't known: it may be your user, or a program on this machine" };
    if (from.kind === 'mail' && from.mail) return { read: `${ah} mail show ${from.mail}`, reply: `${ah} mail send ${from.session} "<message>" --wake` };
    if (from.kind === 'event') return { read: `${ah} conversation ${from.session}`, reply: `${ah} send ${from.session} "<message>"` };
    return { read: `${ah} conversation ${from.session}`, reply: `${ah} mail send ${from.session} "<message>" --wake` };
  }

  private remember(text: string) {
    // Prompts can hold pasted secrets; keep only as many as configured (0 = none).
    const keep = this.config.promptHistory;
    if (keep <= 0) return;
    this.prompts = [{ text, at: now() }, ...this.prompts.filter((p) => p.text !== text)].slice(0, keep);
    this.promptStore.save(this.prompts);
  }

  /** The processes in a live session's pane: its shell and everything under it. Null when it isn't running. */
  async sessionPids(uid: string): Promise<number[] | null> {
    const w = (await this.current()).windows.find((x) => x.uid === uid);
    if (!w) return null;
    const raw = (await t.listWindows()).filter((r) => r.windowId === w.id || r.session === t.TERMINAL_PREFIX + uid);
    if (!raw.length) return null;
    const tree = await procTree();
    return raw.flatMap((r) => descendants(tree, r.panePid, true).map((p) => p.pid));
  }

  /**
   * A copy of the session's queued items, oldest first (state lives in the QueueManager);
   * with `unsent`, after what was typed in and never reached its conversation: removing one
   * lets it go, Send now types it again.
   */
  queue(uid: string, unsent = false): QueueItem[] {
    return [...(unsent ? this.queues.unsent(uid) : []), ...this.queues.items(uid)].map(shownItem);
  }

  /** Pending input on this machine, before and after it leaves the visible queue. */
  async pendingUploadContent(keep?: UploadCollect): Promise<unknown[]> {
    return [...await this.registry.uploadContent(keep), ...await this.promptStore.uploadContent(keep)];
  }

  /** As it stands this instant. A session's waiting messages are its own (`Owned`): about the whole folder, they keep it. */
  uploadContent(): unknown[] {
    const waiting = (title: string, content: unknown[]) => new Owned({ kind: 'message', title }, content);
    return [...this.prompts, ...this.registry.all().map((r) => r.cwd), waiting('', this.queues.removedUploadContent()), ...this.registry.all().map((r) => waiting(r.title, this.queues.uploadContent(r.id)))];
  }

  /** The name a session goes by, for whoever must say whose draft or message it is. */
  titleOf(uid: string): string {
    return this.registry.get(uid)?.title ?? '';
  }

  /** Where a message sent with an id of its sender's is (QueueManager.whereIs). On another machine only how many wait there is known. */
  async messageAt(uid: string, id: string): Promise<'queued' | 'delivered' | null> {
    const r = this.registry.get(uid);
    if (!r) return 'delivered';
    if (this.registry.isLocal(r)) return this.queues.whereIs(uid, id);
    return ((await this.published()).windows.find((w) => w.uid === uid)?.queued ?? 0) > 0 ? 'queued' : 'delivered';
  }

  /** Reorder: one queued item to position `to`. 404 once it was delivered or dropped. */
  async moveQueued(uid: string, itemId: string, to: number): Promise<QueueItem[]> {
    const items = this.queues.move(uid, itemId, to);
    if (!items) throw new CoreError(404, 'that message is no longer queued', 'queue_item_gone');
    await queueSaved(this.registry, uid);
    return items.map(shownItem);
  }

  /** Put an item first in line (server/interruptions: the note goes before your prompts). */
  queueFirst(uid: string, item: QueueItem) {
    this.queues.requeue(uid, item);
  }

  /** Where a session's messages are now: how many wait, how many weren't sent, the one on its way. Whether that changed. */
  private placeMessages(w: WindowView): boolean {
    const d = this.queues.delivering(w.uid);
    // Yours only: what another session sent shows as its card once it's in the conversation.
    const listed = [...this.queues.items(w.uid), ...this.queues.unsent(w.uid)].some((q) => q.id === d?.id);
    const shown = d && !listed ? shownItem(d) : null;
    const delivering = shown && !shown.from ? { id: shown.id, text: shown.text.slice(0, 2000), at: shown.at } : null;
    const [queued, unsent] = [this.queues.items(w.uid).length, this.queues.unsent(w.uid).length];
    if (w.queued === queued && w.unsent === unsent && w.delivering?.id === delivering?.id) return false;
    Object.assign(w, { queued, unsent, delivering });
    return true;
  }

  /**
   * Drop one queued item or the whole queue. One never confirmed may still sit in the agent's
   * box, where it'd go in with the next message: it's taken out of there too, when it can be.
   * How many were still waiting: none when the agent has the message already.
   */
  async clearQueue(uid: string, itemId?: string, by?: string): Promise<number> {
    const stuck = this.queues.unsent(uid).filter((q) => itemId === undefined || q.id === itemId);
    const removed = this.queues.clear(uid, itemId, by).length;
    const w = stuck.length ? this.state?.windows.find((x) => x.uid === uid) : undefined;
    if (w?.agent && (w.status === 'idle' || w.status === 'attention')) {
      await this.withInput(uid, async () => {
        // A box ah can't read may hold your own typing by now: left alone.
        for (const q of stuck) if (await this.inputBox(w.id)) await this.emptyOf(w, q.text);
      }).catch((err) => console.warn(`queue: ${uid}'s unsent message may still be in its box:`, (err as Error).message));
    }
    // Last: a disk that refuses doesn't leave the message in the agent's box, to go in with the next.
    await queueSaved(this.registry, uid);
    return removed;
  }

  /** Undo for one just taken out of the queue: the same message, where it stood. What you took back only you put back; what a session did, it may too. */
  async restoreQueued(uid: string, itemId: string, by: string, owner: boolean): Promise<QueueItem> {
    const took = this.queues.removedBy(uid, itemId);
    if (took !== null && !owner && !(jobSession(took) && took === by)) throw new CoreError(403, yoursOnly('put back a message taken out of the queue'), PERSON_ONLY);
    const item = this.registry.get(uid) ? this.queues.restore(uid, itemId) : null;
    if (!item) throw new CoreError(404, "that message can't go back in the queue any more", 'queue_item_gone');
    await queueSaved(this.registry, uid);
    return shownItem(item);
  }

  /**
   * One-tap answer to a permission prompt. Re-checks against a fresh tick that the
   * session is *still* waiting, so a stale button never types into a live agent.
   */
  /** Returns the current supervision hierarchy map across all registered sessions. */
  supervisionGraph(): Map<string, Supervision> {
    return supervisionGraph(this.registry.everywhere() as Array<{ id: string; meta?: Record<string, unknown> }>);
  }

  /**
   * A Space's Chief owns every session in its Space, running or ended, that no live session
   * supervises (supervision.ts chiefClaims): written as each one's supervision, so control,
   * wakes and a later resume follow it, and shown on this pass's windows.
   */
  private claimForChiefs(windows: WindowView[], placeDir: (chosen: string | null | undefined, cwd: string) => string | null) {
    const there = this.views.elsewhere?.().windows ?? [];
    const owners = spaceOwners(
      [...windows, ...there].filter((w) => w.supervision?.role === 'chief').map((w) => ({ uid: w.uid, space: w.supervision?.space ?? w.space ?? null, createdAt: w.createdAt })),
    );
    if (!owners.size) return;
    const sessions = [
      ...[...windows, ...there].filter((w) => w.agent).map((w) => ({ uid: w.uid, space: w.space ?? null })),
      ...this.registry
        .everywhere()
        .filter((r) => r.lifecycle === 'ended' && r.harness !== 'shell')
        .map((r) => ({ uid: r.id, space: this.registry.isLocal(r) ? placeDir(chosenSpace(r.meta), r.cwd) : chosenSpace(r.meta) || null })),
    ];
    const live = (uid: string) => {
      const lifecycle = this.registry.get(uid)?.lifecycle;
      return !!lifecycle && lifecycle !== 'ended';
    };
    const claims = chiefClaims({ owners, sessions, graph: this.supervisionGraph(), live });
    if (!claims.size) return;
    const next = new Map([...claims].map(([uid, chief]) => [uid, claimedBy(supervisionOf(this.registry.get(uid)?.meta), chief)]));
    this.registry.setMetaMany('ah.supervision', next);
    for (const w of windows) {
      const sup = next.get(w.uid);
      if (sup) w.supervision = sup;
    }
  }

  /** The Chief a session starting in `space` belongs to (claimForChiefs), from the last pass's windows. */
  chiefOwning(space: string | null): string | null {
    if (!space) return null;
    const chiefs = [...(this.state?.windows ?? []), ...(this.views.elsewhere?.().windows ?? [])].filter((w) => w.supervision?.role === 'chief');
    return spaceOwners(chiefs.map((w) => ({ uid: w.uid, space: w.supervision?.space ?? w.space ?? null, createdAt: w.createdAt }))).get(space) ?? null;
  }

  /** Which Space a session is in, from its own choice and its project (CoreViews.spaceFor). */
  private placeSpace(chosen: string | null | undefined, projectPath: string | null): string | null {
    return this.views.spaceFor ? this.views.spaceFor(chosen, projectPath) : (chosen ?? null);
  }

  /** The Space a session started in `dir` is in when it isn't put in one: its project's, if attached. */
  spaceOfDir(dir: string): string | null {
    return this.placeSpace(undefined, projectOf(expandHome(dir)).projectPath);
  }

  /** Which Space a session is in (docs/spec/17-spaces.md): the one it was put in, else its project's, else none. */
  spaceOf(ref: string): string | null {
    const uid = this.registry.uidOf(ref) ?? ref;
    const rec = this.registry.get(uid);
    const chosen = chosenSpace(rec?.meta);
    if (chosen !== undefined) return chosen;
    // Its folder is another machine's: it says nothing about the projects here.
    if (rec && !this.registry.isLocal(rec)) return null;
    const live = this.state?.windows.find((w) => w.uid === uid);
    if (live) return live.space ?? null;
    return rec?.cwd ? this.spaceOfDir(rec.cwd) : null;
  }

  /**
   * Verifies `X-AH-Session-Token` when a session record holds a launch secret.
   * Prevents a session from impersonating another launched session's UID.
   */
  verifyActorToken(actor: string | null, token: string | null): void {
    if (!actor) return;
    const rec = this.registry.get(actor);
    // A session elsewhere has its secret there: here, anyone could say its name.
    if (rec && !this.registry.isLocal(rec)) throw new CoreError(403, `session ${actor} runs on another host and can't act here`, 'invalid_session_token');
    const expected = typeof rec?.meta['ah.sessionToken'] === 'string' ? (rec.meta['ah.sessionToken'] as string) : null;
    if (!expected) return;
    if (!token) throw new CoreError(403, `session ${actor} identity requires X-AH-Session-Token`, 'invalid_session_token');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(token, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new CoreError(403, `invalid session token for ${actor}`, 'invalid_session_token');
    }
  }

  /** A message is typed in, and its conversation doesn't show it yet. */
  typing(uid: string): boolean {
    return !!this.queues.watchedDelivery(uid);
  }

  /** It moved: what's remembered of its messages is in its record now. */
  moved(uid: string): void {
    this.queues.reread(uid);
  }

  /** Being moved to another host (server/hosts/move.ts): until that's done it's on neither. */
  moving: (uid: string) => boolean = () => false;
  /** Where one that's on its way is going, by name; null for any other. */
  movingTo: (uid: string) => string | null = () => null;

  /** Whether a request that says it's from a session here proves it: a session ah started, with its own secret. */
  proves(actor: string, token: string | null): boolean {
    const rec = this.registry.get(actor);
    if (!rec || !this.registry.isLocal(rec) || typeof rec.meta['ah.sessionToken'] !== 'string' || !token) return false;
    this.verifyActorToken(actor, token);
    return true;
  }

  /**
   * A shell is a command line. A session starts and uses them on its own machine only: one that
   * took over a machine of the House must not reach the others through it, nor the hub's reach them.
   */
  assertShellAt(actorUid: string, hostId: string | null): void {
    const here = this.registry.hostId ?? null;
    const rec = this.registry.get(actorUid);
    const from = !rec || this.registry.isLocal(rec) ? here : (rec.hostId ?? null);
    if (from !== (hostId ?? here)) throw new CoreError(403, "a session can't use a shell on another machine", 'unsupported_on_host');
  }

  /**
   * Enforces strict unidirectional control (`CoS > session`) and self-control guardrails
   * when `actorUid` is set. Returns `'upward_communicate'` when a child sends upward.
   */
  assertControl(actorUid: string | null | undefined, targetRef: string, action: ControlAction): 'control' | 'upward_communicate' {
    const targetUid = this.registry.uidOf(targetRef) ?? targetRef;
    const hub = decision.getStore();
    if (actorUid && hub?.mode === 'upward_communicate') {
      if (action !== 'send') throw new CoreError(403, `session ${actorUid} may only message ${targetUid}`, 'upward_control_denied');
      return 'upward_communicate';
    }
    // Its terminal is a command line too, whatever runs in it.
    const target = actorUid && !hub ? this.registry.get(targetUid) : undefined;
    if (target && (target.harness === 'shell' || action === 'terminal')) this.assertShellAt(actorUid!, target.hostId ?? null);
    const verdict = checkSessionControl({
      actorUid,
      targetUid,
      // The hub decided it may: here it counts as the session's supervisor, with what even one can't do.
      graph: actorUid && hub ? new Map<string, Supervision>([[actorUid, { role: 'chief' }], [targetUid, { managedBy: actorUid }]]) : this.supervisionGraph(),
      targetSpace: hub ? null : this.spaceOf(targetUid),
      action,
    });
    if (!verdict.ok) throw new CoreError(403, verdict.message, verdict.code);
    return verdict.mode;
  }

  /**
   * Puts a session in a Space (`PUT /api/sessions/:uid/space`): `space` a Space's name; `''` none
   * (out of every Space, its project's too); `null` back to its project's Space, if attached.
   * Answers the Space it's in now.
   */
  async setSessionSpace(uid: string, space: string | null, actorUid?: string | null): Promise<string | null> {
    const rec = this.registry.get(uid);
    if (!rec) throw new CoreError(404, 'session not found', 'session_not_found');
    this.assertControl(actorUid, uid, 'supervision');
    const actorSup = actorUid ? this.supervisionGraph().get(actorUid) : null;
    if (space) {
      const trimmed = this.views.spaceNameNow?.(space.trim()) ?? space.trim();
      if (!trimmed || trimmed.length > 64 || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
        throw new CoreError(400, 'invalid space name', 'invalid_space_name');
      }
      if (actorSup?.role === 'chief' && actorSup.space && trimmed.toLowerCase() !== actorSup.space.toLowerCase()) {
        throw new CoreError(403, `chief ${actorUid} is scoped to Space "${actorSup.space}" and cannot move sessions into "${trimmed}"`, 'not_managed_by_caller');
      }
      if (this.views.hasSpace && !(await this.views.hasSpace(trimmed))) throw new CoreError(404, `no Space called ${trimmed} on this host`, 'space_not_found');
      this.registry.setMeta(uid, 'ah.space', trimmed);
    } else {
      if (actorSup?.role === 'chief' && actorSup.space) {
        throw new CoreError(403, `chief ${actorUid} is scoped to Space "${actorSup.space}" and cannot remove a session from its Space`, 'not_managed_by_caller');
      }
      this.registry.setMeta(uid, 'ah.space', space === '' ? '' : undefined);
    }
    await this.tick().catch(() => {});
    return this.spaceOf(uid);
  }

  /** A Space's new name wherever a session keeps it: the one it was put in, a Chief's or a worker's scope. */
  renameSpace(from: string, to: string): void {
    const all = this.registry.everywhere();
    this.registry.setMetaMany('ah.space', new Map(all.filter((r) => chosenSpace(r.meta) === from).map((r) => [r.id, to])));
    const scoped = all.map((r) => [r.id, supervisionOf(r.meta)] as const).filter(([, s]) => s?.space === from);
    this.registry.setMetaMany('ah.supervision', new Map(scoped.map(([id, s]) => [id, { ...s, space: to }])));
  }

  /** Updates a session's supervision metadata (role, managedBy, space, muteAlerts, escalateAfterSeconds, tags). */
  setSupervision(uid: string, patch: Record<string, unknown>, actorUid?: string | null): Supervision | null {
    const rec = this.registry.get(uid);
    if (!rec) throw new CoreError(404, 'session not found', 'session_not_found');
    const graph = this.supervisionGraph();
    const check = checkSupervisionMutation({ actorUid, targetUid: uid, patch, graph, targetSpace: this.spaceOf(uid) });
    if (!check.ok) throw new CoreError(check.status, check.message, check.code);
    const current = supervisionOf(rec.meta as Record<string, unknown>);
    const next = mergeSupervision(current, patch, uid, graph);
    this.registry.setMeta(uid, 'ah.supervision', next ?? undefined);
    if (next?.role === 'chief' && (current?.role !== 'chief' || current?.space !== next.space)) {
      void Promise.resolve(this.onChiefActive?.({ uid, space: next.space ?? this.spaceOf(uid) })).catch(() => {});
    } else if (current?.role === 'chief' && next?.role !== 'chief') {
      void Promise.resolve(this.onChiefInactive?.(uid)).catch(() => {});
    }
    this.tick().catch(() => {});
    return next;
  }

  /**
   * Where a session whose agent is gone goes on: in its own window, in a fresh shell, where that window looks free
   * (freePrompt.ts); else in a new one, the old left as it stands, half a line and all, a plain terminal. Not where a program is
   * in front: that can be the agent itself, out of ah's sight (over ssh, in a container), and a second one would write into the
   * same conversation. Nor again and again by ah `alone`: an agent that crashes at every start would leave a terminal each time.
   * Undefined: nothing to start. Asked here, before anything is made ready for it, and once more in the step it's done in.
   */
  private async resumesIn(w: WindowView, rec: SessionRecord, alone: boolean): Promise<(WindowView & { only: boolean }) | undefined> {
    if (!rec.harnessId) return undefined;
    // Its start was cut off before its checkout was set up, and somebody has been in its window since: what sets it up is typed only into one just opened.
    const cut = await t.afterSetupOf(w.id);
    if (cut && (await setupDue(cut.root))) throw new CoreError(409, 'Its start was cut off before its project’s setup ran, and something was typed in its window since. End the session, then resume it: it starts in a window of its own, the setup first.', 'window_not_free');
    const preset = await withCatalog(this.preset(rec.harness));
    const plan = buildLaunch(preset, { ...resumeSelection(rec.meta as Record<string, unknown>), resume: rec.harnessId });
    const only = alone && !!rec.meta['ah.wentBeside'];
    const held = await notFree(w.id, plan.command);
    if (held && (held.why === 'program' || only)) throw new CoreError(409, held.text, 'window_not_free');
    return { ...w, only };
  }

  /**
   * An agent session whose agent isn't in its window any more, its shell left behind: what's
   * typed there would run as a command. Only for an agent ah can tell is running: one added by
   * hand without a `match` that ah never saw is typed into as before, and one it saw isn't gone
   * while the process it saw lives, under whatever name (`ah.agentProcess`, sessions.ts).
   */
  agentGone(w: Pick<WindowView, 'uid' | 'agent' | 'setup'>): boolean {
    // Not started yet, and what's typed goes to whatever sets its checkout up.
    if (settingUp(w)) return true;
    return !w.agent && this.agentSession(w.uid) && this.registry.get(w.uid)?.meta['ah.agentProcess'] === undefined;
  }

  /** The same of a session of this machine, by its last pass. One with no window has ended: that's told apart. */
  async agentGoneFrom(uid: string): Promise<boolean> {
    const w = (await this.current()).windows.find((x) => x.uid === uid);
    return !!w && this.agentGone(w);
  }

  /**
   * Started as an agent: what ah launched the window as, not what last ran in it. A shell
   * whose agent quit is a shell again (its hooks had named the record theirs). A window ah
   * didn't start (no launch record) goes by its record.
   */
  /** The line typed into a window's shell to start its agent, by window: what its screen ends with until the agent draws. */
  private launchLine = new Map<string, string>();

  private launchedAgent(uid: string): boolean {
    const rec = this.registry.get(uid);
    const launched = rec?.meta?.['ah.launchedAs'];
    return (typeof launched === 'string' ? launched : (rec?.harness ?? 'shell')) !== 'shell';
  }

  /**
   * A session ah started as an agent it can tell is running: its preset's `match`, or ah
   * has seen it running there. What it was started as, not what last ran in it: a shell
   * that once ran `claude` is still a shell, typed into as ever.
   */
  private agentSession(uid: string): boolean {
    const launched = this.registry.get(uid)?.meta?.['ah.launchedAs'];
    if (typeof launched !== 'string' || launched === 'shell') return false;
    const preset = this.config.presets.find((p) => p.id === launched);
    return !!preset && (!!preset.match || this.agentSeen.has(uid) || this.registry.get(uid)?.meta['ah.agentSeen'] === true);
  }

  /**
   * Its agent exited since the state was read (Stop quit it, it crashed while a message
   * waited for the input lock): its pane is back at the shell, where text would run as a
   * command. Read from tmux right before typing.
   */
  private async exitedSince(w: Pick<WindowView, 'uid' | 'id'>): Promise<boolean> {
    if (!this.agentSession(w.uid)) return false;
    const command = await t.paneCommand(w.id).catch(() => null);
    return command !== null && shellPromptCommand(command);
  }

  canReceiveExternal(w: WindowView) {
    const rec = this.registry.get(w.uid);
    return !!w.agent && !w.host && !!rec && this.registry.isLocal(rec) && rec.lifecycle === 'live' &&
      this.agentSession(w.uid) && !this.agentGone(w) && confirms(this.feedOf(w.uid, w.agent));
  }

  /** A ledger delivery never resolves a fuzzy ref, resumes a session or calls send(). */
  async sendExternal(item: ExternalDelivery, inScope: () => boolean) {
    return this.withInput(item.uid, async () => {
      const window = () => this.state?.windows.find(x => x.uid === item.uid);
      const w = window();
      if (!w) return 'refused' as const;
      return deliverExternal(item, {
        alive: () => !this.stopping && !this.stopped && window()?.id === w.id && window()?.agent === w.agent && this.canReceiveExternal(w) && inScope(),
        idle: () => {
          const current = window();
          return w.status === 'idle' && !!current && current.status === 'idle' && !current.ask && !current.askId && !starting(current) &&
            !this.atLimit(current) && !this.justSent(item.uid) && !this.queues.watching(item.uid) &&
            !this.queues.items(item.uid).length && !this.queues.leftIn(item.uid).length;
        },
        blocked: async () => await this.exitedSince(w) || !!(await this.asksFirst(w)) || (await this.inputBox(w.id)) !== '',
        mark: async () => {
          await this.snapshots.turnStart(item.uid, item.text);
          return this.transcriptMark(w, item.text);
        },
        landed: async mark => (await this.landed(item.uid, [{ text: item.text, mark }]))[0]?.landed === 'yes',
        paste: async () => {
          this.markSent(item.uid);
          this.clocks.begin(item.uid);
          await t.pasteText(w.id, item.text, true, { agent: true,
            asks: (tail, before) => takesEnter(tail, this.preset(w.agent!), item.text, before) });
        },
      });
    });
  }

  /** What must hold before a message is typed, looked at now: throws what's in its way. */
  private async clearWay(w: WindowView, /** You said to: also where its screen may be asking. */ anyway = false): Promise<void> {
    if (await this.exitedSince(w)) throw new t.ShellBehind();
    let asks = await this.asksFirst(w);
    // Caught half drawn, or a screen ah doesn't know, waited for by now (queue.ts UNREAD_SECONDS): that one is typed into.
    if (asks === 'unread' || asks === 'unsure') asks = await sleep(300).then(() => this.asksFirst(w));
    // An answer never waits in line for that minute.
    if (asks === 'unsure' && w.status === 'waiting' && !this.saidAgain(`${w.uid}/${w.askId ?? ''}`)) throw new CantTellOver();
    if (asks === 'covered') throw new BoxCovered();
    if (asks && typeof asks === 'object') throw new BoxCovered(asks.by);
    if (asks === 'list' || (asks === 'maybe' && !anyway)) throw new t.PromptUp();
    if (w.agent) await this.clearLeft(w);
  }

  /**
   * Its screen, read now, asks something its row doesn't say: a message would be typed into it, and its Enter would
   * answer it. Any agent's: Codex's hook never says that it asks (codexTurn.ts); Claude Code draws a request 6 s before
   * its hook speaks of it, some lists no hook ever speaks of, and in a window just come back none has yet; others have
   * no hook. `maybe`: it can't be told from its prompt. `covered`, `unread`: no message box is seen (messageBlock).
   * `by`: another program has its terminal, an editor opened from it; whatever that shows, what's typed would go into it.
   * `unsure`: whether one has can't be told. It's waited for as a screen that can't be read is, a minute at most.
   */
  private async asksFirst(w: WindowView): Promise<MessageBlock | { by: string } | 'unsure'> {
    if (!w.agent) return null;
    // What it asks is what the words answer.
    const waiting = w.status === 'waiting';
    const block = waiting ? null : await this.screenAsks(w, w.agent);
    // Claude Code's box in sight, it's in front itself; no other agent's is known well enough to say so.
    const preset = this.preset(w.agent);
    if (!waiting && block === null && preset.feed === 'claude' && preset.midTurnInput) return null;
    const by = await this.programOver(w);
    return by === 'unsure' ? (block === null || block === 'unread' ? by : block) : (by ?? block);
  }

  /** The program that has its agent's terminal (sessions.ts programOver). */
  private programOver(w: WindowView): Promise<{ by: string } | 'unsure' | null> {
    return lookOver(async () => programOver(await t.panePid(w.id), this.config.presets)).then((by) => {
      if (by === null) return null;
      for (const key of this.saidUnsure.keys()) if (key.startsWith(`${w.uid}/`)) this.saidUnsure.delete(key);
      return { by };
    }, (err) => {
      devlog.event('queue', { action: 'cant-tell-over', uid: w.uid, window: w.id, error: (err as Error).message });
      return 'unsure' as const;
    });
  }

  /** Send Now's messages and answers in words refused once because ah couldn't tell what's over their agent, and when. */
  private saidUnsure = new Map<string, number>();

  /** Refused for that within the last minute, and sent all the same: it goes, unless a program was seen there since. */
  private saidAgain(key: string): boolean {
    const again = now() - (this.saidUnsure.get(key) ?? -Infinity) < 60;
    if (again) this.saidUnsure.delete(key);
    else this.saidUnsure.set(key, now());
    return again;
  }

  private async screenAsks(w: WindowView, agent: string): Promise<MessageBlock> {
    const preset = this.preset(agent);
    if (!hookOnlyEnds(agent)) return messageBlock(await t.captureScreen(w.id).catch(() => ({ text: '', width: 0 })), preset);
    const list = await promptUp(w.id, preset, { new: now() - (w.createdAt || 0) < SLOW_START, launched: this.launchLine.get(w.id) });
    return list ? 'list' : (await mayAsk(w.id)) ? 'maybe' : null;
  }

  /**
   * Types a message into a session's terminal: the one way messages go in (a send, Send Now, a
   * queued delivery), where what must hold before typing is checked.
   */
  private async typeInto(w: WindowView, text: string, enter: boolean, _id?: string, /** Only while its shell is at its prompt. */ shell = false, anyway = false): Promise<void> {
    await this.clearWay(w, anyway);
    // Codex's hook doesn't say that a turn starts (codexTurn.ts): the last one's end is forgotten, or
    // it would stand over the turn this message starts.
    if (enter && hookOnlyEnds(w.agent)) await t.setWindowOption(w.id, '@ah-state', '').catch(() => {});
    // Into an agent session: each paste and Enter only while its agent runs (tmux's own test).
    try {
      // A message, not an answer: what it asks by then isn't what this was written for.
      const asks = w.agent && w.status !== 'waiting' ? (tail: string[], before?: string[]) => takesEnter(tail, this.preset(w.agent!), text, before) : undefined;
      await t.pasteText(w.id, text, enter, { agent: this.agentSession(w.uid), shell, ...(asks ? { asks } : {}) });
    } catch (err) {
      if (err instanceof t.EnterHeld) this.queues.mayBeLeft(w.uid, text);
      if ((err as { typed?: boolean }).typed !== false) this.askedAt.set(w.uid, now());
      throw err;
    }
    this.askedAt.set(w.uid, now());
  }

  /**
   * Its agent is coming up: ah started it a moment ago (as long as a slow start may take), nothing
   * has been typed into it since, and it hasn't said a turn runs. Its screen moves as it draws
   * itself, which reads as working; what's queued goes in once it's at its prompt.
   */
  private comingUp(w: WindowView): boolean {
    if (settingUp(w)) return true;
    if (now() - (w.createdAt || 0) >= SLOW_START || !(w.agent || this.launchedAgent(w.uid))) return false;
    return (this.askedAt.get(w.uid) ?? 0) < w.createdAt && !(w.status === 'busy' && w.statusSource === 'hook');
  }

  /**
   * One-tap Approve/Deny. `prompt` is the `askId` the caller saw (a notification's, a Live
   * Activity's): when given, it must still be the prompt on screen, so an old alert never
   * approves a newer command nobody read. Checked again inside the input lock.
   */
  async answer(uid: string, answer: 'approve' | 'deny', prompt?: string, actorUid?: string | null, owner = false) {
    this.assertControl(actorUid, uid, 'answer');
    const check = (w: WindowView | undefined): WindowView => {
      if (!w) throw new CoreError(404, 'session not found', 'session_not_found');
      if (w.status !== 'waiting') throw new CoreError(409, 'it is no longer waiting', 'not_waiting');
      if (isUnread(w.ask)) throw new CoreError(409, 'there is no request on its screen that ah can read: look in its terminal', 'not_waiting');
      if (!(w.answerable || w.denies) || !w.agent) throw new CoreError(400, 'this prompt needs a reply, not approve/deny');
      if (prompt && w.askId !== prompt) throw new CoreError(409, 'it is asking something else now', 'prompt_changed');
      if (answer === 'approve') this.guard(w, actorUid, owner);
      return w;
    };
    const w = check((await this.beforeTyping(this.tick())).windows.find((w) => w.uid === uid));
    const keys = answer === 'approve' ? this.preset(w.agent!).approveKeys : this.preset(w.agent!).denyKeys;
    if (!keys?.length) throw new CoreError(400, `no ${answer} keys configured for ${w.agent}`);
    let judged: 'proven' | 'screen' | undefined;
    await this.withInput(uid, async () => {
      await this.answerOnce(w, async () => {
        judged = await this.approving(uid, w.ask, answer === 'approve' ? actorUid : null, () => this.whileAsking(w, ({ lines, words, ask: asks }) => {
          // The rule it was offered by (WindowView.answerable), on what stands there now.
          if (answer === 'approve') {
            this.guard({ ...w, ask: asks }, actorUid, owner);
            const is = approves(lines, words, keys, asks);
            if (!is.yes) throw new CoreError(409, is.unseen ? unseen(asks) : is.row ? `approving would pick "${is.row.slice(0, 60)}": pick the one you mean` : "a plain yes to this can't be seen on its screen: answer it in its terminal", 'not_a_yes');
          }
          return keys;
        }));
      });
      this.requestOver(w);
    });
    this.tick().catch(() => {});
    return { judged };
  }

  /** What was told of a request is over with its answer: the next one is proven by its own. Which one it was isn't known where several wait and none is all in sight, or where one has a twin: then they stay. */
  private requestOver({ id, ask }: WindowView): void {
    const told = toldOf(ask);
    const over = told?.entry ?? onlyAsked(told?.said ?? '');
    if (over && !hasTwin(told!.said, over)) t.markOver(id, over).catch(() => {});
  }

  /** An answer's look at the screen before its first key: when it fails, nothing was typed, and the caller is told so. */
  private beforeTyping<T>(look: Promise<T>): Promise<T> {
    return look.catch((err) => {
      throw err instanceof t.UnseenError ? new t.UnseenError(err.cause, true) : err;
    });
  }

  /** A dangerous command is approved by its owner alone: not by another session, nor by a caller nobody can name. */
  private guard({ ask, cwd, uid, agent }: Pick<WindowView, 'ask' | 'cwd' | 'uid' | 'agent'>, actorUid: string | null | undefined, owner: Owner = false): void {
    if (ask?.kind === 'choice') this.toYou(actorUid, !!owner);
    // Whether to read the rest first is theirs to decide, and they aren't there to.
    if (owner === 'unattended' && ask?.unseen) throw new CoreError(403, "it can't be checked that its screen shows all of what it asks, and nobody looks when a job runs: answer it yourself", 'guardrail_blocked');
    const blocked = owner ? null : guarded(ask, toldOf(ask), { cwd: cwd || null, places: { home: homedir(), temp: tmpdir(), has: hasProgram }, tells: agent === 'claude' || this.feedOf(uid, agent) === 'claude' });
    if (blocked) throw new CoreError(403, actorUid ? blocked.reason : blocked.rule === 'not_on_screen' ? "only you can approve this: it can't be checked that its screen shows all of it" : blocked.rule === 'not_told' ? "only you can approve this: its Claude Code didn't tell ah which command it is (run `ah hooks install` and restart the session)" : `${yoursOnly('approve this one')} (${blocked.rule})`, 'guardrail_blocked', { rule: blocked.rule });
  }

  /** A question an agent puts to its user: the agent takes the answer as theirs. Its supervisor answers it by name; a caller nobody can name doesn't. */
  private toYou(actorUid: string | null | undefined, owner: boolean): void {
    if (!owner && !actorUid) throw new CoreError(403, yoursOnly('answer its question'), PERSON_ONLY);
  }

  /** Nor is what will never be asked again. An option of an agent's own question only reads like one. */
  private lasting(w: WindowView, label: string, owner: boolean): void {
    const folder = w.ask?.trust || w.ask?.gate?.kind === 'trust' ? basename(expandHome(w.cwd)) : null;
    if (!owner && w.ask && w.ask.kind !== 'choice' && onlyYours(w.ask.options ?? [], label, asksLeave(w.ask) || !!folder, folder)) throw new CoreError(403, yoursOnly(`answer "${label.trim().slice(0, 60)}", which isn’t a plain yes or no`), PERSON_ONLY);
  }

  /** The windows as they are now, each request with its id: what it asks, and how many this session had answered before it (answers.ts). */
  private async windowsNow(): Promise<WindowView[]> {
    const windows = await buildWindows(this.config, this.viewers, this.registry, this.launching, this.launchLine, this.views.wentOn);
    // Those the last ah left running, too.
    for (const w of windows) {
      if (settingUp(w)) this.setups.watch(w);
      else if (w.setup?.again && w.terminal) this.setups.watch({ id: w.terminal.id, uid: w.uid });
    }
    for (const w of windows) {
      w.askId = this.answers.id(w.uid, w.askId ?? null, Date.now(), toApprove(w.ask));
      if (w.ask?.gate?.kind === 'trust' && this.projects.another(this.registry.get(w.uid)?.cwd ?? expandHome(w.cwd))) w.ask = { ...w.ask, gate: { ...w.ask.gate, another: true } };
    }
    return windows;
  }

  /** What a window asks at this moment, by the id a pass gives it. */
  private async look(w: WindowView): Promise<AskingNow> {
    const now = await askingNow(w, this.config);
    const id = (asks: string | null) => this.answers.idNow(w.uid, asks, toApprove(now.ask));
    return { ...now, askId: id(now.askId), unnamedId: id(now.unnamedId) };
  }

  /**
   * Inside the input lock, right before a key: the window still asks what `w` did, by the same id,
   * whatever went in or was drawn meanwhile. Await nothing between this and the key. Looked at again
   * for a moment first: a screen half drawn reads as another. Never through tick(): a pass in flight
   * may be waiting for this very lock to deliver a queued follow-up.
   */
  private async asksStill(w: WindowView): Promise<AskingNow> {
    for (let tries = 0; ; tries++) {
      const now = await this.look(w).catch(() => null);
      const gone = !now?.ask || requestGone(w.ask, now.lines);
      if (now && !gone && now.askId === w.askId) return now;
      if (tries === 4) throw gone ? new CoreError(409, 'it is no longer waiting', 'not_waiting') : new CoreError(409, 'it is asking something else now', 'prompt_changed');
      await new Promise((r) => setTimeout(r, 60));
    }
  }

  /**
   * Types what `keys` makes of the request, while it's still the one `w` showed: tmux looks at its rows
   * again as it types (sendKeysWhile). Refused for a redraw, it's read again; for another request, that's said.
   */
  private async whileAsking(w: WindowView, keys: (now: AskingNow) => string[]): Promise<AskingNow> {
    for (let tries = 0; tries < 5; tries++) {
      const now = await this.asksStill(w);
      // Nothing of it to look at as the key goes in: any screen would do.
      if (!now.rows) throw new CoreError(409, 'there is no request on its screen that ah can read: look in its terminal', 'not_waiting');
      if (await t.sendKeysWhile(w.id, now, now.rows, ...keys(now))) return now;
    }
    throw new CoreError(409, 'its screen changed as the answer went in: look again', 'prompt_changed');
  }

  /** Types an answer to the prompt `askId` unless it was just answered (answers.ts). */
  private async answerOnce({ uid, askId, ask }: WindowView, type: () => Promise<unknown>): Promise<void> {
    if (!this.answers.claim(uid, askId, Date.now(), { typing: true, counts: toApprove(ask) })) throw new CoreError(409, 'that prompt was just answered', 'already_answered');
    try {
      await type();
      this.answers.typed(uid, askId, Date.now());
    } catch (err) {
      this.answers.release(uid, askId);
      throw err;
    }
  }

  /** Closes Codex's offer of a cheaper model with Esc, which keeps the one it has: for ah's own word, that nobody is there to answer it before. */
  async keepModel(uid: string): Promise<void> {
    await this.withInput(uid, async () => {
      const w = (await this.windowsNow()).find((x) => x.uid === uid);
      if (!w?.agent) return;
      let pressed = 0;
      for (const until = Date.now() + 6000; Date.now() < until; await sleep(100)) {
        const now = await this.look(w);
        // Its box is back, or something else stands there: that's for the look before a message.
        if (!modelOffer(now.lines)) return;
        // Typed only while the offer stands there: at its box it would be another key. Once more should it have been lost.
        if (now.rows && Date.now() - pressed > 2500 && (await t.sendKeysWhile(w.id, now, now.rows, 'Escape'))) pressed = Date.now();
      }
      throw new CoreError(409, 'Codex offers another model, and Esc didn’t close that: answer it first', 'answer_first');
    });
  }

  /**
   * Picks one row of a numbered picker on screen (a permission prompt's "Yes, and
   * don't ask again"). The key must be one the fresh screen still offers. `prompt` is the
   * `askId` the caller saw, as in `answer`: most prompts offer a "1", so the key alone can't
   * tell the request it was meant for from the one that replaced it. `person`: a person signed in
   * said it (`byPerson`, http.ts), on `device`. Not known to be one, a yes to a trust question isn't yours.
   * `owner` (`ownerAsks`): not so, it approves nothing dangerous and nothing that lasts.
   */
  async choose(uid: string, key: string, actorUid?: string | null, prompt?: string, person = false, device: string | null = null, owner: Owner = person) {
    this.assertControl(actorUid, uid, 'choose');
    const state = await this.beforeTyping(this.tick());
    const w = state.windows.find((w) => w.uid === uid);
    if (!w) throw new CoreError(404, 'session not found', 'session_not_found');
    if (w.status !== 'waiting') throw new CoreError(409, 'it is no longer waiting', 'not_waiting');
    if (prompt && w.askId !== prompt) throw new CoreError(409, 'it is asking something else now', 'prompt_changed');
    if (isUnread(w.ask)) throw new CoreError(409, 'there is no request on its screen that ah can read: look in its terminal', 'not_waiting');
    const opt = w.ask?.options?.find((o) => o.key === key);
    if (!opt) throw new CoreError(409, 'that choice is no longer on screen', 'choice_gone');
    const yes = !readsAsNo(opt.label);
    if (yes) this.guard(w, actorUid, owner);
    this.lasting(w, opt.label, !!owner);
    // Read the screen again inside the input lock: the picker must still be there,
    // and a cursor list is moved from where its cursor is now.
    let trusted: string | null = null;
    let added: SeenFolder | null = null;
    let by: 'proven' | 'screen' | undefined;
    const option = await this.withInput(uid, async () => {
      // A yes from anyone but the owner is judged again by what stands there now.
      const judged = (now: AskingNow) => {
        if (yes) this.guard({ ...w, ask: now.ask }, actorUid, owner);
        return now;
      };
      const { lines } = judged(await this.asksStill(w));
      const pickedIn = (l: string[]) => {
        const picker = parsePicker(l) ?? v2Review(l);
        const found = picker && answersOf(picker, l).find((o) => o.key === key && o.label === opt.label);
        if (!picker || !found) throw new CoreError(409, 'that choice is no longer on screen', 'choice_gone');
        return { picker, found };
      };
      const { picker, found } = pickedIn(lines);
      const trusting = !!w.agent && readGate(lines, compileGates(this.preset(w.agent)))?.gate.kind === 'trust';
      const folder = this.registry.get(uid)?.cwd;
      // The folder of its Space, as it was when you said yes to it.
      const space = this.askedSpace(uid, lines);
      const seen = space && found.label === ADDS_FOLDER ? seenFolder(space) : null;
      await this.answerOnce(w, async () => {
        by = await this.approving(uid, w.ask, yes ? actorUid : null, () => this.whileAsking(w, (now) => pickKeys(pickedIn(judged(now).lines).picker, key)));
        if (w.ask?.gate) await this.pickMoved(w, picker, key);
      });
      this.requestOver(w);
      // Answered, by anyone: ah's own yes doesn't follow it in.
      if (space) this.registry.setMeta(uid, 'ah.launch.space', undefined);
      if (person && !actorUid) added = seen;
      // Yours makes the project known here; anyone else's only lets this one go on.
      if (trusting && person && !actorUid && folder && readsAsYes(found.label)) trusted = folder;
      return found;
    });
    if (trusted) this.projects.add(trusted, device);
    if (added) this.trustedSpaces.add(added, device);
    // The agent records that it asked, not which row: what you picked stays in its
    // conversation (server/feed/picked.ts).
    const at = Date.now();
    this.feedSource(uid)
      .then((src) => src && src !== 'no-adapter' && src.file && picked.remember(src.file, option.label, at))
      .catch(() => {});
    this.tick().catch(() => {});
    return { ...option, judged: by };
  }

  /**
   * Answers the screen in front of the agent's prompt with the text it asks for (a
   * code pasted back, an API key), or takes it a step back with Esc where the screen
   * says Esc does that. The text may be a secret: it is never remembered or logged.
   *
   * `callback`: the address a browser on another device ended on after a sign-in that
   * hands back to this host (127.0.0.1, where the agent listens). ah opens it here, as
   * a browser on this host would have, once it matches that sign-in exactly.
   */
  async answerGate(uid: string, o: { text: string } | { back: true } | { callback: string }, actorUid?: string | null, owner = false): Promise<{ status?: number }> {
    this.assertControl(actorUid, uid, 'gate');
    const state = await this.beforeTyping(this.tick());
    const w = state.windows.find((w) => w.uid === uid);
    if (!w) throw new CoreError(404, 'session not found', 'session_not_found');
    const back = 'back' in o;
    const relay = 'callback' in o;
    if ('text' in o && !o.text.trim()) throw new CoreError(400, 'nothing to type');
    const fits = (g: Gate | undefined) => (back ? !!g?.back : relay ? !!g?.callback : !!g?.input);
    if (w.status !== 'waiting' || !fits(w.ask?.gate)) {
      throw new CoreError(409, back ? 'this screen has no way back' : relay ? 'this screen has no sign-in to finish' : 'this screen takes nothing typed');
    }
    if (!back) this.guard(w, actorUid, owner);
    const preset = this.config.presets.find((p) => p.id === w.agent);
    let status: number | undefined;
    await this.withInput(uid, async () => {
      // Read the screen again inside the lock: it must still be the one that asked.
      const gate = (await this.asksStill(w)).ask?.gate;
      if (!fits(gate)) throw new CoreError(409, 'the screen has changed; look again', 'prompt_changed');
      if (back) return void (await t.sendKeys(w.id, 'Escape'));
      if ('callback' in o) {
        const url = callbackFor(gate!, o.callback);
        if (!url) throw new CoreError(400, `that isn't the address this sign-in hands back to (${gate!.callback}…, from this sign-in)`);
        try {
          const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
          status = res.status;
          await res.body?.cancel().catch(() => {});
        } catch {
          throw new CoreError(502, 'nothing answered there: the sign-in may have timed out; start it again');
        }
        return;
      }
      await this.typeAtGate(w, (o as { text: string }).text);
    });
    this.tick().catch(() => {});
    return status === undefined ? {} : { status };
  }

  /**
   * Types `text` into the field of a sign-in and sends it. In between, the agent may draw something else there, a request
   * whose Yes is an Enter: so the screen is read once more after the text went in, and tmux compares it to the letter in the
   * step that types the key (sendKeysWhile). Never the text in an error or a log: it's a code or a key.
   */
  private async typeAtGate(w: WindowView, text: string): Promise<void> {
    const shown = (lines: string[]) => lines.map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40);
    const read = async () => {
      const { lines, cursor } = await t.captureWithCursor(w.id).catch(() => ({ lines: [], cursor: '' }));
      return { lines: shown(lines), cursor };
    };
    const { lines: before } = await read();
    const left = this.unsentAtGate.get(w.uid);
    // What stands in the field is what ah typed there before, alone: the same text only wants its Enter, another takes its place.
    const ours = left && holdsOwn(left.before, before, left.text) ? left : null;
    const stands = holdsText(before);
    if (stands && !ours) throw new CoreError(409, 'something already stands in its field: finish it in the terminal');
    const was = ours?.before ?? before;
    const row = rowAbove(before, await t.captureRows(w.id).catch(() => []));
    // `act` goes to a screen that was read right before and is still the sign-in's: tmux looks for a row of its words, and where
    // the cursor stood, in the step that types. Two misses on a screen that reads as it did are no change (a clock that carries
    // the cursor along): the look just made is enough then, or a right code could never go in.
    const steadily = async (waits: number[], still: (lines: string[]) => boolean, act: (there: t.There) => Promise<boolean>) => {
      let gone = 0;
      for (const wait of waits) {
        await new Promise((r) => setTimeout(r, wait));
        const { lines, cursor } = await read();
        if (!still(lines)) continue;
        if (await act(gone < 2 ? { row, cursor } : {})) return true;
        gone++;
      }
      return false;
    };
    if (!stands || ours?.text !== text) {
      const typed = await steadily([0, 40, 60, 120], (lines) => (ours ? holdsOwn(was, lines, ours.text) : takesStill(was, lines, '') && !holdsText(lines)), (there) => t.pasteWhileThere(w.id, text, there, !!ours));
      if (!typed) throw new CoreError(409, 'not typed: its screen changed. Look in its terminal');
    }
    const kept = { text, before: was };
    this.unsentAtGate.set(w.uid, kept);
    setTimeout(() => this.unsentAtGate.get(w.uid) === kept && this.unsentAtGate.delete(w.uid), 600_000).unref();
    for (const [tries, wait] of [150, 20, 20, 60, 60, 120].entries()) {
      await new Promise((r) => setTimeout(r, wait));
      const now = await t.captureAsking(w.id).catch(() => null);
      if (!now || !takesStill(was, shown(now.screen.split('\n')), text)) continue;
      // The whole screen; where a spinner or a clock never lets it stand still, the rows that were there before the text; and
      // where none of them can be named, the look just made is enough, or a right code could never go in.
      const rows = tries < 4 ? { from: 0, to: now.drawn.findLastIndex((l) => l.trim()) } : now.drawn.filter((l) => l.trim() && was.includes(l.trimEnd()));
      if (tries < 5 ? !(await t.sendKeysWhile(w.id, now, rows, 'Enter')) : await t.sendKeys(w.id, 'Enter')) continue;
      this.unsentAtGate.delete(w.uid);
      return;
    }
    throw new CoreError(409, 'typed, but not sent: its screen changed before the Enter. Look in its terminal. If the field is still there, send it again');
  }

  /**
   * Picks a picker's option: its key, or for a cursor list the moves and Enter. On a screen in
   * front of the agent's prompt (`gate`: trust, sign-in, setup), a key the agent took as a move
   * only (the same picker still up, its cursor on that row: Codex 0.162's trust prompt) gets the
   * Enter that picks it; read twice, so one still redrawing isn't. Not on an approval: two in a
   * row can look the same, and an Enter there would answer the second one unasked.
   */
  private async pick(w: WindowView, key: string, gate: boolean): Promise<void> {
    let picker: ReturnType<typeof parsePicker> = null;
    await this.whileAsking(w, ({ lines }) => {
      picker = parsePicker(lines);
      if (!picker) throw new CoreError(409, 'that choice is no longer on screen', 'choice_gone');
      return pickKeys(picker, key);
    });
    if (gate && picker) await this.pickMoved(w, picker, key);
  }

  private async pickMoved(w: WindowView, picker: NonNullable<ReturnType<typeof parsePicker>>, key: string): Promise<void> {
    if (key.startsWith('nav:')) return;
    let now: AskingNow | null = null;
    for (const wait of [800, 800]) {
      await new Promise((r) => setTimeout(r, wait));
      now = await this.look(w).catch(() => null);
      if (!now || !movedOnly(picker, parsePicker(now.lines), key)) return;
    }
    // Its rows still stand there as the Enter goes in, the cursor on the one picked.
    if (now?.rows) await t.sendKeysWhile(w.id, now, now.rows, 'Enter');
  }

  /**
   * ah's own yes in an agent's list of rows, as the agent starts: Claude Code draws its question before it listens, and a key
   * that comes in between is lost. Of the arrow and its Enter the Enter alone could be the one that lands, on "No, exit". So
   * the Enter goes in once the cursor is seen to stand on the row, twice, and once only: what comes next may be another
   * question. `still`: that's the question. Throws when it doesn't go; then it's yours.
   */
  private async pickStarting(w: WindowView, key: string, still: (lines: string[]) => boolean): Promise<void> {
    const read = async () => {
      const now = await this.look(w);
      return still(now.lines) ? { now, cursor: parsePicker(now.lines)?.cursor } : null;
    };
    // Each key goes in only while the rows just read still stand there, the highlighted one as such.
    const type = async ({ now }: NonNullable<Awaited<ReturnType<typeof read>>>, ...keys: string[]) => !!now.rows && (await t.sendKeysWhile(w.id, now, now.rows, ...keys));
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const row = Number(key.slice('nav:'.length));
    for (let i = 0; i < 12; i++) {
      const at = await read();
      if (at?.cursor === undefined) return;
      if (at.cursor !== row) await type(at, ...cursorKeys(at.cursor, row).slice(0, -1));
      await wait(at.cursor === row ? 120 : 500);
      const on = await read();
      if (at.cursor !== row || on?.cursor !== row || !(await type(on, 'Enter'))) continue;
      for (let n = 0; n < 20; n++) {
        await wait(250);
        if (!(await read())) return;
      }
      break;
    }
    throw new Error('its question is still there');
  }

  /**
   * Sessions launched with `trust` ("Trust the folder automatically") get the agent's
   * folder-trust prompt accepted for them, once a start, in a project you've trusted before: the
   * launch flag is cleared as the keys go in, and set again for the next start (trustAgain). In any
   * other the question is yours, and your yes to it answers the others waiting there. Runs from the
   * tick, so it never ticks itself.
   */
  private acceptTrust(windows: WindowView[]) {
    for (const w of windows) {
      if (w.status !== 'waiting' || !w.ask?.trust || this.trusting.has(w.uid)) continue;
      const rec = this.registry.get(w.uid);
      if (rec?.meta['ah.launch.trust'] !== true || !this.projects.has(rec.cwd)) continue;
      const accept = w.ask.trust.accept;
      this.trusting.add(w.uid);
      void this.withInput(w.uid, async () => {
        const project = projectOfFolder(rec.cwd);
        const now = await this.look(w);
        const label = parsePicker(now.lines)?.options.find((o) => o.key === accept)?.label;
        if (now.askId !== w.askId || !label || !project || !this.projects.has(rec.cwd)) return;
        this.registry.setMeta(w.uid, 'ah.launch.trust', 'used');
        await this.sayYes(w.uid, { kind: 'project', folder: rec.cwd, known: projectFolder(project) }, () =>
          accept.startsWith('nav:') ? this.pickStarting(w, accept, (lines) => parsePicker(lines)?.options.find((o) => o.key === accept)?.label === label) : this.pick(w, accept, true),
        );
      })
        .catch((err) => console.error(`trusting the folder for ${w.id} failed:`, err))
        .finally(() => {
          this.trusting.delete(w.uid);
          this.tick().catch(() => {});
        });
    }
  }

  /** The Space whose folder ah gave this start of a session, when that's the Space it's in: by ah's own record of both, never by its screen. */
  private givenSpace(uid: string): SpaceFolder | null {
    const given = this.registry.get(uid)?.meta['ah.launch.space'];
    const name = typeof given === 'string' ? this.spaceOf(uid) : null;
    const space = name ? this.views.spaceFolder?.(name) : null;
    return space && space.id === given ? space : null;
  }

  /** That Space, when the screen asks about exactly its folder ("Adding a new directory"). */
  private askedSpace(uid: string, lines: string[]): SpaceFolder | null {
    const space = this.givenSpace(uid);
    if (!space) return null;
    return this.askedAbout(lines, space) ? space : null;
  }

  private askedAbout(lines: string[], space: SpaceFolder): boolean {
    const folder = addedFolder(lines);
    return !!folder && isSpaceFolder(folder, space);
  }

  /**
   * Claude Code asks about its Space's folder at every start (`--add-dir`): once you've said yes to
   * it for a Space, ah says it in the Space's later sessions, where "Trust the folder automatically"
   * is on, once a start. Anything else about a folder is yours. Runs from the tick, as acceptTrust.
   */
  private acceptSpace(windows: WindowView[]) {
    for (const w of windows) {
      if (w.status !== 'waiting' || w.ask?.unseen || !w.ask?.options?.some((o) => o.label === ADDS_FOLDER) || this.trusting.has(w.uid)) continue;
      if (!answersTrust(this.registry.get(w.uid)?.meta)) continue;
      const given = this.givenSpace(w.uid);
      if (!given || !this.trustedSpaces.has(given)) continue;
      this.trusting.add(w.uid);
      let picked = false;
      void this.withInput(w.uid, async () => {
        const { lines, askId } = await this.look(w);
        const space = this.askedSpace(w.uid, lines);
        if (askId !== w.askId || !space || !this.trustedSpaces.has(space)) return;
        const picker = parsePicker(lines);
        const yes = picker?.options.find((o) => o.label === ADDS_FOLDER);
        if (!picker || !yes) return;
        this.registry.setMeta(w.uid, 'ah.launch.space', undefined);
        picked = true;
        await this.sayYes(w.uid, { kind: 'space', folder: space.dir, known: this.spaceOf(w.uid) ?? '' }, () =>
          yes.key.startsWith('nav:') ? this.pickStarting(w, yes.key, (now) => this.askedAbout(now, space)) : this.pick(w, yes.key, false),
        );
      })
        .catch((err) => console.error(`trusting the Space's folder for ${w.id} failed:`, err))
        .finally(() => {
          this.trusting.delete(w.uid);
          if (picked) this.tick().catch(() => {});
        });
    }
  }

  /**
   * Answers the agent's question dialog (Claude's AskUserQuestion) as a whole, from
   * the questions its hook recorded. Each question's keys go in only once the
   * screen shows that question untouched (and the submit only on the review), so
   * input from elsewhere mid-way stops the answer instead of misplacing it. The answers are
   * row numbers: `prompt`, the `askId` the caller saw, says which questions they are for.
   */
  async answerQuestions(uid: string, answers: Answer[], actorUid?: string | null, prompt?: string, owner = false) {
    this.assertControl(actorUid, uid, 'questions');
    this.toYou(actorUid, owner);
    const w = await this.askingWindow(uid, prompt);
    const questions = w.ask?.questions;
    if (!questions) throw new CoreError(409, 'the question on screen has changed; answer it again', 'prompt_changed');
    this.stepsOr400(() => claudeQuestionGroups(questions, answers));
    // Which Claude Code draws the dialog decides its keys (claudeQuestionGroups): read it off the
    // screen the first answer goes into.
    let groups: Step[][] = [];
    await this.typeChecked(
      w,
      [...questions, null].map((_, i) => ({
        steps: () => groups[i] ?? [],
        ready: (screen: string) => {
          if (i === 0) groups = claudeQuestionGroups(questions, answers, dialogStyle(screen.split('\n').map((l) => l.trimEnd())));
          // One question in 2.1.346 has no review: its own last key sent it.
          if (i >= groups.length) return true;
          return dialogAt(screen, questions, i);
        },
        asks: () => (questions[i] ? { question: questions[i].question, options: questions[i].options.length } : REVIEW),
        stale: i === 0 ? 'the question on screen has changed; answer it again' : `the dialog changed while answering (input from somewhere else?): stopped after ${i} of ${questions.length}; finish it in the terminal`,
      })),
    );
  }

  /**
   * Answers the one question the dialog shows now (windows without hooks, or a
   * dialog already half answered in the terminal). `question` is the text the
   * caller saw; a different question on screen means its answer is stale. So does `prompt`,
   * the `askId` the caller saw, when it's given.
   */
  async answerDialogQuestion(uid: string, question: string, answer: Answer, actorUid?: string | null, prompt?: string, owner = false) {
    this.assertControl(actorUid, uid, 'questions');
    this.toYou(actorUid, owner);
    const w = await this.askingWindow(uid, prompt);
    const agy = this.preset(w.agent!).questions === 'agy';
    // What names agy's question when a short pane has cut off its header.
    const asked = agy ? await this.agyAsked(w) : null;
    let steps: Step[] = [];
    let options = 0;
    const groups: KeyGroup[] = [
      {
        steps: () => steps,
        ready: (screen: string) => {
          const lines = screen.split('\n').map((l) => l.trimEnd());
          const dialog = agy ? parseAgyQuestion(lines, asked) : parseQuestionDialog(lines);
          if (!dialog || dialog.question !== question) return false;
          options = dialog.options.length;
          steps = this.stepsOr400(() => (agy ? agyDialogSteps(dialog, answer) : dialogSteps(dialog, answer, dialogStyle(lines))));
          if (agy) {
            // One key at a time, the next once agy shows it took the last (agyTook). Each in a group of its own, its words too:
            // behind a key in one group they'd wait for the row Claude Code opens (fieldOpen), which agy never draws.
            const all = steps;
            steps = all.slice(0, 1);
            for (let i = 1; i < all.length; i++) {
              groups.push({
                steps: [all[i]],
                asks: () => ({ question, options }),
                ready: (s) => agyTook(dialog, all, i, s.split('\n').map((l) => l.trimEnd()), asked),
                tries: 45,
                stale: 'agy did not take every key of the answer, so it was not sent; look at its question and answer it again',
              });
            }
          }
          return true;
        },
        asks: () => ({ question, options }),
        stale: 'the question on screen has changed; answer it again',
      },
    ];
    await this.typeChecked(w, groups);
  }

  /**
   * The dialog's "Chat about this": declines its questions and hands the conversation back, to
   * talk the choice over with the agent. `question`, when given, is the question the caller saw;
   * a different one on screen means the request is stale; `prompt`, its `askId`, likewise.
   */
  async chatAboutQuestions(uid: string, question?: string, actorUid?: string | null, prompt?: string, owner = false) {
    this.assertControl(actorUid, uid, 'questions');
    this.toYou(actorUid, owner);
    const w = await this.askingWindow(uid, prompt);
    const agy = this.preset(w.agent!).questions === 'agy';
    // What names agy's question when a short pane has cut off its header.
    const asked = agy ? await this.agyAsked(w) : null;
    let steps: Step[] = [];
    let on: Asked = { question: '', options: 0 };
    await this.typeChecked(w, [
      {
        steps: () => steps,
        ready: (screen: string) => {
          const lines = screen.split('\n').map((l) => l.trimEnd());
          const dialog = agy ? parseAgyQuestion(lines, asked) : parseQuestionDialog(lines);
          if (!dialog || (question !== undefined && dialog.question !== question)) return false;
          on = { question: dialog.question, options: dialog.options.length };
          // agy has no chat row: Esc skips the question, and its turn goes on.
          steps = agy ? [{ keys: ['Escape'] }] : chatSteps(dialog, dialog.cursor, dialogStyle(lines));
          return true;
        },
        asks: () => on,
        stale: 'the question on screen has changed; try again',
      },
    ]);
  }

  /**
   * The questions agy's conversation says it's asking. A conversation that just began may not be
   * found yet (the passes look every few seconds), and its question, unnamed, would be refused as
   * changed: look again now. Twice, as a look already under way may have begun before it was written.
   */
  private async agyAsked(w: WindowView) {
    let asked = await agyAskingFor(this.config, w.agent!, w.harnessId);
    for (let i = 0; i < 2 && !asked; i++) {
      const transcripts = await discover(0).catch(() => []);
      // On copies: the windows here are the ones just told to every page.
      const windows = (await this.current()).windows.map((x) => ({ ...x }));
      adoptTranscripts(windows, transcripts, this.registry);
      asked = await agyAskingFor(this.config, w.agent!, windows.find((x) => x.uid === w.uid)?.harnessId);
    }
    return asked;
  }

  private async askingWindow(uid: string, prompt?: string) {
    const state = await this.beforeTyping(this.tick());
    const w = state.windows.find((w) => w.uid === uid);
    if (!w?.agent) throw new CoreError(404, 'session not found', 'session_not_found');
    if (w.status !== 'waiting' || w.ask?.kind !== 'choice') throw new CoreError(409, 'it is no longer asking', 'not_waiting');
    if (!['claude', 'agy'].includes(this.preset(w.agent).questions ?? '')) throw new CoreError(400, `answer ${w.agent} in its terminal`);
    if (prompt && w.askId !== prompt) throw new CoreError(409, 'the question on screen has changed; answer it again', 'prompt_changed');
    return w;
  }

  private stepsOr400<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      throw new CoreError(400, (e as Error).message);
    }
  }

  /**
   * Types groups of keys into a window inside its input lock, re-reading the
   * screen before each group: a group goes in only when `ready` holds (waiting
   * up to ~1s, or its `tries`, for the agent to redraw after the previous group), else the
   * answer stops with `stale`. tmux can't reserve a pane for one client (input
   * off blocks send-keys too), so each key goes in right after a look: the first ones while
   * it asks what `w` did, the rest of a group while the same question is up.
   */
  private async typeChecked(w: WindowView, groups: KeyGroup[]) {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // `prompt_changed` says that nothing was typed. Once a key is in, the answer stopped half way: no code, and said.
    let sent = false;
    const stopped = (stale: string) => sent
      ? new CoreError(409, stale === groups[0].stale ? 'the question changed as you answered: part of your answer went in; look at it in the terminal' : stale)
      : new CoreError(409, stale, 'prompt_changed');
    await this.withInput(w.uid, async () => {
      // The question the keys go to as its first one went in, and words typed into it: every further key looks for both.
      let first: { now: AskingNow; asked: Asked } | null = null;
      let typed: { text: string; before: string[] } | null = null;
      /** The question is still up, and its row for words of your own wasn't seen open. */
      let shut = false;
      /** The window with the rows the next key holds on to, once it shows them. `open`: and once the row for words of your own is open. */
      const look = async (open = false): Promise<{ now: AskingNow; rows: string[] } | null> => {
        shut = false;
        for (let tries = 0, gone = 0; tries < 30 && gone < 5; tries++) {
          if (tries) await sleep(90);
          const now = await this.look(w).catch(() => null);
          const own = now && first && stillAsked(first.now, now, first.asked);
          // A screen half drawn shows no question either: looked at again, as asksStill does.
          if (!own) { gone++; shut = false; continue; }
          const field = open ? fieldOpen(first!.now.drawn, now.drawn, own, first!.asked) : null;
          shut = open && !field;
          if (shut) continue;
          const words = typed ? typedRows(typed.before, now.drawn, typed.text) : [];
          // The open row too: the cursor may move on before the words go in.
          if (words) return { now, rows: [...own, ...(field ? [field] : []), ...words] };
        }
        return null;
      };
      for (const group of groups) {
        let now: AskingNow | null = null;
        let asks = false;
        for (let tries = 0; tries < (group.tries ?? 12) && !now; tries++) {
          if (tries) await sleep(90);
          const read = await this.look(w).catch(() => null);
          asks = !!read && (group !== groups[0] || [read.askId, read.unnamedId].includes(w.askId));
          if (read && asks && group.ready(read.screen)) now = read;
        }
        if (!now) throw asks ? new CoreError(409, group.stale) : stopped(group.stale);
        const asked = group.asks();
        // The next question, or the review: nothing of the one before holds for it.
        const next = first?.asked.question !== asked.question;
        if (next) [first, typed] = [{ now, asked }, null];
        const steps = typeof group.steps === 'function' ? group.steps() : group.steps;
        for (const [i, step] of steps.entries()) {
          // Words wait for what the key before them opens. A note's ("n") opens beside the option that stays highlighted.
          const before = steps[i - 1];
          const open = 'text' in step && !!before && !('keys' in before && before.keys[0] === 'n');
          // The first key looks for all of the request; one after it, for what its own keys leave standing.
          let at: { now: AskingNow; rows: t.Rows | string[] } | null = next && !i ? { now, rows: now.rows ?? stillAsked(now, now, asked) ?? [] } : await look(open);
          for (let tries = 0; at && !(await t.sendKeysWhile(w.id, at.now, at.rows, ...('text' in step ? ['-l', t.typeable(step.text)] : step.keys))); tries++) at = tries < 3 && !(next && !i) ? await look(open) : null;
          if (!at) throw shut ? new CoreError(409, 'ah didn’t see the field for your own words open, so they weren’t typed. The question may have been changed: look at it in the terminal') : stopped(group.stale);
          if ('text' in step) typed = { text: t.typeable(step.text), before: at.now.drawn };
          sent = true;
          // Ink redraws between keys; a key that lands mid-render can be dropped.
          await sleep(90);
        }
      }
    });
    this.tick().catch(() => {});
  }

  /**
   * Switches model/effort in a live session by typing the agent's own command
   * ("/model opus"), built from a validated catalog id — never free text. Goes
   * through send(), so a busy agent gets it queued for its next idle moment.
   */
  async switchLaunch(uid: string, change: { model?: string; effort?: string }, actorUid?: string | null): Promise<SendResult> {
    this.assertControl(actorUid, uid, 'switch');
    if (Number(change.model !== undefined) + Number(change.effort !== undefined) !== 1) throw new CoreError(400, 'choose one setting to switch');
    const state = await this.current();
    const w = state.windows.find((w) => w.uid === uid);
    if (!w?.agent) throw new CoreError(404, 'no agent session', 'no_agent');
    const preset = await withCatalog(this.preset(w.agent));
    let text: string;
    let applied: { model?: string; effort?: string } = change;
    // "default" goes back to the agent's own default, where it has a command for that.
    if (change.model === 'default' && preset.resetModel) text = preset.resetModel;
    else if (change.effort === 'default' && preset.resetEffort) text = preset.resetEffort;
    else if (change.model !== undefined) {
      const model = preset.models?.find((m) => m.id === change.model) ?? customModel(preset, change.model);
      if (!model) throw new CoreError(400, `unknown model: ${change.model}`);
      if (!preset.switchModel) throw new CoreError(400, `${preset.name} can't switch models mid-session; start a new one`);
      const next = modelSwitch(preset.switchModel, model, w.launchEffort ?? preset.defaultEffort, preset.effort?.levels ?? []);
      text = next.text;
      if (next.effort) applied = { ...change, effort: next.effort };
    } else if (change.effort !== undefined) {
      const model = preset.models?.find((m) => m.id === (w.launchModel ?? preset.defaultModel));
      const levels = model?.efforts ?? preset.effort?.levels ?? [];
      if (!levels.includes(change.effort)) throw new CoreError(400, `unsupported effort: ${change.effort}`);
      if (!preset.switchEffort) throw new CoreError(400, `${preset.name} can't change effort mid-session; start a new one`);
      text = preset.switchEffort.replace('{level}', change.effort);
    } else {
      throw new CoreError(400, 'nothing to switch');
    }
    return this.send(uid, text, true, applied, { by: 'command', remember: false });
  }

  /**
   * Changes a live session's permission mode. An agent that cycles modes with a key
   * (Claude: Shift+Tab) gets it pressed until its footer shows the chosen mode, the
   * screen re-read after every press. `switched: false` means this session can't get
   * there live (Claude cycles to bypass only when launched with it, and some agents
   * have no cycle): a relaunch with the mode is the way. Nothing is left changed then.
   */
  async switchMode(uid: string, requestedMode: string, actorUid?: string | null, owner = false): Promise<{ switched: boolean }> {
    const w = (await this.current()).windows.find((w) => w.uid === uid);
    if (!w?.agent) throw new CoreError(404, 'no agent session', 'no_agent');
    const preset = this.preset(w.agent);
    const resolved = resolvePermissionMode(preset, requestedMode);
    if (!resolved) throw new CoreError(400, `unknown mode: ${requestedMode}`);
    this.assertControl(actorUid, uid, resolved.dangerous ? 'mode_dangerous' : 'mode');
    if (!owner && loosens(preset, w.launchMode, resolved.id)) throw new CoreError(403, yoursOnly('let a session do more without asking'), PERSON_ONLY);
    const mode = resolved.id;
    const cycle = preset.modeCycle;
    if (!cycle) return { switched: false };
    // Cycling can't leave a mode a launch flag set (agy's YOLO), nor reach one: only a
    // relaunch can, so nothing is pressed (nor a prompt on screen in the way).
    if (flagOnlyMode(preset, w.launchMode) || flagOnlyMode(preset, mode)) return { switched: false };
    // The key means something else in a prompt (Claude: "allow all edits"), and a
    // working agent can open one at any moment: the screen is checked before every press.
    if (w.status === 'waiting') throw w.ask
      ? new CoreError(409, 'answer the prompt on screen first', 'answer_first')
      : new CoreError(409, 'its terminal is asking something ah can’t show here: answer it in the terminal first', 'answer_in_terminal');
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const screen = async () => (await t.capturePane(w.id, 0).catch(() => '')).split('\n');
    const read = async () => footerMode(await screen(), cycle.detect, cycle.unnamed, cycle.prompt);
    const switched = await this.withInput(uid, async () => {
      const start = await read();
      if (!start) throw new CoreError(409, `${preset.name} isn't showing its mode right now; try again in a moment`);
      let now = start;
      // Every mode in the cycle once: the ones the footer names, and the one it shows by naming none.
      const modes = Object.keys(cycle.detect).length + (cycle.unnamed ? 1 : 0);
      for (let press = 0; now !== mode && press < modes; press++) {
        const lines = await screen();
        if (parsePicker(lines) || isQuestionDialog(lines)) throw new CoreError(409, `${preset.name} is asking something; answer it, then switch`);
        if (footerMode(lines, cycle.detect, cycle.unnamed, cycle.prompt) !== now) throw new CoreError(409, `${preset.name}'s mode changed under ah; try again`);
        await t.sendKeys(w.id, cycle.key);
        let next = now;
        for (let tries = 0; tries < 12 && next === now; tries++) {
          await sleep(90);
          next = (await read()) ?? now;
        }
        // No visible change: stop rather than press into something else on screen.
        if (next === now) throw new CoreError(409, `${preset.name} didn't change mode`);
        now = next;
        // Round the whole cycle: the mode isn't in it, and we're back where we started.
        if (now === start) break;
      }
      return now === mode;
    });
    if (switched) this.registry.setMeta(uid, 'ah.launch.mode', mode === 'default' ? undefined : mode);
    this.tick().catch(() => {});
    return { switched };
  }

  async openSettings(uid: string, setting: 'model' | 'effort' | 'mode', actorUid?: string | null): Promise<SendResult> {
    this.assertControl(actorUid, uid, 'settings');
    const w = (await this.current()).windows.find((w) => w.uid === uid);
    if (!w?.agent) throw new CoreError(404, 'no agent session', 'no_agent');
    const preset = this.preset(w.agent);
    const command = preset.settingsCommands?.[setting];
    if (!command) throw new CoreError(400, `${preset.name} has no live ${setting} picker configured`);
    return this.send(uid, command, true, undefined, { by: 'command', remember: false });
  }

  /**
   * Hot swap: restart an idle session with a different model/effort while
   * keeping the same conversation. Unlike switchLaunch (which types a live
   * command), this kills the window and resumes the same harness
   * conversation with new launch flags — the path for agents without a
   * live-switch command. The queue follows the conversation id via
   * inheritQueue; snapshots are rekeyed to the replacement session.
   *
   * `interrupt` restarts a working or waiting session too (agy reaches YOLO only by a
   * launch flag, and it's wanted most with a prompt on screen): the turn is stopped, the
   * session restarts with the change, and the agent is asked to carry on, first in line.
   */
  async relaunch(uid: string, change: { model?: string; effort?: string; mode?: string }, actorUid?: string | null, opts: { interrupt?: boolean; /** The owner asks (`ownerAsks`, http.ts). */ owner?: boolean; /** Who ends the old window (`endedBy`). */ by?: string } & ReturnType<typeof namedByHub> = {}): Promise<{ uid: string; id: string }> {
    // No change is a plain restart: same flags, a fresh process (new environment).
    if (Number(change.model !== undefined) + Number(change.effort !== undefined) + Number(change.mode !== undefined) > 1) throw new CoreError(400, 'choose one setting to relaunch with');
    if (this.stopping) throw stoppingNow();
    const state = await this.current();
    const w = state.windows.find((w) => w.uid === uid);
    if (!w?.agent) throw new CoreError(404, 'no agent session', 'no_agent');
    const checkPreset = this.preset(w.agent);
    const resolvedMode = change.mode !== undefined ? resolvePermissionMode(checkPreset, change.mode) : undefined;
    this.assertControl(actorUid, uid, resolvedMode?.dangerous ? 'mode_dangerous' : 'relaunch');
    if (resolvedMode && !opts.owner && loosens(checkPreset, w.launchMode, resolvedMode.id)) throw new CoreError(403, yoursOnly('let a session do more without asking'), PERSON_ONLY);
    // A screen in front of the prompt has no turn to stop, and the interrupt key would answer it.
    const gate = w.status === 'waiting' ? w.ask?.gate : undefined;
    if (opts.interrupt && gate) throw new CoreError(409, GATE_FIRST[gate.kind], 'gate_first');
    if (!opts.interrupt && (w.status === 'busy' || w.status === 'waiting' || w.queued > 0 || this.justSent(uid))) {
      throw new CoreError(409, 'relaunch when the session is idle; it is working, waiting or holding queued prompts', 'busy');
    }
    const rec = this.registry.get(uid);
    const harnessId = w.harnessId ?? rec?.harnessId;
    if (!harnessId) throw new CoreError(422, 'this session has no conversation id yet, so there is nothing to resume', 'no_conversation');
    const preset = await withCatalog(this.preset(w.agent));
    let model: string | undefined;
    let effort: string | undefined;
    let mode: string | undefined;
    // "default" relaunches without the flag, so the agent's own default applies.
    if (change.model !== undefined && change.model !== 'default') {
      // customModel throws LaunchError on malformed ids; the HTTP layer only
      // maps CoreError, so convert here instead of leaking a 500.
      let found;
      try {
        found = preset.models?.find((m) => m.id === change.model) ?? customModel(preset, change.model);
      } catch (err) {
        throw new CoreError(400, (err as Error).message);
      }
      if (!found) throw new CoreError(400, `unknown model: ${change.model}`);
      model = found.id;
    } else if (change.effort !== undefined && change.effort !== 'default') {
      const current = preset.models?.find((m) => m.id === (w.launchModel ?? preset.defaultModel));
      const levels = current?.efforts ?? preset.effort?.levels ?? [];
      if (!preset.effort || !levels.includes(change.effort)) {
        throw new CoreError(400, preset.effort ? `unsupported effort: ${change.effort}` : `${preset.name} has no effort setting`);
      }
      effort = change.effort;
    } else if (change.mode !== undefined) {
      const resolved = resolvePermissionMode(preset, change.mode);
      if (!resolved) throw new CoreError(400, `unknown mode: ${change.mode}`);
      mode = resolved.id;
    }
    const sel: ReturnType<typeof resumeSelection> = rec ? resumeSelection(rec.meta as Record<string, unknown>) : {};
    if (change.model === 'default') delete sel.model;
    if (change.effort === 'default') delete sel.effort;
    if (model !== undefined) sel.model = model;
    if (effort !== undefined) sel.effort = effort;
    if (mode !== undefined) sel.mode = mode;
    const cwd = expandHome(rec?.cwd ?? w.cwd);
    const relaunchDir = (await isDir(cwd)) ? cwd : homedir();
    const relaunchChosen = chosenSpace(rec?.meta);
    const relaunchSpaceLookup = relaunchChosen === undefined ? this.spaceOfDir(relaunchDir) : relaunchChosen;
    const preparedSpace = relaunchSpaceLookup && this.prepareSpaceContext
      ? await this.prepareSpaceContext(relaunchSpaceLookup, relaunchDir, { explicit: true }).catch(() => null)
      : null;
    const relaunchPointer = this.composeLaunchPointer({
      spacePointer: preparedSpace?.shouldInjectPrompt ? preparedSpace.pointer : this.housePointer(rec?.meta),
      supervision: toldRole(rec?.meta),
      spaceName: relaunchSpaceLookup,
      hasMcp: !!preset.mcp,
    });
    const relaunchMcp = this.mcpLaunchOptions(preset);
    let plan;
    try {
      plan = buildLaunch(preset, {
        ...sel,
        resume: harnessId,
        ...(preparedSpace?.shouldAddDir || relaunchPointer
          ? {
              spaceContext: {
                ...(preparedSpace?.shouldAddDir ? { addDir: preparedSpace.contextDir } : {}),
                ...(relaunchPointer ? { pointer: relaunchPointer } : {}),
              },
            }
          : {}),
        ...(relaunchMcp ? { mcp: relaunchMcp } : {}),
      });
    } catch (err) {
      throw new CoreError(400, (err as Error).message);
    }
    let session = this.config.defaultSession;
    if (rec?.tmux?.session && (await t.hasSession(rec.tmux.session))) session = rec.tmux.session;
    // The replacement keeps what belongs to the session, not the process: its
    // pin, sidebar place, worktree and fork lineage. Launch choices are new: a choice
    // back to the default writes no key, so the old one would outlive it (YOLO → Auto
    // still read YOLO).
    const {
      'ah.queue': _queue,
      'ah.knownTranscripts': _known,
      'ah.launch.mode': _mode,
      'ah.launch.model': _model,
      'ah.launch.effort': _effort,
      'ah.launch.args': _args,
      ...kept
    } = (rec?.meta ?? {}) as Record<string, unknown>;
    // New window first: if it can't be created, the running session is untouched.
    // The old agent stops only then, before the new one resumes the conversation,
    // so the two never run it at once.
    this.relaunching.add(uid);
    let out: { uid: string; windowId: string };
    let stopped = false;
    try {
      out = await this.launch({
        preset,
        cwd: relaunchDir,
        session,
        name: w.title,
        command: plan.command,
        harnessId,
        pendingResume: true,
        ...(opts.uid ? { uid: opts.uid } : {}),
        chose: (next) => void this.following.set(uid, next),
        env: preparedSpace?.env,
        addedSpace: preparedSpace ? preparedSpace.added : null,
        meta: { ...kept, ...plan.meta, ...trustAgain(kept) },
        // The old agent must be gone before the new one resumes the conversation:
        // if it won't stop, the relaunch fails (launch removes the new window)
        // rather than run two agents on one conversation. Already gone is fine.
        // In the old session's input lock, so nothing is typed into it as it stops: a
        // message that went in since the check above is the old agent's to answer, and
        // stopping it now would cut that turn off (and its message with it).
        // Stopping a turn waits here too: by now the queue has moved to the new session,
        // which isn't ready for it, so nothing is delivered into the old one as it stops.
        beforeCommand: () =>
          this.withInput(uid, async () => {
            if (!opts.interrupt && this.justSent(uid)) throw new CoreError(409, 'a message just went in, so the relaunch was cancelled; nothing changed', 'message_in_flight');
            // Closed on purpose, before the turn is stopped. An agent that dies while it
            // is being stopped is this end, not a window that vanished mid-turn. The
            // conversation goes on under the new id. Taken back if the window stays.
            const was = this.registry.get(uid);
            const mine = !!was && endedBy(was) === null;
            if (mine) this.registry.setMeta(uid, 'ah.endedBy', endMark(was, opts.by ?? 'you'));
            // A close noticed while the new window was being made, before this mark, is this
            // relaunch too. The card would stay: the conversation goes on under the new id.
            if (this.registry.get(uid)?.meta[INTERRUPTED]) this.registry.setMeta(uid, INTERRUPTED, undefined);
            try {
              if (opts.interrupt) stopped = await this.stopTurn(uid);
              try {
                await t.killWindow(w.id);
              } catch {
                // A check that fails can't say it's gone: cancel rather than risk two agents.
                if (await t.windowExists(w.id).catch(() => true)) throw new CoreError(409, "the old window wouldn't stop, so the relaunch was cancelled; nothing changed");
              }
            } catch (err) {
              if (mine && (await t.windowExists(w.id).catch(() => true))) this.registry.setMeta(uid, 'ah.endedBy', undefined);
              throw err;
            }
          }),
      });
    } catch (err) {
      this.following.delete(uid);
      throw err;
    } finally {
      this.relaunching.delete(uid);
    }
    // It runs by now. What you wrote goes along first, and what fails after it is left behind, not the session's.
    await this.replaced(uid, out.uid);
    try {
      await this.snapshots.rekey(uid, out.uid);
    } catch (err) {
      console.warn(`${out.uid} goes on for ${uid} without its earlier screens:`, (err as Error).message);
    }
    try {
      await this.checkoutPort?.transferOwner(uid, out.uid);
    } catch {}
    const snap = rec?.meta['ah.snapshots'];
    if (snap !== undefined) this.registry.setMeta(out.uid, 'ah.snapshots', snap);
    // The turn it was on was cut off: asked to carry on before anything queued goes in.
    if (stopped) {
      const what = mode !== undefined ? `${preset.modes?.find((m) => m.id === mode)?.name ?? mode} mode` : model !== undefined ? `model ${model}` : effort !== undefined ? `${effort} effort` : 'a fresh process';
      this.queues.requeue(out.uid, { id: randomUUID().slice(0, 8), text: `I restarted you in ${what}, which stopped the step you were on. Carry on from where you left off.`, enter: true, at: now() });
    }
    this.tick().catch(() => {});
    return { uid: out.uid, id: out.windowId };
  }

  /**
   * Stops a working or waiting agent's turn and waits for the stop to land (or for its
   * wait to run out: what follows ends the process anyway). In the session's input lock.
   * True when there was a turn to stop.
   */
  private async stopTurn(uid: string): Promise<boolean> {
    const live = (await this.windowsNow()).find((x) => x.uid === uid);
    if (!live || (live.status !== 'busy' && live.status !== 'waiting' && !this.justSent(uid))) return false;
    await this.sendInterrupt(live);
    this.sentAt.delete(uid);
    for (let i = 0, tries = this.stopWaits(live); i < tries; i++) {
      await sleep(500);
      const cur = (await this.windowsNow()).find((x) => x.uid === uid);
      if (!cur || (cur.status !== 'busy' && cur.status !== 'waiting')) break;
    }
    return true;
  }

  /**
   * Running agent sessions that started with a different environment than
   * `env`, so Settings → Environment can offer to restart them. `restart` is
   * null when a restart can go ahead now, else why not (relaunch's rules).
   */
  async envStale(env: Record<string, string>): Promise<Array<{ uid: string; title: string; agent: string; restart: string | null }>> {
    const want = fingerprint(env);
    // A fresh scan, not the cached state: asked right after a restart, the
    // cache can still hold the window that restart just replaced.
    const state = await this.tick();
    return state.windows
      .filter((w) => w.agent && ((this.registry.get(w.uid)?.meta['ah.env'] as string | undefined) ?? '') !== want)
      .map((w) => ({
        uid: w.uid,
        title: w.title,
        agent: w.agent!,
        restart: !(w.harnessId ?? this.registry.get(w.uid)?.harnessId)
          ? 'no conversation to resume yet'
          : w.status === 'busy' || w.status === 'waiting' || w.queued > 0
            ? 'working; restart when idle'
            : null,
      }));
  }

  /** A live session's agent preset and absolute working directory (composer autocomplete). */
  async sessionPlace(uid: string): Promise<{ preset: Preset | null; cwd: string }> {
    const w = (await this.current()).windows.find((w) => w.uid === uid);
    if (!w) throw new CoreError(404, 'session not found', 'session_not_found');
    return { preset: w.agent ? this.preset(w.agent) : null, cwd: expandHome(this.registry.get(uid)?.cwd ?? w.cwd) };
  }

  /** Stop button: interrupts the agent's current turn (Esc for agents, Ctrl-C for shells). */
  async interrupt(uid: string, actorUid?: string | null) {
    this.assertControl(actorUid, uid, 'interrupt');
    const state = await this.current();
    const w = state.windows.find((w) => w.uid === uid);
    if (!w) throw new CoreError(404, 'session not found', 'session_not_found');
    // In the input lock: a Stop between a send's paste and its Enter would cancel the
    // text that send reports delivered. But a Stop is urgent and the lock can be held for
    // seconds (Send now waiting out a turn, a snapshot of a big tree): it waits at most
    // STOP_WAIT_MS, then goes in anyway. Whatever's typed next waits for the box to be
    // cleared below; the answer doesn't.
    let sent = 0;
    let stopping: Promise<string | null> | null = null;
    // What ah typed that the agent hasn't taken yet, when it says it holds something (HOLDS_HINT).
    let held: string[] | null = null;
    // Reads the box and sends the keys, once, from whichever path gets there first.
    const stop = () =>
      (stopping ??= (async () => {
        const box = w.agent ? await this.inputBox(w.id) : null;
        if (box === '' && (await t.holding(w.id))) held = this.queues.watchedDelivery(uid)?.sought.map((s) => s.text) ?? [];
        sent = Math.floor(Date.now() / 1000);
        await t.sendKeys(w.id, ...this.interruptKeys(w));
        this.stoppedAt.set(uid, Date.now());
        return box;
      })());
    let begun!: () => void;
    const begin = new Promise<void>((r) => (begun = r));
    const go = () => {
      const p = stop();
      begun();
      return p;
    };
    // The locked turn, taken now: it sends the keys if the lock comes free in time, and
    // either way clears a prompt the Stop handed back before anything else is typed.
    void this.withInput(uid, async () => {
      if ((await go().catch(() => null)) === '') await this.clearHandedBack(w, 1000, held);
    }).catch(() => {});
    const late = setTimeout(() => void go().catch(() => {}), STOP_WAIT_MS);
    try {
      await begin;
      await stopping;
    } finally {
      clearTimeout(late);
    }
    this.tick().catch(() => {});
    void this.recordStop(w, sent).then(() => this.tick()).catch(() => {});
  }

  /**
   * Forwards a live session's current prompt (or attention request) to the user's
   * devices (Web Push and APNs) with deep-link and one-tap answer metadata when
   * applicable. Used by CLI / orchestrator sessions escalating to the user.
   */
  async forwardPrompt(uid: string, opts: { title?: string; note?: string; actorUid?: string | null; /** Whose words `title` and `note` are. */ by: Says }) {
    this.assertControl(opts.actorUid, uid, 'forward');
    await this.tick();
    const w = await this.windowAnywhere(uid);
    if (!w) throw new CoreError(404, 'session not found', 'session_not_found');
    const sessionTitle = w.title || w.name;
    // The title is ah's, with the session's name; anyone's own words are in the body, and whose they are.
    const title = `${titleAmong(sessionTitle, w.uid, (await this.published()).windows.map((w) => [w.uid, w.title || w.name]))} needs you`;
    const by = opts.by;
    const whose = by === 'owner' ? '' : typeof by === 'string' || isUnknown(by) ? `${SENDER_UNKNOWN}: ` : `${namedSession(this.registry.get(by.session)?.title, by.session)}: `;
    // What's asked first, whole: others' words come after it, short, and can't push it out.
    const all = [w.project, asks(w).line || w.detail || (w.agent ? this.config.presets.find((p) => p.id === w.agent)?.name ?? w.agent : 'Shell')].filter(Boolean).join(' · ');
    const asked = clipped(all, 300);
    const words = [opts.title?.trim(), opts.note?.trim()].filter(Boolean).join(': ').replace(/\s+/g, ' ');
    const room = Math.min(NOTE_ROOM, 300 - asked.length - 3 - whose.length);
    const note = words.length > room ? `${clipped(words, Math.max(0, room - 1)).trimEnd()}…` : words;
    const body = words && room > 1 ? `${asked} · ${whose}${note}` : asked;
    this.push.alert({
      title,
      body,
      tag: w.uid,
      url: `/#${w.uid}`,
      answerable: w.answerable,
      prompt: w.askId,
    });
    return {
      forwarded: true,
      uid: w.uid,
      title,
      body,
      status: w.status,
      ask: w.ask,
      askId: w.askId,
      answerable: w.answerable,
    };
  }

  /**
   * Claude Code stopped before its first word hands the prompt back: it's in the
   * input box again, and what ah typed next was added to it (a queued "1" went in
   * as "…animation1"). It was sent once and shows in the conversation, so what the
   * stop put in a box that was empty before it goes. `ms`: how long to look for it.
   * `held`: the agent held messages it hadn't taken, these of ah's among them, and hands those
   * back too. Ah's go back in line (QueueManager.recover); one somebody typed in the terminal is
   * nowhere else, so then the box is left as it is.
   */
  private async clearHandedBack(w: WindowView, ms: number, held: string[] | null = null): Promise<void> {
    if (held) {
      const until = Date.now() + ms;
      let back = await this.inputBox(w.id);
      while (!back && Date.now() < until) {
        await sleep(40);
        back = await this.inputBox(w.id);
      }
      if (!back || !boxHoldsOnly(back, held)) return;
    }
    if (await t.clearInput(w.id, ms, this.boxReader(w.id))) console.log(`interrupt: cleared the prompt ${w.id}'s stop handed back`);
  }

  /**
   * What a stop put back in a box that was empty before it, once it's there. Claude Code draws it a moment after
   * its turn reads as over, on a loaded machine a second and more: waited for while `mayWait` says the turn
   * the stop ended may still come back, and no longer.
   */
  private async handedBack(w: WindowView, mayWait: () => Promise<boolean>): Promise<string | null> {
    const until = Date.now() + HAND_BACK_MS;
    for (;;) {
      const back = await this.inputBox(w.id);
      if (back || Date.now() >= until || !(await mayWait())) return back;
      await sleep(100);
    }
  }

  /**
   * Whether the last thing a person said in `uid`'s conversation may still be handed back by a stop:
   * nothing of the agent's came after it. Whoever typed it, ah or somebody in the terminal. Where
   * the conversation can't be asked, no: not waited for, as before a terminal prompt was waited on.
   */
  private async lastMayComeBack(uid: string): Promise<boolean> {
    const adapter = this.feedOf(uid, this.state?.windows.find((w) => w.uid === uid)?.agent ?? null);
    if (!confirms(adapter)) return false;
    const file = await this.transcriptFile(uid);
    return !!file && lastSaidMayComeBack(file, adapter).catch(() => false);
  }

  /** Whether the first of `sought` may still be handed back by a stop (yes when there's no conversation yet). */
  private async comesBack(uid: string, sought: Sought[]): Promise<boolean> {
    const file = await this.fileOfMark(uid, sought[0].mark);
    return !file || mayComeBack(file, sought).catch(() => false);
  }

  /**
   * How many half-seconds to wait for a Stop to show. An agent whose hooks report its turn's
   * end (or ah's pi bridge) says so at once; one read from its screen (Grok, Muse, agy, …)
   * only reads as stopped once the screen has been quiet `idleAfter` seconds, so it gets that
   * and a margin: else Send Now gave up ("did not stop") on an agent that had stopped.
   */
  private stopWaits(w: Pick<WindowView, 'statusSource'>): number {
    return w.statusSource === 'hook' ? 12 : Math.max(12, Math.ceil((this.config.idleAfter + 6) * 2));
  }

  /** How this window's input box is read: each agent draws its own. */
  private boxReader(windowId: string): (target: string) => Promise<string | null> {
    const agent = this.state?.windows.find((w) => w.id === windowId)?.agent;
    return agent === 'codex' ? t.codexBox : agent === 'grok' ? t.grokBox : t.inputBox;
  }

  /** What sits unsent in the window's input box ('' empty, null unreadable). */
  inputBox(windowId: string): Promise<string | null> {
    return this.boxReader(windowId)(windowId);
  }

  /** Takes `text` back out of the agent's input box, when it's what's there. A box ah can't read gets a Ctrl+U for each of its lines, only where the screen shows it: it would take your own words. */
  private async emptyOf(w: WindowView, text: string): Promise<void> {
    const box = await this.inputBox(w.id);
    if (box === null) {
      if (!showsEnd(await t.tmux('capture-pane', '-p', '-t', w.id), text)) return;
      const lines = Math.min(40, text.split('\n').length * 2);
      await t.sendKeys(w.id, ...Array<string>(lines).fill('C-u'));
    } else if (box && boxHolds(box, text) && !(await t.clearInput(w.id, 1000, this.boxReader(w.id)))) {
      throw new CoreError(409, "it's still in the terminal's box and couldn't be taken out; send it there with Enter");
    }
  }

  /**
   * Before anything is typed: a message not confirmed may still stand in the agent's box (its Enter lost), and
   * what goes in next would be one turn with it. Taken out; words of somebody's own beside it, or a box that
   * won't empty: BoxHeld. Where it doesn't show any more nothing is taken out, and what's there is as it always was.
   */
  private async clearLeft(w: WindowView): Promise<void> {
    const left = this.queues.leftIn(w.uid);
    if (!left.length) return;
    const box = await this.inputBox(w.id);
    try {
      if (box === null) for (const text of left) await this.emptyOf(w, text);
      else if (boxHoldsOnly(box, left)) {
        if (!(await t.clearInput(w.id, 1000, this.boxReader(w.id)))) throw new t.BoxHeld();
      } else if (box) {
        const rows = await t.boxRows(w.id, w.agent === 'grok' ? 'grok' : w.agent === 'codex');
        if (left.some((text) => leftStands(rows, text))) throw new t.BoxHeld();
      }
    } catch {
      throw new t.BoxHeld();
    }
    this.queues.outOfBox(w.uid);
  }

  /** Sends the interrupt keys; resolves once a hooked turn has visibly stopped. */
  private async sendInterrupt(w: WindowView): Promise<void> {
    const sent = Math.floor(Date.now() / 1000);
    await t.sendKeys(w.id, ...this.interruptKeys(w));
    await this.recordStop(w, sent);
  }

  /**
   * Claude Code ends an interrupted turn without a Stop hook, so its hook state
   * would say "working" until the 30s silence fallback, and a steer would give
   * up waiting first. Its spinner animates while it works: once the screen holds
   * still, ah records the stop the hook never sent, unless a newer hook spoke.
   */
  private async recordStop(w: WindowView, sent: number): Promise<void> {
    if (!w.agent || w.statusSource !== 'hook') return;
    if (!(await screenSettles(w.id, 1200, 5000))) return;
    const [state, at] = (await t.tmux('display-message', '-p', '-t', w.id, '#{@ah-state} #{@ah-state-at}')).trim().split(' ');
    if ((state === 'working' || state === 'waiting') && Number(at) <= sent) {
      const at = String(Math.floor(Date.now() / 1000));
      await t.setWindowOptions(w.id, { '@ah-state': 'done', '@ah-state-at': at, '@ah-done-at': at });
    }
  }

  private interruptKeys(w: WindowView): string[] {
    return (w.agent ? this.config.presets.find((p) => p.id === w.agent)?.interruptKeys : undefined) ?? (w.agent ? ['Escape'] : ['C-c']);
  }

  /**
   * Urgent follow-up: pulls one queued message out and delivers it now,
   * stopping the current turn first. The rest of the queue is untouched.
   */
  async sendNow(uid: string, itemId: string, /** You ask, and see its screen: it goes in also where ah can't tell whether something there asks first. */ owner: Owner = false): Promise<SendResult> {
    const state = await this.current();
    const w = state.windows.find((w) => w.uid === uid);
    if (!w) throw new CoreError(404, 'session is not running', 'not_running');
    const out = await this.withInput<SendResult>(uid, async () => {
      // One the agent never took goes back in line first, then out like any queued one; one
      // its conversation has by now isn't typed again. Inside the lock: a delivery can't take
      // it from the front of the line between the two and leave this call nothing to send.
      const again = await this.queues.sendAgain(uid, itemId);
      if (again === 'landed') {
        this.tick().catch(() => {});
        return { outcome: 'delivered', windowId: w.id, resumed: false, queued: this.queues.items(uid).length };
      }
      // The follow-up stays in the queue (on disk) until the moment it's typed: a
      // failure, or a restart, anywhere before that leaves it where it was (at most
      // once, never lost, never twice).
      const next = this.queues.items(uid).find((q) => q.id === itemId);
      if (!next) throw new CoreError(404, 'queued message not found', 'queue_item_gone');
      // The snapshot above can predate a delivery that ran while this call
      // waited for the lock. Decide the interrupt from a fresh read inside
      // the lock: pasting onto that stale input state appends this message
      // to the previous text instead of starting a new turn.
      const live = (await this.windowsNow()).find((x) => x.uid === uid);
      if (!live) throw new CoreError(404, 'session is not running', 'not_running');
      // Its agent gone, its shell left behind: typed now, the message would run as a command
      // there. It stays first in the queue, for the agent back in the window or a resume.
      if (settingUp(live)) throw new CoreError(409, 'its checkout is still being set up; the message goes in once its agent has started', 'agent_gone');
      if (this.agentGone(live)) throw new CoreError(409, "its agent isn't running in its window; the message stays queued", 'agent_gone');
      // A screen in front of the prompt has no turn to stop: the interrupt key would
      // cancel it (Claude Code exits on Esc at its trust prompt) and the text would land
      // in it. It stays first.
      const gate = live.agent && live.status === 'waiting' ? live.ask?.gate : undefined;
      if (gate) throw new CoreError(409, `${GATE_FIRST[gate.kind]}; the message goes in right after`, 'gate_first');
      // Nor has how to go on with an old conversation, nor whether to switch model: the interrupt key would answer
      // either (Escape is the switch's "No, go back").
      if (live.status === 'waiting' && (waysToResume(live.ask?.options) || switchesModel(live.ask?.options))) throw new CoreError(409, ANSWER_FIRST, 'answer_first');
      // Still queued? (Another device may have removed it while the window was read.)
      // Checked last before the interrupt: stopping a turn for a message that's gone
      // would cost the agent its turn for nothing.
      if (!this.queues.items(uid).some((q) => q.id === itemId)) throw new CoreError(404, 'queued message not found', 'queue_item_gone');
      // One sent again stops nothing: it waits first in line for a turn that runs, or for your
      // answer to what it asks (the stop key would have been a no).
      if (again === 'queued' && live.agent && (live.status === 'busy' || live.status === 'waiting')) {
        this.tick().catch(() => {});
        return { outcome: 'queued', windowId: live.id, resumed: false, queued: this.queues.items(uid).length, queueId: itemId };
      }
      const stopping = live.status === 'busy' || live.status === 'waiting' || this.justSent(uid);
      // Nothing to stop, and it asks something: said now, before it reads as working. A program over it would take the stop key too.
      const over = stopping && live.agent ? await this.programOver(live) : null;
      const asks = over ?? (stopping ? null : await this.asksFirst(live));
      if (asks === 'unsure' && !this.saidAgain(`${uid}/${itemId}`)) throw new CoreError(409, `${new CantTellOver().message}; the message stays queued. Send it now again, and it goes in all the same`);
      if (asks === 'covered' || (asks && typeof asks === 'object')) throw new CoreError(409, `${new BoxCovered(asks === 'covered' ? undefined : asks.by).message}; the message stays queued`);
      if (asks === 'list') throw new CoreError(409, ANSWER_IN_TERMINAL, 'answer_in_terminal');
      if (asks === 'maybe' && !owner) throw new CoreError(409, MAYBE_IN_TERMINAL, 'answer_in_terminal');
      // Its leaving the queue couldn't be saved: said before its turn is stopped for nothing.
      if (stopping && !(await this.queues.kept(uid, true))) throw new CoreError(503, NOT_SAVED);
      // Still in its box from the first time: taken out only once the box is visible.
      if (again === 'queued' && live.agent) await this.emptyOf(live, next.text);
      let destination = live;
      let text = next.text;
      let cutOff: QueueItem | null = null;
      // Another message this one could still go in as one with: handed back later than anyone waited.
      let beside: string | undefined;
      let late: () => Promise<void> = async () => {};
      // The prompt its stop handed back, which is in `text` now and nowhere else.
      let handed: QueueItem | null = null;
      /** The urgent one didn't go in: what its stop took from the agent waits again, by itself if the urgent one was let go of. */
      const giveBack = () => {
        const inLine = this.queues.items(uid).some((q) => q.id === itemId);
        if (cutOff) this.queues.requeue(uid, cutOff, inLine ? 1 : 0);
        if (!handed || inLine) return;
        this.queues.leave(uid, handed);
        this.queues.requeue(uid, handed);
      };
      if (stopping && live.agent) {
        // Stop the live turn so the urgent message replaces it, then wait
        // for the stop to land: pasting into the teardown redraw drops the
        // submit and strands this text behind the previous one. Shells
        // clear their own line on Ctrl-C, so they need no settle wait.
        const box = await this.inputBox(live.id);
        // Held by the agent, not taken yet: ah's own, which go back in line, or typed in its terminal.
        const held = box === '' && (await t.holding(live.id)) ? (this.queues.watchedDelivery(uid)?.sought.map((s) => s.text) ?? []) : null;
        const owed = this.queues.watched(uid);
        // A message typed in a moment ago, whose turn this stop ends before it's answered: the
        // one the queue moved on to as Send Now was pressed (it still showed queued), or the
        // last Send Now's, by a second one right after it.
        const last = this.queues.watchedDelivery(uid);
        const fresh = this.justSent(uid) ? last : null;
        await this.sendInterrupt(live);
        this.sentAt.delete(uid);
        const tries = this.stopWaits(live);
        for (let i = 0; i < tries; i++) {
          const cur = (await this.windowsNow()).find((x) => x.uid === uid);
          if (!cur) throw new CoreError(404, 'session is not running', 'not_running');
          if (cur.status !== 'busy' && cur.status !== 'waiting') {
            // A message after a stop isn't an answer to the request that was on screen before it.
            destination = cur;
            break;
          }
          if (i === tries - 1) throw new CoreError(409, 'the agent is working; it did not stop after the interrupt', 'did_not_stop');
          await sleep(500);
        }
        // The stop threw away anything the agent held unsent, a follow-up ah typed
        // into a turn it had started on its own among them: back first in line.
        const requeued = await this.queues.recover(uid);
        // By now the stop has landed and drawn: a prompt it handed back is there to see.
        // Stopped before its first word, Claude Code takes that prompt out of the turn (its
        // transcript keeps the line, the model never sees it): cleared, it was lost, pictures
        // and all. It goes in again with the urgent one, as sent when ah has it.
        // (Held messages somebody typed in the terminal come back too: left where they are, the
        // urgent one goes in behind them.)
        const cut = fresh && !requeued && Date.now() - fresh.at < 5000 ? fresh : null;
        // Plain words of the owner's carry no envelope: two of those go in as one, as they
        // always have. Anything else (an answer, an event, another session's or a claimed
        // sender's words) must stand alone, or it can't be told from pasted text.
        const plainOwners = (item: QueueItem) => !item.from && !item.launchChange && !unwrapMessage(item.text);
        const takeBack = async (sought?: Sought[], wait = true): Promise<boolean> => {
          // Waited for only while a prompt may still come back: one of ah's (`sought`), or the
          // last thing a person said in the conversation, whoever typed it. Either way nothing
          // of the agent's may stand after it: a thinking or tool step, or a word, and the stop
          // keeps the prompt, so there is nothing to wait for. `wait` false (the look right
          // before typing) never waits: it only looks at the box once.
          const mayWait = async () => (sought ? await this.comesBack(uid, sought) : false) || (await this.lastMayComeBack(uid));
          const back = box === '' && !held ? (wait ? await this.handedBack(live, mayWait) : await this.inputBox(live.id)) : null;
          if (box === '') await this.clearHandedBack(live, 0, held);
          if (!back || requeued) return !!back;
          const again = owed && boxHolds(back, owed.text) ? owed.text : back;
          // Whose words the handed-back ones are known to be, when ah sent them: the owed
          // item, or the last delivery when the box holds its text. Words typed in the
          // terminal are known to nobody: no item has them.
          const known = owed && again === owed.text ? owed : last && boxHolds(back, last.item.text) ? last.item : null;
          if (!plainOwners(next) || (known && !plainOwners(known))) {
            // Not joined, whatever is owed: an urgent one that isn't the owner's plain
            // words stands alone, and so does a handed-back one known not to be plain.
            // The urgent one goes in alone, and the one handed back goes first in line
            // after it, pictures and envelope and all, as its item has them; words typed
            // in the terminal go in again as a new item of their own. The cutOff path
            // below requeues it once the urgent one is in, and giveBack puts it back if
            // the urgent one is removed meanwhile or its typing fails before landing:
            // each once, never twice.
            console.log(`send-now: ${live.id}'s stop handed back a prompt it never answered; it goes in again after the urgent message`);
            cutOff = known ?? { id: randomUUID().slice(0, 8), text: again, enter: true, at: now() };
            // Not shown as not confirmed as well, when a turn before this one had left it in doubt.
            if (owed && again === owed.text) this.queues.clear(uid, owed.id);
            return true;
          }
          console.log(`send-now: ${live.id}'s stop handed back a prompt it never answered; it goes in with the urgent message`);
          // Without its trailing space: Claude's line loses it, and the feed's join must match.
          text = `${again.trimEnd()}\n\n${next.text}`;
          handed = owed && again === owed.text ? owed : { id: randomUUID().slice(0, 8), text: again, enter: true, at: now() };
          cutOff = null;
          // Not shown as not confirmed as well, when a turn before this one had left it in doubt.
          if (owed && again === owed.text) this.queues.clear(uid, owed.id);
          return true;
        };
        const back = await takeBack(last?.sought);
        if (!back && last && box === '' && !held && (await this.comesBack(uid, last.sought))) {
          beside = last.item.text;
          // Read once more right before typing: what comes first (the turn's snapshot) can take seconds.
          late = async () => {
            if (await takeBack(undefined, false)) beside = undefined;
          };
        }
        // Taken into the conversation and stopped before a word of answer (Codex keeps it and
        // ends the turn): it goes back first in line, to go in after the urgent one. Never
        // lost; typed twice, once to no answer, as a prompt Claude hands back is.
        if (!back && cut && !(await this.answered(uid, cut.sought))) cutOff = cut.item;
      } else if (stopping) {
        await t.sendKeys(live.id, ...this.interruptKeys(live));
      }
      if (live.agent) {
        this.markSent(uid);
        // The interrupted turn is over; this delivery starts a new one (F39).
        this.snapshots.turnOver(uid);
        if (next.enter) this.clocks.begin(uid);
        if (next.enter) await this.snapshots.turnStart(uid, text);
      }
      await late();
      const said = text === next.text ? next : { ...next, text };
      const mark = live.agent ? await this.queues.markFor(live, said) : null;
      const going = mark && beside ? { ...said, since: { ...(said.since ?? { mark }), beside } } : said;
      // Only now out of the queue. Gone already: removed meanwhile (another device).
      if (!this.queues.take(uid, itemId, mark && { item: going, mark })) {
        this.sentAt.delete(uid);
        giveBack();
        throw new CoreError(404, 'queued message not found', 'queue_item_gone');
      }
      const left = await this.queues.outForGood(uid, going);
      if (left !== 'out') {
        this.sentAt.delete(uid);
        giveBack();
        throw left === 'gone' ? new CoreError(404, 'queued message not found', 'queue_item_gone') : new CoreError(503, NOT_SAVED);
      }
      try {
        await this.typeInto(destination, text, next.enter, next.id, false, !!owner);
        this.queues.delivered(uid, going, mark);
        if (cutOff) {
          console.log(`send-now: ${live.id}'s stop ended a follow-up's turn before its answer; it's queued again, first`);
          this.queues.requeue(uid, going.since?.beside ? { ...cutOff, since: { mark: mark!, beside: text } } : cutOff);
        }
      } catch (err) {
        // Nothing reached the window: the follow-up is still owed, so it
        // goes back first in line. Once any text landed it stays delivered
        // (never twice).
        if (err instanceof t.PasteError && !err.typed) {
          this.sentAt.delete(uid);
          this.queues.requeue(uid, going);
          giveBack();
        } else {
          if (next.named) this.queues.noteDelivered(uid, next.id);
          if (live.agent) this.queues.mayBeLeft(uid, text);
        }
        if (mark) this.queues.leave(uid, going);
        // Its agent exited while it was stopped (an interrupt that quits it): left queued.
        if (err instanceof AgentExited) throw new CoreError(409, "its agent isn't running in its window; the message stays queued", 'agent_gone');
        if (err instanceof BoxCovered || err instanceof t.BoxHeld) throw new CoreError(409, `${err.message}; the message stays queued`);
        if (err instanceof t.PromptUp) {
          // It came up between the look and the typing: most often an ordinary request whose
          // card is there a moment later. Read the session once more, so the page sends the
          // person to the card when there is one, and to the terminal only when there isn't.
          const now = (await this.windowsNow().catch(() => [])).find((x) => x.uid === uid);
          throw now?.ask ? new CoreError(409, ANSWER_FIRST, 'answer_first') : new CoreError(409, MAYBE_IN_TERMINAL, 'answer_in_terminal');
        }
        throw err;
      } finally {
        this.queues.typed(uid);
      }
      if (next.launchChange) this.applyLaunchChange(uid, next.launchChange);
      this.tick().catch(() => {});
      return { outcome: 'delivered', windowId: live.id, resumed: false, queued: this.queues.items(uid).length };
    });
    return queuedForGood(this.registry, uid, out);
  }

  // ---------- per-turn snapshots (F39): turnSnapshots.ts captures; restoring stops the agent first

  async listSnapshots(uid: string): Promise<{ snapshots: SnapshotInfo[]; enabled: boolean; available: boolean; partial: boolean; branch: string | null }> {
    const rec = this.registry.get(uid);
    if (!rec) throw new CoreError(404, 'session not found', 'session_not_found');
    const snapshots = await this.snapshots.list(uid);
    const available = !!rec.harness && rec.harness !== 'shell' && await mainRepo(expandHome(rec.cwd)).then(() => true).catch(() => false);
    const w = (await this.current()).windows.find((x) => x.uid === uid);
    return {
      snapshots,
      enabled: this.snapshots.settings(uid).enabled,
      available,
      // Turns typed straight into the raw terminal are captured from status
      // transitions only when hooks report them exactly.
      partial: !!w?.agent && w.statusSource !== 'hook',
      branch: w?.branch ?? snapshots[0]?.branch ?? null,
    };
  }

  setSnapshotsEnabled(uid: string, enabled: boolean) {
    const rec = this.registry.get(uid);
    if (!rec) throw new CoreError(404, 'session not found', 'session_not_found');
    this.snapshots.setEnabled(uid, enabled);
    this.tick().catch(() => {});
  }

  /**
   * Rolls the worktree back to a snapshot's pre-turn state. A safety snapshot
   * of the current state is taken first, so the restore is itself undoable.
   * Serialized with sends through the per-session input lock; a working agent
   * must be stopped first, or the caller confirms the interrupt.
   */
  async restoreSnapshot(uid: string, turn: number, opts: { interrupt?: boolean; /** Who asks: its agent is told. */ by: Says }): Promise<{ safety: SnapshotInfo; restored: SnapshotInfo; notified: boolean }> {
    const rec = this.registry.get(uid);
    if (!rec) throw new CoreError(404, 'session not found', 'session_not_found');
    const target = await this.snapshots.get(uid, turn);
    if (!target) throw new CoreError(404, 'snapshot not found', 'snapshot_not_found');
    // A just-finished turn can still read as busy for a few seconds (the
    // submit-protection window in tick): give a working agent a short grace
    // to finish on its own before calling it busy.
    let w = (await this.tick()).windows.find((x) => x.uid === uid);
    for (let i = 0; i < 12 && w && (w.status === 'busy' || w.status === 'waiting'); i++) {
      await new Promise((r) => setTimeout(r, 500));
      w = (await this.tick()).windows.find((x) => x.uid === uid);
    }
    const out = await this.withInput(uid, async () => {
      w = (await this.windowsNow()).find((x) => x.uid === uid);
      if (w && (w.status === 'busy' || w.status === 'waiting' || this.justSent(uid))) {
        if (!opts.interrupt) throw new CoreError(409, 'the agent is working; stop it first or confirm the interrupt', 'busy');
        await this.sendInterrupt(w);
        this.sentAt.delete(uid);
        const tries = this.stopWaits(w);
        for (let i = 0; i < tries; i++) {
          await sleep(500);
          w = (await this.windowsNow()).find((x) => x.uid === uid);
          if (!w || (w.status !== 'busy' && w.status !== 'waiting')) break;
        }
        if (w && (w.status === 'busy' || w.status === 'waiting')) throw new CoreError(409, 'the agent is working; it did not stop after the interrupt', 'did_not_stop');
      }
      this.snapshots.holdTurn(uid);
      const cwd = expandHome(rec.cwd);
      const safety = await this.snapshots.safety(uid, `Before restoring turn ${turn}`);
      if (!safety) throw new CoreError(400, 'could not snapshot the current state; nothing was restored');
      try {
        await restoreSnapshotFiles(cwd, { target: target.commit, current: safety.commit, indexFile: join(STATE_DIR, 'snapshots', uid, 'index-restore') });
      } catch (err) {
        // Undo a partial checkout using the safety snapshot before reporting failure,
        // and say which state the files are in: back as they were, or half-restored.
        const why = (err as Error).message;
        try {
          await restoreSnapshotFiles(cwd, { target: safety.commit, current: target.commit, indexFile: join(STATE_DIR, 'snapshots', uid, 'index-recover') });
        } catch (undo) {
          throw new CoreError(500, `restore failed (${why}), and putting your files back failed too (${(undo as Error).message}). Your files may be partly restored: restore the safety snapshot "${safety.promptExcerpt}" to get back to where you were.`);
        }
        throw new CoreError(400, `restore failed: ${why}. Your files are as they were.`);
      }
      return { safety, restored: target };
    });
    // Told after the input lock is released (send takes the same lock): the
    // agent's picture of its files must not silently diverge from disk, so a
    // failure to tell it is reported rather than dropped.
    let notified = true;
    if (w?.agent) {
      notified = await this.send(uid, `Your files were rolled back to the state before turn ${turn}${this.askedBy(opts.by)}. Run git status and re-read changed files before continuing.`, true, undefined, { by: ahSays(uid, { kind: 'event', event: 'rollback' }) }).then(
        () => true,
        (err) => (console.warn(`telling ${uid} about its rollback failed:`, err), false),
      );
    }
    return { ...out, notified };
  }

  /**
   * Retention (F39): snapshots live for the session's life plus retentionDays
   * after it ends, and each session keeps at most keepTurns of them. Pruned
   * rows lose their git refs too, so their commits become collectable.
   */
  pruneSnapshots(): Promise<void> {
    return this.snapshots.prune();
  }

  // ---------- small mutations

  /** Handoff: a device says which session it is on. The next tick tells the others. */
  focus: Focus | null = null;
  setFocus(f: Omit<Focus, 'at'>) {
    this.focus = { ...f, at: Date.now() };
    this.tick().catch(() => {});
  }

  setPinned(ref: string, pinned: boolean) {
    if (!this.registry.get(ref)) throw new CoreError(404, 'only sessions ah has run can be pinned');
    this.registry.setMeta(ref, 'ah.pinned', pinned || undefined);
    this.tick().catch(() => {});
  }

  /**
   * Manual sidebar order (F43). Sparse keys: existing orders keep their gaps,
   * so inserting between two sessions never rewrites every record.
   */
  /** Resolves once the new order is in state, so a fetch right after the request never sees the old one. */
  setOrder(uid: string, order: number): Promise<void> {
    const rec = this.registry.get(uid);
    if (!rec) throw new CoreError(404, 'only sessions ah has run can be reordered');
    if (!Number.isFinite(order)) throw new CoreError(400, 'invalid order');
    this.registry.setMeta(uid, 'ah.order', order);
    return this.tick().then(
      () => {},
      () => {},
    );
  }

  /** Next order key: max existing + 100, so new sessions land at the end. */
  nextOrder(): number {
    // Two sessions created at once both read the same maximum before either is
    // registered: the key handed out last counts too, so each gets its own place.
    let max = this.lastOrder;
    for (const r of this.registry.everywhere()) {
      const o = r.meta['ah.order'];
      if (typeof o === 'number' && Number.isFinite(o) && o > max) max = o;
    }
    this.lastOrder = max + 100 || 100;
    return this.lastOrder;
  }
  private lastOrder = 0;

  /** Every conversation History has in one project (a Space), not only the newest 150 it shows. */
  async historyRefs(space: string): Promise<string[]> {
    const state = await this.current();
    const place = (chosen: string | null | undefined, cwd: string) => this.placeSpace(chosen, projectOf(expandHome(cwd)).projectPath);
    return (await buildHistory(this.registry, state.windows, (h) => h.space === space && !this.hidden.has(h.ref), Infinity, place)).map((h) => h.ref);
  }

  async forget(ref: string) {
    const rec = this.registry.get(ref);
    if (rec && (rec.lifecycle === 'live' || rec.lifecycle === 'starting')) throw new CoreError(409, 'session is running', 'running');
    if (rec) this.registry.remove(ref);
    else this.hidden.add(ref);
    if (rec?.harnessId) this.hidden.add(`${rec.harness}:${rec.harnessId}`);
    await mkdir(dirname(HIDDEN_FILE), { recursive: true });
    await writeFile(HIDDEN_FILE, JSON.stringify([...this.hidden]));
    this.tick().catch(() => {});
  }

  // ---------- worktrees (F30): what exists, who uses it, what's safe to clean up

  async worktrees() {
    const state = await this.current();
    const repos = new Set<string>();
    for (const r of this.registry.all()) {
      const wt = r.meta['ah.worktree'] as Worktree | undefined;
      if (wt?.repo) repos.add(wt.repo);
    }
    for (const w of state.windows) if (w.worktree) repos.add(await mainRepo(expandHome(w.cwd)).catch(() => ''));
    repos.delete('');
    const list = await listWorktrees([...repos]);
    return list.map((wt) => {
      const users = state.windows.filter((w) => this.usesWorktree(w, wt.path));
      const owners = this.registry.all().filter((r) => (r.meta['ah.worktree'] as Worktree | undefined)?.path === wt.path);
      return {
        ...wt,
        // The owning session's activity is the better "last used" signal when there is one.
        lastActivityAt: Math.max(wt.lastActivityAt, ...owners.map((r) => r.lastActivityAt)),
        live: users.map((w) => ({ id: w.id, name: w.name })),
        sessions: owners.map((r) => ({ id: r.id, title: r.title, lifecycle: r.lifecycle })),
        orphan: users.length === 0 && !owners.some((r) => !!r.harnessId || r.lifecycle === 'starting'),
      };
    });
  }

  async removeWorktree(path: string, force: boolean) {
    const state = await this.current();
    if (state.windows.some((w) => expandHome(w.cwd) === path || expandHome(w.cwd).startsWith(path + '/'))) {
      throw new CoreError(409, 'a live session is using this worktree');
    }
    await removeWorktree(path, force);
    invalidateSize(path);
  }

  /**
   * Bulk removal for the cleanup flow. In-use is re-checked per item against
   * a fresh state pass; everything else (managed root, dirty) is revalidated
   * inside the git layer at the moment of removal.
   */
  async removeWorktreesBulk(paths: string[], force: string[]) {
    return removeWorktreesBulk(paths, new Set(force), async (path) => {
      const state = await this.tick();
      return state.windows.some((w) => this.usesWorktree(w, path)) || this.registry.all().some((r) =>
        (r.meta['ah.worktree'] as Worktree | undefined)?.path === path && (!!r.harnessId || r.lifecycle === 'starting'),
      );
    });
  }

  private usesWorktree(w: WindowView, path: string): boolean {
    const cwd = expandHome(w.cwd);
    return cwd === path || cwd.startsWith(path + '/') ||
      (this.registry.get(w.uid)?.meta['ah.worktree'] as Worktree | undefined)?.path === path;
  }

  record(ref: string): SessionRecord | undefined {
    return this.registry.get(ref);
  }

  /**
   * Transcripts the full-text search index reads (issue #9): every discovered
   * conversation whose harness has a feed adapter, addressed by its registry
   * id when ah ran it and by `harness:harnessId` otherwise.
   */
  async searchSources(): Promise<TranscriptSource[]> {
    const transcripts = await discover();
    const out: TranscriptSource[] = [];
    for (const t of transcripts) {
      const adapter = this.config.presets.find((p) => p.id === t.harness)?.feed;
      if (!adapter) continue;
      const rec = this.registry.all().find((r) => r.harness === t.harness && r.harnessId === t.harnessId);
      out.push({
        file: t.file,
        harness: t.harness,
        adapter,
        harnessId: t.harnessId,
        ref: rec?.id ?? `${t.harness}:${t.harnessId}`,
        uid: rec?.id ?? null,
        title: t.title,
        cwd: t.cwd,
        model: t.model,
      });
    }
    return out;
  }
}

function shortTitle(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > 40 ? one.slice(0, 39) + '…' : one;
}

async function isDir(p: string): Promise<boolean> {
  return !!(await stat(p).catch(() => null))?.isDirectory();
}

export async function resolveDir(input: string): Promise<string> {
  const dir = resolve(expandHome(input.trim() || '~'));
  if (!(await isDir(dir))) throw new CoreError(400, `not a directory: ${input}`);
  return dir;
}

export function defaultName(preset: Preset, cwd: string): string {
  return preset.command ? preset.id : basename(cwd) || 'shell';
}

/** The harnesses whose subagents ah reads: every agent with a transcript, one path (server/subagents). A shell has no feed. */
function subagentHarness(adapter: string | undefined | null): SubagentHarness | null {
  return adapter === 'claude' || adapter === 'codex' || adapter === 'gemini' || adapter === 'grok' || adapter === 'hermes' || adapter === 'muse' || adapter === 'opencode' ? adapter : null;
}

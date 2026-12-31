import type { QueueHold } from './queueHeld.ts';
import type { ProjectSummary, StoredSession, StoredFile, StorageSummary, StoragePage, StorageKind, UploadAgeDays, UploadAgeSetting, UploadAgePreview } from '../server/storage/model.ts';
export type { ProjectSummary, StoredSession, StoredFile, StorageSummary, StoragePage, StorageKind, UploadAgeDays, UploadAgeSetting, UploadAgePreview };
import type { FeedPage, FeedPrompt, MessageFrom } from '../server/feed/schema.ts';
import type { DraftPart } from './snippets.ts';
import { watchStream } from './streamWatch.ts';
import type { SubagentSummary, SubagentTree } from '../server/subagents/model.ts';
import type { CheckoutsOverview, CheckoutsState, CheckoutView, GcRunResult } from '../server/checkouts/model.ts';
import { devLog } from './devLog.ts';
import { CROWDED, reachText } from './errors.ts';
import { hostAnswered, openStream, type HostStream } from './live.ts';
import { otherTabs, outOfConnections } from './otherTabs.ts';
import type { NoteDTO, NoteProject, NotesPage, NotesState } from './notes.ts';
import type { SetupView } from '../server/checkouts/setup.ts';
import type { RowSetup } from '../server/checkouts/setupModel.ts';
import type { TrustedView } from '../server/trusted.ts';
import type { Dictated, VoiceChange, VoiceSettings, VoiceStyle } from './voice.ts';

export type { CheckoutsOverview, CheckoutView, CheckoutsState, GcRunResult, RowSetup, SetupView };

export type SessionRole = 'chief' | 'worker' | 'reviewer';
export type Supervision = {
  role?: SessionRole;
  managedBy?: string | null;
  space?: string | null;
  muteAlerts?: boolean;
  escalateAfterSeconds?: number;
  tags?: string[];
};
export type FleetTaskStatus = 'todo' | 'in_progress' | 'blocked' | 'in_review' | 'done' | 'cancelled';
export type FleetTask = {
  id: string;
  title: string;
  description: string;
  status: FleetTaskStatus;
  priority: number;
  ownerUid: string | null;
  assignedUid: string | null;
  space: string | null;
  checkoutId: string | null;
  dependsOn: string[];
  verifyCmd: string | null;
  lastVerify: { at: number; command: string; exitCode: number; ok: boolean; output?: string } | null;
  result: string | null;
  createdAt: number;
  updatedAt: number;
};

export type Status = 'busy' | 'idle' | 'waiting' | 'attention';
/** The joined host a session runs on (docs/spec/20-one-house.md); one on the ah it's read from has none. */
export type RunsOn = { id: string; name: string; online: boolean; lastSeenAt: number | null };
/** A machine sessions run on: this ah itself (`local`), or a host that joined it, with what it can start and where. */
export type ExecutionHost = {
  id: string;
  name: string;
  kind: 'local' | 'runner';
  os?: string | null;
  online: boolean;
  lastSeenAt?: number | null;
  draining: boolean;
  problem?: string | null;
  /** The agents it can run, by preset id, and the folders its sessions start in. A joined host's only. */
  agents?: string[];
  roots?: string[];
  /** Those agents as they are there: its models, efforts, modes and CLI versions (`hostPresets` 1). None from one too old to say. */
  presets?: HostPreset[];
  /** Goes up each time a joined host connects: what GET /api/hosts says of it may be new (`hostPresets` 3). */
  connection?: number;
};

/** An agent as a joined host has it, without how it's run there. */
export type HostPreset = Pick<Preset, 'id' | 'name' | 'command' | 'available' | 'hidden' | 'modes' | 'effort' | 'defaultModel' | 'defaultEffort' | 'modelArgs' | 'resume' | 'feed'> & { version: string | null; models?: Array<Omit<ModelChoice, 'args'>> };

/** A machine as Settings → Hosts has it (GET /api/hosts), with what it said of itself as it last connected. */
export type HouseHost = Omit<ExecutionHost, 'agents'> & {
  createdAt: number;
  version: string | null;
  features: Record<string, number>;
  agents: Array<{ id: string; name: string; available: boolean }>;
  /** What keeps a joined host out of step with this ah, in words (`hostPresets` 3); absent from an older ah, and for this one. */
  attention?: Array<{ kind: string; text: string }>;
};

export type AttachedTerminal = { id: string; cwd: string; command: string; busy: boolean };

export type Win = {
  terminal?: AttachedTerminal | null;
  id: string;
  /** Added client-side: which machine, and a selection key unique across machines. */
  host: string;
  key: string;
  /** Set when it runs on a host joined to `host`; everything about it is still asked of `host`. */
  runsOn?: RunsOn | null;
  session: string;
  index: number;
  name: string;
  title: string;
  uid: string;
  agent: string | null;
  harnessId: string | null;
  model: string | null;
  statusSource: 'hook' | 'screen' | 'activity';
  command: string;
  cwd: string;
  /** Nothing is at `cwd` any more (absent from older hosts). */
  cwdGone?: boolean;
  project: string;
  projectPath: string;
  space?: string | null;
  branch: string | null;
  worktree: boolean;
  status: Status;
  detail: string | null;
  /** The agent hit its usage limit: "Session limit · resets 12am". */
  limit?: string | null;
  ask: Ask | null;
  /** The host's fingerprint of the prompt on screen; an older host sends none. */
  askId?: string | null;
  answerable: boolean;
  /** Not `answerable`: Approve can't be given from here, and Deny can. */
  denies?: true;
  viewers: number;
  devices: string[];
  activity: number;
  /** The last thing said in its conversation; `at` in milliseconds, and `userAt` when the person last said something (`features.replyUserAt`). Absent until read, and for agents without a transcript. */
  reply?: { role: 'assistant' | 'user'; text: string; at: number; userAt?: number } | null;
  /** Text left in its box (server/drafts.ts), as lists show it: "Draft: …". Absent from older hosts. */
  draft?: { text: string; at: number } | null;
  createdAt: number;
  panes: number;
  pinned: boolean;
  queued: number;
  /** Messages typed in that the agent never took (listed first in its queue). */
  unsent: number;
  /** The message typed in last, while its conversation doesn't show it yet (`features.unsent` 2). */
  delivering: { id: string; text: string; at: number } | null;
  /** Why what's queued isn't going in now, and since when its oldest has waited (`queueHeld`). */
  queueHeld?: QueueHold | null;
  order: number | null;
  launch: string | null;
  launchModel: string | null;
  launchEffort: string | null;
  launchMode: string | null;
  /** Set when the agent's transcript can drive the GUI view. */
  feed: string | null;
  /** Fork lineage (F36): this session is a fork, and how many forks it has. */
  fork: { parentUid: string; parentTitle: string; rootUid: string; forks: number } | null;
  /** Portable lineage: the conversation this one continues (another agent's, a fork, another host's). */
  continued?: Continued | null;
  /** The agents its agent spawned, counted over the whole tree (server/subagents); absent for agents ah reads none of. */
  subagents?: SubagentSummary | null;
  /** Something went wrong and ah is (or could be) keeping it going (server/recovery). */
  recovery?: Recovery | null;
  /** How its new checkout was set up, its project having a setup; `running`: its agent starts once that's over. */
  setup?: RowSetup | null;
  /** Supervision role, owner, Space scope, alert muting and tags (server/supervision.ts). */
  supervision?: Supervision | null;
  /** When a person first made it theirs (server/yours.ts). */
  yours?: number;
  /** Its Chief, named even where the person copy leaves managedBy out. */
  chief?: string;
  /** Epoch seconds when the session entered `busy` (null/absent when not busy). */
  busySince?: number | null;
  /** Epoch seconds when the turn that runs began (`features.turnClock`); null between turns. */
  turnSince?: number | null;
  /** Epoch seconds when what it asks you came, while it's `waiting`; absent otherwise, and from an older host. */
  waitingSince?: number;
  /** When it last asked you something, or that was answered or went: later each time (`features.lastAsk`). */
  lastAskAt?: number;
  /** Its checkout in source control (server/scm.ts); absent from older hosts, null outside a repository or with `sourceControl: false`. */
  scm?: Scm | null;
};

/** Files uncommitted, and the branch's pull request with its checks in one word. */
export type Scm = { dirty: number; pull: { number: number; url: string; state: 'open' | 'draft' | 'merged' | 'closed'; checks: 'pass' | 'fail' | 'pending' | null } | null };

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
  harnessId: string;
  worktree: string;
  branch: string;
  base: string;
  prompt: 'delivered' | 'queued' | null;
};

export type Question = {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: Array<{ label: string; description?: string }>;
};
export type QuestionAnswer = { picked: number[]; text?: string };
/** Settings → System → Developer: the host's log (server/devlog.ts). */
export type LoggingStatus = { server: boolean; dir: string; keepDays: number; days: Array<{ day: string; files: Array<{ name: string; bytes: number }> }> };
/** A device's log bundle as the host keeps it. */
export type ClientBundle = { client: { app: string; device: string; version: string; build: string; os: string }; note?: string; entries: Array<Record<string, unknown>> };
/** Settings → System → Version: the checkout this host runs (GET /api/system/version, feature `serverUpdate`). */
export type HostVersion = {
  api: number;
  commit: string;
  branch: string | null;
  committedAt: string;
  subject: string;
  clean: boolean;
  appReleases: string[];
  /** What the server loaded as it started: what runs. */
  running?: { commit: string; startedAt: string } | null;
  lastUpdate?: LastUpdate | null;
  /** On a hub (houseUpdate 1): each joined machine, the commit it runs and its part in the last House update. */
  hosts?: HouseMachine[];
  house?: { to: string; startedAt: number; hub: 'updating' | 'updated' | 'failed' } | null;
};
/** One joined machine on the hub's Version (server/houseUpdate.ts). */
export type HouseMachine = {
  id: string;
  name: string;
  online: boolean;
  os: string;
  /** What it runs; null from a host before House updates (then `version`, short). */
  commit: string | null;
  version: string | null;
  /** Whether its config lets its hub update it; null when it didn't say. */
  updates: boolean | null;
  update: { phase: 'waiting' | 'asked' | 'updating' | 'updated' | 'refused' | 'failed' | 'rolled_back' | 'by_hand'; at: number; reason: string | null; code: string | null } | null;
};
/**
 * How the last update went (serverUpdate 2): `restarting` / `failed` while its watchdog still
 * decides, then `updated`, `rolled_back` (the server from before runs again) or
 * `rollback_failed`; `interrupted` when the watchdog stopped before saying.
 */
export type LastUpdate = {
  phase: 'restarting' | 'failed' | 'updated' | 'rolled_back' | 'rollback_failed' | 'interrupted';
  from: string;
  to: string;
  startedAt: number;
  at: number;
  reason: string | null;
  log: string | null;
};
/** What an update from GitHub would do (POST /api/system/update `check: true`). */
export type UpdateCheck = {
  current: Omit<HostVersion, 'api' | 'lastUpdate'>;
  target: { commit: string; committedAt: string; subject: string };
  behind: number;
  missing: string[];
  blocked?: { code: string; message: string };
};
export type DesktopStatus = { installed: boolean; omarchy: boolean; url: string; file: string; bind: string };

/** Settings → Agents: an agent this host knows, and what its CLI said when last asked (server/harnesses.ts). */
export type HarnessInfo = {
  id: string;
  name: string;
  command: string;
  custom: boolean;
  installed: boolean;
  hidden: boolean;
  version: string | null;
  checkedAt: number | null;
  changes: string[];
};
export type Harnesses = { agents: HarnessInfo[]; suggestions: Array<{ command: string; name: string }> };

export type HooksStatus = {
  claude: { wired: number; of: number; file: string };
  codex: { wired: boolean; otherNotify: boolean; file: string };
  /** Per harness: prompts its hooks reported, and how many the screen rules missed (server/audit.ts). */
  audit?: Record<string, { checked: number; missed: number; last?: { at: number; ask: string; screen: string } }>;
};
export type SlashCommand = { name: string; description: string; source: 'built-in' | 'project' | 'user' | 'skill' };
export type Ask = {
  kind: 'command' | 'tool' | 'question' | 'screen' | 'choice';
  text: string;
  /** Whether the beginning of `text` may be missing, having scrolled off the agent's screen. Absent from older hosts, which cut at eight lines without a word. */
  cut?: boolean;
  /** Not all of it is in sight, or the host can't tell: only you say yes, by its own row and with that said over it. */
  unseen?: true;
  /** One line that says all a yes would run, where the host can prove it: for alerts with Approve. */
  whole?: string;
  /** `choice`: the agent's multiple-choice questions, when its hook reported them. */
  questions?: Question[];
  /** Rows of a numbered picker on screen; `key` is what gets typed, `description` the line under it. */
  options?: Array<{ key: string; label: string; description?: string }>;
  /** The one question the dialog shows now, when the whole set isn't known or it's half answered. */
  dialog?: { question: string; multiSelect: boolean; options: Array<{ label: string; description?: string; checked?: boolean }>; total: number; answered: number };
  /** A screen in front of the agent's prompt (server/agentgate.ts): a message waits until it's answered. */
  gate?: Gate;
};

/** What the screen in front of an agent's prompt wants: to trust its folder, to sign in, setup. */
export type Gate = {
  kind: 'trust' | 'signin' | 'setup';
  /** Links on the screen, whole. */
  links?: string[];
  /** A one-time code to enter on another page. */
  code?: string;
  /** It takes typed text (a code pasted back, an API key): the line that asks for it. */
  input?: string;
  /** Its sign-in link returns to 127.0.0.1 on the agent's host: only a browser there finishes it. */
  local?: boolean;
  /** Where that link hands back to ("http://127.0.0.1:1455/auth/callback"): the address a browser elsewhere stops on can be pasted back. */
  callback?: string;
  /** Esc goes back a step (or cancels), as the screen says. */
  back?: boolean;
  /** `trust`: you've trusted a project at this path before, and this is another one. */
  another?: true;
};

export type HistoryItem = {
  ref: string;
  host: string;
  /** The joined host it ran on, and resumes on. */
  runsOn?: RunsOn | null;
  kind: 'ended' | 'saved';
  harness: string;
  harnessId: string | null;
  title: string;
  cwd: string;
  project: string;
  /** The Space it was in (`spaces` 3); absent when none. */
  space?: string | null;
  model: string | null;
  at: number;
  pinned: boolean;
  worktree: string | null;
  /** Fork lineage (F36): the title of the session this one was forked from. */
  fork: { parentTitle: string } | null;
  continued?: Continued | null;
  /** Moved to another host: it goes on there. */
  moved?: { host: string; uid: string; at: number } | null;
  /** Cut off, not ended: the tmux server stopped, the host restarted, or its window closed mid-turn (server/interruptions). */
  interrupted?: Interrupted | null;
  /** Not ended: on its way to another machine, by name. No Resume until it's there, or the move failed. */
  moving?: { to: string } | null;
};

export type InterruptCause = 'tmux_server' | 'host_restart' | 'window';
/** `failed`: ah's own attempt to bring it back didn't (interruptions 2): when, and why. */
export type Interrupted = { cause: InterruptCause; at: number; lastSeenAt: number; incident: string; lastStatus: string; midTurn: boolean; failed?: { at: number; error: string } };
/** An incident's `reviving`: ah is bringing it back by itself (absent from older hosts). */
export type InterruptionsState = { count: number; midTurn: number; incidents: Array<{ id: string; cause: InterruptCause; at: number; count: number; midTurn: number; reviving?: boolean }> };
export type Restored = { uid: string; windowId: string; resumed: boolean; noted: boolean; midTurn: boolean };
/** Which interrupted sessions an action is for: some, one incident, or all of them. */
export type InterruptTarget = { uids: string[] } | { incident: string } | { all: true };

export type PresetChoice = { id: string; name: string; args?: string[]; dangerous?: boolean; description?: string; appliesTo?: string };
export type ModelChoice = { id: string; name: string; args: string[]; appliesTo?: string; description?: string; efforts?: string[]; isDefault?: boolean };
export type Preset = {
  id: string;
  name: string;
  command: string;
  resume?: string;
  modes?: PresetChoice[];
  models?: ModelChoice[];
  effort?: { levels: string[] };
  /** The harness's own defaults, from its config (catalog). */
  defaultModel?: string;
  defaultEffort?: string;
  /** Present when the agent can switch model / effort mid-session. */
  switchModel?: string;
  switchEffort?: string;
  /** Present when the agent has a command back to its own default. */
  resetModel?: string;
  resetEffort?: string;
  /** Present when the agent switches permission mode live. */
  modeCycle?: { key: string };
  modelArgs?: string[];
  settingsCommands?: { model?: string; effort?: string; mode?: string };
  /** Transcript adapter for the GUI view; absent for terminal-only presets. */
  feed?: string;
  /** Present when it asks, at its start, whether to trust its folder, and ah can say yes (`trust` in `create`). */
  trust?: { pattern: string; accept: string };
  available: boolean;
  /** Kept out of New session on this host (Settings → Agents). */
  hidden?: boolean;
};

export type Host = { name: string; self: boolean; online: boolean };

export const API_VERSION = 28;

export type PullInfo = { number: number | null; url: string | null };

export type Subscription = { id: string; name: string; baseUrl: string; model: string; hasKey: boolean; keyHint: string; isDefault: boolean; envName: string | null };
/** Settings → Environment: what new session windows start with (server/env.ts). */
export type EnvVar = { name: string; value: string | null; secret: boolean; hint: string | null };
export type EnvState = {
  vars: EnvVar[];
  exports: { name: string; subscriptionId: string; subscription: string }[];
  /** Running agent sessions on older values; restart is null when it can go ahead now. */
  stale: { uid: string; title: string; agent: string; restart: string | null }[];
};
export type ChatMsg = { role: 'user' | 'assistant'; text: string; at: number; id?: number };

/** Full-text search (issue #9): one grouped hit per session or chat. */
export type SearchExcerpt = { seq: number | null; msgId: number | null; role: string; at: number; snippet: string };
export type SearchHit = {
  kind: 'transcript' | 'chat';
  /** The ah it's listed on; with `hostId`, the name of the joined host it runs on. */
  host: string;
  /** The joined host it runs on (`multiHostExecution` 7); it opens by its uid. */
  hostId?: string;
  ref: string | null;
  uid: string | null;
  harness: string | null;
  harnessId: string | null;
  title: string;
  cwd: string;
  at: number;
  matches: number;
  excerpts: SearchExcerpt[];
};
export type SearchResponse = {
  enabled: boolean;
  building: boolean;
  results: SearchHit[];
  total: number;
  tookMs: number;
  notes: Array<{ host: string; error: string }>;
};
export type SearchStatus = {
  enabled: boolean;
  building: boolean;
  sourcesIndexed: number;
  sourcesKnown: number;
  entries: number;
  transcriptEntries: number;
  chatEntries: number;
  lastBuiltAt: number;
};
export type SearchQuery = { q: string; scope?: string; role?: string; project?: string; host?: string; model?: string; limit?: number; offset?: number; from?: number; to?: number };
export type ChatSummary = { uid: string; title: string; count: number; firstAt: number; lastAt: number; preview: string };
export type Followup = { title: string; kind: 'session' | 'chat'; text: string };
export type ChatReply = { message: ChatMsg; followups: Followup[] };

/** A session's recovery from a limit, a provider error or a crash (server/recovery). */
export type Recovery = { state: 'waiting_capacity' | 'recoverable' | 'scheduled' | 'resuming' | 'needs_user' | 'failed' | 'stopped'; reason: string; evidence: string; attempts: number; maxAttempts: number; nextAttemptAt: number | null; resetsAt: number | null; auto: boolean; updatedAt: number };

/** Where a conversation came from when ah carried it over (server/sessions.ts `Continued`). */
export type Continued = { linkId: string; fromUid: string | null; fromHarness: string; fromTitle: string; fromHost?: string; kind: 'resume' | 'fork' | 'portable' | 'import' | 'migration'; strategy: string; at: number };

export type Limitation = { code: string; message: string; count?: number };

/** POST /api/portable/conversations/:ref/preview: what continuing elsewhere would transfer. */
export type ContinuePlan = {
  strategy: 'native-resume' | 'native-fork' | 'ancestor-fork' | 'context-handoff';
  kind: string;
  source: { ref: string; uid: string | null; harness: string; title: string; cwd: string; live: boolean; busy: boolean };
  destination: { harness: string; name: string; cwd: string; worktree: boolean; model?: string; effort?: string; mode?: string };
  transfers: string[];
  limitations: Limitation[];
  blocked: { code: string; message: string } | null;
  ancestor: { conversationId: string; harness: string; title: string; checkpointLine: number } | null;
  handoff: { chars: number; messagesIncluded: number; messagesOmitted: number; preview: string } | null;
};

/** Moving a stopped session to another host (server/migrate). */
/** `state`: a mark of exactly what a warning is about, sent back as accepted (`moveAccepted`); absent from hosts before it. */
export type MoveRequirement = { code: string; message: string; blocking: boolean; state?: string; /** Said by `MoveWork`'s two sentences or its list already. */ told?: boolean };
/** A copy of it, kept on the machine a session left until `until` (GET /api/kept). `title`: null when the session isn't known any more. */
export type KeptWork = { id: string; hostId: string; host: string; title: string | null; cwd: string; branch: string | null; at: number; until: number; n: number; commits: number; bytes: number };
/** Its unfinished work, as a move would bring it (`moveWork`). `goes`, `stays`: in plain words, absent with nothing unfinished. `secrets`: what looks like one, which stays unless it's ticked; `tick`: whether you may. */
export type MoveWork = { n: number; goes?: string; stays?: string; secrets: Array<{ path: string }>; tick: boolean };
export type MovePreview = { preflight: { ok: boolean; destCwd: string | null; resolvedBy: string | null; requirements: MoveRequirement[]; /** What's only said, with nothing to agree to; absent from hosts before it. */ notes?: string[]; existing: string; host: string } };
export type Migration = { id: string; role: 'outgoing' | 'incoming'; state: string; peer: string; sourceUid: string | null; destUid: string | null; harness: string; title: string; sourceCwd: string; destCwd: string | null; error: string | null; createdAt: number; updatedAt: number };

/** A note handed to a session (server/notes/handoff.ts): `uncertain` is sent again only when asked. */
export type NoteHandoff = { id: string; noteId: string; revision: number; target: string; outcome: 'delivered' | 'queued' | 'uncertain' | 'failed'; queueId: string | null; resumed: boolean; error: string | null; replay: boolean; at: number };

/** Scheduled work (server/jobs): what a job does and when; one run of it. */
export type JobAction =
  | { kind: 'launch'; preset: string; cwd: string; prompt: string; name?: string; model?: string; effort?: string; mode?: string; worktree?: boolean; hostId?: string }
  | { kind: 'send'; target: string; text: string }
  | { kind: 'decide'; title: string; body?: string; then?: { kind: 'launch' | 'send'; [k: string]: unknown } };
export type JobTrigger =
  | { kind: 'at'; at: number }
  | { kind: 'every'; seconds: number }
  | { kind: 'cron'; expr: string; tz: string }
  | { kind: 'after'; job: string; on: 'success' | 'failure' | 'any' }
  | { kind: 'session'; uid: string; on: 'idle' | 'ended' | 'waiting' | 'stalled'; afterSeconds?: number; repeat?: boolean; exclude?: string[] }
  | { kind: 'overlap'; repo?: string; repeat?: boolean }
  | { kind: 'manual' };
export type JobRun = { id: string; jobId: string; seq: number; state: string; triggeredBy: string; scheduledFor: number; attempt: number; sessionUid: string | null; delivery: Record<string, unknown>; outcome: { reply?: string; /** Said to another message as well, in the same turn. */ shared?: true; body?: string; decision?: string; skippedBecause?: string }; error: string | null; startedAt: number | null; endedAt: number | null; createdAt: number };
export type Job = { id: string; name: string; state: string; action: JobAction; trigger: JobTrigger; policy: Record<string, unknown>; nextRunAt: number | null; runCount: number; createdBy?: string; createdAt: number; updatedAt: number; lastRun: JobRun | null };
export type JobsState = { next: Array<{ id: string; name: string; at: number }>; running: Array<{ id: string; name: string; runId: string; sessionUid: string | null }>; waiting: Array<{ id: string; name: string; runId: string; title: string; body: string; /** A question (`features.jobs` 3): the labels to choose from, whether it takes your own words, and when it stops waiting. */ options?: string[]; freeText?: boolean; expiresAt?: number; askedAt?: number; from?: { uid: string; title: string; agent: string | null }; unknown?: true }>; uncertain: Array<{ id: string; name: string; runId: string; /** What can't be told of it. */ why: string }>; /** A session's questions of the last day that are over (`features.askUser` 2): who says it and what, as a feed entry has them. */ over?: Array<{ runId: string; uid: string; at: number; from: MessageFrom; text: string }> };

/** Your answer to a decision: go ahead or not, one of its options, or your own words. */
export type DecisionAnswer = { approve: boolean } | { choice: string } | { text: string };
/** What agents want you to know (server/notices, `features.notices`): the newest, and how many there are. */
export type NoticesState = { count: number; open: Array<{ id: string; level: 'info' | 'attention'; text: string; at: number; from?: { uid: string; title: string; agent: string | null }; unknown?: true }> };

/** Usage (server/usage): one grouped row; tokens are local telemetry, cost an estimate. */
export type UsageRow = {
  key: string;
  provider: string | null;
  harness: string | null;
  model: string | null;
  uid: string | null;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number; source: 'local_telemetry' };
  messages: number;
  sessions: number;
  cost: { estimateUsd: number | null; basis: string | null; unpricedTokens: number; billing: string | null };
};
/** One conversation's usage, per model; `metered` false: its agent keeps no record of it. */
export type SessionUsage = {
  metered: boolean;
  models: Array<{ model: string; input: number; output: number; cacheRead: number; cacheWrite: number; messages: number; cost: UsageRow['cost'] }>;
  notes?: { tokens: string; cost: string } | null;
};
export type UsageReport = { from: string; to: string; by: string; rows: UsageRow[]; notes: { tokens: string; cost: string; listPricesAsOf: string } };
export type UsageLimits = {
  windows: Array<{ harness: string; provider: string; window: string; usedPercent: number | null; windowMinutes: number | null; resetsAt: number | null; source: string; observedAt: number }>;
  cooldowns: Array<{ harness: string; uid: string; resetsAt: number | null; source: 'screen' | 'transcript'; text: string }>;
};

/** One continuation (a lineage edge) and how far it got. */
export type ContinueOp = { id: string; kind: string; strategy: string; state: 'preparing' | 'launching' | 'delivering' | 'linked' | 'failed' | 'cancelled'; childUid: string | null; parentUid: string | null; fromHarness: string; toHarness: string; fromName: string; toName: string; error: string | null; limitations: Limitation[] };

export type State = {
  api?: number;
  /** What the host supports, a version per feature (server/features.ts); absent on older hosts. */
  features?: Record<string, number>;
  /** Scheduled work on this host: next, running, waiting for your decision (server/jobs). */
  jobs?: JobsState | null;
  /** Sessions cut off by a crash or restart, waiting to be restored (server/interruptions). */
  interruptions?: InterruptionsState | null;
  /** Scratchpads (server/notes): when `cursor` moves, `GET /api/notes?since=` has what changed; null until the host has read its numbering. */
  notes?: NotesState | null;
  /** Spaces (server/spaces): when `revision` moves, GET /api/spaces has a new list. */
  spaces?: { revision: number } | null;
  /** Checkouts (server/checkouts): active workspaces, overlaps, and reclaimable storage. */
  checkouts?: CheckoutsState | null;
  hostname: string;
  hosts: Host[];
  /** Where sessions run (server/hosts), once another machine joined this one; null or absent before. Not `hosts`, which are peers. */
  executionHosts?: ExecutionHost[] | null;
  home: string;
  defaultSession: string;
  sessions: string[];
  windows: Win[];
  history: HistoryItem[];
  presets: Preset[];
  /** The host's Omarchy theme, when it runs Omarchy. */
  omarchy?: { name: string; at: number; font?: string | null } | null;
  /** Handoff: the session last in use, and on which device (this page is `client === CLIENT_ID`). */
  focus?: { key: string; device: string; client: string; at: number } | null;
  /** Stack review on this host: Inbox alerts, sessions fixing findings, branches that are layers. */
  review?: ReviewState | null;
  /** Fleet coordination (server/fleet): bumps whenever tasks or mailbox change. */
  fleet?: { revision: number } | null;
  /** What agents want you to know, until you dismiss it (server/notices). */
  notices?: NoticesState | null;
};

export type ReviewAlert = { kind: 'rereview' | 'nopush' | 'ready' | 'restack'; stackId: string; stackTitle: string; pr: number; role: string; title: string; at: number; /** Its repository, as a session of that project says it: the project's name, and the Space it's in (`spaces` 3; absent: none). */ project?: string; space?: string; /** rereview: you have reviewed nothing of the layer yet. */ firstReview?: boolean };
export type SessionReviewLink = {
  uid: string;
  key: string;
  stackId: string;
  stackTitle: string;
  pr: number | null;
  role: string;
  relation: 'fixing' | 'branch' | 'owner' | 'origin';
  status: string | null;
  openFindings: number;
  readyToMerge: boolean;
  needsYou: number;
};
export type ReviewState = {
  alerts: ReviewAlert[];
  fixing: { uid: string; stackId: string; pr: number; role: string; count: number; /** Asked to merge the stack up to `pr`, not to fix it. */ merge?: boolean; /** Where the message is, and whether the agent waits for your answer. */ phase?: 'queued' | 'delivered' | 'working'; asks?: true }[];
  branches: { repo: string; branch: string; stackId: string; pr: number; role: string; stackTitle: string }[];
  sessions?: SessionReviewLink[];
};

export type DirState = 'dir' | 'new' | 'file' | 'missing' | 'outside';

export type OmarchyTheme = { name: string; mode: 'dark' | 'light'; colors: Record<string, string>; font?: string | null };

export type Changes = {
  root: string;
  branch: string;
  /** `copied`: a file ah copied in from the project's main checkout, staged by the agent: named, its contents never here. */
  files: Array<{ code: string; path: string; copied?: true }>;
  stat: string;
  patch: string;
  truncated: boolean;
};

export type WorktreeInfo = {
  path: string;
  branch: string;
  repo: string;
  head: string;
  dirty: number;
  ahead: number;
  /** Allocated on-disk bytes; null until the background measurement lands, or when too large to measure. */
  sizeBytes: number | null;
  logicalBytes: number | null;
  sizePartial: boolean;
  sizeTooLarge: boolean;
  sizeMeasuredAt: number | null;
  lastActivityAt: number;
  live: Array<{ id: string; name: string }>;
  sessions: Array<{ id: string; title: string; lifecycle: string }>;
  orphan: boolean;
};

export type BulkRemoveResult = { path: string; ok: boolean; error?: string; gone?: boolean; reclaimedBytes: number };

export type BranchInfo = { name: string; current: boolean; remote: boolean; worktree?: string | null };
export type BranchList = { current: string | null; branches: BranchInfo[]; dirty: number };

/** `held`: queued because a screen in front of the agent's prompt, or a picker, is up; it goes in once that's answered. */
export type SendResult = { outcome: 'delivered' | 'queued'; windowId: string; resumed: boolean; queued: number; starting?: boolean; queueId?: string; held?: Gate['kind'] | 'picker' };
/** `unsent`: typed in, but the agent's conversation never showed it; not queued (Send now types it again). */
/** `from`: what ah typed for another session or the host (server/envelope.ts): it waits behind yours. */
export type QueueItem = { id: string; text: string; enter: boolean; at: number; unsent?: boolean; from?: MessageFrom };

/** A session's browser preview (server/preview.ts): its dev server's port, and ah's proxy port for it. */
export type Preview = { uid: string; target: number; port: number; published: boolean };
export type Draft = { text: string; at: number; device: string; client: string; parts?: DraftPart[]; /** Who wrote it, as the host knows (server/drafts.ts). */ by?: { kind: 'you'; here?: true } | { kind: 'unknown' } };

/** This page load. A draft saved under it is our own, not one from another device. */
export const CLIENT_ID = Math.random().toString(36).slice(2, 12);

export type PreviewInfo = { preview: Preview | null; ports: number[]; live: boolean };

export type SnapshotInfo = {
  id: number;
  uid: string;
  turn: number;
  commit: string;
  kind: 'turn' | 'safety';
  promptExcerpt: string;
  branch: string;
  createdAt: number;
  filesChanged: number;
  insertions: number;
  deletions: number;
  skipped: string[];
  submodules: boolean;
};

export type SnapshotList = {
  snapshots: SnapshotInfo[];
  enabled: boolean;
  available: boolean;
  partial: boolean;
  branch: string | null;
};

/** Called whenever the server says we're not signed in (expired, revoked, locked). */
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

/** A refused request: the host's message, its HTTP status, and its stable `code` when it sent one. */
export class ApiError extends Error {
  status: number;
  code: string | null;
  /** The whole refusal, for routes that say more (a note's conflict carries the host's note). */
  body: Record<string, unknown> | null;
  constructor(message: string, status: number, code: string | null, body: Record<string, unknown> | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** An answer to a request that has gone: nothing was typed. What's shown is old, however live its stream looks (movedOn.ts). */
export const askMovedOn = (e: unknown): e is ApiError => e instanceof ApiError && (e.code === 'prompt_changed' || e.code === 'not_waiting');

/** The most a browser carries past its page's end, with room for what else is on its way (64 KiB in all). */
const OUTLIVES_MAX = 48 * 1024;

/** This page's clock against the host's own, as its last answer had it: how far off at least, and at most (it says whole seconds, and an answer takes a while). */
let off: { least: number; most: number } | null = null;
/** When something of this page's happened by the host's clock, at the earliest and the latest; null until the host has said its time. */
export const byHost = (at: number) => off && { from: at + off.least, to: at + off.most };

/**
 * `outlives`: it goes through though the page ends meanwhile (a reload, a closed tab), which drops
 * any other request still on its way out: a message you sent, when the box is already empty.
 */
export async function request<T>(method: string, path: string, body?: unknown, { outlives = false, signal }: { outlives?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  const sent = body === undefined ? undefined : JSON.stringify(body);
  const asked = Date.now();
  const res = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-ah': '1' },
    body: sent,
    signal,
    ...(outlives && sent && new Blob([sent]).size <= OUTLIVES_MAX ? { keepalive: true } : {}),
  });
  // A peer's answers are another clock's (hostApi).
  const said = path.startsWith('/api/') ? Date.parse(res.headers.get('date') ?? '') : NaN;
  if (said) off = { least: said - Date.now(), most: said + 1000 - asked };
  // Its own answer: a 5xx may be a proxy's, for a host that's down.
  if (res.status < 500 && path.startsWith('/api/')) hostAnswered();
  const text = await res.text();
  if (res.status === 401) onUnauthorized();
  if (!res.ok) throw refusal(res, text);
  const type = res.headers.get('content-type') ?? '';
  return (type.includes('json') ? JSON.parse(text) : text) as T;
}

/** The host's no, as an ApiError with its words and code. */
function refusal(res: Response, text: string): ApiError {
  let msg = text;
  let code: string | null = null;
  let body: Record<string, unknown> | null = null;
  try {
    const j = JSON.parse(text);
    msg = j.error ?? text;
    code = typeof j.code === 'string' ? j.code : null;
    body = j && typeof j === 'object' ? j : null;
  } catch {}
  return new ApiError(msg || res.statusText, res.status, code, body);
}

/** A POST of a file's bytes as they are (a recording to hear), answered in JSON; refused as `request` is. */
export async function requestRaw<T>(path: string, body: Blob, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': body.type || 'application/octet-stream', 'x-ah': '1' }, body, signal });
  const text = await res.text();
  if (res.status === 401) onUnauthorized();
  if (!res.ok) throw refusal(res, text);
  return JSON.parse(text) as T;
}

/** A POST whose answer is a file (Read Aloud's audio): its bytes, or the host's refusal as `request`'s. */
export async function requestBlob(path: string, body: unknown, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ah': '1' }, body: JSON.stringify(body), signal });
  if (res.status === 401) onUnauthorized();
  if (!res.ok) throw refusal(res, await res.text());
  return res.blob();
}

const enc = encodeURIComponent;

async function postFile(url: string, file: File, progress?: (fraction: number) => void): Promise<string> {
  // How far along: only an XHR can say (fetch has no upload progress).
  if (progress) return postFileWithProgress(url, file, progress);
  const res = await fetch(url, { method: 'POST', headers: { 'x-ah': '1', 'content-type': 'application/octet-stream' }, body: file });
  const body = await res.json();
  if (res.status === 401) onUnauthorized();
  if (!res.ok) throw new Error(body.error ?? res.statusText);
  devLog.it?.uploaded(body.path, file.size, file.type);
  return body.path as string;
}

function postFileWithProgress(url: string, file: File, progress: (fraction: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.setRequestHeader('x-ah', '1');
    x.setRequestHeader('content-type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && progress(e.loaded / e.total);
    x.onload = () => {
      let body: { path?: string; error?: string } = {};
      try {
        body = JSON.parse(x.responseText);
      } catch {}
      if (x.status === 401) onUnauthorized();
      if (x.status < 200 || x.status >= 300 || !body.path) return reject(new Error(body.error ?? (x.statusText || `HTTP ${x.status}`)));
      devLog.it?.uploaded(body.path, file.size, file.type);
      resolve(body.path);
    };
    // As fetch's: no answer at all.
    x.onerror = x.onabort = () => reject(new TypeError('Failed to fetch'));
    x.send(file);
  });
}

/**
 * API client for one host. The local daemon is base ""; peers are reached through it
 * at "/h/<name>" (it proxies HTTP, events and terminals), so the browser has one origin.
 * `machine`: a host joined to it, whose files, usage and checkouts these are (`onHost`).
 */
export function hostApi(base: string, machine = '') {
  /** A path of this ah's, asked about the machine. */
  const on = (path: string) => (machine ? `${path}${path.includes('?') ? '&' : '?'}host=${enc(machine)}` : path);
  const r = <T>(method: string, path: string, body?: unknown, how?: { outlives?: boolean; signal?: AbortSignal }) => request<T>(method, base + path, body, how);
  return {
    base,
    machine,
    state: () => r<State>('GET', '/api/state'),
    projects: () => r<string[]>('GET', '/api/projects'),
    /** Whether a path is a folder, a folder ah would create, or unusable; `root` is where new projects go. */
    dir: (path: string) => r<{ state: DirState; root: string; git?: boolean; hasHead?: boolean; isolates?: boolean }>('GET', `/api/dir?path=${encodeURIComponent(path)}`),
    create: (body: { preset: string; cwd: string; session: string; label: string; resume: boolean; worktree?: boolean; create?: boolean; git?: boolean; mode?: string; model?: string; effort?: string; extraArgs?: string; /** ah accepts the agent's folder-trust question, once. */ trust?: boolean; space?: string; supervision?: Supervision | null; /** On a joined host, named; `requestId` is one press, so asking again never starts a second. */ placement?: { hostId: string }; requestId?: string }) =>
      r<{ id: string; uid: string; checkoutId?: string; worktree?: string; branch?: string }>('POST', '/api/windows', body),
    setSupervision: (uid: string, patch: Record<string, unknown>) =>
      r<{ uid: string; supervision: Supervision | null }>('PUT', `/api/sessions/${enc(uid)}/supervision`, patch),
    setSessionSpace: (uid: string, space: string | null) =>
      r<{ uid: string; space: string | null }>('PUT', `/api/sessions/${enc(uid)}/space`, { space }),
    fleetTasks: (filter?: { space?: string; status?: string; assigned?: string }) => {
      const qs = new URLSearchParams();
      if (filter?.space) qs.set('space', filter.space);
      if (filter?.status) qs.set('status', filter.status);
      if (filter?.assigned) qs.set('assigned', filter.assigned);
      const q = qs.toString();
      return r<{ tasks: FleetTask[] }>('GET', `/api/fleet/tasks${q ? `?${q}` : ''}`);
    },
    createFleetTask: (body: { title: string; description?: string; priority?: number; assignedUid?: string | null; space?: string | null; verifyCmd?: string | null }) =>
      r<FleetTask>('POST', '/api/fleet/tasks', body),
    updateFleetTask: (id: string, patch: Partial<Pick<FleetTask, 'title' | 'description' | 'status' | 'priority' | 'assignedUid' | 'space' | 'verifyCmd' | 'result'>>) =>
      r<FleetTask>('PATCH', `/api/fleet/tasks/${enc(id)}`, patch),
    deleteFleetTask: (id: string) => r<{ ok: true }>('DELETE', `/api/fleet/tasks/${enc(id)}`),
    /** Undo for it: the same task, by its id. */
    restoreFleetTask: (id: string) => r<FleetTask>('POST', `/api/fleet/tasks/${enc(id)}/restore`),
    order: (uid: string, order: number) => r('POST', `/api/sessions/${enc(uid)}/order`, { order }),
    rename: (uid: string, name: string) => r('PUT', `/api/sessions/${enc(uid)}/name`, { name }),
    kill: (uid: string) => r('POST', `/api/sessions/${enc(uid)}/terminate`),
    terminal: (uid: string) => r<{ terminal: AttachedTerminal | null }>('GET', `/api/sessions/${enc(uid)}/terminal`),
    openTerminal: (uid: string, command?: string, run?: boolean) => r<{ terminal: AttachedTerminal }>('POST', `/api/sessions/${enc(uid)}/terminal`, command === undefined ? {} : run === false ? { command, run } : { command }),
    closeTerminal: (uid: string) => r('DELETE', `/api/sessions/${enc(uid)}/terminal`),
    capture: (uid: string) => r<string>('GET', `/api/sessions/${enc(uid)}/capture?lines=3000`),
    resume: (ref: string) => r<{ id: string; uid: string; resumed: boolean; /** The window it was in, still open as a terminal of its own. */ left?: string }>('POST', `/api/sessions/${enc(ref)}/resume`),
    forkInfo: (ref: string) => r<ForkInfo>('GET', `/api/sessions/${enc(ref)}/fork-info`),
    fork: (ref: string, body: { name?: string; prompt?: string; model?: string; effort?: string; mode?: string; requestId?: string }) => r<ForkResult>('POST', `/api/sessions/${enc(ref)}/fork`, body),
    /** Continue in another agent (server/portable): what it would transfer, then doing it. */
    continuePreview: (ref: string, body: { to: string; intent?: 'continue' | 'fork'; worktree?: boolean; name?: string; model?: string; effort?: string; mode?: string }) => r<ContinuePlan>('POST', `/api/portable/conversations/${enc(ref)}/preview`, body),
    continueIn: (ref: string, body: { to: string; intent?: 'continue' | 'fork'; worktree?: boolean; name?: string; model?: string; effort?: string; mode?: string; idempotencyKey: string }) =>
      r<{ operation: ContinueOp; existed: boolean }>('POST', `/api/portable/conversations/${enc(ref)}/continue`, body),
    continueOp: (id: string) => r<ContinueOp>('GET', `/api/portable/operations/${enc(id)}`),
    /** `leftEnded`: it was ended on purpose, and automatic recovery leaves it so (absent from older hosts). One that's over is `resolved`. */
    recovery: (uid: string) => r<{ auto: boolean; leftEnded?: boolean; recovery: (Omit<Recovery, 'state'> & { state: Recovery['state'] | 'resolved'; key: string }) | null; events: Array<{ at: number; state: string; detail: string }> }>('GET', `/api/sessions/${enc(uid)}/recovery`),
    recoveryAction: (uid: string, body: { action: 'retry' | 'pause' | 'resume' | 'cancel' } | { auto: boolean }) => r<{ auto: boolean }>('POST', `/api/sessions/${enc(uid)}/recovery`, body),
    usage: (o: { by: 'day' | 'model' | 'provider' | 'harness' | 'session'; from?: string; to?: string }) =>
      r<UsageReport>('GET', on(`/api/usage?by=${o.by}${o.from ? `&from=${o.from}` : ''}${o.to ? `&to=${o.to}` : ''}`)),
    usageLimits: () => r<UsageLimits>('GET', on('/api/usage/limits')),
    /** The transcripts read again now: how many files, bytes and events. */
    usageRefresh: () => r<{ files: number; bytes: number; events: number }>('POST', on('/api/usage/refresh')),
    sessionUsage: (uid: string) => r<SessionUsage>('GET', `/api/sessions/${enc(uid)}/usage`),
    usageExportUrl: (format: 'csv' | 'json') => `${base}/api/usage/export?format=${format}`,
    restore: (uid: string, note = true) => r<Restored>('POST', `/api/sessions/${enc(uid)}/restore`, note ? {} : { note: false }),
    restoreInterrupted: (target: InterruptTarget) => r<{ restored: Restored[]; failed: Array<{ uid: string; error: string; code: string }> }>('POST', '/api/interruptions/restore', target),
    dismissInterrupted: (target: InterruptTarget) => r<{ dismissed: number }>('POST', '/api/interruptions/dismiss', target),
    jobs: () => r<{ jobs: Job[]; state: JobsState }>('GET', '/api/jobs'),
    job: (id: string) => r<Job & { runs: JobRun[] }>('GET', `/api/jobs/${enc(id)}`),
    createJob: (body: { name: string; action: JobAction; trigger: JobTrigger; policy?: Record<string, unknown> }) => r<Job>('POST', '/api/jobs', body),
    /** A job changed in place: what it does, when, and how it runs. */
    updateJob: (id: string, body: { name?: string; action?: JobAction; trigger?: JobTrigger; policy?: Record<string, unknown> }) => r<Job>('PATCH', `/api/jobs/${enc(id)}`, body),
    jobVerb: (id: string, verb: 'pause' | 'resume' | 'cancel' | 'run') => r<Job | JobRun>('POST', `/api/jobs/${enc(id)}/${verb}`),
    decideRun: (runId: string, answer: DecisionAnswer) => r<JobRun>('POST', `/api/jobs/runs/${enc(runId)}/decide`, answer),
    dismissNotices: (ids: string[]) => r<{ dismissed: number }>('POST', '/api/notices/dismiss', { ids }),
    // Scratchpads (server/notes, docs/spec/15-scratchpads.md); web/notes.ts keeps them.
    spaces: () => r<SpacesList>('GET', '/api/spaces'),
    checkouts: (repo?: string) => r<CheckoutsOverview>('GET', on(repo ? `/api/checkouts?repo=${enc(repo)}` : '/api/checkouts')),
    checkout: (id: string) => r<CheckoutView>('GET', on(`/api/checkouts/${enc(id)}`)),
    pinCheckout: (id: string, pinned: boolean) => r<CheckoutView>('POST', on(`/api/checkouts/${enc(id)}/pin`), { pinned }),
    checkCheckout: (id: string) => r<CheckoutView>('POST', on(`/api/checkouts/${enc(id)}/check`), {}),
    recreateCheckout: (id: string) => r<CheckoutView>('POST', on(`/api/checkouts/${enc(id)}/recreate`), {}),
    removeCheckout: (id: string, force = false) => r<{ id: string; path: string; reclaimedBytes: number }>('DELETE', on(`/api/checkouts/${enc(id)}${force ? '?force=1' : ''}`)),
    runCheckoutsGc: (dryRun = false) => r<GcRunResult>('POST', on('/api/checkouts/gc'), { dryRun }),
    createSpace: (name: string, preferences?: string, projects?: string[]) =>
      r<{ space: SpaceView }>('POST', '/api/spaces', { name, ...(preferences ? { preferences } : {}), ...(projects?.length ? { projects } : {}) }),
    setSpaceProjects: (name: string, projects: string[]) => r<{ space: SpaceView }>('PUT', `/api/spaces/${enc(name)}/projects`, { projects }),
    renameSpace: (name: string, to: string) => r<{ space: SpaceView }>('PUT', `/api/spaces/${enc(name)}/name`, { name: to }),
    removeSpace: (name: string) => r<{ removed: RemovedSpace }>('POST', '/api/spaces/remove', { name }),
    restoreSpace: (name: string) => r<{ space: SpaceView | null }>('POST', '/api/spaces/restore', { name }),
    spacePreferences: (name: string) => r<SpacePreferences>('GET', `/api/spaces/${enc(name)}/preferences`),
    putSpacePreferences: (name: string, text: string, expectedUpdatedAt?: number) =>
      r<SpacePreferences>('PUT', `/api/spaces/${enc(name)}/preferences`, { text, ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}) }),
    spaceMemory: (name: string) => r<{ files: MemoryFile[] }>('GET', `/api/spaces/${enc(name)}/memory`),
    putSpaceMemory: (name: string, file: string, text: string, expectedUpdatedAt?: number) =>
      r<MemoryFile>('PUT', `/api/spaces/${enc(name)}/memory/${enc(file)}`, { text, ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}) }),
    deleteSpaceMemory: (name: string, file: string) => r('DELETE', `/api/spaces/${enc(name)}/memory/${enc(file)}`),
    promoteSpaceKnowledge: (name: string, body: { title: string; markdown: string; file?: string; source?: string }) =>
      r<{ file: MemoryFile; index: MemoryFile }>('POST', `/api/spaces/${enc(name)}/knowledge/promote`, body),
    spaceBrief: (name: string, instructions?: string) =>
      r<{ brief: string; space: string; contextPath: string | null }>('GET', `/api/spaces/${enc(name)}/brief${instructions ? `?instructions=${enc(instructions)}` : ''}`),
    spaceContext: (name: string) => r<SpaceContext>('GET', `/api/spaces/${enc(name)}/context`),
    notes: (since: number) => r<NotesPage>('GET', `/api/notes?since=${since}`),
    putNote: (id: string, body: { baseRevision: number; writeId: string; title: string; markdown: string; project: NoteProject | null; createdAt: number }) => r<NoteDTO>('PUT', `/api/notes/${enc(id)}`, body),
    deleteNote: (id: string, baseRevision: number, writeId: string) => r<NoteDTO>('DELETE', `/api/notes/${enc(id)}?baseRevision=${baseRevision}&writeId=${enc(writeId)}`),
    /** Hands a note's text to a session (SCR-6); a retry names the same id and is answered from what happened. */
    handNote: (body: { id: string; noteId: string; revision: number; target: string; text: string; resend?: boolean }) => r<NoteHandoff>('POST', '/api/notes/handoffs', body),
    /** A session started from a note (`notes` 2): one on another host names it and its title. */
    noteSession: (noteId: string, body: { uid: string; host?: string; title?: string }) => r<NoteDTO>('POST', `/api/notes/${noteId}/sessions`, body),
    noteHandoff: (id: string) => r<NoteHandoff>('GET', `/api/notes/handoffs/${enc(id)}`),
    /** A copy of a note written into a project folder (SCR-5); 409 file_exists carries a `suggestion`. */
    exportNote: (body: { dir: string; path: string; markdown: string; replace?: boolean; noteId?: string; revision?: number }) => r<{ path: string; bytes: number; replaced: boolean }>('POST', '/api/notes/export', body),
    resolveRun: (runId: string, resend: boolean) => r<JobRun>('POST', `/api/jobs/runs/${enc(runId)}/resolve`, { resend }),
    movePreview: (ref: string, to: string, cwd?: string) => r<MovePreview>('POST', '/api/migrations/preview', { ref, to, ...(cwd ? { cwd } : {}) }),
    moveStart: (ref: string, to: string, o: { cwd?: string; acceptWarnings?: boolean; idempotencyKey: string }) => r<{ migration: Migration; existed: boolean }>('POST', '/api/migrations', { ref, to, ...o }),
    migration: (id: string) => r<Migration>('GET', `/api/migrations/${enc(id)}`),
    moveRetry: (id: string) => r<Migration>('POST', `/api/migrations/${enc(id)}/retry`),
    moveCancel: (id: string) => r<Migration>('POST', `/api/migrations/${enc(id)}/cancel`),
    /** `id`: the message's name, so asking again after a lost answer never types it twice. `prompt`: the request (`askId`) it was written for; the host gives it to no other (`answerOnce` 2). */
    send: async (ref: string, text: string, enter: boolean, id?: string, prompt?: string) => {
      try {
        const out = await r<SendResult>('POST', `/api/sessions/${enc(ref)}/send`, { text, enter, id, prompt }, { outlives: true });
        devLog.it?.event('send', { host: base || 'local', ref, outcome: out.outcome, queued: out.queued, resumed: out.resumed, ...(out.held ? { held: out.held } : {}), enter }, text);
        return out;
      } catch (e) {
        devLog.it?.event('send', { host: base || 'local', ref, outcome: 'failed', error: (e as Error).message, status: (e as ApiError).status, enter }, text);
        throw e;
      }
    },
    /** `prompt`: the one on screen here (`askId`), so an answer never lands on the next. */
    answer: (uid: string, answer: 'approve' | 'deny', prompt?: string | null) => r('POST', `/api/sessions/${enc(uid)}/answer`, { answer, ...(prompt ? { prompt } : {}) }),
    choose: (uid: string, key: string, prompt?: string | null) => r('POST', `/api/sessions/${enc(uid)}/choose`, { key, ...(prompt ? { prompt } : {}) }),
    /** Types what the screen in front of the prompt asks for (a code, an API key), Esc back, or opens a sign-in's callback address on the host. */
    answerGate: (uid: string, answer: { text: string } | { back: true } | { callback: string }) => r('POST', `/api/sessions/${enc(uid)}/gate`, answer),
    commands: (uid: string) => r<SlashCommand[]>('GET', `/api/sessions/${enc(uid)}/commands`),
    files: (uid: string, q: string) => r<string[]>('GET', `/api/sessions/${enc(uid)}/files?q=${enc(q)}`),
    answerQuestions: (uid: string, answers: QuestionAnswer[], prompt?: string | null) => r('POST', `/api/sessions/${enc(uid)}/questions`, { answers, ...(prompt ? { prompt } : {}) }),
    /** The dialog's "Chat about this": declines its questions and hands the conversation back. `question`: the one seen. */
    chatAboutQuestions: (uid: string, question: string, prompt?: string | null) => r('POST', `/api/sessions/${enc(uid)}/questions`, { chat: true, question, ...(prompt ? { prompt } : {}) }),
    answerQuestion: (uid: string, question: string, answer: QuestionAnswer, prompt?: string | null) => r('POST', `/api/sessions/${enc(uid)}/questions`, { current: { question, answer }, ...(prompt ? { prompt } : {}) }),
    queue: (uid: string) => r<QueueItem[]>('GET', `/api/sessions/${enc(uid)}/queue`),
    /** The queue after what the agent never took (`unsent`); positions in it aren't the queue's. */
    queueAndUnsent: (uid: string) => r<QueueItem[]>('GET', `/api/sessions/${enc(uid)}/queue?unsent=1`),
    switchLaunch: (uid: string, change: { model?: string; effort?: string }) => r<SendResult>('POST', `/api/sessions/${enc(uid)}/switch`, change),
    openSettings: (uid: string, setting: 'model' | 'effort' | 'mode') => r<SendResult>('POST', `/api/sessions/${enc(uid)}/settings`, { setting }),
    /** Permission mode, live where the agent cycles modes; `switched: false` means relaunch with it. */
    switchMode: (uid: string, mode: string) => r<{ switched: boolean }>('POST', `/api/sessions/${enc(uid)}/mode`, { mode }),
    /** Hot swap: restart an idle session with a new model/effort/mode, same conversation; no change restarts it as is. */
    /** `interrupt`: a working or waiting session is stopped for it, and carries on after (`features.relaunchInterrupt`). */
    relaunch: (uid: string, change: { model?: string; effort?: string; mode?: string }, interrupt = false) => r<{ uid: string; id: string }>('POST', `/api/sessions/${enc(uid)}/relaunch`, interrupt ? { ...change, interrupt } : change),
    /** GUI view: typed transcript events (server/feed). */
    feedUrl: (ref: string) => `${base}/api/sessions/${enc(ref)}/feed/stream?device=${enc(deviceName())}&client=${CLIENT_ID}`,
    feedPage: (ref: string, before: number, limit = 200, signal?: AbortSignal) => r<FeedPage>('GET', `/api/sessions/${enc(ref)}/feed?before=${before}&limit=${limit}`, undefined, { signal }),
    feedPrompts: (ref: string) => r<{ prompts: FeedPrompt[] }>('GET', `/api/sessions/${enc(ref)}/feed/prompts`),
    /** The tree of what a session's agent spawned (`features.subagents`); a child's ref answers its whole tree. */
    subagents: (ref: string) => r<SubagentTree & { self: string | null }>('GET', `/api/sessions/${enc(ref)}/subagents`),
    interrupt: (uid: string) => r('POST', `/api/sessions/${enc(uid)}/interrupt`, {}),
    /** `removed`: how many still waited, from a host with `undoDelete` 2; 0 when it had left the queue. */
    /** What became of a message, by the id it was sent under (`features.sendId` 2). */
    sent: (uid: string, id: string) => r<{ state: 'queued' | 'delivering' | 'delivered' | null }>('GET', `/api/sessions/${enc(uid)}/sent/${enc(id)}`),
    clearQueue: (uid: string, itemId?: string) => r<{ removed?: number }>('DELETE', `/api/sessions/${enc(uid)}/queue${itemId ? `/${enc(itemId)}` : ''}`),
    /** Back in the queue where it stood, by the id it had (`features.undoDelete` 2). */
    restoreQueued: (uid: string, itemId: string) => r<QueueItem>('POST', `/api/sessions/${enc(uid)}/queue/${enc(itemId)}/restore`),
    preview: (uid: string) => r<PreviewInfo>('GET', `/api/sessions/${enc(uid)}/preview`),
    startPreview: (uid: string, target: number) => r<{ preview: Preview }>('PUT', `/api/sessions/${enc(uid)}/preview`, { target }),
    stopPreview: (uid: string) => r('DELETE', `/api/sessions/${enc(uid)}/preview`),
    moveQueued: (uid: string, itemId: string, to: number) => r<QueueItem[]>('POST', `/api/sessions/${enc(uid)}/queue/${enc(itemId)}/move`, { to }),
    sendNow: (uid: string, itemId: string) => r<SendResult>('POST', `/api/sessions/${enc(uid)}/queue/${enc(itemId)}/send-now`),
    pin: (uid: string, pinned: boolean) => r('POST', `/api/sessions/${enc(uid)}/pin`, { pinned }),
    /** Handoff: tell the host which session this device is on. */
    focus: (key: string) => r('POST', '/api/focus', { key, device: deviceName(), client: CLIENT_ID }),
    /** Unsent composer text kept on the host, so it follows you between devices. */
    draft: (uid: string) => r<{ draft: Draft | null }>('GET', `/api/sessions/${enc(uid)}/draft`).then((d) => d.draft),
    /**
     * `parts`: the box's chips (draftParts), for a host that keeps them. `over`: the `at` of the draft it's written
     * over, null for none: another there by then is 409 draft_newer (draftOver). An older host looks at neither.
     */
    saveDraft: (uid: string, text: string, parts?: DraftPart[], over?: number | null) => r<{ draft: Draft | null }>('PUT', `/api/sessions/${enc(uid)}/draft`, { text, device: deviceName(), client: CLIENT_ID, ...(parts?.length ? { parts } : {}), over }),
    snapshots: (uid: string) => r<SnapshotList>('GET', `/api/sessions/${enc(uid)}/snapshots`),
    restoreSnapshot: (uid: string, turn: number, interrupt = false) =>
      r<{ safety: SnapshotInfo; restored: SnapshotInfo; notified: boolean }>('POST', `/api/sessions/${enc(uid)}/snapshots/${turn}/restore`, { interrupt }),
    toggleSnapshots: (uid: string, enabled: boolean) => r('POST', `/api/sessions/${enc(uid)}/snapshots/toggle`, { enabled }),
    forget: (ref: string) => r('DELETE', `/api/sessions/${enc(ref)}`),
    changes: (uid: string) => r<Changes>('GET', `/api/sessions/${enc(uid)}/changes`),
    branches: (uid: string) => r<BranchList>('GET', `/api/sessions/${enc(uid)}/branches`),
    switchBranch: (uid: string, branch: string) => r<{ branch: string }>('POST', `/api/sessions/${enc(uid)}/branches`, { branch }),
    pull: (uid: string) => r<PullInfo>('GET', `/api/sessions/${enc(uid)}/pull`),
    subscriptions: () => r<Subscription[]>('GET', '/api/subscriptions'),
    saveSubscription: (body: { id?: string; name: string; baseUrl: string; model: string; apiKey?: string; envName?: string }) =>
      r<Subscription>('POST', '/api/subscriptions', body),
    env: () => r<EnvState>('GET', '/api/env'),
    saveEnv: (body: { name: string; value?: string; secret: boolean }) => r<EnvVar>('POST', '/api/env', body),
    removeEnv: (name: string) => r('DELETE', `/api/env/${enc(name)}`),
    subscriptionModels: (body: { baseUrl: string; apiKey?: string; id?: string }) => r<{ models: string[] }>('POST', '/api/subscriptions/models', body),
    removeSubscription: (id: string) => r('DELETE', `/api/subscriptions/${enc(id)}`),
    defaultSubscription: (id: string) => r('POST', '/api/subscriptions/default', { id }),
    /** Who hears you, who tidies, who reads aloud (Settings → Voice); the host's `voice` feature says which it has. */
    voice: () => r<VoiceSettings>('GET', '/api/voice'),
    saveVoice: (change: VoiceChange) => r<VoiceSettings>('PUT', '/api/voice', change),
    /** A subscription's speech models, or with `reading` its text-to-speech ones and each one's voices. */
    voiceModels: (subscriptionId: string, kind: 'speech' | 'reading' = 'speech') =>
      r<{ models: string[]; voices?: Record<string, string[]> }>('POST', '/api/voice/models', kind === 'speech' ? { subscriptionId } : { subscriptionId, kind }),
    /** A recording heard by the host's speech subscription, tidied in `style` unless verbatim; `context`: what was said before it. */
    dictate: (audio: Blob, q: { name: string; style?: VoiceStyle; context?: string }, signal?: AbortSignal) =>
      requestRaw<Dictated>(`${base}/api/voice/dictate?${new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1]))}`, audio, signal),
    /** Words heard in batches, tidied once in the host's style. */
    refine: (text: string, style?: VoiceStyle) => r<{ text: string; cleanedBy: string | null }>('POST', '/api/voice/refine', style ? { text, style } : { text }),
    /** A piece of a message read aloud by the host's reading subscription (at most its `maxChars`): audio. */
    speak: (text: string, signal?: AbortSignal) => requestBlob(base + '/api/voice/speak', { text }, signal),
    /** One-shot handoff brief from a chat subscription. Not stored as side chat. */
    summarize: (text: string, subscriptionId?: string) =>
      r<{ summary: string }>('POST', '/api/summarize', subscriptionId ? { text, subscriptionId } : { text }),
    chat: (uid: string) => r<{ messages: ChatMsg[]; subscriptionId: string | null }>('GET', `/api/sessions/${enc(uid)}/chat`),
    pickChatSubscription: (uid: string, subscriptionId: string) => r('PUT', `/api/sessions/${enc(uid)}/chat/subscription`, { id: subscriptionId }),
    sendChat: (uid: string, text: string, subscriptionId?: string) =>
      r<ChatReply>('POST', `/api/sessions/${enc(uid)}/chat`, subscriptionId ? { text, subscriptionId } : { text }),
    clearChat: (uid: string) => r('DELETE', `/api/sessions/${enc(uid)}/chat`),
    pastChats: (q?: string) => r<ChatSummary[]>('GET', q ? `/api/chats?q=${enc(q)}` : '/api/chats'),
    search: (p: SearchQuery, all = false, signal?: AbortSignal) => {
      const qs = new URLSearchParams({ q: p.q });
      if (p.scope) qs.set('in', p.scope);
      if (p.role) qs.set('role', p.role);
      if (p.project) qs.set('p', p.project);
      if (p.host) qs.set('h', p.host);
      if (p.model) qs.set('m', p.model);
      if (p.limit) qs.set('limit', String(p.limit));
      if (p.offset) qs.set('offset', String(p.offset));
      if (p.from) qs.set('from', String(p.from));
      if (p.to) qs.set('to', String(p.to));
      return r<SearchResponse>('GET', `/api/search${all ? '/all' : ''}?${qs}`, undefined, { signal });
    },
    /** An attached terminal's text for the chat (feature attachedTerminal 2): its newest command with what it printed, and the screen. */
    terminalText: (uid: string) =>
      r<{ terminal: AttachedTerminal | null; last: { command: string; line: string; output: string; running: boolean; truncated: boolean } | null; screen: string | null }>('GET', `/api/sessions/${enc(uid)}/terminal/text`),
    searchStatus: () => r<SearchStatus>('GET', '/api/search/status'),
    storage: () => r<StorageSummary>('GET', on('/api/storage')),
    storageProjects: (q = '', sort = 'size', limit = 50, offset = 0) => r<StoragePage<ProjectSummary>>('GET', on(`/api/storage/projects?q=${enc(q)}&sort=${enc(sort)}&limit=${limit}&offset=${offset}`)),
    storageProject: (id: string, limit = 50, offset = 0) => r<StoragePage<StoredSession> & { project: ProjectSummary }>('GET', on(`/api/storage/projects/${enc(id)}?limit=${limit}&offset=${offset}`)),
    storageFiles: (kind: StorageKind, q = '', limit = 50, offset = 0) => r<StoragePage<StoredFile>>('GET', on(`/api/storage/files/${kind}?q=${enc(q)}&limit=${limit}&offset=${offset}`)),
    storageAttachments: (days?: Exclude<UploadAgeDays, null>) =>
      r<UploadAgeSetting & { preview: UploadAgePreview }>('GET', on(`/api/storage/attachments${days ? `?days=${days}` : ''}`)),
    setStorageAttachments: (days: UploadAgeDays, confirm?: boolean) =>
      r<UploadAgeSetting & { removed: number; bytes: number; held?: { kind: string; title: string } }>('PUT', on('/api/storage/attachments'), confirm ? { days, confirm: true } : { days }),
    searchRebuild: () => r<SearchStatus>('POST', '/api/search/rebuild', {}),
    searchSetEnabled: (enabled: boolean) => r<SearchStatus>('POST', '/api/search/enabled', { enabled }),
    /** Settings → System: bounce the daemon on this host (systemd brings it back). */
    restart: () => r<{ ok: true }>('POST', '/api/system/restart', {}),
    /** Settings → System: delete dist, rebuild the UI from this checkout, then bounce the daemon. */
    rebuild: () => r<{ ok: true }>('POST', '/api/system/rebuild', {}),
    /** Settings → Hosts: the machines of this House, this ah's own among them. */
    houseHosts: () => r<{ hosts: HouseHost[]; summary?: { attention: number; text: string } | null }>('GET', '/api/hosts'),
    /** The unfinished work kept for 30 days where a moved session left it, on every machine. */
    kept: () => r<{ kept: KeptWork[]; unread: string[] }>('GET', '/api/kept'),
    dropKept: (k: Pick<KeptWork, 'hostId' | 'id'>) => r('DELETE', `/api/kept/${enc(k.hostId)}/${enc(k.id)}`),
    /** A one-time code another machine joins with. A secret: shown, never kept. */
    pairHost: () => r<{ code: string; ttlMinutes: number }>('POST', '/api/hosts/pair', {}),
    changeHost: (id: string, patch: { name?: string; draining?: boolean }) => r<HouseHost>('PATCH', `/api/hosts/${enc(id)}`, patch),
    testHost: (id: string) => r<{ ok: true; ms: number }>('POST', `/api/hosts/${enc(id)}/test`, {}),
    /** Lets it go; what runs there goes on running. */
    removeHost: (id: string) => r<{ ok: true; processesStopped: false }>('DELETE', `/api/hosts/${enc(id)}`),
    /** Settings → System → Version: the checkout this host runs. */
    hostVersion: () => r<HostVersion>('GET', '/api/system/version'),
    /** Fetch GitHub's main and say what updating to it would do; moves nothing. */
    checkUpdate: () => r<UpdateCheck>('POST', '/api/system/update', { check: true }),
    /**
     * Move to GitHub's main, build it, then restart (when it moved). The page needs only the API, so it sends no `requires`.
     * `house`: on a hub, every joined machine goes to the commit it moved to, once it's back (houseUpdate 1).
     */
    update: (house = false) => r<{ ok: true; updated: boolean; from: string; to: string; restarting: boolean }>('POST', '/api/system/update', house ? { house: true } : {}),
    /** Settings → System: clear ~/.cache/ah/uploads. `kept`, `held` (who keeps the whole folder): from a host with uploads 3, which deletes only what nothing needs. */
    clearUploads: () => r<{ ok: true; removed: number; kept?: number; held?: { kind: string; title: string } }>('POST', '/api/system/uploads/clear', {}),
    hooks: () => r<HooksStatus>('GET', '/api/system/hooks'),
    logging: () => r<LoggingStatus>('GET', '/api/system/logging'),
    setLogging: (server: boolean) => r<LoggingStatus>('PUT', '/api/system/logging', { server }),
    /** This device's log, kept beside the host's; answers where. */
    sendClientLog: (bundle: ClientBundle) => r<{ file: string; entries: number }>('POST', '/api/system/logging/client', bundle),
    resetScreenAudit: () => r('DELETE', '/api/system/screen-audit'),
    omarchyTheme: () => r<OmarchyTheme | null>('GET', '/api/omarchy/theme'),
    desktop: () => r<DesktopStatus>('GET', '/api/system/desktop'),
    harnesses: () => r<Harnesses>('GET', on('/api/harnesses')),
    /** Asks each agent's CLI its version again, here or on a joined host (`hostPresets` 2). */
    checkHarnesses: (hostId?: string) => r<Harnesses>('POST', `/api/harnesses/check${hostId ? `?host=${enc(hostId)}` : ''}`, {}),
    setHarnessHidden: (id: string, hidden: boolean) => r<Harnesses>('POST', `/api/harnesses/${enc(id)}`, { hidden }),
    addHarness: (agent: { name: string; command: string; resume?: string }) => r<Harnesses>('POST', '/api/harnesses/custom', agent),
    removeHarness: (id: string) => r<Harnesses>('DELETE', `/api/harnesses/custom/${enc(id)}`),
    setDesktop: (action: 'install' | 'uninstall') => r<{ messages: string[]; status: DesktopStatus }>('POST', '/api/system/desktop', { action }),
    setHooks: (action: 'install' | 'uninstall') => r<{ messages: string[]; status: HooksStatus }>('POST', '/api/system/hooks', { action }),
    pastChat: (uid: string, msgId?: number) => r<{ messages: ChatMsg[] }>('GET', `/api/chats/${enc(uid)}${msgId ? `?msgId=${msgId}` : ''}`),
    worktrees: () => r<WorktreeInfo[]>('GET', on('/api/worktrees')),
    removeWorktree: (path: string, force: boolean) => r('DELETE', on('/api/worktrees'), { path, force }),
    removeWorktreesBulk: (paths: string[], force: string[]) => r<{ results: BulkRemoveResult[] }>('POST', on('/api/worktrees/remove-bulk'), { paths, force }),
    prompts: () => r<Array<{ text: string; at: number }>>('GET', '/api/prompts'),
    clearPrompts: () => r('DELETE', '/api/prompts'),
    /** The folders you've trusted for agents on this machine (server/trusted.ts). */
    trusted: () => r<{ host: string; trusted: TrustedView[] }>('GET', '/api/trust'),
    forgetTrusted: (t: Pick<TrustedView, 'path' | 'kind'>) => r('DELETE', '/api/trust', { path: t.path, kind: t.kind }),
    /** Pasted/dropped files land in the host's upload folder. */
    /** `progress`: told how far along it is, 0–1. */
    upload: (file: File, progress?: (fraction: number) => void) => postFile(base + on(`/api/upload?name=${enc(file.name || 'paste.png')}`), file, progress),
    fs: {
      list: (path: string, hidden: boolean) => r<FsListing>('GET', on(`/api/fs/list?path=${enc(path)}${hidden ? '&hidden=1' : ''}`)),
      url: (path: string, download = false) => base + on(`/api/fs/file?path=${enc(path)}${download ? '&download=1' : ''}`),
      /** A picture, video or sound, streamed in byte ranges (also from files.media; feature `media`). */
      media: (path: string) => base + on(`/api/fs/media?path=${enc(path)}`),
      /** The @ completion's files under a folder, relative to it (a note's Space: no session to ask). */
      complete: (dir: string, q: string) => r<string[]>('GET', on(`/api/fs/complete?dir=${enc(dir)}&q=${enc(q)}`)),
      mkdir: (path: string) => r<{ path: string }>('POST', on('/api/fs/mkdir'), { path }),
      upload: (dir: string, file: File) => postFile(base + on(`/api/fs/upload?dir=${enc(dir)}&name=${enc(file.name || 'upload')}`), file),
    },
    wsUrl: (windowId: string, cols: number, rows: number) =>
      `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}/ws/${enc(windowId)}?cols=${cols}&rows=${rows}&device=${enc(deviceName())}&client=${CLIENT_ID}`,
  };
}

export type HostApi = ReturnType<typeof hostApi>;

// ---------- Spaces (server/spaces, docs/spec/17-spaces.md)

export type SpaceKind = 'space' | 'repo' | 'folder';
export type SpaceView = {
  id?: string;
  name: string;
  kind: SpaceKind;
  path: string | null;
  contextPath?: string | null;
  roots?: string[];
  /** The projects attached to it (`spaces` 3): a session started in one is in this Space. */
  projects?: string[];
  exists: boolean;
  live: number;
  conversations: number;
  lastActivityAt: number;
};
export type RemovedSpace = { name: string; kind: SpaceKind; path: string | null; removedAt: number; conversations: number; archived: boolean };
/** A folder sessions run in, and the Space it's attached to, if any (`spaces` 4). */
export type ProjectView = { name: string; path: string; live: number; conversations: number; space: string | null };
export type SpacesList = { root: string; spaces: SpaceView[]; projects?: ProjectView[]; removed: RemovedSpace[] };
export type SpacePreferences = { text: string; file: string; updatedAt: number };
export type MemoryFile = { name: string; text: string; bytes: number; updatedAt: number; truncated?: boolean };
export type SpaceContext = {
  space: string;
  kind: SpaceKind;
  path: string | null;
  contextPath: string;
  memoryDir: string;
  artifactsDir: string;
  contextFile: string;
  roots: string[];
  preferences: string;
  memoryIndex: string;
  memoryFiles: Array<{ name: string; summary: string; bytes: number; updatedAt: number }>;
  artifacts: Array<{ name: string; path: string; shortPath: string; bytes: number; updatedAt: number }>;
  notes: Array<{ id: string; title: string; updatedAt: number }>;
  hasCustomContext: boolean;
  pointer: string;
  markdown: string;
};

export const api = hostApi('');

/** One client for each machine of each ah: what loads with a client loads again only when the machine changes. */
const machineClients = new Map<string, HostApi>();

/** The same ah, with the files, usage and checkouts of a host joined to it; its own without one. */
export function onHost(client: HostApi, machine: string | null | undefined): HostApi {
  const id = machine ?? '';
  if (client.machine === id) return client;
  const key = `${client.base}\n${id}`;
  let c = machineClients.get(key);
  if (!c) machineClients.set(key, (c = hostApi(client.base, id)));
  return c;
}

/**
 * A freshly created window can miss the next tick: POST /api/windows returns
 * before the ticker lists it, so navigating immediately selects a key nothing
 * matches and the missing-selection fallback bounces to the inbox. Poll the
 * state until the window appears (bounded), then navigate.
 */
export async function waitForWindow(
  fetchState: () => Promise<{ windows: Array<Pick<Win, 'id' | 'uid'>> } | null>,
  ref: { id: string; uid?: string },
  opts?: { tries?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> },
): Promise<boolean> {
  const tries = opts?.tries ?? 25;
  const delayMs = opts?.delayMs ?? 400;
  const sleep = opts?.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 0; i < tries; i++) {
    const s = await fetchState().catch(() => null);
    if (s?.windows.some((w) => (ref.uid != null && w.uid === ref.uid) || w.id === ref.id)) return true;
    if (i < tries - 1) await sleep(delayMs);
  }
  return false;
}

/** The server's `host` on a row is the joined host it runs on; here `host` is which ah lists it (hostMerge.ts). */
function placed<T extends Win | HistoryItem>(x: T): T {
  const on = x.host as unknown;
  if (!on || typeof on !== 'object') return x;
  const { host: _, ...rest } = x;
  return { ...rest, runsOn: on as RunsOn } as T;
}

/**
 * Fills in what an older server doesn't send, so a page that's newer than the
 * running daemon degrades (with a "restart ah" banner) instead of crashing.
 */
export function normalize(s: State): State {
  return {
    ...s,
    hosts: s.hosts ?? [{ name: s.hostname, self: true, online: true }],
    windows: (s.windows ?? []).map((w) => ({
      ...placed(w),
      title: w.title ?? w.name,
      uid: w.uid ?? w.id,
      devices: w.devices ?? [],
      detail: w.detail ?? null,
      ask: w.ask ?? null,
      answerable: w.answerable ?? false,
      queued: w.queued ?? 0,
      unsent: w.unsent ?? 0,
      delivering: w.delivering ?? null,
      pinned: w.pinned ?? false,
      order: w.order ?? null,
      launch: w.launch ?? null,
      launchModel: w.launchModel ?? null,
      launchEffort: w.launchEffort ?? null,
      launchMode: w.launchMode ?? null,
      feed: w.feed ?? null,
      fork: w.fork ?? null,
      continued: w.continued ?? null,
    })),
    history: (s.history ?? []).map((h) => ({ ...placed(h), fork: h.fork ?? null, continued: h.continued ?? null })),
  };
}

/**
 * The next state, keeping what didn't change: a session, history item or host equal to
 * the one before is that same object, and a list with nothing changed is the same list.
 * A patch every 1.5s otherwise made every session new, and every row, pane and open
 * conversation drew again though one line had changed.
 */
export function shareState(prev: State | null, next: State): State {
  if (!prev) return next;
  const list = <T>(was: T[], now: T[], key: (x: T) => string): T[] => {
    const old = new Map(was.map((x) => [key(x), x]));
    let same = was.length === now.length;
    const out = now.map((x, i) => {
      const o = old.get(key(x));
      const keep = o !== undefined && (o === x || JSON.stringify(o) === JSON.stringify(x)) ? o : x;
      if (keep !== was[i]) same = false;
      return keep;
    });
    return same ? was : out;
  };
  return {
    ...next,
    hosts: list(prev.hosts, next.hosts, (h) => h.name),
    windows: list(prev.windows, next.windows, (w) => `${w.host ?? ''}:${w.uid}`),
    history: list(prev.history, next.history, (h) => `${h.host ?? ''}:${h.ref}`),
  };
}

/**
 * This host's state stream, opened at startup beside the sign-in check (main.tsx) instead of
 * after it, so the first state arrives a round trip sooner. subscribe() takes it over with what
 * it already received; signed out, it fails (401) and is dropped; unclaimed, it closes.
 */
let early: { es: HostStream; events: MessageEvent[]; keep: (e: Event) => void } | null = null;
/** This device's stream worked last time (it is signed in, or the host asks no sign-in). */
const STREAM_OK = 'ah.streamOk';
/**
 * This host's Spaces as this page read them last (spaces.ts), the first time beside the early
 * stream: they're here with the first state, so the sidebar draws once. Never stored, so no Space
 * from an earlier visit that has gone, and dropped when the sign-in is (main.tsx).
 */
export const hubSpaces: { list: SpacesList | null; asked: Promise<void> | null } = { list: null, asked: null };
const streamOk = (ok: boolean) => {
  try {
    if (ok) localStorage.setItem(STREAM_OK, '1');
    else localStorage.removeItem(STREAM_OK);
  } catch {}
};
export function openStateEarly() {
  if (early || typeof EventSource === 'undefined') return;
  // Only where it worked before: a signed-out device would just log a refused stream.
  try {
    if (localStorage.getItem(STREAM_OK) !== '1') return;
  } catch {
    return;
  }
  const es = openStream('/api/events?delta=1');
  const events: MessageEvent[] = [];
  const keep = (e: Event) => events.push(e as MessageEvent);
  es.addEventListener('state', keep);
  es.addEventListener('patch', keep);
  es.onerror = () => {
    if (es.readyState !== EventSource.CLOSED) return;
    // Refused (signed out since): don't try early next time.
    streamOk(false);
    if (early?.es === es) early = null;
  };
  early = { es, events, keep };
  hubSpaces.asked = api.spaces().then((list) => void (hubSpaces.list ??= list), () => {});
  setTimeout(() => {
    if (early?.es !== es) return;
    // Nobody came for it: this device isn't signed in. Not tried early next time.
    if (es.readyState !== EventSource.OPEN) streamOk(false);
    es.close();
    early = null;
  }, 15_000);
}

/** A stream not even begun after this long is asked about (web/otherTabs.ts): a host answers in far less. */
const STUCK_MS = 8000;

/** Live state over SSE; falls back to polling if the stream can't be held open. */
export function subscribe(onState: (s: State) => void, onError: (msg: string | null) => void, client: HostApi = api): () => void {
  let es: HostStream | null = null;
  let poll: number | undefined;
  let retry: number | undefined;
  let closed = false;
  let unwatch = () => {};
  const own = client.base === api.base;
  let stuck: number | undefined;
  /** Waiting for a connection, not for the host: another tab hears from it. */
  const askStuck = (of: HostStream) => {
    clearTimeout(stuck);
    if (!own) return;
    stuck = window.setTimeout(async () => {
      const waiting = () => !closed && es === of && of.readyState === EventSource.CONNECTING;
      if (!waiting()) return;
      if ((await outOfConnections()) && waiting()) onError(CROWDED);
      askStuck(of);
    }, STUCK_MS);
  };
  /** The stream is delivering: its drops and returns go in the device's log once each. */
  let up = false;
  /** It was up, then dropped: the next connect is a return. */
  let dropped = false;
  let shared: State | null = null;
  /** The stream's latest state, which patches apply to. */
  let last: State | null = null;
  /** Counts stream events: a fetch that answers after one is older than what it shows. */
  let events = 0;
  const emit = (s: State) => onState((shared = shareState(shared, s)));
  const fetchOnce = () => {
    const at = events;
    return client
      .state()
      .then((s) => {
        if (closed || events !== at) return;
        last = normalize(s);
        emit(last);
        onError(null);
      })
      .catch((e) => !closed && onError(reachText(e)));
  };
  const open = () => {
    if (closed) return;
    // One stream at a time: a retry and a wake-up can both ask for one.
    clearTimeout(retry);
    retry = undefined;
    if (es && es.readyState !== EventSource.CLOSED) return;
    es?.close();
    unwatch();
    const adopt = client.base === api.base && early && early.es.readyState !== EventSource.CLOSED ? early : null;
    if (adopt) early = null;
    // ?delta=1: a patch carries the windows that changed, not all of them (an older host sends all).
    es = adopt?.es ?? openStream(`${client.base}/api/events?delta=1`);
    // The whole state on connect, then patches of the fields that changed.
    last = null;
    const onFull = (e: Event) => {
      if (!up) devLog.it?.event('stream', { host: client.base || 'local', phase: 'connected' });
      // Back after a drop: the host may have restarted on a new build (web/update.tsx asks).
      if (!up && dropped && client.base === api.base) window.dispatchEvent(new Event('ah:host-back'));
      up = true;
      dropped = false;
      events++;
      clearInterval(poll);
      poll = undefined;
      last = normalize(JSON.parse((e as MessageEvent).data));
      emit(last);
      onError(null);
      if (client.base === api.base) streamOk(true);
    };
    const onPatch = (e: Event) => {
      if (!last) return;
      events++;
      const data = JSON.parse((e as MessageEvent).data);
      if (data.windowsDelta) {
        const byUid = new Map(last!.windows.map((w) => [w.uid, w] as const));
        for (const w of data.windowsDelta.changed as Win[]) byUid.set(w.uid ?? w.id, w);
        data.windows = (data.windowsDelta.order as string[]).map((uid) => byUid.get(uid)).filter(Boolean);
        delete data.windowsDelta;
      }
      last = normalize({ ...last, ...data });
      emit(last);
    };
    es.addEventListener('state', onFull);
    es.addEventListener('patch', onPatch);
    const live = es;
    if (own) for (const name of ['state', 'patch', 'ping']) es.addEventListener(name, () => otherTabs.heard());
    askStuck(live);
    unwatch = watchStream(live, ['state', 'patch'], () => {
      if (es !== live) return;
      devLog.it?.event('stream', { host: client.base || 'local', phase: 'silent' });
      live.close();
      if (own) otherTabs.lost();
      dropped ||= up;
      up = false;
      open();
    });
    if (adopt) {
      es.removeEventListener('state', adopt.keep);
      es.removeEventListener('patch', adopt.keep);
      if (adopt.events.length) otherTabs.heard();
      for (const e of adopt.events) (e.type === 'state' ? onFull : onPatch)(e);
    }
    es.onerror = () => {
      if (own) otherTabs.lost();
      askStuck(live);
      if (up) devLog.it?.event('stream', { host: client.base || 'local', phase: 'dropped', closed: es?.readyState === EventSource.CLOSED, online: navigator.onLine });
      dropped ||= up;
      up = false;
      // EventSource reconnects by itself; poll meanwhile so the UI never goes stale.
      poll ??= window.setInterval(fetchOnce, 3000);
      if (es?.readyState === EventSource.CLOSED) retry ??= window.setTimeout(open, 3000);
    };
  };
  open();
  // iOS kills background connections; resync immediately when we come back.
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    fetchOnce();
    if (!es || es.readyState === EventSource.CLOSED) open();
  };
  document.addEventListener('visibilitychange', wake);
  return () => {
    closed = true;
    unwatch();
    clearTimeout(stuck);
    es?.close();
    clearInterval(poll);
    clearTimeout(retry);
    document.removeEventListener('visibilitychange', wake);
  };
}

export type FsEntry = { name: string; type: 'dir' | 'file' | 'other'; size: number; mtime: number };
export type FsListing = { path: string; parent: string | null; entries: FsEntry[]; roots?: string[] };

/** A short label for this device, shown to others as "also open on …". */
const DEVICE_KEY = 'ah.deviceName';

/**
 * What other devices call this one: "Continue from …", "also open on …", a
 * draft's origin. The name chosen in Settings → Security, else the platform.
 */
export function deviceName(): string {
  try {
    const own = localStorage.getItem(DEVICE_KEY)?.trim();
    if (own) return own;
  } catch {}
  return platformName();
}

/** Name this device; an empty name goes back to the platform's. */
export function setDeviceName(name: string) {
  try {
    if (name.trim()) localStorage.setItem(DEVICE_KEY, name.trim().slice(0, 40));
    else localStorage.removeItem(DEVICE_KEY);
  } catch {}
}

export function platformName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'browser';
}

/** Quote a path for POSIX shells and agent prompts alike. */
export function shellQuote(p: string): string {
  return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

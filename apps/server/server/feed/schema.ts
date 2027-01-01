// The GUI's event vocabulary: every harness's structured transcript is normalized
// into these types by one adapter per harness (server/feed/adapters/*), and the web
// GUI (web/gui) renders only these. Nothing downstream knows which agent wrote them.
//
// Types only: the web bundle imports this file with `import type`.

/** One source record (a transcript line) → one entry. `seq` is its line number. */
export type Entry = {
  /** Monotonic per transcript and the only ordering authority. Sparse: lines that
   *  carry nothing renderable are skipped. */
  seq: number;
  /** Stable id from the source when it has one, else `seq` as a string. */
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  /** What produced it, for trajectory reconstruction. */
  step: 'message' | 'llm_call' | 'tool_execution' | 'observation';
  at: number;
  parts: Part[];
  /** A user entry ah typed for something other than you (server/envelope.ts): the session
   *  it's from or about. Its text is the message's body; absent on your own messages. */
  from?: MessageFrom;
};

export type Part =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'media'; kind: 'image'; src: string; alt?: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'tool_result'; result: ToolResult }
  | { type: 'widget'; widget: Widget }
  /** A conversation boundary the harness recorded (compaction, interruption). */
  | { type: 'notice'; kind: 'compacted' | 'interrupted' | 'info'; text: string };

/** A tool call as a first-class object. The result arrives later as its own part
 *  and the client reducer folds it in by `id`. */
export type ToolCall = {
  id: string;
  name: string;
  /** Parsed arguments when they were JSON, else `{ input: <raw string> }`. */
  args: Record<string, unknown>;
};

export type ToolResult = {
  callId: string;
  /** What the model saw, as text (truncated for transport). */
  text: string;
  isError: boolean;
  /** The agent's record says this was refused, by you or by its rules: it never ran. */
  refused?: true;
  /** Harness-provided structure beyond the text, e.g. a file patch. */
  data?: Record<string, unknown>;
  images?: string[];
  truncated?: boolean;
  /** What it has so far: the command is still going. */
  running?: boolean;
  /** From the call to this result, in milliseconds, where the transcript says when each was. */
  ms?: number;
};

/**
 * Generative UI: an agent writes a fenced ```ah-widget block holding one JSON object
 * with a `type`. Unknown types are kept as-is and rendered generically; nothing is
 * invented. See docs/gui.md for the vocabulary agents are told about.
 */
export type Widget = { type: string; [key: string]: unknown };

/**
 * Who a message is from, as an entry carries it (`Entry.from`, written by server/envelope.ts):
 * - `event`: the host, about `session` (it finished its turn, it's waiting);
 * - `message`: `session` sent it (`session_send`, `ah send`, a job it scheduled);
 * - `mail`: `session` left mail; this is its wake-up note;
 * - `answer`: your answer to a question `session` asked, typed in by ah: your words, not a prompt.
 */
export type MessageFrom = {
  kind: 'event' | 'message' | 'mail' | 'answer';
  /** The session it's from (`message`, `mail`) or about (`event`); the one it was typed into, for ah's own (`by`). */
  session: string;
  /** That session's title when it was sent. */
  title?: string;
  /** Its agent (harness id: `claude`, `codex`, …). */
  agent?: string;
  /** Its role under supervision (`chief`, `worker`, `reviewer`). */
  role?: string;
  /** The Space it's in. */
  space?: string;
  /** What happened, for an `event`: `idle` (finished its turn), `waiting`, … ah's own (`by`):
   *  `expired`, `closed` (its question), `withdrawn` (one it took back: in the state's `jobs.over` alone), `interrupted`, `continue` (recovery), `scheduled` (a job
   *  it set itself), `decided` (what it set to follow a decision of yours), `answered` (its question
   *  or decision, by whom isn't known: sign-in is off, or it's from before ah kept that), `mail`. A `message`'s: `unknown`, sent without a session and
   *  by no one signed in (`session` is then the one it was typed into). */
  event?: string;
  /** A mail's subject. */
  subject?: string;
  /** A mail's id. */
  mail?: string;
  /** `ah`: Agent House says this itself, not another session. Then `title` is "Agent House". */
  by?: 'ah';
  /** The question it's about (`answer`, `expired`, `closed`, `decided`), on one line. */
  question?: string;
  /** That question's run (GET /api/jobs/runs/:id). */
  run?: string;
  /** What a sender without a session says it is (`event: 'unknown'` only): said, never checked; `title` stays "Sender unknown". */
  claims?: string;
  /** One emoji that sender chose to stand beside its claimed name. */
  icon?: string;
  /** What kind of agent it says it is (`muse`, …), beside a claimed name only: said, never checked. */
  type?: string;
  /** What it says it's doing (`question`, …), beside a `type` only. */
  intent?: string;
  /** The picture this host chose for that type and intent: a path on this host, drawn as sent.
   *  Clients know no list of types; an explicit `icon` stands instead, and this is left out. */
  avatar?: string;
  /** A registered outside agent's id (`xa-…`, `messageFrom` 6), set by the host alone beside
   *  `event: 'unknown'` and its registered name in `claims`: the same key sent it, which says
   *  nothing about who or what is behind the key. A reader that doesn't know it shows the
   *  claimed name with its doubt, as before; one that does says "outside agent" instead. */
  external?: string;
  /** That message's id in the host's outside-agent ledger, beside `external` only. */
  message?: string;
};

/** Server → client stream messages (SSE event name = `type`). */
export type FeedMessage =
  /** Sent first, and again whenever the projection must be rebuilt from scratch. A `resume`
   *  (asked for with `?after=`) is the entries after the viewer's own copy instead: it
   *  appends to what the viewer holds rather than replacing it. */
  | { type: 'snapshot'; reason: 'initial' | 'rotated' | 'truncated' | 'resume'; harness: string; entries: Entry[]; floor: number; head: number; hasOlder: boolean }
  /** Entries after the viewer's newest, and for a document feed (agy, opencode, hermes) any it rewrote or inserted
   *  among those already sent: a seq the viewer holds replaces its copy (both clients merge by seq). */
  | { type: 'append'; entries: Entry[]; head: number }
  /** No transcript to read (yet): a fresh session, or a harness without an adapter. */
  | { type: 'unavailable'; reason: 'no-adapter' | 'no-transcript' | 'not-found' };

/** GET /feed?before=seq: one page of older entries. */
export type FeedPage = { entries: Entry[]; hasOlder: boolean };

/** GET /feed/prompts: every message you sent (each one the GUI draws as your bubble), oldest first. */
export type FeedPrompt = { seq: number; at: number; text: string };

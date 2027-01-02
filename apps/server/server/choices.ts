// Answering an agent's picker from outside its terminal: numbered option lists
// read off the screen (permission prompts), and Claude Code's multi-question
// AskUserQuestion dialog. Pure functions; core.ts types the steps.

import type { Preset } from './config.ts';
import { moves, steady } from './steady.ts';

export type ScreenOption = {
  /** What gets typed: the option's digit, or its own hotkey ("(y)") when it shows one. */
  key: string;
  label: string;
  /** The line under the row, at its text's indent ("Sign in from another device with a one-time code"). */
  description?: string;
};

export type Question = {
  question: string;
  header?: string;
  multiSelect: boolean;
  /** `preview`: what the option looks like (a mockup, a snippet), shown beside the options. */
  options: Array<{ label: string; description?: string; preview?: string }>;
};

/**
 * One answer per question: picked option indexes (0-based) and/or free text ("Type something").
 * A question whose options carry previews has no free-text row; it takes `notes` on the pick
 * instead (the dialog's "n to add notes").
 */
export type Answer = { picked: number[]; text?: string; notes?: string };

/** Previews make Claude Code draw a different dialog: ↑/↓ and Enter, notes, no free-text row. */
export function hasPreviews(q: Pick<Question, 'options'>): boolean {
  return q.options.some((o) => !!o.preview);
}

/** A step: tmux key names, or literal text. */
export type Step = { keys: string[] } | { text: string };

// "1. Yes", "❯ 2) No", or a digit set off by two spaces ("⟩ 1  Trust and continue", Muse).
const OPTION = /^\s*(?:[❯›>▶●⟩]\s*)?(\d{1,2})(?:[.)]\s+|\s{2,})(\S.*?)\s*$/;
const CURSOR = /^\s*[❯›>▶⟩]/;
/** The line under a dialog's answers that says what its keys do ("Press enter to confirm or esc to cancel", Codex): never the end of its last answer. */
const FOOT = /^\s*(?:press )?enter to (?:confirm|submit)\b/i;
/**
 * The line Codex's newer menus end with, the last thing on the screen: "enter select · esc back", in two where the window is
 * narrower than that. Where it begins, or -1. It says that a menu is up, whatever its rows look like: folded beside what they
 * mean, they may reach far over it.
 */
export function menuFoot(lines: string[]): number {
  const last = lines.findLastIndex((l) => l.trim());
  const ends = (from: number) => from >= 0 && /(?:^|[^a-z])enterselect[·•]escback$/i.test(lines.slice(from, last + 1).join('').replace(/\s+/g, ''));
  return ends(last) ? last : ends(last - 1) ? last - 1 : -1;
}
/** A row inside a drawn box ("│ ● 1. Trust folder │", Gemini): its text, and that it was boxed. */
const BOXED = /^\s*│\s?(.*?)\s*│?\s*$/;

/**
 * The numbered options at the bottom of a waiting agent's screen ("❯ 1. Yes",
 * "  2. Yes, and don't ask again", "  3. No"). Only a run that counts up from 1
 * with a cursor on one of its rows counts; anything else (a numbered list in the
 * agent's prose) returns nothing.
 */
export function parseScreenOptions(lines: string[]): ScreenOption[] {
  return parsePicker(lines)?.options ?? [];
}

/**
 * The picker and what it is about: up to `max` lines above its first row (the
 * command to approve, a dialog's summary), stopping at a rule or the screen top.
 */
export function parsePicker(lines: string[], max = 8, begins?: Begins): Picker | null {
  const clipped = parseClipped(lines, max);
  if (clipped) return clipped;
  const foot = menuFoot(lines);
  const rows = foot < 0 ? lines : lines.slice(0, foot);
  const found: Picker | null = modelOffer(lines) ?? parseNumbered(rows, max) ?? parseCursorList(rows, max) ?? parseHotkeyList(rows, max) ?? parseRadioList(rows) ?? parsePlanReview(rows);
  if (!found) return null;
  const picker = begins && approving(found.options) ? proven(lines, found, begins) : found;
  // More of it than its top edge is off the pane, by its own count: what looks like its beginning isn't.
  const more = lines.slice(picker.end + 1, picker.end + 4).map((l) => MORE.exec(l)).find(Boolean);
  return more && Number(more[1]) > 1 ? { ...picker, cut: true, from: undefined } : picker;
}

/**
 * Codex's offer of a cheaper model near a usage limit, in the place of its message box, with "Switch to …" chosen beforehand: an
 * Enter there changes the model. Its rows have what they mean beside them, folded in a column of its own in a narrow window, so it's
 * read by all its words from its heading to its foot, which is the last thing on the screen; its rows are said in their own words.
 */
export function modelOffer(lines: string[]): Picker | null {
  const from = lines.findLastIndex((l) => /^\s*Approaching rate limits\s*$/.test(l));
  if (from < 0) return null;
  const said = lines.slice(from).join('').replace(/\s+/g, '');
  const m = /^ApproachingratelimitsSwitchto(.+?)forlowercreditusage\?([›❯]?)1\.Switchto.*?([›❯]?)2\.Keepcurrentmodel(?:([›❯]?)3\.Keepcurrent.*)?enter.*esc(?:to)?(?:go)?(?:back|cancel)$/.exec(said);
  const cursor = m ? [m[2], m[3], m[4]].findIndex(Boolean) : -1;
  if (!m || cursor < 0) return null;
  const labels = [`Switch to ${m[1]}`, 'Keep current model', ...(/[›❯]?3\.Keepcurrent/.test(m[0]) ? ['Keep current model (never show again)'] : [])];
  return {
    options: labels.map((label, i) => ({ key: String(i + 1), label })),
    context: `Approaching rate limits\nSwitch to ${m[1]} for lower credit usage?`,
    cut: false,
    cursor,
    start: lines.findIndex((l, i) => i > from && /^\s*[›❯]?\s*1\. /.test(l)),
    end: lines.findLastIndex((l) => /\benter\b/i.test(l)) - 1,
  };
}
/** Whether that's what a waiting session asks (`Ask`). */
export const offersModel = (ask: { text: string } | null | undefined): boolean => /^Approaching rate limits\nSwitch to .+ for lower credit usage\?$/.test(ask?.text ?? '');

/** `from`, `end`: the lines its top edge and its last answer stand on; no `from` when that edge isn't in sight. `clipped`: not all its rows are on screen, so `options` are only some of them. */
export type Picker = { options: ScreenOption[]; context: string; cut: boolean; cursor?: number; from?: number; start?: number; end: number; clipped?: true };

/** The line a request to approve begins on, whose answers begin on line `start`. Null: nothing proves that its beginning is in sight. */
export type Begins = ((start: number) => number | null) & { /** It's a plan to approve, all of it in sight or not. */ plan?: (start: number) => boolean };

/** The request from its proven beginning, whatever in it looks like another; without one it's cut off. */
function proven(lines: string[], picker: Picker, begins: Begins): Picker {
  const from = picker.start === undefined ? null : begins(picker.start);
  if (from === null) return { ...picker, cut: true, from: undefined };
  if (from === picker.from) return picker;
  const shown = lines.slice(EDGE.test(lines[from]) || /^▔/.test(lines[from]) ? from + 1 : from, picker.start).map(unboxed).filter((l) => l.trim());
  const context = dedent(shown).join('\n');
  return { ...picker, context, cut: leftOut(context), from };
}

/**
 * Codex's requests that say all of what a yes does, each drawn by the real one: a command (with what it may do besides),
 * permissions, input to a terminal. Not its edits: "Would you like to make the following edits?" names the file and
 * leaves the edit out. Nor network access and tools of an MCP server: the first was never seen, the second has no "Yes".
 */
const CODEX_HEADING = /^ {2}Would you like to (?:run the following command|grant these permissions|send input to (?:terminal \d+|the existing terminal))\?$/;
/** An edge as wide as the window, from its very left: what a command draws stands further in, so it can't be one of its rows. */
const fullEdge = (line: string, width: number) => width > 0 && line.length === width && /^─+$/.test(line);
/** The one Claude Code (2.1.358) draws over a plan. */
const planEdge = (line: string, width: number) => width > 0 && line.length === width && /^▔+$/.test(line);

/**
 * How each agent's request to approve proves its beginning, by its preset's id: never because nothing speaks against it.
 * An agent that isn't here has none that is known. `lines`, `at`, `width`: screenLines, and its window's.
 *
 * Claude Code (2.1.358) and Antigravity (1.5.23): the edge over the dialog, with more under it than the question. Antigravity's has its heading right under it,
 * which says "Requesting permission for:..." in a narrow window, and then doesn't say what for. Claude Code's plan has an edge and a heading
 * of its own; one longer than its window scrolls inside it, with an arrow in the last column for as long as there's more.
 * A window that gets narrower cuts that column off before the plan is drawn anew: then the rule over its question, which ends
 * two columns before the window does, reaches the edge.
 *
 * Codex (0.180) draws no edge. It never lets its heading go: a dialog taller than the window loses rows of its command
 * instead, and says how many (`leftOut`); seen from 150x42 down to 34 columns, in both its ways of drawing. Its rows are set
 * in by two, so the heading is the first one under whatever else is on the screen, with an empty row over it.
 *
 * Grok (1.0.92): every row of its dialog stands on a bar ("┃"), so it begins under the last row that doesn't.
 */
const BEGINS: Record<string, (screen: Screen, start: number) => number | null> = {
  claude: ({ lines, width }, start) => {
    const top = lines.findLastIndex((l, i) => i < start && (fullEdge(l, width) || planEdge(l, width)));
    if (top >= 0 && planEdge(lines[top], width)) return /^ {3}Ready to code\?$/.test(lines[top + 1]) && lines[start - 2]?.length === width - 2 && aPlan({ lines, width }, start) && !lines.slice(top, start).some((l) => /[↑↓]$/.test(l)) ? top : null;
    return top >= 0 && top + 1 < start && !/^\s*(?:do|would) you (?:want|like) to\b/i.test(lines[top + 1]) ? top : null;
  },
  gemini: ({ lines, width }, start) => {
    const top = lines.findLastIndex((l, i) => i < start && fullEdge(l, width));
    return top >= 0 && lines[top + 1] === 'Requesting permission for:' && /^ {3}/.test(lines[top + 2] ?? '') ? top : null;
  },
  codex: ({ lines, at }, start) => {
    const over = lines.findLastIndex((l, i) => i < start && /^ ?\S/.test(l));
    // In a narrow window it breaks its heading in two.
    const heads = (i: number) => {
      let row = lines[i];
      for (let next = i + 1; !CODEX_HEADING.test(row) && next < start && /^ {2}\S/.test(lines[next]); next++) row += ` ${lines[next].trim()}`;
      return CODEX_HEADING.test(row);
    };
    const head = lines.findIndex((_, i) => i > over && i < start && heads(i));
    return head >= 0 && at[head] > (head ? at[head - 1] + 1 : 0) ? head : null;
  },
  grok: ({ lines }, start) => {
    const over = lines.findLastIndex((l, i) => i < start && !BAR.test(l));
    return over >= 0 && over + 1 < start ? over + 1 : null;
  },
};

/** For a request on this screen of an agent's; null for one without a proof. `questions`: whose dialogs its preset says it draws. */
export function beginsOn(preset: Pick<Preset, 'id' | 'questions'> | undefined, screen: Screen): Begins | null {
  const proof = preset && BEGINS[preset.questions === 'agy' ? 'gemini' : (preset.questions ?? preset.id)];
  return proof ? Object.assign((start: number) => proof(screen, start), proof === BEGINS.claude ? { plan: (start: number) => aPlan(screen, start) } : {}) : null;
}

/**
 * Claude Code's plan (2.1.358), at its first rows or scrolled further: its own edge, under it its heading or a row with more
 * over it, and its question between a rule and the answers. A request of any other kind stands under another edge.
 */
function aPlan({ lines, width }: Pick<Screen, 'lines' | 'width'>, start: number): boolean {
  const top = lines.findLastIndex((l, i) => i < start && (fullEdge(l, width) || planEdge(l, width)));
  return top >= 0 && top + 2 < start && planEdge(lines[top], width) && /^ {3}Ready to code\?$|↑$/.test(lines[top + 1]) && /^ {2}─+$/.test(lines[start - 2]) && /^ {3}Would you like to proceed\?$/.test(lines[start - 1]);
}

/** What Claude Code (2.1.358) says under a dialog taller than its pane: "↑ 9 more lines". */
const MORE = /^\s*↑ (\d+) more lines?\s*$/;
/** A row of one: an arrow in the cursor's place is where the rows go on ("↓ 2. Yes, and …", "↑ 2. …"). */
const CLIPPED_ROW = /^\s*([❯↑↓])?\s*(\d{1,2})\.\s+(\S.*?)\s*$/;

/**
 * Claude Code's dialog in a pane too short for its rows (a phone with its keyboard up): it shows
 * the ones round the cursor, so they needn't start at 1, nor be more than one.
 */
function parseClipped(lines: string[], max: number): Picker | null {
  const foot = lines.findLastIndex((l) => MORE.test(l));
  if (foot < 0 || lines.length - 1 - foot > 2) return null;
  const asked = lines.slice(0, foot).findLastIndex((l) => ASKS_LEAVE.test(l.trim()));
  if (asked < 0) return null;
  const rows: Array<{ n: number; mark?: string; label: string }> = [];
  let start = -1;
  for (let i = asked + 1; i < foot; i++) {
    const m = CLIPPED_ROW.exec(lines[i]);
    if (m && (!rows.length || Number(m[2]) === rows.at(-1)!.n + 1)) {
      if (start < 0) start = i;
      rows.push({ n: Number(m[2]), mark: m[1], label: m[3] });
    } else if (rows.length) rows.at(-1)!.label += ` ${lines[i].trim()}`;
  }
  const cursor = rows.findIndex((r) => r.mark === '❯');
  // Every row there: a list like any other.
  const whole = rows.length > 1 && rows[0].n === 1 && !rows.some((r) => r.mark === '↑' || r.mark === '↓');
  if (cursor < 0 || whole) return null;
  const options = rows.map((r) => ({ key: String(r.n), label: r.label }));
  return { options, context: contextAbove(lines, start, max, true).context, cut: true, cursor, end: foot - 1, clipped: true };
}

/**
 * What can be answered to a request from outside its terminal: its rows. Where none in sight says no (Claude Code shows
 * those round the cursor in a low pane, Codex leaves its last ones out without a word), the way out its foot names is
 * one too ("esc to cancel"): never a yes without a no beside it.
 */
export function answersOf(picker: Pick<Picker, 'options' | 'end'>, lines: string[]): ScreenOption[] {
  const out = !picker.options.some((o) => readsAsNo(o.label)) && /\besc to cancel(?!\S)/i.test(lines.slice(picker.end + 1).map((l) => l.trim()).join(' '));
  return out ? [...picker.options, { key: 'Escape', label: 'Cancel (esc)' }] : picker.options;
}

/**
 * Grok's plan, shown for approval: a box over a "c:comment │ … │ a:approve │ q:quit plan"
 * footer, its keys in a bar at the box's foot ("a approve  |  s request changes  |  c comment
 * |  q quit plan"). Offered: the keys that act at once; "request changes" and "comment" open
 * a text box.
 */
function parsePlanReview(lines: string[]): { options: ScreenOption[]; context: string; cut: boolean; end: number } | null {
  const footer = lines.findLastIndex((l) => /\ba:approve\b.*\bq:quit plan\b/.test(l));
  if (footer < 1) return null;
  for (let i = footer - 1; i >= 0 && i >= footer - 12; i--) {
    const inner = (lines[i].match(BOXED)?.[1] ?? lines[i]).trim();
    const keys = inner.split(/\s+\|\s+/).map((k) => k.match(/^([a-z]) ([a-z].*)$/));
    if (keys.length < 2 || keys.some((k) => !k)) continue;
    const options = keys.filter((k) => /^(approve|quit plan)$/.test(k![2])).map((k) => ({ key: k![1], label: k![2][0].toUpperCase() + k![2].slice(1) }));
    return options.length ? { options, context: 'Approve the plan?', cut: false, end: i } : null;
  }
  return null;
}

// Grok's dialogs, drawn on a bar ("┃") over a footer: a command to approve ("2 (●) Yes,
// proceed" / "3 (○) No, reject" over "2/4:select │ Tab:next option") and its questions
// ("1 (○) Write the plan" with a line or two under it, over "Tab:next answer"). A row's key
// picks it and submits. Not offered: a row without a key (reached only by Tab: "always-approve
// mode") and the one that opens a text box ("z (○) Type your answer here").
const RADIO = /^\s*┃?\s*(\d{1,2}|[a-z])?\s+\(([●○])\)\s+(\S.*?)\s*$/;
const BAR = /^\s*┃\s?(.*)$/;

function parseRadioList(lines: string[]): Picker | null {
  const footer = lines.findLastIndex((l) => /^\s*\d+\/\d+:select\b|^\s*Tab:next answer\b/.test(l));
  if (footer < 1) return null;
  // The bar above the footer (its empty lines too).
  let top = footer;
  while (top > 0 && (BAR.test(lines[top - 1]) || !lines[top - 1].trim())) top--;
  // Down it: what it asks about, then the rows, each with the lines set under it.
  type Row = { key?: string; label: string; cursor: boolean; description?: string };
  const about: string[] = [];
  const rows: Row[] = [];
  let first = -1;
  let end = -1;
  for (let i = top; i < footer; i++) {
    const r = lines[i].match(RADIO);
    if (r) {
      // A question's option with its description set beside it ("Red   Prefer the color red").
      const [label, beside] = r[3].split(/\s{2,}(.*)/);
      rows.push({ key: r[1], label, cursor: r[2] === '●', ...(beside ? { description: beside } : {}) });
      if (first < 0) first = i;
      end = i;
      continue;
    }
    const text = (lines[i].match(BAR)?.[1] ?? '').trim();
    // Empty, or the dialog's own hints ("↑/↓ navigate · y copy   Enter:submit").
    if (!text || /navigate\b.*Enter:submit|^Enter:submit/.test(text)) continue;
    const row = rows.at(-1);
    if (row) row.description = row.description ? `${row.description} ${text}` : text;
    // A title ("›  Run tests") and the command in a gutter ("│ pnpm test", "┆ " where it goes
    // on, "·" at a line's end), or a question.
    else about.push(text.replace(/^(?:›|[│┆])\s*/, '').replace(/\s*·$/, ''));
  }
  const offered = rows.filter((r) => r.key && !/^Type your answer/i.test(r.label));
  if (!offered.length || rows.length < 2) return null;
  const options = offered.map((r) => ({ key: r.key!, label: r.label, ...(r.description ? { description: r.description } : {}) }));
  return { options, context: about.join('\n'), cut: top === 0 || leftOut(about.join('\n')), ...(top ? { from: top } : {}), start: first, cursor: Math.max(0, offered.findIndex((r) => r.cursor)), end };
}

const HOTKEY_ROW = /^(\s*)(\S.*?\S)\s{4,}([a-z])$/;

/**
 * Rows that each end in their own one-letter hotkey, set well apart from the label
 * and drawn without a cursor glyph ("Yes, proceed        y" / "No, quit        n",
 * Grok's trust prompt). The last such run of two or more rows at one indent counts.
 */
function parseHotkeyList(lines: string[], max: number): { options: ScreenOption[]; context: string; cut: boolean; end: number } | null {
  for (let end = lines.length - 1; end > 0; end--) {
    const last = lines[end].match(HOTKEY_ROW);
    if (!last) continue;
    let start = end;
    while (start > 0) {
      const m = lines[start - 1].match(HOTKEY_ROW);
      if (!m || m[1].length !== last[1].length) break;
      start--;
    }
    const rows = lines.slice(start, end + 1).map((l) => l.match(HOTKEY_ROW)!);
    if (rows.length < 2 || new Set(rows.map((r) => r[3])).size !== rows.length) {
      end = start;
      continue;
    }
    const options = rows.map((r) => ({ key: r[3], label: r[2] }));
    return { options, ...contextAbove(lines, start, max, approving(options)), end };
  }
  return null;
}

/** A line that asks: its question mark, or the letters it takes, end it. */
/** A row that is only a rule or a box's edge. */
const EDGE = /^\s*[─━╭╮╰╯][^\p{L}\p{N}]*$/u;

/** The last lines of a screen without its blank ones, and where on it each stands (`at`). `width`: its window's columns, 0 when that isn't known. */
export type Screen = { lines: string[]; at: number[]; width: number };
export function screenLines(text: string, last = Infinity, width = 0): Screen {
  const all = text.split('\n').map((l) => l.trimEnd());
  const filled = all.flatMap((l, i) => (l.trim() ? [i] : [])).slice(-last);
  return { lines: filled.map((i) => all[i]), at: filled, width };
}

const ASKS = /\?\s*$|[([]\s*y(?:es)?\s*\/\s*n(?:o)?\s*[)\]]\s*:?\s*$/i;

/**
 * A prompt that isn't a list ("Overwrite notes.txt? (y/n)"): the last question on screen with what's
 * over it, and whatever words stand under it, past the edges and the box the agent draws there. With no
 * question in the last `max` lines it's those lines, and `cut` says something may be missing. `still`:
 * the same with an agent at work under it standing still, where nothing else stands there.
 */
export function promptAbove(lines: string[], max = 8): { context: string; cut: boolean; still: string } {
  const words = lines.map((l) => (EDGE.test(l) ? '' : (l.match(BOXED)?.[1] ?? l).trimEnd()));
  const last = words.flatMap((l, i) => (l.trim() ? [i] : [])).slice(-max);
  const asks = last.findLast((i) => ASKS.test(words[i]));
  if (asks === undefined) {
    const context = dedent(last.map((i) => words[i])).join('\n');
    return { context, cut: true, still: context };
  }
  const { context, cut } = contextAbove(lines, asks + 1, max, true);
  const under = dedent(last.filter((i) => i > asks).map((i) => words[i]));
  // Any other word there, and what looks like the question may be a line of what is asked.
  const still = under.every(moves) ? steady(under.join('\n')).split('\n') : under;
  return { context: [context, ...under].join('\n'), cut, still: [context, ...(under.length ? still : [])].join('\n') };
}

/** A permission prompt's own first line: nothing over it is part of it. */
const PROMPT_TOP = /^(?:(?:bash|shell|run) command(?:\s+·\s+from the \S.*)?|(?:edit|create|write|overwrite|read) file|edit notebook|fetch|web search|tool use|would you like to (?:run the following command|make the following edits)\?)$/i;
/** How far in the agents draw that line (Claude 1, Codex 2; in a box, from its border): further in it's the command's own words. */
const HEADING_IN = 2;
/** Claude's permission question: over it there's always a heading or a rule, on a screen tall enough. */
const ASKS_LEAVE = /^do you want to (?:proceed|make this edit|create|overwrite|allow)\b/i;

/**
 * An agent's own word that it left something out of what it asks, to fit its window: Codex's "[… 29 lines] ^a view all" in
 * the middle of a command, whose heading is still there; "… +12 lines (ctrl+e to show)"; Claude Code's "↑ 27 more lines";
 * its "↓ 3 more"; Gemini's "... first 9 lines hidden"; "[truncated]"; a row that ends in "…"; and any row that counts lines, rows or bytes
 * as more, earlier, hidden, omitted or not shown ("⋯ (12 lines hidden)", "(12 more lines)"): the agents' programs hold
 * several such texts, and which of them a request shows isn't known. A request is whole only with none of these: a
 * command that has one of its own is taken for cut too, and its yes is given in the terminal. Not a "..." at a row's end:
 * `go test ./...` is a command.
 */
const LEFT_OUT = [
  /^[\s│┃⎿]*(?:\[?[…⋯]|\[?\.{3}|[↑↓])\s*(?:\+\s*|first |last )?\d+ (?:more |hidden )?(?:lines?|rows?|chars|characters)\b/i,
  /^[\s│┃⎿]*(?:\[?[…⋯]|\[?\.{3}|[↑↓+])\s*\+?\s*\d+ more\b|^[\s│┃⎿]*\+ ?\d+ (?:lines?|rows?|chars|characters)\b|^[\s│┃⎿]*[[(]\+?\d+ (?:lines?|rows?)[)\]][\s│┃]*$/i,
  /(?:[…⋯]|\.{3})\s*[[(]?(?:the )?rest (?:(?:is|was|are) )?(?:hidden|omitted|truncated|not shown)\b/i,
  /[…⋯][\s│┃]*$/,
  /\b\d+ (?:(?:more|earlier|hidden|omitted) )+(?:\w+ )?(?:lines?|rows?|chars?|characters?|bytes?)\b|\b\d+ (?:\w+ )?(?:lines?|rows?|chars?|characters?|bytes?) (?:(?:are|were) )?(?:more|earlier|hidden|omitted|not shown)\b/i,
  /[[(<][^\])>]*\btruncated\b[^\])>]*[\])>]|(?:[…⋯]|\.{3})\s*truncated\b/i,
  /(?:\bctrl ?[+-] ?|\^)[a-z] (?:to )?(?:view|show|expand|see)\b/i,
];
export const leftOut = (text: string) => text.split('\n').some((l) => LEFT_OUT.some((r) => r.test(l)));

/** A row without its box's borders and padding. */
const unboxed = (line: string) => line.replace(/^\s*│\s?|\s*│\s*$/g, '');

/**
 * Lines above row `start`: what the picker is about, whole, from the rule or box edge at the screen's
 * left, else from its heading, down. An edge or a heading further in may be the command's own words,
 * so it ends nothing by itself. With no beginning on screen it's the last `max` lines, and `cut` says
 * something may be missing: always when an answer `approves` it, since what is left can't say what
 * scrolled off, and nobody should approve that without knowing.
 */
function contextAbove(lines: string[], start: number, max: number, approves: boolean): { context: string; cut: boolean; from?: number; start: number } {
  const above: string[] = [];
  let from: number | undefined;
  let edge = false;
  /** How many lines from the end the topmost heading, and the lowest set-in edge, begin. */
  let heading = 0;
  let inner = 0;
  for (let i = start - 1; i >= 0; i--) {
    const at = /^(\s*)(?:[─━╭╰│]{3,}|[╭╰])/.exec(lines[i]);
    if (at) {
      edge = at[1].length < 2;
      if (edge) {
        from = i;
        break;
      }
      inner ||= above.length;
    }
    // A boxed row loses its borders and the box's padding; an empty one is dropped.
    const text = unboxed(lines[i]);
    if (text.trim()) above.unshift(text);
    if (PROMPT_TOP.test(text.trim()) && /^\s*/.exec(lines[i].replace(/^\s*│/, ''))![0].length <= HEADING_IN) [heading, from] = [above.length, i];
  }
  const whole = edge || heading > 0;
  const kept = edge ? above.length : heading || Math.min(inner || max, max);
  const shown = kept ? above.slice(-kept) : [];
  return { context: dedent(shown).join('\n'), ...(from === undefined ? {} : { from }), start, cut: leftOut(shown.join('\n')) || (!whole && (approves || (!inner && above.length > max) || shown.some((l) => ASKS_LEAVE.test(l.trim())))) };
}

/**
 * A picker without numbers ("❯ No, exit / Yes, I trust this folder", or agy's "> Yes, I
 * trust this folder / No, exit") right above an "Enter to confirm" footer: rows aligned with the cursor row's text. Its keys are
 * `nav:<index>`; the server turns one into arrow moves from the cursor, then Enter.
 */
function parseCursorList(lines: string[], max: number): { options: ScreenOption[]; context: string; cut: boolean; cursor: number; end: number } | null {
  // "Enter to confirm · Esc to cancel" (Claude Code), "↑↓ navigate  enter select" (pi),
  // "↑/↓ Navigate · enter Confirm" (agy; not its slash-command list, "· tab Complete").
  const footer = lines.findLastIndex((l) => /Enter to (confirm|select|continue)|[↑↓]{2}\s+navigate\s+enter select|[↑↓]\/[↑↓] Navigate · enter (confirm|select)\b(?!.*\btab Complete)/i.test(l));
  if (footer < 1) return null;
  let end = footer - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  const cursorAt = (() => {
    for (let i = end; i >= 0 && i > end - 20; i--) if (/^\s*[❯→>]\s+\S/.test(lines[i])) return i;
    return -1;
  })();
  if (cursorAt < 0) return null;
  const glyph = lines[cursorAt].trimStart()[0];
  const indent = lines[cursorAt].indexOf(glyph) + 2;
  const row = (l: string) => {
    const m = l.match(glyph === '❯' ? /^(\s*)❯\s+(\S.*)$/ : glyph === '>' ? /^(\s*)>\s+(\S.*)$/ : /^(\s*)→\s+(\S.*)$/);
    if (m && m[1].length + 2 === indent) return { label: m[2].trim(), cursor: true };
    return l.length > indent && l.slice(0, indent).trim() === '' && /\S/.test(l[indent]) ? { label: l.trim(), cursor: false } : null;
  };
  let start = cursorAt;
  while (start > 0 && row(lines[start - 1])) start--;
  const rows = lines.slice(start, end + 1).map(row);
  if (rows.length < 2 || rows.some((r) => !r)) return null;
  const options = rows.map((r, j) => ({ key: `nav:${j}`, label: r!.label }));
  return { options, ...contextAbove(lines, start, max, approving(options)), cursor: rows.findIndex((r) => r!.cursor), end };
}

/** A picker row that says yes ("Yes, I trust this repository", "Allow", "Trust and continue"): what approving may pick, or press Enter on. */
export function readsAsYes(label: string): boolean {
  return /^(yes|allow|approve|accept|proceed|continue|trust|ok|run)\b/i.test(label.trim());
}

/**
 * The rows approving may pick, to the letter: the one that lets this request go ahead and nothing
 * more. Claude Code's; Codex's and Muse Code's; Antigravity's. Never one that only begins with a yes
 * ("Yes, and don't ask again …", "Yes, and switch to auto mode").
 */
const APPROVES = new Set(['Yes', 'Yes, proceed', 'Yes, run command']);

/** The row an agent's approve keys pick: the highlighted one for Enter, else the one with that key (Muse Code highlights another). */
export function approveRow(picker: { options: ScreenOption[]; cursor?: number } | null, keys: string[]): { label: string; plain: boolean } | null {
  const row = keys[0] === 'Enter' ? picker?.options[picker.cursor ?? -1] : picker?.options.find((o) => o.key === keys[0]);
  return row ? { label: row.label, plain: keys.length === 1 && APPROVES.has(row.label.trim()) } : null;
}

/** `row`: what Approve would pick instead of a plain yes, where that can be read. */
export type Approves = { yes: true } | { yes: false; row: string | null; unseen?: true };

/**
 * Whether an agent's approve keys mean a plain yes to what `lines` ask: the one rule for offering
 * Approve (WindowView.answerable) and for sending it (Core.answer), so that what's offered isn't
 * refused. `words`: the lines that say what is asked. Its answers' rows are in sight, and the one the
 * keys take is a plain yes. With none ("Allow? (y/n)") nothing shows what a key does, nor where what
 * it's for begins.
 */
export function approves(lines: string[], words: string[], keys: string[], ask?: { unseen?: true } | null): Approves {
  if (ask?.unseen) return { yes: false, row: null, unseen: true };
  const picker = parsePicker(lines);
  if (picker) {
    const on = approveRow(picker, keys);
    return on?.plain && words.length ? { yes: true } : { yes: false, row: on && !on.plain ? on.label : null };
  }
  return { yes: false, row: null };
}

/** A row that turns a request down and does nothing else. */
export const readsAsNo = (label: string) => /^(no|cancel|deny|decline|reject|quit|exit)\b/i.test(label.trim());

/** Whether an agent's deny keys can only say no, whatever its screen has highlighted: Esc, or a letter. Never Enter. */
export const onlyDenies = (keys: string[] | undefined) => keys?.length === 1 && /^(?:Escape|[a-z])$/i.test(keys[0]);
/** A no to what's asked, and nothing else with it: "No", "No, and tell Claude what to do differently", "Keep planning", "Don't trust". */
const PLAIN_NO = new RegExp(
  "^(?:no|n|nope|cancel|deny|decline|reject|quit|exit|skip|not now|back|go back|keep planning|don't (?:allow|trust|run|proceed|approve))" +
    "(?:[,.:;]? ?(?:and |then )?(?:tell \\S+ (?:what to (?:do|change)(?: differently| instead)?|why)|keep planning|exit|quit|cancel|skip(?: it)?|go back|stop|suggest changes|provide feedback|thanks" +
    "|don't ask again|continue without running it|(?:(?:this|the) )?(?:command|request|change|edit|tool|action|plan|file|folder)|it)){0,3}$" +
    // Rows that let nothing through: they go on asking, or let words be typed.
    "|^(?:skip until next version|tell \\S+ what to (?:do|change)(?: differently| instead)?|add feedback|edit command|let me type it)$",
  'i',
);
/** Rows that let it though `readsAsYes` (which finds the row Approve picks, so it stays strict) doesn’t know them: "Grant access", "Turn off prompts". */
const LETS = /^(?:y|yep|yeah|sure|okay|confirm|go ahead|permit|grant|enable|whitelist|turn off|let it|give|add (?:[^\s]+ )*(?:to|rule|exception)\b)(?![\w'])/i;
/** A row's words for more than what's asked now, in one that doesn't open as a yes ("Always allow", "Don't ask again", "Switch to auto mode"). */
const LASTS = /\b(?:(?:don['’]?t|do not|never|stop|without) ask(?:ing)?|always|permanent(?:ly)?|never|unrestricted|merge|remember|from now on|(?:all|any|every) (?:edits?|commands?|tools?|requests?|actions?|future)|(?:for|during|in) (?:[\w-]+ ){0,5}(?:session|conversation|project|workspace)|allow-?list|auto(?:matically)?[- ]?(?:accept|approve|run)|switch to|auto[- ]mode|bypass|yolo|full access|skip (?:all|permissions?))\b/i;
/** A yes to what's asked, and to nothing else: "Yes", "Yes, proceed", "Allow once", "Run this command", "Yes, I trust this folder". */
const PLAIN_YES = new RegExp(
  '^(?:(?:yes|y|yep|yeah|sure|ok|okay|confirm|go ahead)\\b[,.:]? ?)?(?:(?:i |and )?(?:allow|permit|approve|accept|proceed|continue|run|trust|add|make|create|go ahead|manually approve edits)(?: and (?:run|continue|proceed))?' +
    '(?: (?:it|(?:this |the )?(?:command|tool|tool call|request|action|edit|change|plan|file|folder|directory|workspace|repository|project)))?)?' +
    ',? ?(?:(?:only |just )?(?:once|this once|(?:for )?this time)(?: only)?)?$',
  'i',
);
/** Without its key's name ("(y)", "(shift+tab)") and what trails it. */
const wordsOf = (label: string) => label.replace(/[’]/g, "'").replace(/\s*\((?:[a-z]|enter|return|esc|tab|(?:shift|ctrl|alt)\+\w+)\)/gi, '').replace(/\((once)\)/gi, '$1').replace(/\s+/g, ' ').replace(/[\s.!]+$/, '').trim();

/**
 * Whether a prompt's row is only its owner's to pick: neither a plain yes nor a plain no to what's asked
 * now ("Yes, and don't ask again for …", "Allow command (always)", "Until I quit"). Known by what the
 * plain ones say, not by a list of the ways to say more: an agent's next version words one ah has never
 * seen. `folder`: on a trust question, the session's own folder, which its row may name in brackets.
 */
export function saysMore(label: string, folder: string | null = null): boolean {
  let words = wordsOf(label);
  if (folder && words.endsWith(` (${folder})`)) words = words.slice(0, -folder.length - 3);
  return !words || (!PLAIN_YES.test(words) && !PLAIN_NO.test(words));
}

/**
 * The same on any list of rows. One that offers no yes and no no is a menu, not a request (a sign-in's
 * ways, a size): anyone who may answer picks from it, but for a row that says it lets, or lasts.
 */
export function onlyYours(options: readonly ScreenOption[], label: string, asksLeave: boolean, folder: string | null = null): boolean {
  if (asksLeave || options.some((o) => readsAsYes(o.label) || PLAIN_NO.test(wordsOf(o.label)))) return saysMore(label, folder);
  const words = wordsOf(label);
  return LETS.test(words) || LASTS.test(words);
}

/** Whether one of a list's answers lets the agent go ahead. */
export const approving = (options: ScreenOption[]) => options.some((o) => readsAsYes(o.label));

/** Keys that pick row `target` of a cursor list whose cursor is on `cursor`. */
export function cursorKeys(cursor: number, target: number): string[] {
  const n = target - cursor;
  return [...Array(Math.abs(n)).fill(n > 0 ? 'Down' : 'Up'), 'Enter'];
}

function parseNumbered(lines: string[], max: number): { options: ScreenOption[]; context: string; cut: boolean; cursor?: number; end: number } | null {
  let best: Array<{ n: number; label: string; cursor: boolean; col: number; description?: string }> = [];
  let bestStart = -1;
  let bestEnd = -1;
  // How wide the window lets text run, inside a box when there is one: a line that
  // reaches it may go on in the next, wherever the TUI starts that one.
  const inner = lines.map((l) => (l.match(BOXED)?.[1] ?? l).trimEnd());
  const width = Math.max(0, ...inner.map((l) => l.length));
  let run: typeof best = [];
  let start = -1;
  let wrapping = false;
  for (const [i, drawn] of lines.entries()) {
    // Inside a box, "●" marks the selected row (Gemini's radio list); outside one it
    // starts the agent's reply, which may well open with a numbered list.
    const boxed = drawn.match(BOXED);
    const line = boxed ? boxed[1] : drawn;
    const m = line.match(OPTION);
    if (m) {
      const n = Number(m[1]);
      const row = { n, label: m[2], cursor: CURSOR.test(line) || (!!boxed && /^\s*●/.test(line)), col: line.indexOf(m[2]) };
      if (n === run.length + 1) run.push(row);
      else if (n === 1) run = [row];
      else run = [];
      if (n === 1) start = i;
      if (run.length >= 2 && run.some((o) => o.cursor)) {
        best = [...run];
        bestStart = start;
        bestEnd = i;
      }
      wrapping = true;
      continue;
    }
    // A label the agent wrapped continues on the next line, aligned with its text
    // ("2. Yes, and switch to accept edits (… common file" / "   commands) …"). Under
    // a row that stopped short of the edge, that line is the row's description instead
    // ("1. Sign in with ChatGPT" / "   Usage included with Plus, Pro…").
    // A narrow window (a phone attached) wraps either one back to the first column.
    // The line above stopped at the edge when it reached it, or when this line's first
    // word wouldn't have fit after it: a long path wraps whole, or at its "-" (agy).
    const last = run.at(-1);
    const indent = line.length - line.trimStart().length;
    const word = line.trimStart().match(/^\S+/)?.[0].length ?? 0;
    // agy wraps its rows a few columns short of the window, so that can't tell: a line
    // under a row, with only such lines between it and the next row, is that row's too.
    const atEdge = i > 0 && (inner[i - 1].length >= width - 12 || inner[i - 1].length + 1 + word > width || (!!last && indent < last.col && beforeNext(lines, i, last.n)));
    if (wrapping && last && line.trim() && !(indent < last.col && FOOT.test(line)) && (indent === last.col || (atEdge && indent < last.col))) {
      if (last.description === undefined && atEdge) {
        // A break inside a token longer than the line (a path) was the window's, not a space,
        // and so was one after a "-" ("--" / "delete"); one that closes its quote or bracket
        // had ended ("…/Sources/...'" / "(Persist…").
        const token = last.label.slice(last.label.lastIndexOf(' ') + 1);
        last.label += `${(token.length > 24 && !/['")\]]$/.test(token)) || /\S-$/.test(token) ? '' : ' '}${line.trim()}`;
      } else last.description = last.description ? `${last.description} ${line.trim()}` : line.trim();
      continue;
    }
    wrapping = false;
    // Indented description lines and blank separators stay inside a run;
    // a flush-left line of prose ends it.
    if (line.trim() && !/^\s{2,}/.test(line) && !/^[─━-]{3,}/.test(line.trim())) run = [];
  }
  if (!best.length) return null;
  const options = best.map((o) => {
    const hot = o.label.match(/\s\(([a-z])\)$/i);
    const label = o.label.replace(/\s\([a-z]\)$/i, '').replace(/^\[[ x✔]\]\s*/i, '').trim();
    return { key: hot ? hot[1].toLowerCase() : String(o.n), label, ...(o.description ? { description: o.description } : {}) };
  });
  const cursor = best.findIndex((o) => o.cursor);
  return { options, ...contextAbove(lines, bestStart, max, approving(options)), ...(cursor >= 0 ? { cursor } : {}), end: bestEnd };
}

/** Whether the lines after `i` go on, without a blank line, to row `n + 1`. */
function beforeNext(lines: string[], i: number, n: number): boolean {
  for (const drawn of lines.slice(i + 1)) {
    const line = drawn.match(BOXED)?.[1] ?? drawn;
    if (!line.trim()) return false;
    const m = line.match(OPTION);
    if (m) return Number(m[1]) === n + 1;
  }
  return false;
}

function dedent(lines: string[]): string[] {
  const pad = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length));
  return Number.isFinite(pad) ? lines.map((l) => l.slice(pad)) : lines;
}

/** Normalizes AskUserQuestion's tool input; null when it isn't one. */
export function readQuestions(input: unknown): Question[] | null {
  const qs = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(qs) || !qs.length) return null;
  const out: Question[] = [];
  for (const q of qs) {
    if (!q || typeof q.question !== 'string' || !Array.isArray(q.options)) return null;
    out.push({
      question: q.question,
      header: typeof q.header === 'string' ? q.header : undefined,
      multiSelect: q.multiSelect === true,
      options: q.options
        .filter((o: unknown) => o && typeof (o as { label?: unknown }).label === 'string')
        .map((o: { label: string; description?: unknown; preview?: unknown }) => ({
          label: o.label,
          description: typeof o.description === 'string' ? o.description : undefined,
          ...(typeof o.preview === 'string' && o.preview.trim() ? { preview: o.preview.slice(0, 4000) } : {}),
        })),
    });
  }
  return out;
}

/** Throws a message for the caller when the answers don't fit the questions. */
export function checkAnswers(questions: Question[], answers: Answer[]): void {
  if (!Array.isArray(answers) || answers.length !== questions.length) throw new Error('answer every question');
  answers.forEach((a, i) => {
    const q = questions[i];
    if (!a || !Array.isArray(a.picked)) throw new Error(`question ${i + 1}: no answer`);
    const text = typeof a.text === 'string' ? a.text.trim() : '';
    if (a.picked.some((p) => !Number.isInteger(p) || p < 0 || p >= q.options.length)) throw new Error(`question ${i + 1}: unknown option`);
    if (new Set(a.picked).size !== a.picked.length) throw new Error(`question ${i + 1}: an option is picked twice`);
    if (/[\r\n]/.test(text)) throw new Error(`question ${i + 1}: the typed answer must be one line`);
    const notes = typeof a.notes === 'string' ? a.notes.trim() : '';
    if (/[\r\n]/.test(notes)) throw new Error(`question ${i + 1}: notes must be one line`);
    if (hasPreviews(q)) {
      if (text) throw new Error(`question ${i + 1}: this question takes a pick (and notes), not a typed answer`);
      if (a.picked.length !== 1) throw new Error(`question ${i + 1}: pick one option`);
    } else if (notes) throw new Error(`question ${i + 1}: notes go with an option's preview`);
    if (!q.multiSelect && a.picked.length + (text ? 1 : 0) !== 1) throw new Error(`question ${i + 1}: pick one option or type an answer`);
    if (q.multiSelect && a.picked.length === 0 && !text) throw new Error(`question ${i + 1}: pick at least one option`);
    // Option rows hold at most 9 digits, and the free-text row sits after them.
    if (q.options.length > 8) throw new Error(`question ${i + 1}: too many options to answer by key`);
  });
}

/**
 * Keys for Claude Code's AskUserQuestion dialog (verified against v2.1.288):
 *  - single choice: the option's digit picks it and moves on; the row after the
 *    options is "Type something", where typed text lands, then Enter.
 *  - multi choice: digits toggle without moving the cursor; text needs the cursor
 *    on the free-text row (↓ from the first row) and ticks it as you type. → (or
 *    Tab, Enter from the text row) moves on.
 *  - more than one question, or any multi choice, ends on a review tab: "1" submits.
 * The dialog opens on the first question with the cursor on its first option.
 * 2.1.346 (`style` 'v2') keeps the digits, the free-text row and Tab; → only moves the cursor,
 * so a multi choice goes ↓ to its Submit (one question) or Next row and Enter; only several
 * questions end on a review, where "1" still submits.
 */
export function claudeQuestionSteps(questions: Question[], answers: Answer[]): Step[] {
  return claudeQuestionGroups(questions, answers).flat();
}

/**
 * The same steps in groups: one per question, then the review's submit. ah
 * re-reads the screen before each group (dialogAt), so input from anywhere
 * else (a terminal typing into the same pane) can't make the rest of the
 * answers land on a different question: it stops instead.
 */
export function claudeQuestionGroups(questions: Question[], answers: Answer[], style: DialogStyle = 'v1'): Step[][] {
  checkAnswers(questions, answers);
  const groups: Step[][] = questions.map((q, i) => {
    const a = answers[i];
    const text = a.text?.trim() ?? '';
    const n = q.options.length;
    if (hasPreviews(q)) return previewSteps(1, a);
    if (!q.multiSelect) return text ? [{ keys: [String(n + 1)] }, { text }, { keys: ['Enter'] }] : [{ keys: [String(a.picked[0] + 1)] }];
    const steps: Step[] = [...a.picked].sort((x, y) => x - y).map((p) => ({ keys: [String(p + 1)] }));
    if (text) steps.push({ keys: Array(n).fill('Down') }, { text }, { keys: ['Tab'] }, { keys: ['Enter'] });
    // 2.1.346: down past the free-text row to Submit (or Next), and Enter.
    else if (style === 'v2') steps.push({ keys: Array(n + 1).fill('Down') }, { keys: ['Enter'] });
    else steps.push({ keys: ['Right'] });
    return steps;
  });
  // 2.1.346 reviews only several questions; one is sent by its own last key.
  if (questions.length > 1 || (style === 'v1' && questions.some((q) => q.multiSelect))) groups.push([{ keys: ['1'] }]);
  return groups;
}

/**
 * A preview question (verified against v2.1.300): digits only move the cursor; ↑/↓ to the
 * option, then Enter picks it and moves on. "n" opens its notes; typed text lands there, and
 * Enter keeps the notes and picks the option in one go.
 */
function previewSteps(cursor: number, a: Answer): Step[] {
  const move = a.picked[0] + 1 - cursor;
  const steps: Step[] = move ? [{ keys: Array(Math.abs(move)).fill(move > 0 ? 'Down' : 'Up') }] : [];
  const notes = a.notes?.trim() ?? '';
  if (notes) steps.push({ keys: ['n'] }, { text: notes });
  steps.push({ keys: ['Enter'] });
  return steps;
}

/**
 * "Chat about this": the dialog's last row, under its rule. Choosing it declines the questions
 * and hands the conversation back, so you can talk it over with the agent instead. From the
 * question's first row it's past the options, the free-text row and (multi choice) Submit;
 * a preview question has only its options above it (verified against v2.1.300).
 */
export function chatSteps(q: Pick<Question, 'options' | 'multiSelect'> & { previews?: boolean }, cursor = 1, style: DialogStyle = 'v1'): Step[] {
  // 2.1.346 has no such row: Esc declines the questions and hands the conversation back the same way.
  if (style === 'v2') return [{ keys: ['Escape'] }];
  const rows = (q.previews ?? hasPreviews(q)) ? q.options.length : q.options.length + (q.multiSelect ? 2 : 1);
  const move = rows + 1 - cursor;
  return [...(move > 0 ? [{ keys: Array(move).fill('Down') }] : []), { keys: ['Enter'] }];
}

/**
 * Before group `i` of claudeQuestionGroups: the dialog is on question i, with
 * the earlier ones answered and nothing picked yet on this one; past the last
 * question, the review is up.
 */
export function dialogAt(screen: string, questions: Question[], i: number): boolean {
  if (i === 0) return pickerAtStart(screen, questions);
  const lines = screen.split('\n').map((l) => l.trimEnd());
  if (i >= questions.length) return (/Ready to submit your answers\?/.test(screen) || isV2Review(lines)) && /^\s*❯\s*1\.\s+Submit answers/m.test(screen);
  const d = parseQuestionDialog(lines);
  if (d) return rowsAre(lines, questions[i]) && words(d.question).includes(words(questions[i].question).slice(0, 40)) && d.answered === i && d.cursor === 1 && !d.options.some((o) => o.checked);
  // A pane too short to show the question (a phone's terminal): its option rows say which it is.
  return untouchedAt(screen, questions) === i;
}

/** Text as words: Claude draws a question with a "│" gutter down its left, which isn't part of it. */
const words = (s: string) => s.replace(/│/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * A pane shorter than the dialog (a phone's terminal, the keyboard up) shows only the option rows
 * around the cursor, under the questions and tabs scrolled out of view. Which question is on screen,
 * untouched (cursor on its first row, nothing ticked), when its visible rows match exactly one of
 * the questions' options by number and label; -1 when they match none, or several.
 */
export function untouchedAt(screen: string, questions: Question[]): number {
  if (!/^\s*(?:[↑↓]\s*)?❯\s*1\.\s/m.test(screen) || /\[✔\]/.test(screen)) return -1;
  const rows = screen.split('\n').map((l) => l.match(ROW)).filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ n: Number(m[2]), label: m[4] }))
    .filter((r) => !/^(Type something\.?|Type something else|Chat about this|Submit answers|Cancel)$/.test(r.label));
  if (!rows.length) return -1;
  const fits = questions.map((q, i) => (rows.every((r) => q.options[r.n - 1]?.label === r.label) ? i : -1)).filter((i) => i >= 0);
  return fits.length === 1 ? fits[0] : -1;
}

/** The rows drawn are the question's own, in its order: an answer is their numbers. True where none can be read whole. */
function rowsAre(lines: string[], q: Question): boolean {
  const drawn = parseQuestionDialog(lines);
  if (!drawn || !words(drawn.question).includes(words(q.question).slice(0, 40))) return true;
  const bare = (s: string) => s.replace(/\s+/g, '');
  // A narrow window breaks a label into the line under it; one cut short ends in "…".
  return drawn.options.length === q.options.length && drawn.options.every((o, i) => {
    const [is, own] = [bare(o.label + (o.description ?? '')), bare(q.options[i].label)];
    return is.startsWith(own) || (o.label.endsWith('…') && own.startsWith(bare(o.label.slice(0, -1))));
  });
}

/**
 * The steps above assume the dialog is fresh: on the first question, cursor on
 * its first row, nothing answered. Anything else (answered halfway in the
 * terminal, a different dialog) must not get keys typed into it.
 */
export function pickerAtStart(screen: string, questions: Question[]): boolean {
  const lines = screen.split('\n').map((l) => l.trimEnd());
  if (!rowsAre(lines, questions[0])) return false;
  if (!/Enter to select/.test(screen) && !isV2QuestionDialog(lines)) return false;
  // Multi-question dialogs draw a tab bar: ☒ (2.1.300) or "Color ✔" (2.1.346) marks a question
  // already answered.
  const answered = /☒/.test(screen) || lines.some((l) => V2_HEADER.test(l) && / ✔(?:\s|$)/.test(l));
  if (!words(screen).includes(words(questions[0].question).slice(0, 40))) {
    // Another question on screen is another question, whatever its options. Only when none can
    // be read (scrolled out of a short pane) do the visible option rows say which it is.
    if (parseQuestionDialog(lines)) return false;
    if (questions.length > 1 && answered) return false;
    return untouchedAt(screen, questions) === 0;
  }
  if (!/^\s*(?:[↑↓]\s*)?❯\s*1\.\s/m.test(screen)) return false;
  if (questions.length > 1 && answered) return false;
  return true;
}

/** The question Claude's dialog is showing right now, read off the screen. */
export type ScreenQuestion = {
  question: string;
  multiSelect: boolean;
  /** `preview`: only the option under the cursor shows its preview on screen. */
  options: Array<{ label: string; description?: string; checked?: boolean; preview?: string }>;
  /** Drawn with previews: the box beside the options, notes, no free-text row. */
  previews?: boolean;
  /** 1-based row the cursor is on: options, then "Type something", then (multi) Submit. */
  cursor: number;
  /** Tab bar: how many questions there are and how many are answered. */
  total: number;
  answered: number;
};

// A list scrolled to fit a short pane marks the rows at its cut with ↑ or ↓.
const ROW = /^\s*(?:[↑↓]\s*)?(❯\s*)?(\d{1,2})\.\s+(?:\[([ ✔])\]\s+)?(.*?)\s*$/;

/**
 * Claude Code 2.1.346 redrew the dialog (captured in fixtures/question-dialog/claude-2.1.346-*):
 *  - an "Ask · Header" line over one question, "Ask  Color ✔   Extras   Submit" over several
 *    (✔: answered), where 2.1.300 drew a ☐/☒ tab bar;
 *  - "Type something else" for the free-text row, a single choice's pick marked "Green ✔", a
 *    multiple choice's last row "Submit" (one question) or "Next" (more);
 *  - no "Chat about this", no previews (it refuses them), and Esc declines the questions;
 *  - a footer of lower-case keys ending "esc to cancel" ("↑/↓ to navigate · space to toggle ·
 *    esc to cancel"): a narrow pane keeps only its last keys, or wraps it;
 *  - a pane too short for it scrolls the whole dialog, marked "↑ 8 more lines · +3 more options",
 *    and its options ("↓ 3 more", "+2 more options");
 *  - one question has no review: Enter on "Submit" sends it. Several end on a review without its
 *    old "Ready to submit your answers?" heading: "❯ 1. Submit answers / 2. Cancel".
 */
export type DialogStyle = 'v1' | 'v2';

/** The last line drawn: a 2.1.346 dialog's footer ends it. Permission prompts end the same way. */
const V2_FOOTER_END = /(?:^|\s·\s)esc to cancel$/;
/** Keys only the question dialog's footer offers (a permission prompt's says "tab to amend"). */
const V2_QUESTION_KEYS = /\b(?:space to toggle|←\/→ to switch|enter to select|enter to confirm)\b/;
const V2_HEADER = /^\s*Ask(?: · \S.*|\s{2,}\S.*)$/;
const V2_SCROLLED = /^\s*(?:↑ \d+ more lines?(?: · \+\d+ more options?)?|\+\d+ more options?)$/;
const V2_LIST_CUT = /^\s*[↑↓] \d+ more$/;
const V2_SUBMIT_ROW = /^\s*(❯\s*)?(?:Submit|Next)$/;

/**
 * A 2.1.346 dialog's footer: its first line (it wraps in a narrow pane), -1 when the screen
 * doesn't end in one. The footer, not the rows, is what every size of the dialog keeps.
 */
function v2Footer(lines: string[]): number {
  const last = lines.findLastIndex((l) => l.trim());
  if (last < 0 || !V2_FOOTER_END.test(lines[last].trim())) return -1;
  let start = last;
  while (start > 0 && / · /.test(lines[start - 1]) && !ROW.test(lines[start - 1]) && !V2_SCROLLED.test(lines[start - 1])) start--;
  return start;
}

/**
 * What's drawn between the rule over the dialog and its footer: the conversation above that
 * rule, whatever it quotes, isn't the dialog. A pane too short for the rule is all dialog.
 */
function v2Box(lines: string[], footer: number): string[] {
  const rule = lines.findLastIndex((l, i) => i < footer && /^\s*─{10,}\s*$/.test(l));
  return lines.slice(rule + 1, footer);
}

/** Which dialog the screen shows: 2.1.346's footer, or the older "Enter to select · … Esc to cancel". */
export function dialogStyle(lines: string[]): DialogStyle {
  return v2Footer(lines) >= 0 ? 'v2' : 'v1';
}

/**
 * A question dialog caught before its footer's last row: a narrow pane wraps that, and "enter to confirm · ctrl+g to edit in"
 * alone reads as the foot of any picker. Told by what only this dialog draws, its free-text row or the keys of the open field,
 * while "esc to cancel" isn't there yet.
 */
export function questionHalfDrawn(lines: string[], picker: Picker): boolean {
  if (v2Footer(lines) >= 0) return false;
  return lines.slice(picker.start ?? 0).some((l) => ROW.exec(l)?.[4] === 'Type something else') || lines.slice(picker.end + 1).some((l) => /^\s*enter to (?:confirm|submit) · ctrl\+g to edit in\b/.test(l));
}

/**
 * A 2.1.346 question dialog at any size: its footer at the bottom, and above it something only
 * that dialog draws (its header, a checkbox, the free-text row, Submit or Next, the review, its
 * scroll marks) or, in a pane too short for any of those, a footer with a question's keys over an
 * option row. A permission prompt ends in "esc to cancel" too, but has none of them.
 */
export function isV2QuestionDialog(lines: string[]): boolean {
  const footer = v2Footer(lines);
  if (footer < 0) return false;
  const keys = lines.slice(footer).join(' ');
  const above = v2Box(lines, footer);
  const own = above.some(
    (l) =>
      V2_HEADER.test(l) ||
      V2_SUBMIT_ROW.test(l) ||
      /^\s*(?:❯\s*)?1\.\s+Submit answers$/.test(l) ||
      (ROW.exec(l)?.[3] !== undefined) ||
      /^Type something else$/.test(ROW.exec(l)?.[4] ?? ''),
  );
  if (own) return true;
  if (asksHowToResume(lines) || asksModelSwitch(lines)) return false;
  return V2_QUESTION_KEYS.test(keys) && (above.some((l) => ROW.test(l)) || above.some((l) => V2_SCROLLED.test(l)));
}

/**
 * Claude Code (2.1.358) asks how to go on with a long conversation of hours ago, last on its screen: "Resume from
 * summary", "Resume full session as-is", "Don't ask again". No hook speaks of it: SessionStart said "idle" just before.
 */
export function asksHowToResume(lines: string[]): boolean {
  const shown = lines.filter((l) => l.trim());
  const picker = parsePicker(shown);
  return !!picker && picker.cursor !== undefined && shown.length - 1 - picker.end <= 2 && waysToResume(picker.options);
}
/** Those are its answers. */
export const waysToResume = (options: readonly ScreenOption[] = []) => options.some((o) => /^Resume (?:from summary|full session)\b/.test(o.label));
/** Those are the model switch's answers, and Escape there is its No. */
export const switchesModel = (options: readonly ScreenOption[] = []) =>
  options.length === 2 && /^Yes, switch to \S/.test(options[0].label) && options[1].label === 'No, go back';

/**
 * Claude Code asks before switching model mid-conversation (its /model, or ah's own switch): "Switch model?", what it
 * costs, "Yes, switch to …" / "No, go back", last on its screen. No hook speaks of it either, and its foot
 * ("enter to confirm · esc to cancel") is the question dialog's, so without this it was read as that dialog, which
 * then couldn't be read at all: no card to answer, while a queued message still waited on the prompt on screen.
 */
export function asksModelSwitch(lines: string[]): boolean {
  const shown = lines.filter((l) => l.trim());
  const picker = parsePicker(shown);
  return !!picker && picker.cursor !== undefined && shown.length - 1 - picker.end <= 2
    && picker.options.length === 2 && /^Yes, switch to \S/.test(picker.options[0].label) && picker.options[1].label === 'No, go back'
    && picker.context.split('\n').some((l) => l.trim() === 'Switch model?')
    && /^enter to confirm · esc to cancel$/i.test(shown.at(-1)?.trim() ?? '');
}

/** The 2.1.346 review: the answers, then "❯ 1. Submit answers / 2. Cancel" over its footer. */
export function isV2Review(lines: string[]): boolean {
  const footer = v2Footer(lines);
  if (footer < 0) return false;
  return v2Box(lines, footer).some((l) => /^\s*(?:❯\s*)?\d\.\s+(?:Submit answers|Cancel)$/.test(l));
}

/** The 2.1.346 review as a request: the answers it goes over, and those of its rows that are in sight ("1" submits). */
export function v2Review(lines: string[]): Picker | null {
  if (!isV2Review(lines)) return null;
  const row = /^\s*(?:❯\s*)?(\d)\.\s+(Submit answers|Cancel)$/;
  const foot = v2Footer(lines);
  const box = v2Box(lines, foot);
  const options = box.flatMap((l) => { const m = row.exec(l); return m ? [{ key: m[1], label: m[2] }] : []; });
  const context = box.filter((l) => l.trim() && !row.test(l) && !V2_HEADER.test(l)).map((l) => l.trim()).join('\n') || 'Submit your answers?';
  return { options, context, cut: false, end: foot - 1 };
}

/**
 * The 2.1.346 dialog's question (see parseQuestionDialog). Null when what's on screen can't say
 * the whole question and every option: its header scrolled off, its options cut ("↓ 3 more"),
 * text typed over the free-text row.
 */
function parseV2Dialog(lines: string[]): ScreenQuestion | null {
  const footer = v2Footer(lines);
  if (footer < 0) return null;
  const head = lines.findLastIndex((l, i) => i < footer && V2_HEADER.test(l));
  if (head < 0) return null;
  const bar = lines[head].trim().replace(/^Ask\s*/, '');
  const tabs = bar.startsWith('· ') ? [bar.slice(2)] : bar.split(/\s{2,}/).filter((t) => t !== 'Submit');
  const body = lines.slice(head + 1, footer);
  const first = body.findIndex((l) => ROW.test(l));
  if (first < 0) return null;
  const question = body.slice(0, first).map((l) => l.trim().replace(/^│\s?/, '')).filter(Boolean).join(' ');
  const options: ScreenQuestion['options'] = [];
  let multiSelect = false;
  let cursor = 0;
  let other = false;
  for (const line of body.slice(first)) {
    if (!line.trim()) break; // a blank line closes the rows, over the scroll marks and the footer
    if (V2_LIST_CUT.test(line) || V2_SCROLLED.test(line) || /^\s*[↑↓]/.test(line)) return null;
    const m = line.match(ROW);
    if (m) {
      if (Number(m[2]) !== options.length + 1) return null;
      if (m[3] !== undefined) multiSelect = true;
      if (m[1]) cursor = Number(m[2]);
      if (m[4] === 'Type something else') {
        other = true;
        continue;
      }
      if (other) return null;
      // A single choice already picked (the dialog revisited) marks its row "Green ✔".
      options.push({ label: m[3] === undefined ? m[4].replace(/ ✔$/, '') : m[4], ...(m[3] !== undefined ? { checked: m[3] === '✔' } : {}) });
      continue;
    }
    const submit = line.match(V2_SUBMIT_ROW);
    if (submit) {
      if (submit[1]) cursor = options.length + 2;
    } else if (options.length && !other) {
      const last = options[options.length - 1];
      last.description = [last.description, line.trim()].filter(Boolean).join(' ');
    }
  }
  if (!question || !options.length || !cursor || !other) return null;
  return { question, multiSelect, options, cursor, total: tabs.length, answered: tabs.filter((t) => / ✔$/.test(t)).length };
}

/**
 * Hookless sessions: the dialog's current question, its options and their state.
 * Claude writes the AskUserQuestion call to its transcript only once it's answered,
 * so the screen is the only source while it's open. Null when the screen isn't a
 * fresh-enough dialog to answer (text already typed into its free-text row).
 */
export function parseQuestionDialog(lines: string[]): ScreenQuestion | null {
  return parseV1Dialog(lines) ?? parseV2Dialog(lines);
}

/** Claude Code up to 2.1.300's dialog: a ☐/☒ tab bar, "Type something", "Enter to select · … Esc to cancel". */
function parseV1Dialog(lines: string[]): ScreenQuestion | null {
  const footer = lines.findLastIndex((l) => /Enter to select/.test(l));
  if (footer < 0) return null;
  const bar = lines.findLastIndex((l, i) => i < footer && /[☐☒]/.test(l));
  if (bar < 0) return null;
  const tabs = lines[bar].match(/[☐☒]/g) ?? [];
  const body = lines.slice(bar + 1, footer);
  const first = body.findIndex((l) => ROW.test(l));
  if (first < 1) return null;
  const question = body.slice(0, first).map((l) => l.trim().replace(/^│\s?/, '')).filter(Boolean).join(' ');
  const options: ScreenQuestion['options'] = [];
  let multiSelect = false;
  let cursor = 0;
  let other = false;
  // A preview question draws the cursor option's preview in a box to the right of the options.
  const boxAt = body.slice(first).map((l) => l.search(/[┌│└]/)).filter((c) => c > 0);
  const previews = boxAt.length > 0;
  const column = previews ? Math.min(...boxAt) : Infinity;
  const preview: string[] = [];
  for (const raw of body.slice(first)) {
    if (/^\s*[─━]{3,}/.test(raw)) break; // "Chat about this" sits under the rule
    const box = previews ? raw.slice(column) : '';
    const line = previews ? raw.slice(0, column).trimEnd() : raw;
    const inner = box.match(/^│ ?(.*?) ?│\s*$/);
    if (inner) preview.push(inner[1].trimEnd());
    if (previews && !line.trim()) continue; // the box's own rows, and its notes line
    const m = line.match(ROW);
    if (m) {
      // Its first rows scrolled off: a row's place here wouldn't be the number that picks it.
      if (Number(m[2]) !== options.length + 1) return null;
      if (m[3] !== undefined) multiSelect = true;
      if (m[1]) cursor = Number(m[2]);
      if (/^Type something\.?$/.test(m[4])) {
        other = true;
        continue;
      }
      if (other) return null; // typed text replaced the row's label; leave it to the terminal
      options.push({ label: m[4], ...(m[3] !== undefined ? { checked: m[3] === '✔' } : {}) });
      continue;
    }
    if (/^\s*❯\s*Submit\s*$/.test(line)) cursor = options.length + 2;
    else if (!/^\s*Submit\s*$/.test(line) && line.trim() && options.length && !other) {
      const last = options[options.length - 1];
      last.description = [last.description, line.trim()].filter(Boolean).join(' ');
    }
  }
  if (!question || !options.length || !cursor || (!other && !previews)) return null;
  if (previews && options[cursor - 1] && preview.length) options[cursor - 1].preview = preview.join('\n');
  return { question, multiSelect, options, cursor, total: tabs.length, answered: tabs.filter((t) => t === '☒').length, ...(previews ? { previews } : {}) };
}

/** Keys for the question on screen, from its current state (ticks and cursor). */
export function dialogSteps(q: ScreenQuestion, a: Answer, style: DialogStyle = 'v1'): Step[] {
  // Only the cursor's preview is on screen; the dialog's shape is what counts.
  const options = q.previews ? q.options.map((o) => ({ ...o, preview: o.preview ?? ' ' })) : q.options;
  checkAnswers([{ question: q.question, multiSelect: q.multiSelect, options }], [a]);
  if (q.previews) return previewSteps(q.cursor, a);
  const text = a.text?.trim() ?? '';
  const n = q.options.length;
  if (!q.multiSelect) return text ? [{ keys: [String(n + 1)] }, { text }, { keys: ['Enter'] }] : [{ keys: [String(a.picked[0] + 1)] }];
  const steps: Step[] = [];
  q.options.forEach((o, i) => {
    if (!!o.checked !== a.picked.includes(i)) steps.push({ keys: [String(i + 1)] });
  });
  const to = (row: number) => {
    const move = row - q.cursor;
    if (move) steps.push({ keys: Array(Math.abs(move)).fill(move > 0 ? 'Down' : 'Up') });
  };
  if (text) {
    to(n + 1);
    steps.push({ text }, { keys: ['Tab'] }, { keys: ['Enter'] });
  } else if (style === 'v2') {
    // → only moves the cursor to Submit (or Next) in 2.1.346; Enter there sends it.
    to(n + 2);
    steps.push({ keys: ['Enter'] });
  } else steps.push({ keys: ['Right'] });
  return steps;
}

// agy's question dialog (its ask tool): "Question 1/2: Which fruits?" over numbered rows, each
// with "[ ]" or "[x]" when it takes several, then "N. Write-in..." and a "↑/↓ Navigate · …"
// footer. A narrow window (a phone) wraps the question and the rows back to the first column
// and cuts the footer short ("↑/↓ Navigate · space Toggle").
const AGY_HEADER = /^Question (\d+)\/(\d+): (.*)$/;
const AGY_ROW = /^(>|\s)\s(\d{1,2})\.\s(?:\[([ x])\]\s)?(.*?)\s*$/;
const AGY_FOOTER = /^\s*↑\/↓ Navigate\b/;
const AGY_WRITE_IN = /^Write-in\.\.\.$/;
/** The footer while Write-in's line is open for text. */
const AGY_WRITING = /^\s*enter Submit\b/;
/** That line, with what's typed so far. */
const AGY_ANSWER = /^\s*Your answer:/;
/** agy's line for words of your own, open under its question: the rows it consists of. Its options may have scrolled away for it. */
export function agyWriting(lines: string[]): string[] {
  const foot = lines.findLastIndex((l) => AGY_WRITING.test(l));
  const line = lines.findLastIndex((l, i) => i < foot && AGY_ANSWER.test(l));
  return line < 0 ? [] : [lines[line], lines[foot]];
}

/** A question as agy's ask_question call carries it (its conversation: server/feed/adapters/agy.ts). */
export type AgyAsked = { question: string; multiSelect: boolean; options: string[] };

type AgyRow = { n: number; label: string; checked?: boolean; cursor: boolean };

/**
 * agy's question dialog at the bottom of the screen: its rows, numbered from `from` to its last,
 * "Write-in...", over the footer. Where its "Question n/m:" header still shows, the rows under
 * it; where a short pane has scrolled the header off, the rows the footer keeps, from the
 * lowest still on screen.
 */
function agyDialog(lines: string[]): { head: number; rows: AgyRow[] } | null {
  const footer = lines.findLastIndex((l) => AGY_FOOTER.test(l));
  if (footer < 0) return null;
  const head = lines.findLastIndex((l, i) => i < footer && AGY_HEADER.test(l));
  let first: number;
  if (head >= 0) first = lines.findIndex((l, i) => i > head && i < footer && AGY_ROW.test(l));
  else {
    // Up from Write-in, the row before each: what's above the lowest one is cut off.
    const last = lines.findLastIndex((l, i) => i < footer && l.trim());
    const m = lines[last]?.match(AGY_ROW);
    if (!m || !AGY_WRITE_IN.test(m[4])) return null;
    first = last;
    for (let n = Number(m[2]) - 1; n >= 1; n--) {
      const at = lines.findLastIndex((l, i) => i < first && Number(l.match(AGY_ROW)?.[2]) === n);
      if (at < 0) break;
      first = at;
    }
  }
  if (first < 0) return null;
  const rows: AgyRow[] = [];
  for (const line of lines.slice(first, footer)) {
    const m = line.match(AGY_ROW);
    if (m && (!rows.length || Number(m[2]) === rows.at(-1)!.n + 1)) rows.push({ n: Number(m[2]), label: m[4], cursor: m[1] === '>', ...(m[3] !== undefined ? { checked: m[3] === 'x' } : {}) });
    else if (line.trim()) rows[rows.length - 1].label += ` ${line.trim()}`;
  }
  return { head, rows };
}

/**
 * agy's question dialog is drawn, whether or not it's readable whole: its footer, under rows
 * that end with Write-in. A pane too short for the dialog cuts it from the top.
 */
export const isAgyQuestion = (lines: string[]) => !!agyDialog(lines)?.rows.length;

/**
 * agy's question on screen, read as Claude's is (ScreenQuestion), so it's answered the same
 * way. Null once its Write-in row is open for typing (its footer is "enter Submit · esc Back").
 * A pane too short for the dialog cuts its header, and the question with it: `asked`, the
 * questions agy's call carries, names it by its options. Its rows cut too, a single choice is
 * still answered by its digit; a multiple one, whose hidden boxes can't be read, isn't.
 */
export function parseAgyQuestion(lines: string[], asked?: AgyAsked[] | null): ScreenQuestion | null {
  const dialog = agyDialog(lines);
  if (!dialog) return null;
  const { head, rows } = dialog;
  // The free-text row is the last; it's typed into, never picked.
  if (AGY_WRITE_IN.test(rows.at(-1)?.label ?? '')) rows.pop();
  if (!rows.length) return null;
  const multiSelect = rows.some((r) => r.checked !== undefined);
  const cursor = rows.find((r) => r.cursor)?.n ?? 0;
  if (head >= 0) {
    const [, at, of, text] = lines[head].match(AGY_HEADER)!;
    const below = lines.slice(head + 1).findIndex((l) => AGY_ROW.test(l));
    const question = [text, ...lines.slice(head + 1, head + 1 + below)].map((l) => l.trim()).filter(Boolean).join(' ');
    if (!question || rows[0].n !== 1) return null;
    return {
      question,
      multiSelect,
      options: rows.map(({ label, checked }) => ({ label, ...(checked !== undefined ? { checked } : {}) })),
      // On Write-in when 0: it comes after the options, as "Type something" does.
      cursor: cursor || rows.length + 1,
      total: Number(of),
      answered: Number(at) - 1,
    };
  }
  // Wrapped where the pane ends, a label reads with spaces of its own: compared without any.
  const bare = (s: string) => s.replace(/\s+/g, '');
  const from = rows[0].n;
  const fits = (q: AgyAsked) => q.multiSelect === multiSelect && q.options.length === from - 1 + rows.length && rows.every((r) => bare(r.label) === bare(q.options[r.n - 1]));
  const matches = (asked ?? []).flatMap((q, i) => (fits(q) ? [i] : []));
  if (matches.length !== 1 || (multiSelect && from > 1)) return null;
  const q = asked![matches[0]];
  return {
    question: q.question,
    multiSelect,
    options: q.options.map((label, i) => ({ label, ...(multiSelect ? { checked: !!rows[i].checked } : {}) })),
    cursor: cursor || q.options.length + 1,
    total: asked!.length,
    answered: matches[0],
  };
}

/**
 * Keys for agy's question on screen. A digit puts the cursor on its row and picks it: a single
 * choice is then answered (the dialog moves on), a multiple one toggles. Enter answers a
 * multiple choice with what's ticked; Write-in's digit opens a line for text, and Enter answers
 * with it (and anything ticked).
 */
export function agyDialogSteps(q: ScreenQuestion, a: Answer): Step[] {
  checkAnswers([{ question: q.question, multiSelect: q.multiSelect, options: q.options }], [a]);
  const text = a.text?.trim() ?? '';
  if (!q.multiSelect && !text) return [{ keys: [String(a.picked[0] + 1)] }];
  const steps: Step[] = [];
  if (q.multiSelect) {
    q.options.forEach((o, i) => {
      if (!!o.checked !== a.picked.includes(i)) steps.push({ keys: [String(i + 1)] });
    });
  }
  if (text) steps.push({ keys: [String(q.options.length + 1)] }, { text });
  steps.push({ keys: ['Enter'] });
  return steps;
}

/**
 * Whether the screen shows agy took the first `done` of an answer's keys (agyDialogSteps of `q`):
 * the boxes ticked so far, the line for text open, the text in it. The next key waits for it: agy
 * can read keys sent while it was busy as one, take none of them, and Enter would then send an
 * answer nobody picked.
 */
export function agyTook(q: ScreenQuestion, steps: Step[], done: number, lines: string[], asked?: AgyAsked[] | null): boolean {
  const last = steps[done - 1];
  if (last && 'text' in last) {
    // In the line for it and under it, never above: the question or a row can hold the same words.
    // Only its end is looked for: a long text's start, and that line, may have scrolled away.
    const bare = (s: string) => s.replace(/\s+/g, '');
    const footer = lines.findLastIndex((l) => AGY_WRITING.test(l));
    if (footer < 0) return false;
    const line = lines.findLastIndex((l, i) => i < footer && AGY_ANSWER.test(l));
    const typed = line < 0 ? lines.slice(0, footer) : [lines[line].replace(AGY_ANSWER, ''), ...lines.slice(line + 1, footer)];
    return bare(typed.join('')).includes(bare(last.text).slice(-12));
  }
  const pressed = steps.slice(0, done).flatMap((s) => ('keys' in s ? s.keys : []));
  if (pressed.includes(String(q.options.length + 1))) return lines.some((l) => AGY_WRITING.test(l));
  const now = parseAgyQuestion(lines, asked);
  return now?.question === q.question && now.options.length === q.options.length && q.options.every((o, i) => !!now.options[i].checked === (!!o.checked !== pressed.includes(String(i + 1))));
}

/**
 * After an option's key went in: the agent took it as a move, not a choice, when the same
 * picker is still on screen with its cursor on that row (Codex 0.162's trust prompt: a digit
 * puts the cursor on the row, Enter picks it). Then it wants an Enter.
 */
export function movedOnly(before: { options: ScreenOption[]; context: string }, after: { options: ScreenOption[]; context: string; cursor?: number } | null, key: string): boolean {
  if (!after || after.context !== before.context) return false;
  if (after.options.length !== before.options.length || after.options.some((o, i) => o.key !== before.options[i].key || o.label !== before.options[i].label)) return false;
  return after.cursor !== undefined && after.options[after.cursor]?.key === key;
}

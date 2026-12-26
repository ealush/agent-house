// Screens an agent draws in front of its own prompt: its folder-trust question, a
// sign-in (a picker of ways in, a link to open, a one-time code to enter elsewhere,
// a box for a pasted code or key), first-run setup. A message typed there is lost:
// the TUI drops the paste and takes its Enter as the highlighted row. So while one
// is up the session waits for you, a message waits in the queue, and every client
// shows the screen itself: its words, its links and code, its rows as buttons, and a
// box when it wants something typed. Pure functions; sessions.ts reads the screen.
import { parsePicker, type ScreenOption } from './choices.ts';

export type GateKind = 'trust' | 'signin' | 'setup';

/**
 * One of a preset's own screens: `pattern` (multiline regex) tells it is up, near the
 * bottom of the screen. `from` is where its words start when that's above the line
 * `pattern` finds (a link under a heading, then the box it wants the code in). `link`
 * is the page its code goes to when the screen only says "click here"
 * ("https://accounts.x.ai/oauth2/device?user_code={code}").
 */
export type GateRule = {
  kind: GateKind;
  pattern: string;
  from?: string;
  link?: string;
  /** What the screen asks you to type, said even when a narrow window or a redraw hides that line. */
  input?: string;
};

/** What the screen in front of the prompt wants, for clients (`ask.gate`). */
export type Gate = {
  kind: GateKind;
  /** Links on the screen, whole again where the TUI broke them across lines. */
  links?: string[];
  /** A one-time code to enter on another page ("JUC6-GKWC4"). */
  code?: string;
  /** It takes typed text (a code pasted back, an API key): the line that asks for it. */
  input?: string;
  /** Its sign-in link returns to 127.0.0.1 or localhost: only a browser on this host finishes it. */
  local?: boolean;
  /**
   * Where that link hands back to ("http://127.0.0.1:1455/auth/callback"). A browser on
   * another device stops there on a page that won't load; the address it shows can be
   * handed to ah, which opens it here, where the agent listens (`POST …/gate` callback).
   */
  callback?: string;
  /** The screen says Esc goes back (or cancels), so Back is safe to offer. */
  back?: boolean;
};

export type GateRead = { gate: Gate; text: string; options?: ScreenOption[]; accept?: string };

export type CompiledGates = { rules: Array<{ kind: GateKind; shown: RegExp; from?: RegExp; link?: string; input?: string }>; accept?: RegExp; ready?: RegExp };

/** A preset's trust prompt and its other screens, ready to test. */
export function compileGates(p: { trust?: { pattern: string; accept: string }; gates?: GateRule[]; ready?: string }): CompiledGates {
  const rules = (p.gates ?? []).map((g) => ({ kind: g.kind, shown: new RegExp(g.pattern, 'm'), ...(g.from ? { from: new RegExp(g.from, 'm') } : {}), ...(g.link ? { link: g.link } : {}), ...(g.input ? { input: g.input } : {}) }));
  if (p.trust) rules.unshift({ kind: 'trust', shown: new RegExp(p.trust.pattern, 'm') });
  return { rules, ...(p.trust ? { accept: new RegExp(p.trust.accept) } : {}), ...(p.ready ? { ready: new RegExp(p.ready) } : {}) };
}

// Any agent's sign-in, preset or not: words that only a sign-in screen puts at the
// bottom, next to a way in (a picker row, a link, a code, a box to paste into).
const SIGNIN = /\b(?:sign(?:ing)?|log(?:ging)?)[ -]?in\b|\blogin\b|\bauthenticat|\bauthoriz|\bAPI key\b|\bdevice code\b|\bone-time code\b/i;
/**
 * Whether a line says so in words. A folder or a branch named after the work ("…/sign-in-on-iphone-b5a1",
 * "fix/login-page", "authorize_url") doesn't: only words do, or a link ("https://…/login/device").
 */
function saysSignin(line: string): boolean {
  if (!SIGNIN.test(line)) return false;
  return SIGNIN.test(line.split(/\s+/).map((t) => (!/https?:\/\//.test(t) && isName(t.replace(/^\W+(?=\w)|\W+$/g, ''), t) ? '…' : t)).join(' '));
}
/** A path, or words joined into one name; "sign-in", "re-authenticate" and "one-time" are how the words are written. */
const isName = (word: string, token: string) => /[/\\_]/.test(token) || (/\w-\w/.test(word) && !/^(?:(?:sign|log)(?:g?ing)?-in|re-\w+|one-time)$/i.test(word));
/** A row that is a way in ("Sign in with Device Code", "Login with Google"); a permission row starts Yes/No. */
const SIGNIN_ROW = /^(?:sign|log)[ -]?in\b|^login\b/i;
/**
 * A modal's own footer: the keys it takes ("Press esc to cancel", "enter submit • esc
 * exit", "↑/↓ to navigate": the arrows as a pair, never one alone, as in Claude Code's "↓ 827k
 * tokens"), or that it's waiting on you elsewhere ("Waiting for approval…"). An agent at its
 * prompt draws its input box there instead.
 */
const FOOTER = /\besc(?:ape)?\b.{0,12}\b(?:to )?(?:cancel|go back|back|exit|quit)\b|\bpress (?:enter|esc|any key|[a-z])\b|\benter(?: to)? (?:continue|confirm|select|submit|save|choose|validate)\b|[↑↓]\s*\/?\s*[↑↓]|\bwaiting for (?:sign|log|auth|approval|the browser|you)|\bverifying\b/i;
const BACK = /\besc(?:ape)?\b.{0,12}\b(?:to )?(?:cancel|go back|back)\b|\bpress esc\b|\besc (?:cancels|goes back)\b/i;
/** A line that asks for typed text: "Paste code here if prompted >", "Enter your Anthropic Key.", "Paste or type your API key below." */
const INPUT = /\b(?:paste|type|enter)\b.{0,40}\b(?:code|key|token)\b/i;
/** …or for an address ("Paste the URL you were redirected to"), when nothing asks for a code. */
const INPUT_URL = /\b(?:paste|enter)\s+(?:the|your)\b.{0,30}\burl\b/i;
/** A line-reading prompt at the very bottom: "Choice [1/2/3]:", "Set up a provider now? [Y/n]:", "…(or Enter to cancel):", "… if prompted >". */
const PROMPT = /[\])?]\s*:\s*$|\s>\s*$/;
const CODE_LINE = /^\s*([A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,3})\s*$/;
const CODE_INLINE = /\bcode\b[^A-Za-z0-9\n]{1,20}([A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,3})(?![A-Za-z0-9-])/;
const LINK = /https?:\/\/[^\s<>"'`│]+/g;
const URL_CHARS = /^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/;
/** A redirect back to this machine: `redirect_uri=http://127.0.0.1:1455/…`, encoded or not. */
const LOCAL_REDIRECT = /[?&](?:redirect_uri|redirect_url|callback)=https?(?::|%3A)(?:\/\/|%2F%2F)(?:localhost|127\.0\.0\.1)\b/i;
/** Box borders, rules and empty box rows: a frame, not what the screen says. */
const FRAME = /^[\s│┃╭╮╰╯─━═╌╍┄┅]*$/;

/**
 * The screen in front of the agent's prompt, if one is up: one of the preset's own
 * (trust first), else any sign-in. Its picker counts only at the bottom of the
 * screen, and a sign-in without one only with a modal's footer under it, so an
 * agent's reply that talks about signing in, links and all, is never one.
 *
 * `above` is the scrollback over a short window (a phone with its keyboard up, or this
 * card under it): a sign-in's link and words may have scrolled up there, leaving its
 * footer alone on the screen. It's read only then, as if still on it: once the screen
 * reads by itself, what scrolled up is an earlier screen of the same sign-in.
 */
export function readGate(tail: string[], gates: CompiledGates, above: string[] = [], o: { hooked?: boolean } = {}): GateRead | null {
  const read = readScreen(tail, gates, [], !o.hooked);
  if (read || !above.length || !mayHaveScrolled(tail)) return read;
  return readScreen(tail, gates, above, !o.hooked);
}

/** A row's letters: what moves in a screen that waits (a spinner, a clock) has none, or the same ones. */
const letters = (row: string) => row.replace(/[^\p{L}]/gu, '');
/** A row that only says a sign-in is at work, or a few words that go on ("Still here…"). */
const AT_WORK = /^[^\p{L}]*(?:checking|verifying|validating|waiting|loading|signing in|connecting)\b[^?[\]$:]*$|^[^\p{L}?[\]$:]*\p{L}+(?: \p{L}+){0,2}(?:…|\.\.\.)$/iu;

/** A field's own cursor, drawn at the end of its row. */
const uncursored = (row: string) => row.replace(/\s*[█▉▊▋▌▍▎▏▮]\s*$/u, '');

/** Whether `row` shows some of `typed`, or the signs a field hides it behind, alone or after what stood there before (`were`, unboxed). */
function showsTyped(row: string, typed: string, were: string[]): boolean {
  const words = uncursored(unbox(row));
  const parts = [words, words.replace(/^[❯›>⟩]\s*/, ''), ...were.map(uncursored).filter((w) => w && words.startsWith(w)).map((w) => words.slice(w.length))].map((x) => x.replace(/\s+/g, ''));
  const said = typed.replace(/\s+/g, '');
  // Some fields show only its end or its beginning, or count it.
  const shown = (x: string) => said.includes(x) || said.includes(x.replace(/^[*•●·▪…]+|[…_]$/g, '') || '\n') || /^(?:[*•●·▪]+|\[\d+(?:characters|chars)\])$/.test(x);
  return parts.some((x) => x.length > 0 && shown(x));
}

/** The text typed into a screen's field can be seen in it. */
export const typedShows = (before: string[], now: string[], typed: string): boolean => {
  const were = before.map(unbox);
  return now.some((l) => !were.includes(unbox(l)) && showsTyped(l, typed, were));
};

/**
 * After `typed` went into the field of the screen `before`: whether the Enter that sends it still goes to that screen.
 * It does while no word on the screen is new but that text, whether or not the field is still known for one with something
 * in it: a request may be drawn under the sign-in, and ask without a "?" or a row to pick. What moves beside the field (a
 * spinner, a clock) isn't a new word, nor is a row that lost its end (a field emptied), and one that only says it's at work is let by.
 */
export function takesStill(before: string[], now: string[], typed: string): boolean {
  const filled = now.filter((l) => l.trim());
  if (!filled.length || (parsePicker(filled) && !parsePicker(before.filter((l) => l.trim())))) return false;
  const were = before.map(unbox);
  const known = new Set(before.map(letters));
  // A long text in a small window may be all there is to see: its later part, the beginning scrolled off above.
  if (filled.length === 1 && filled[0].trim().length > 20 && typed.indexOf(filled[0].trim()) > 0) return true;
  // Most of it stands yet, the text behind it or not, or at least the row that asks (a long text pushes the others out of a
  // small window): an emptied screen has no new words either.
  const stood = before.filter(letters);
  const [stands, are] = [new Set(filled.map(letters)), filled.map(unbox)];
  const yet = stood.filter((l) => stands.has(letters(l)) || are.some((r) => r.startsWith(uncursored(unbox(l)))));
  if (yet.length * 2 < stood.length && !yet.some((l) => INPUT.test(l) || INPUT_URL.test(l))) return false;
  const shorter = (l: string) => were.some((w) => w.startsWith(uncursored(unbox(l))));
  return filled.every((l) => known.has(letters(l)) || shorter(l) || showsTyped(l, typed, were) || AT_WORK.test(l));
}

/**
 * How a row of a sign-in's own words begins, for tmux to look for as it types (it shows in `ps`): the lowest one above the line
 * that asks for the text, as the window breaks it (`rows`; `lines` are the same unbroken). Never the field's row or one below it,
 * where a code may stand, nor a link or a code to type elsewhere: plain words only. Undefined: none is sure.
 */
export function wordsAbove(lines: string[], rows: string[]): string | undefined {
  const asks = lines.findIndex((l) => INPUT.test(l) || INPUT_URL.test(l));
  const field = asks >= 0 ? asks : PROMPT.test(lines.at(-1) ?? '') ? lines.length - 1 : 0;
  for (const line of lines.slice(0, field).reverse()) {
    const row = rows.filter((r) => r.trim() && line.startsWith(r.trimEnd())).sort((a, b) => b.length - a.length)[0]?.trimEnd().slice(0, 36);
    if (row && /\p{L}{2,}\s+\p{L}{2,}/u.test(row) && !/[\d/=]/.test(row)) return row;
  }
  return undefined;
}

/**
 * How many letters still stand in the field of a sign-in that was to be emptied (Codex's knows no Ctrl+U): a key or a code, or
 * the signs it's hidden behind, at or below the line that asks. Too many is no harm: a Backspace in an empty field does nothing.
 */
export function standsInField(lines: string[]): number {
  const asks = lines.findIndex((l) => INPUT.test(l) || INPUT_URL.test(l));
  const ends = lines.slice(asks < 0 ? -1 : asks).map((l) => uncursored(unbox(l)).split(/\s+/).at(-1)!);
  return Math.min(1000, ends.filter((x) => /^(?=.*\d)[^\s/]{6,}$|^[*•●·▪]{3,}$/.test(x)).reduce((n, x) => n + x.length, 0));
}

const RULE = /^\s*[─━]{10,}\s*$/;
/** An agent's prompt box under line `at`: its input line ("❯ …", "> …") between two rules. */
function promptBoxBelow(lines: string[], at: number): boolean {
  for (let i = at + 2; i < lines.length - 1; i++) if (RULE.test(lines[i - 1]) && /^\s*[❯>](?:\s|$)/.test(lines[i]) && RULE.test(lines[i + 1])) return true;
  return false;
}

/** The rule over an agent's input box: it may carry the session's name ("──── billing ──"). */
const BOX_TOP = /^\s*[─━]{3,}(?:\s\S.*\s[─━]+)?\s*$/;
/** How many lines Claude Code may set under its box: its mode, and a row for each agent it runs. */
const UNDER_BOX = 14;

/**
 * Claude Code's input box is drawn at the bottom of its screen, and nothing that asks is under it:
 * proof that no dialog is up, since a dialog takes the box's place. Only what is seen counts. A
 * dialog that can't be parsed, a pane too short for the box, a screen not read: no proof.
 */
export function inputBoxUp(tail: string[]): boolean {
  const lines = tail.filter((l) => l.trim());
  const foot = lines.findLastIndex((l) => RULE.test(l));
  if (foot < 2 || lines.length - 1 - foot > UNDER_BOX) return false;
  // What you're typing in it may run to several lines.
  const top = lines.slice(0, foot).findLastIndex((l) => BOX_TOP.test(l));
  if (top < 0 || !/^\s*[❯!#](?:\s|$)/.test(lines[top + 1] ?? '') || top + 1 >= foot) return false;
  const under = lines.slice(foot + 1);
  return !under.some((l) => /\besc to cancel\b|^\s*[❯↑↓]?\s*\d{1,2}\.\s|^\s*(?:do|would) you (?:want|like) to\b|^\s*↑ \d+ more line/i.test(l));
}

/** What only a request says under a box: how to pick a row of it, its rows, its question, Grok's keys for it. */
const ASKED_BELOW = /\bto (?:navigate|select|confirm)\b|↑\/↓|\benter (?:select|submit|confirm)\b|^\s*[❯›>↑↓]?\s*\d{1,2}[.)]\s|^\s*┃|^\s*(?:do|would) you (?:want|like) to\b|^\s*(?:requesting permission for:|run this command\?)|\d+\/\d+:select\b|\btab:next answer\b|\ba:approve\b/i;
/**
 * An agent's own input box is up, whichever agent's: Claude Code's (inputBoxUp), "› …" or "> …"
 * between two rules (Codex, Antigravity), Codex's from before it drew them, or a rounded one
 * (Grok). Whatever its conversation says above it asks nothing. A request takes the box's place,
 * or leaves it drawn and says its keys under it (Grok's plan to approve): then this says no, as
 * it does for a box it can't read.
 */
export function ownBoxUp(tail: string[]): boolean {
  if (inputBoxUp(tail)) return true;
  const lines = tail.filter((l) => l.trim());
  const quiet = (from: number) => lines.length - from <= UNDER_BOX && !lines.slice(from).some((l) => ASKED_BELOW.test(l));
  const ruled = lines.findLastIndex((l, i) => i > 0 && /^\s*[›>](?:\s|$)/.test(l) && RULE.test(lines[i - 1]));
  const foot = ruled < 0 ? -1 : lines.findIndex((l, i) => i > ruled && RULE.test(l));
  if (foot > 0) return quiet(foot + 1);
  const round = lines.findLastIndex((l) => /^\s*╰.*╯\s*$/.test(l));
  const lid = round < 0 ? -1 : lines.slice(0, round).findLastIndex((l) => /^\s*╭.*╮\s*$/.test(l));
  if (lid >= 0 && /^\s*│\s*[❯›>](?:\s|$)/.test(lines[lid + 1])) return quiet(round + 1);
  // Its line over its status line. A picker's "›" is on a numbered row.
  const bare = lines.findLastIndex((l) => /^›\s/.test(l));
  return bare >= 0 && bare === lines.findLastIndex((l) => /^\S/.test(l)) && /^\s+\S.* · \S/.test(lines.at(-1)!) && bare < lines.length - 1 && !/^›\s*\d{1,2}[.)]\s/.test(lines[bare]) && quiet(bare + 1);
}

/** A turn's own row, or its footer: "✻ Delegating… (171s · esc to interrupt)". A sign-in is cancelled, never interrupted. */
const WORKING = /\besc(?:ape)? to interrupt\b/i;
/**
 * The agent's own prompt is up: a turn's row near the bottom, or its input box, with what you're
 * typing in it, however many lines. The words above the box, in it and in the status line under it
 * (a branch) are yours or the agent's. A box left behind by an agent that prints line by line
 * doesn't count: under that one is the sign-in, with its picker, link, code or question.
 */
function atOwnPrompt(lines: string[], pickerUp: boolean): boolean {
  if (lines.slice(-8).some((l) => WORKING.test(l))) return true;
  for (let i = lines.length - 1; i > 0; i--) {
    if (!/^\s*[❯›>](?:\s|$)/.test(lines[i]) || !RULE.test(lines[i - 1])) continue;
    const end = lines.findIndex((l, j) => j > i && RULE.test(l));
    // A link or a code on a line of its own is a sign-in under the message that asked for it, not a long draft.
    if (end < 0 || lines.slice(i + 1, end).some((l) => /^\s*https?:\/\/\S+\s*$/.test(l) || CODE_LINE.test(l))) continue;
    const under = lines.slice(end + 1);
    return !(under.some(saysSignin) && (pickerUp || under.map(unbox).some((l) => l.includes('://') || l === '>' || CODE_LINE.test(l) || CODE_INLINE.test(l) || INPUT.test(l) || INPUT_URL.test(l) || PROMPT.test(l))));
  }
  // Codex before it drew rules around its box: "› …" over its status line. A picker's "›" has its keys under it.
  return !pickerUp && lines.slice(-5, -1).some((l) => /^\s*›\s/.test(l)) && !FOOTER.test(lines.at(-1)!);
}

/** A screen shorter than a sign-in reads that still talks about signing in: its scrollback may hold the rest. */
export function mayHaveScrolled(tail: string[]): boolean {
  const lines = tail.filter((l) => l.trim());
  return lines.length < 30 && SIGNIN.test(lines.join('\n'));
}

/**
 * `generic`: also any sign-in by its words (a link, a code or a box, under a modal's footer). Not
 * for an agent whose hooks have spoken: it's signed in (they don't run before), and its own
 * replies and commands ("authorization: Bearer …" beside a link) read as one. Its own screens
 * still count (`/login`'s picker when a sign-in has expired).
 */
function readScreen(tail: string[], gates: CompiledGates, above: string[], generic = true): GateRead | null {
  const lines = tail.filter((l) => l.trim());
  if (!lines.length) return null;
  // What the screen says, without its frame or its art (a logo, a QR code): "the
  // bottom" is its last words, whatever box or picture.
  const words = lines.filter((l) => !FRAME.test(l) && !isArt(l));
  const picker = parsePicker(lines);
  const pickerUp = !!picker && lines.slice(picker.end + 1).filter((l) => !FRAME.test(l)).length <= 6;
  const bottom = [...above.filter((l) => l.trim()), ...lines].filter((l) => !isArt(l)).slice(-30);
  // A preset's screen counts near the bottom only: one an agent drew line by line stays
  // above its prompt once it has moved on (hermes, pi), and must not hold messages then.
  const near = words.slice(-16).join('\n');
  // An agent at its prompt keeps at least its input box and footer below its reply.
  const foot = words.slice(-2).map(unbox).join('\n');
  const code = readCode(bottom);
  // What it wants typed: a line that asks for a code or a key (not one that hands you a
  // code to enter elsewhere), else a line-reading prompt at the very bottom.
  const last = unbox(words.at(-1) ?? '');
  const asks = (re: RegExp) => bottom.map(unbox).find((l) => re.test(l) && !CODE_LINE.test(l) && l.length < 120 && !/^https?:/.test(l));
  const asked = code ? undefined : (asks(INPUT) ?? asks(INPUT_URL));
  const prompt = !pickerUp && PROMPT.test(last) && !/^https?:/.test(last) && last.length < 120 ? last : undefined;
  // A field drawn as a lone ">" (pi): what it asks is the line above, past an example.
  const tail6 = words.slice(-6).map(unbox);
  const field = tail6.findIndex((l) => l === '>');
  const fielded = field > 0 ? tail6.slice(0, field).reverse().find((l) => !/^e\.g\./i.test(l)) : undefined;
  const input = asked ?? prompt ?? fielded;

  // The screen it's on now is the lowest one matched: a first-run question can still
  // show above the sign-in it led to.
  const nearLines = near.split('\n');
  const lowest = (r: CompiledGates['rules'][number]) => nearLines.findLastIndex((l) => r.shown.test(l));
  let own: CompiledGates['rules'][number] | undefined = gates.rules.filter((r) => r.shown.test(near)).sort((a, b) => lowest(b) - lowest(a))[0];
  // A screen's words above an agent's own prompt box (a rule, "❯ …", a rule: Claude Code at
  // work or at rest) are its reply or its command talking about one, not the screen it's on:
  // a reply that quotes "Yes, I trust this folder" asks nothing.
  const ownAt = own ? lines.findLastIndex((l) => own!.shown.test(l)) : -1;
  if (own && ownAt >= 0 && promptBoxBelow(lines, ownAt)) own = undefined;
  // A trust prompt is its own picker, with a row that trusts: a permission dialog whose
  // diff carries the phrase asks about the edit, not the folder.
  if (own?.kind === 'trust' && pickerUp && gates.accept && !picker!.options.some((o) => gates.accept!.test(o.label))) own = undefined;
  // An agent that draws line by line leaves a finished sign-in above its prompt: what
  // says it's ready, lower down, means that one is over.
  if (own && gates.ready && nearLines.findLastIndex((l) => gates.ready!.test(l)) > lowest(own)) own = undefined;
  // Its links are the ones from its own heading on, not an update notice's above it, and
  // a picker's (terms of service) stay in its words: the rows are the way in.
  const heading = own?.from ? bottom.findIndex((l) => own!.from!.test(l)) : -1;
  const anchor = heading >= 0 ? heading : Math.max(0, bottom.findIndex((l) => (own ? own.shown : SIGNIN).test(l)));
  const links = pickerUp ? [] : rank(readLinks(bottom.slice(anchor)), code);
  let kind: GateKind | null = null;
  let accept: string | undefined;
  if (own) {
    kind = own.kind;
    // A trust prompt is accepted from the row that trusts, once its picker shows it.
    const row = own.kind === 'trust' && pickerUp && gates.accept ? picker!.options.find((o) => gates.accept!.test(o.label)) : undefined;
    if (row) accept = row.key;
  } else if (generic && joinLinks(bottom).some(saysSignin) && !atOwnPrompt(lines, pickerUp)) {
    // A picker is a sign-in only by its rows: a permission prompt to run `gh auth
    // login` (a link in its command, "Esc to cancel" under it) is not one. Nor are the
    // words around the agent's own prompt: a message about logging in, echoed while agy
    // works ("esc to cancel" under its ">" box, which would read as pi's field).
    const footed = FOOTER.test(foot) || (!!input && foot.includes(input));
    if (pickerUp ? picker!.options.some((o) => SIGNIN_ROW.test(o.label)) : (links.length || code || input) && footed) kind = 'signin';
  }
  if (!kind) return null;

  // A screen that only says "click here" gets its page from the preset.
  if (own?.link && code && !links.length) links.push(own.link.replace('{code}', encodeURIComponent(code)));
  // Its box, as the preset knows it, when the line that asks has scrolled or wrapped away.
  const typed = input ?? (own?.input && !pickerUp ? own.input : undefined);
  const gate: Gate = {
    kind,
    ...(links.length ? { links } : {}),
    ...(code ? { code } : {}),
    ...(typed && !pickerUp ? { input: typed } : {}),
    ...(links.some((l) => LOCAL_REDIRECT.test(l)) ? { local: true } : {}),
    ...callbackOf(links),
    ...(BACK.test(words.slice(-6).map(unbox).join('\n')) ? { back: true } : {}),
  };
  const text = pickerUp ? readable(picker!.context.split('\n')) : readable(joinLinks(bottom.slice(anchor)).slice(-16));
  return { gate, text, ...(pickerUp ? { options: picker!.options } : {}), ...(accept ? { accept } : {}) };
}

/** Where the first link that hands back to this host does: its redirect's origin and path. */
function callbackOf(links: string[]): { callback?: string } {
  for (const l of links) {
    if (!LOCAL_REDIRECT.test(l)) continue;
    try {
      const u = new URL(l);
      const back = new URL(u.searchParams.get('redirect_uri') ?? u.searchParams.get('redirect_url') ?? u.searchParams.get('callback') ?? '');
      return { callback: back.origin + back.pathname };
    } catch {}
  }
  return {};
}

/**
 * Whether `pasted` is the address a browser ended on after the sign-in `gate` sent it
 * to: this host's loopback, the redirect's port and path, and the sign-in's own `state`
 * when its link carries one. Only then is it opened here (a GET, as the browser would).
 */
export function callbackFor(gate: Gate, pasted: string): URL | null {
  if (!gate.callback) return null;
  let url: URL;
  try {
    url = new URL(pasted.trim());
  } catch {
    return null;
  }
  const want = new URL(gate.callback);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
  if (url.port !== want.port || url.pathname !== want.pathname) return null;
  const state = gate.links?.map((l) => new URL(l).searchParams.get('state')).find(Boolean);
  if (state && url.searchParams.get('state') !== state) return null;
  return new URL(want.origin + url.pathname + url.search);
}

/** The page to open first: the one carrying the code, then a sign-in page, then the rest. */
function rank(links: string[], code: string | undefined): string[] {
  const score = (l: string) => (code && l.includes(code) ? 2 : 0) + (/device|activate|authori[sz]e|oauth|login|signin/i.test(l) ? 1 : 0);
  return [...links].sort((a, b) => score(b) - score(a));
}

/** A boxed line's words, without its borders. */
function unbox(l: string): string {
  return l.replace(/^[\s│┃]+|[\s│┃]+$/g, '').trim();
}

/** What a picker's own footer says: "Press enter to continue", "↑/↓ to navigate", "Esc to cancel". */
const PICKER_FOOT = /\b(?:enter|esc)\b[^\n]*\b(?:to|then)\b|\bto (?:navigate|select|confirm|continue|cancel)\b|[↑↓]|\bup\/down\b/i;

/**
 * A picker is the screen's active part: its last row near the bottom, its footer
 * under it. An agent at its prompt draws its input box there instead, so a numbered
 * list in its reply never counts.
 */
export function pickerAtBottom(tail: string[]): boolean {
  const lines = tail.filter((l) => l.trim());
  const p = parsePicker(lines);
  const foot = lines.slice(-2).join('\n');
  return !!p && lines.length - 1 - p.end <= 6 && PICKER_FOOT.test(foot) && !/\binterrupt\b/i.test(foot);
}

/**
 * A picker is the last thing on the screen, whatever its footer says: its rows counted up to a
 * cursor, at most a line or two of keys under them, and no input box (a "›" or "❯" row of its own)
 * below. For the moment before typing, where a wrong "no" loses the message to the picker (its
 * Enter takes the highlighted row) and a wrong "yes" only makes it wait: an agent's next version
 * words its footer anew ("Press enter to continue" one release, a row of key names the next).
 */
export function pickerLast(tail: string[]): boolean {
  const lines = tail.filter((l) => l.trim());
  const p = parsePicker(lines);
  if (!p || p.cursor === undefined) return false;
  const under = lines.slice(p.end + 1);
  return under.length <= 2 && !under.some((l) => /^\s*[›❯>]\s|\binterrupt\b/i.test(l));
}

/** Links on the screen, whole. */
export function readLinks(lines: string[]): string[] {
  return [...new Set(linkSpans(lines).map((s) => s.url))];
}

/**
 * Each link and the lines it covers. A TUI breaks a long one at the window's edge
 * with no space, so a link that runs to the edge goes on into the next line. The edge
 * is the widest line from the link down: what's above may be from before the window
 * was narrowed (scrollback a phone pushed up).
 */
function linkSpans(lines: string[]): Array<{ url: string; from: number; to: number; at: number }> {
  const below = lines.map((l) => l.trimEnd().length);
  for (let i = below.length - 2; i >= 0; i--) below[i] = Math.max(below[i], below[i + 1]);
  const out: Array<{ url: string; from: number; to: number; at: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const width = below[i];
    const line = lines[i].trimEnd();
    for (const m of line.matchAll(LINK)) {
      let url = m[0];
      let j = i;
      // Only the last link on a line can carry on, and only from a line at the edge.
      while (m.index + m[0].length === line.length && lines[j].trimEnd().length >= Math.max(40, width - 1) && j + 1 < lines.length) {
        // What carries on starts the next line at its edge too (a TUI's wrap restarts at
        // the margin), is URL-shaped, and isn't a list's next item ("2. If prompted…").
        // A block indented as a whole (Gemini's) wraps to its own margin: there only a
        // line that is all link carries on, so the words under it never join.
        const indent = lines[j + 1].match(/^\s*/)![0].length;
        const hanging = indent >= 2 && indent === line.match(/^\s*/)![0].length;
        if (indent >= 2 && !hanging) break;
        const next = lines[j + 1].trim().match(URL_CHARS)?.[0];
        if (hanging && next !== lines[j + 1].trim()) break;
        if (!next || /^https?:/.test(next) || /^\d+[.)]$/.test(next)) break;
        url += next;
        j++;
        if (next.length < lines[j].trim().length) break;
      }
      out.push({ url: url.replace(/[.,;:]+$/, ''), from: i, to: j, at: m.index });
    }
  }
  return out;
}

/** The lines with each broken link back on its first line, whole. */
function joinLinks(lines: string[]): string[] {
  const out = [...lines];
  for (const s of linkSpans(lines).reverse()) {
    if (s.to === s.from) continue;
    out.splice(s.from, s.to - s.from + 1, lines[s.from].slice(0, s.at) + s.url);
  }
  return out;
}

function readCode(lines: string[]): string | undefined {
  for (const l of lines) {
    // On a line of its own, letters alone are a code too ("JVSW-GRZKI"); inside a
    // sentence only one with a digit is, so "READ-ONLY" never reads as one.
    const own = l.match(CODE_LINE)?.[1];
    if (own && /[A-Z]/.test(own) && (/\d/.test(own) || own.split('-').every((g) => g.length >= 4))) return own;
    // After "code:" it's the code even in letters alone ("Enter code: BVLH-TCLG"), if
    // each part is as long as a code's.
    const inline = l.match(CODE_INLINE)?.[1];
    if (inline && /[A-Z]/.test(inline) && (/\d/.test(inline) || inline.split('-').every((g) => g.length >= 4))) return inline;
  }
  return undefined;
}

/** A line drawn in braille or block characters: a logo, a QR code. */
function isArt(l: string): boolean {
  const ink = l.replace(/\s/g, '');
  return !!ink && (ink.match(/[⠀-⣿▀-▟░▒▓╱╲]/g) ?? []).length / ink.length >= 0.3;
}

/**
 * Braille logos and box rules frame a TUI's screen, a one-line box is its input
 * field (the card has its own), and a cursor glyph marks where it is: what's left
 * reads as text.
 */
function readable(lines: string[]): string {
  const field = new Set<number>();
  lines.forEach((l, i) => {
    if (/^\s*╭/.test(l) && /^\s*╰/.test(lines[i + 2] ?? '')) [i, i + 1, i + 2].forEach((j) => field.add(j));
  });
  const kept = lines
    .filter((l, i) => !field.has(i))
    .map((l) => l.replace(/^(\s*)[>›❯▶→](\s+)/, '$1 $2'))
    .filter((l) => l.trim() && !isArt(l) && !/^[\s─━╌╍┄┅┈┉═╭╮╰╯┌┐└┘│.]+$/.test(l))
    .map((l) => l.replace(/^\s*[│┃]\s?|\s*[│┃]\s*$/g, '').replace(/^\s*╭[─━]*|[─━]*╮\s*$/g, ''));
  const pad = Math.min(...kept.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length));
  return kept.map((l) => l.slice(Number.isFinite(pad) ? pad : 0).trimEnd()).join('\n');
}

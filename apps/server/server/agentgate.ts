// Screens an agent draws in front of its own prompt: its folder-trust question, a
// sign-in (a picker of ways in, a link to open, a one-time code to enter elsewhere,
// a box for a pasted code or key), first-run setup. A message typed there is lost:
// the TUI drops the paste and takes its Enter as the highlighted row. So while one
// is up the session waits for you, a message waits in the queue, and every client
// shows the screen itself: its words, its links and code, its rows as buttons, and a
// box when it wants something typed. Pure functions; sessions.ts reads the screen.
import { menuFoot, parsePicker, questionHalfDrawn, type ScreenOption } from './choices.ts';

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
  /** `trust`: you've trusted a project at this path before, and this is another one. */
  another?: true;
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
const INPUT = /\b(?:paste|type|enter)\b.{0,40}?\b(?:code|key|token)\b/i;
/** …or for an address ("Paste the URL you were redirected to"), when nothing asks for a code. */
const INPUT_URL = /\b(?:paste|enter)\s+(?:the|your)\b.{0,30}?\burl\b/i;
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
const squeeze = (row: string) => row.replace(/\s+/g, '');
/** A field's own cursor, drawn at the end of what stands in it. */
const CURSOR = /[█▉▊▋▌▍▎▏▮]/gu;
/** What a field hides a code behind. */
const HIDDEN = '*•●·▪';

/** A sign-in's field on its screen: the words before it on its row, what stands in it, and the words behind it. `row`: which row. */
type Field = { row: number; head: string; holds: string; behind: string };

/** On the line that asks, behind its ">" or ":"; or on a row of its own under it, in a box or behind a ">". Null: ah can't tell which row it is. */
function fieldOf(lines: string[]): Field | null {
  const asks = [INPUT, INPUT_URL].map((re) => lines.findIndex((l) => re.test(l))).find((i) => i >= 0) ?? -1;
  const read = (row: number, end: number, boxed = false): Field => {
    const rest = lines[row].slice(end).replace(/[│┃]\s*$/, '').replace(CURSOR, ' ').trimEnd();
    // A hint stands apart from what is typed ("> code   ⏎ send"), or in brackets.
    const [, gap, words] = /^(\s*)(.*)$/.exec(rest)!;
    const holds = (!boxed && gap.length > 1) || words.startsWith('(') ? '' : words.split(/\s{2,}/)[0];
    return { row, head: lines[row].slice(0, end), holds, behind: words.slice(holds.length).trim() };
  };
  if (asks < 0) {
    // Nothing asks in words ah knows: a lone ">" near the bottom (pi), or the prompt that is the last line ("… [Y/n]:").
    const lone = lines.findLastIndex((l, i) => i >= lines.length - 6 && /^\s*[>›❯⟩](?=\s|$)/.test(l));
    const row = lone < 0 ? lines.length - 1 : lone;
    const sign = lone < 0 ? /^.*[>›❯⟩:](?=\s|$)/.exec(lines[row] ?? '') : /^\s*[>›❯⟩]/.exec(lines[row]);
    return sign && read(row, sign[0].length);
  }
  const said = (INPUT.exec(lines[asks]) ?? INPUT_URL.exec(lines[asks]))!;
  const at = said.index + said[0].length;
  const sign = /[>›❯⟩:](?=\s|$)/.exec(lines[asks].slice(at));
  const under = /\bbelow\W*$/i.test(lines[asks]);
  const ends = !lines[asks].slice(at + (sign?.index ?? 0) + 1).trim();
  if (sign && !under && !ends) return read(asks, at + sign.index + 1);
  for (let row = asks + 1; row < Math.min(lines.length, asks + 5); row++) {
    // Or the rest of the line that asks, broken by a narrow window ("d >").
    const own = /^\s*[│┃]?\s*[>›❯⟩](?=\s|$)/.exec(lines[row]) ?? (row === asks + 1 && !sign ? /^[^>›❯⟩│┃]*[>›❯⟩](?=\s|$)/.exec(lines[row]) : null);
    const box = /^\s*[│┃](?=.*[│┃]\s*$)/.exec(lines[row]);
    if (own || box) return read(row, (own ?? box)![0].length, !own);
  }
  if (sign && !under) return read(asks, at + sign.index + 1);
  // "… paste the authorization code below:", and nothing around it (Antigravity).
  if (under && lines[asks + 1]) return read(asks + 1, 0, true);
  return null;
}

const TEXT = new RegExp(`[\\p{L}\\p{N}]|[${HIDDEN}]{2}`, 'u');
/** Whether something was typed into it: an example of its own ("Enter your API key...") asks for it, as the line above does; Antigravity's only names it. */
const filled = (f: Field | null) => !!f && !/^\s*authorization code(?:\.\.\.|…)$/.test(f.holds) && !INPUT.test(f.holds) && !INPUT_URL.test(f.holds) && TEXT.test(squeeze(f.holds));

/** Something stands in the sign-in's field that can be seen there. */
export const holdsText = (lines: string[]): boolean => filled(fieldOf(lines));

/** Whether a field that shows `is` holds `typed` and nothing else: all of it, a part where the field is short, the signs it's hidden behind, or a count. */
function alone(is: string, typed: string): boolean {
  const said = squeeze(typed);
  const [, hid, part, more] = new RegExp(`^([${HIDDEN}…]*)(.*?)(…?)$`, 'u').exec(is)!;
  if (is === said || is === `${said}_`) return true;
  // More signs than it has letters: something else is hidden there too.
  if (hid && !part) return hid.length <= typed.length;
  if (/^\[(\d+)(?:characters|chars)\]$/.exec(is)?.[1] === String(typed.length)) return true;
  return part.length >= (hid || more ? 1 : 4) && (said.endsWith(part) || said.startsWith(part));
}

/**
 * After `typed` went into the field of the screen `before`: whether the Enter that sends it still goes to that screen. It does
 * while no word is on it that wasn't there before, whatever it says: a request may be drawn in its place or under it, in any
 * words. And while the field's row says what it did, `typed` alone in it: behind an older one it would be sent as one with it.
 * What has no letters may move (a spinner, a clock). Rows may be gone, off the top of a small window or out of its bottom.
 */
export function takesStill(before: string[], now: string[], typed: string): boolean {
  const field = fieldOf(before);
  const words = (rows: string[]) => rows.filter(letters);
  const above = words(before.slice(0, field?.row ?? before.length));
  const below = words(field ? before.slice(field.row + 1) : []);
  const same = (a: string, b: string) => letters(a) === letters(b);
  // A field on a row of its own may hold digits alone, or the signs it hides them behind.
  const own = fieldOf(now)?.row;
  let rows = now.filter((l, i) => letters(l) || (i === own && TEXT.test(l)));
  if (!rows.length) return false;
  while (below.length && rows.length && same(below.at(-1)!, rows.at(-1)!)) (below.pop(), (rows = rows.slice(0, -1)));
  const gone = above.findIndex((_, o) => rows.length >= above.length - o && above.slice(o).every((l, i) => same(l, rows[i])));
  const stood = gone < 0 ? 0 : above.length - gone;
  // The field's row, over as many as its text needs now.
  const is = rows.slice(stood).map((l) => squeeze(unbox(l).replace(CURSOR, ''))).join('');
  // A long text may be all a small window has room for: its later part, everything else off the top.
  if (!stood && is.length > 20 && squeeze(typed).indexOf(is) > 0) return true;
  const head = letters(field?.head ?? '');
  // Something of the sign-in itself has to stand yet: a text alone could stand anywhere.
  if (!stood && !head) return false;
  let from = 0;
  const whole = squeeze(unbox(field?.head ?? ''));
  if (is.startsWith(whole)) from = whole.length;
  else for (let n = 0; n < head.length; from++) if (from >= is.length || (letters(is[from]) && is[from] !== head[n++])) return false;
  const behind = letters(field?.behind ?? '');
  const example = field && !filled(field) ? squeeze(field.holds) : '';
  // Where its text begins: at once, or behind a sign or two of the field's own.
  for (let at = from; at <= is.length; at++) {
    for (let end = is.length; end >= at; end--) {
      const [text, rest] = [is.slice(at, end), is.slice(end)];
      // Its hint, or as much of it as there is room for: cut, it says nothing new.
      if (!behind.startsWith(letters(rest))) continue;
      // A digit or a sign more is the text's own, going on.
      if (/^\p{N}/u.test(rest) && !/^\p{N}/u.test(field?.behind ?? '')) continue;
      if (text && HIDDEN.includes(text.at(-1)!) && rest[0] === text.at(-1)) continue;
      // Nothing in it that can be seen: then nothing else there may look like text either.
      if (text ? text === example || (!!typed && alone(text, typed)) : squeeze(field?.behind ?? '').includes(rest) || !TEXT.test(rest)) return true;
    }
    if (TEXT.test(is[at] ?? '') || HIDDEN.includes(is[at] ?? '-')) break;
  }
  return false;
}

/** The same screen, its field holding as many signs as `typed` has letters, or some of its letters: ah's own text and nobody else's. */
export const holdsOwn = (before: string[], now: string[], typed: string): boolean => {
  const signs = new RegExp(`^[${HIDDEN}]+$`).exec(squeeze(fieldOf(now)?.holds ?? ''));
  return takesStill(before, now, typed) && (!signs || signs[0].length === typed.length);
};

/** How a row of the sign-in's words above its field begins, as the window breaks it (`rows`): for tmux to look for as it types. */
export function rowAbove(lines: string[], rows: string[]): string | undefined {
  const field = fieldOf(lines)?.row ?? 0;
  for (const line of lines.slice(0, field).reverse()) {
    const row = rows.filter((r) => letters(r) && line.startsWith(r.trimEnd())).sort((a, b) => b.length - a.length)[0]?.trimEnd();
    if (row) return row;
  }
  return undefined;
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

/** What Claude Code (2.1.358) says under a request it draws over its box; a narrow window cuts it off anywhere ("Send or clear you…"). */
const ASKS_OVER_BOX = 'Send or clear your message to answer';
/**
 * A request is drawn over Claude Code's input box, not in its place: it came while words stood in
 * the box. It waits, and no key answers it until they're sent or cleared: one typed now goes into
 * the words, and Enter sends them.
 */
export function asksOverBox(tail: string[]): boolean {
  if (!inputBoxUp(tail)) return false;
  const lines = tail.filter((l) => l.trim());
  const foot = lines.findLastIndex((l) => RULE.test(l));
  const top = lines.slice(0, foot).findLastIndex((l) => BOX_TOP.test(l));
  const row = (lines[top - 1] ?? '').trim();
  const cut = /^(.{4,}?)\s*…$/.exec(row)?.[1];
  return row === ASKS_OVER_BOX || row.startsWith(`${ASKS_OVER_BOX} ·`) || (!!cut && (ASKS_OVER_BOX.startsWith(cut) || cut === ASKS_OVER_BOX));
}

/** What Claude Code's conversation ends with, over its box: a marked row (what was said, what runs, how long a turn took) or a tool's result. */
const TALK_ROW = /^(?:[●⏺•·∙*✢✳✶✻✽❯]\s|\s*⎿\s)/;
/** The row is this sentence, or its beginning where a narrow window cut it off ("dialog wai…"). */
const saysOrCut = (row: string, sentence: string) => row.includes(sentence) || (/^(.{4,}?)\s*…$/.test(row.trim()) && sentence.startsWith(row.trim().replace(/\s*…$/, '')));
/**
 * Claude Code asks nothing: its input box is up, drawn from edge to edge as only it draws, with nothing that waits over it. The
 * box alone is no proof: with words of yours in it a request stands over it ("Send or clear your message to answer", in a narrow
 * window "Send or clear you…"), and a view that lies over a request ("dialog waiting · Showing detailed transcript") may hold rows
 * that look like a box. So the row over it has to be one the conversation ends with: any other may be a request's last.
 */
export function asksNothing(tail: string[], width: number): boolean {
  const lines = tail.filter((l) => l.trim());
  const edge = (l: string | undefined) => !!l && l.length === width && BOX_TOP.test(l) && !/^\s/.test(l);
  const foot = lines.findLastIndex((l) => RULE.test(l));
  const top = lines.slice(0, Math.max(0, foot)).findLastIndex((l) => BOX_TOP.test(l));
  if (top < 1 || !edge(lines[foot]) || !edge(lines[top]) || !/^[❯!#]/.test(lines[top + 1]!) || !inputBoxUp(tail)) return false;
  return TALK_ROW.test(lines[top - 1]!) && !lines.slice(foot + 1).some((l) => saysOrCut(l, 'dialog waiting') || saysOrCut(l, 'Showing detailed transcript'));
}

/** What Claude Code draws over a draft too long for its box: "─── ↑ 2 more ───". */
const DRAFT_ABOVE = /^[─━]{2,}\s↑ \d+ more\b/;
/** Its upper rule with the session's name where that takes nearly all of a narrow window: " Fix the invoice page and what … ─". */
const NAMED_TOP = /^\s?\S.*\s[─━]+$/;
/**
 * Claude Code's box is on its screen, with a draft in it or none: over the last rule drawn from edge to edge, as only it draws
 * one. For a screen inputBoxUp can't tell: a status line of your own may hold a rule or numbered rows, a long draft shows no "❯",
 * a long name leaves no rule to know over it. For a screen reader it draws no rules: "$" and what you type, under its mode. That
 * nothing asks is for others to say: a request can stand over the box, or under it. `screen`: whole, its empty rows too.
 */
export function boxDrawn(screen: string[], width: number): boolean {
  const lines = screen.filter((l) => l.trim());
  const lid = (l: string) => l.length === width && /^▔+$/.test(l);
  const foot = lines.findLastIndex((l) => l.length === width && /^[─━]{3,}$/.test(l));
  if (foot >= 0 && lines.slice(foot + 1).some((l) => lid(l) || saysOrCut(l, 'dialog waiting') || saysOrCut(l, 'Showing detailed transcript'))) return false;
  // Nearest over it: a row of what's typed is set in by two.
  const top = lines.slice(0, Math.max(0, foot)).findLastIndex((l) => (l.length === width && /^[─━]+$/.test(l)) || DRAFT_ABOVE.test(l) || (NAMED_TOP.test(l) && !/^ {2}|^[❯!#]/.test(l)));
  if (top >= 0 && foot > top + 1 && (/^[❯!#](?:\s|$)/.test(lines[top + 1]!) || DRAFT_ABOVE.test(lines[top]!))) return true;
  // In a low window the draft runs past the last row, the lower rule with it.
  const over = lines.findLastIndex((l) => DRAFT_ABOVE.test(l));
  if (over > foot && screen.at(-1)?.trim() && over < lines.length - 1 && lines.slice(over + 1).every((l) => /^ {2}/.test(l))) return true;
  const typed = lines.findLastIndex((l) => /^\$(?:\s|$)/.test(l));
  return typed > foot && (typed === lines.length - 1 || lines.slice(Math.max(0, typed - 8), typed).some((l) => /\(shift\+tab to cycle\)/.test(l))) && !viewOpen(screen, width);
}

/**
 * Something of Claude Code's own lies open where its box was (/usage, /config, its transcript …), by what each of them shows
 * (2.1.358): the line over it, the way out at its foot, a search field, or where the window is too low for all of it, "↓".
 */
export function viewOpen(screen: string[], width: number): boolean {
  const lines = screen.filter((l) => l.trim());
  const end = lines.slice(-4);
  return lines.some((l) => l.length === width && /^▔+$/.test(l))
    || /\besc(?:ape)? to (?:close|go back|cancel|save and close)\b/i.test(end.map((l) => l.trim()).join(' '))
    || end.some((l) => saysOrCut(l, 'Showing detailed transcript') || /^\s*⌕\s/.test(l))
    || /\s↓$|^\s+↓ \d+ more$/.test(end.at(-1) ?? '');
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
  // Grok's plan to approve is told over its box and on its edge before the keys are drawn, or where they don't fit.
  if (lid >= 0 && (/· plan approval ─*╯\s*$/.test(lines[round]) || /^\s*\S Waiting for plan approval$/.test(lines[lid - 1] ?? ''))) return false;
  if (lid >= 0 && /^\s*│\s*[❯›>](?:\s|$)/.test(lines[lid + 1])) return quiet(round + 1);
  // OpenCode's: a bar down its side, closed below. Pi's: two rules, its status under them. Both draw what they ask in the same place.
  const picks = (from: number, to: number) => lines.slice(from, to).some((l) => POINTED.test(l) || PICK_KEYS.test(l) || /\besc\b/i.test(l));
  const bar = lines.findLastIndex((l) => /^\s*╹▀{8,}/.test(l));
  if (bar > 0 && /^\s*┃/.test(lines[bar - 1])) return !picks(lines.slice(0, bar).findLastIndex((l) => !/^\s*┃/.test(l)) + 1, bar) && quiet(bar + 1);
  const lower = lines.findLastIndex((l) => RULE.test(l));
  const upper = lines.slice(0, Math.max(lower, 0)).findLastIndex((l) => RULE.test(l));
  if (upper >= 0 && /%\/\d+/.test(lines.at(-1)!)) return !picks(upper + 1, lower) && quiet(lower + 1);
  // Crush's: "> …" over a row of colons. What it asks stands over the chat, with the box still under it.
  const colons = lines.findLastIndex((l) => /^\s*:::(?:\s|$)/.test(l));
  if (colons > 0 && lines.slice(0, colons).some((l) => /^\s*>\s/.test(l))) return !lines.slice(0, colons).some((l) => PICK_KEYS.test(l)) && quiet(colons + 1);
  // Qwen's: "> …" between two rules, the lower with its mode on it.
  const line = (l: string) => /^\s*─{8,}/.test(l);
  const low = lines.findLastIndex(line);
  const high = lines.slice(0, Math.max(low, 0)).findLastIndex(line);
  if (high >= 0 && low < lines.length - 1 && /^\s*>(?:\s|$)/.test(lines[high + 1]) && !lines.slice(high + 1, low).some((l) => PICK_KEYS.test(l) || LETTERED.test(l) || /\besc\b/i.test(l))) return quiet(low + 1);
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
  return !!p && !questionHalfDrawn(lines, p) && (menuFoot(lines) >= 0 || (lines.length - 1 - p.end <= 6 && PICKER_FOOT.test(foot) && !/\binterrupt\b/i.test(foot)));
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

/** A mark a list draws before each of its rows: "○ Keep them", "[ ] Notes". */
const MARKED = /^\s*[│┃|]?\s*(?:\w\s+)?(?:[○◯◉◎●]|\[[ xX✓✔*]\]|\([ xX*•●○◯]\))\s+\S/;
/** "1. Move them", "2) Keep them", "(k) Keep them", with a cursor before it or none. */
const LETTERED = /^\s*[│┃|]?\s*(?:[❯›>▸▶►➜➤→]\s*)?(?:\d{1,2}[.)]|[([][a-z\d]{1,2}[)\]]|[a-z]\))\s+\S/i;
/** A cursor before a row, and where the row's words begin. */
const POINTED = /^(\s*[│┃|]?\s*[❯›>▸▶►➜➤→]\s+)(?=\S)/;
/** A line to write on, with nothing on it. */
const EMPTY_FIELD = /^\s*(?:[│┃|]\s*)?[❯›>»$%#]\s*(?:[│┃|]\s*)?$/;
/** Under a prompt, no row to pick: its keys, its status ("model · 40 % left"), its folder. */
const UNDER_PROMPT = /[⏎↵⌃⇧⌥⌘]|\b(?:ctrl|shift|alt|cmd)[+-]|\b(?:esc|tab|enter)\b|\? for\b| · |^\s*[~/]/i;
/** The keys that pick a row, named under a list: "↑/↓ choose • enter confirm", "Enter to choose". */
const PICK_KEYS = /(?:↑\s*[/·]?\s*↓|↓\s*[/·]?\s*↑)\s*(?:to\s+)?(?:navigate|select|choose|move|pick)|\b(?:enter|return|space)\]?\s*(?:to\s+)?(?:select|choose|confirm|pick|toggle)\b/i;
/** A key named at a list, whatever it does there: "[space] pick  [q] leave". */
const LIST_KEY = /\b(?:enter|return|esc|escape|space)\b|[↑↓⏎↵]/i;
const YES_NO = /[([]\s*y(?:es)?\s*\/\s*no?\b[^)\]]*[)\]]\s*[:?]?\s*$/i;

/**
 * Something at the end of an agent's screen that may be a list to pick from, or a yes or no, and no box to write in
 * to be seen: whether what's typed now is a message or an answer can't be told. For what no other reader here knows
 * (another agent's list, its next version's). Numbers or marks alone ask nothing, many an answer ends in them: it takes
 * a cursor on a row, or the keys to pick one. `lines`: with the empty ones, since a list's rows stand together.
 */
export function mayBeAsking(lines: string[]): boolean {
  const shown = lines.filter((l) => l.trim());
  if (!shown.length || ownBoxUp(shown) || shown.slice(-4).some((l) => EMPTY_FIELD.test(l))) return false;
  if (shown.slice(-2).some((l) => YES_NO.test(l))) return true;
  if (shown.slice(-4).some((l) => PICK_KEYS.test(l))) return true;
  // Under a list stand its keys, seldom more than a few lines.
  const from = lines.lastIndexOf(shown.at(-9) ?? shown[0]!);
  const near = lines.slice(from);
  const listed = (l: string) => MARKED.test(l) || LETTERED.test(l);
  return near.some((l, i) => {
    const next = near[i + 1] ?? '';
    // Its keys right under it. Past anything else they're a prompt's ("⏎ send").
    if (listed(l) && !listed(next)) {
      const under = near.slice(i + 1).find((o) => o.trim());
      if (under && !POINTED.test(under) && LIST_KEY.test(under) && listed(near[i - 1] ?? '')) return true;
    }
    const words = POINTED.exec(l)?.[1]!.length;
    return words !== undefined && [next, near[i - 1] ?? ''].some((o) => o.search(/\S/) === words && !UNDER_PROMPT.test(o));
  });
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

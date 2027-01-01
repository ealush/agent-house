// What a session may be called. A name says whose words something is (a message's sender, an alert, a
// question in the Inbox), so none may read as Agent House's, yours, nobody's, or a session's id: not in other
// letters that look the same, and not written backwards behind a mark that turns the line round.
import { DomainError } from './errors.ts';
import { SENDER_UNKNOWN } from './envelope.ts';

/** Letters of other alphabets drawn as these Latin ones, small and capital: only those the names below and an id are made of. */
const ALIKE: Record<string, string> = Object.fromEntries(
  Object.entries({
    a: 'аАαΑɑАᴀ', g: 'ɡցԌ', e: 'еЕεΕҽєᴇ', n: 'ոպΝᴎɴ', t: 'тТτΤᴛ', h: 'һНΗհʜнԋ', o: 'оОοΟօՕσ0ᴏ〇', u: 'υսʋцᴜ', s: 'ѕЅʂꜱՏ',
    m: 'мМΜᴍ', r: 'гᴦʀ', d: 'ԁժɗᴅ', k: 'кКκΚᴋ', w: 'ԝωѡᴡ', y: 'уУγΥүҮʏ',
    b: 'ВвΒЬʙ', c: 'сСϲϹᴄ', f: 'ϝҒꜰ', i: 'іІιΙıɪӏӀ',
  }).flatMap(([latin, others]) => [...others].map((c) => [c, latin])),
);
/** Marks that turn the direction of what follows them. */
const TURNS = /[\u200f\u061c\u202b\u202d\u202e\u2066-\u2069]/;

/** A name's words as an eye takes them: no case, accents, marks or look-alikes. */
const wordsSeen = (name: string): string[] =>
  [...name.normalize('NFKC')].map((c) => ALIKE[c] ?? c).join('').normalize('NFKD').replace(/[\p{M}\p{Cf}\u115f\u1160\u3164\uffa0]/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const seen = (name: string): string => wordsSeen(name).join('');
export const senderNameKey = seen;

/** Drawn as a session's id (`Registry.newId`, 8 of 0-9a-f): o, i and l pass for digits beside a real one. A date isn't one. */
const drawnAsId = (word: string): boolean =>
  /^[0-9a-foil]{8}$/.test(word) && (/\d/.test(word) || !/[oil]/.test(word)) && !/^(?:19|2[o0])\d\d(?:[o0][1-9]|1[o0-2])(?:[o0][1-9]|[12][\do]|3[o01])$/.test(word);
/** It starts as a session told by its id does: "session 19e31447", or the id alone. */
function readsAsId(words: string[]): boolean {
  const rest = words.join(' ').replace(/^(?:(?:session|agent|worker|chief|supervisor|your|the) ?)+/, '').split(' ');
  return drawnAsId(rest[0]!) || drawnAsId(rest.join(''));
}

const TAKEN = new Set(['Agent House', 'ah', SENDER_UNKNOWN, 'You', 'User', 'Owner', 'Me', 'Your user', 'The user', 'Your owner', 'The owner'].map(seen));
/** Digits that pass for letters ("Agent Hou5e"). Not in two or three letters: "M3" and "4h" are names. */
const LETTERS: Record<string, string> = { 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };
const taken = (words: string[]): boolean => {
  const name = words.join('');
  return TAKEN.has(name) || (name.length > 3 && TAKEN.has(name.replace(/[13457]/g, (d) => LETTERS[d]!)));
};
/** What a name says first, before a bracket, a dot or a dash sets the rest off: "You (iPhone)" is You's, "You are here" isn't. */
const opening = (name: string): string => /^[^\p{L}\p{N}]*(.+?)(?:\s*[([{:;,|·•–—@]|\s+[-/~]\s)/u.exec(name.normalize('NFKC'))?.[1] ?? name;

/** It reads as Agent House's, as yours, as nobody's, or as the id of a session, whichever one's. `yours`: you gave it, and may say what it's about ("ah: fix hooks"). */
export function posesAs(name: string, yours = false): boolean {
  const poses = (words: string[]) => taken(words) || readsAsId(words);
  const words = wordsSeen(name);
  return poses(words) || (!yours && taken(wordsSeen(opening(name)))) || seen(name).startsWith(seen(SENDER_UNKNOWN)) || (TURNS.test(name) && poses(words.map((w) => [...w].reverse().join('')).reverse()));
}

/** Its beginning, at most `max` long, cut between characters as they're drawn: never inside an emoji. */
export function clipped(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (const { segment, index } of new Intl.Segmenter().segment(text.slice(0, max + 64))) {
    if (index + segment.length > max) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}

const LONGEST = 60;
/** One line of a title that can't end a quote or a tag around it, cut where a title still is one. */
export function titleLine(title: string): string {
  const line = title.replace(/["“”„‟«»〝〞＂<>‹›＜＞]/g, '').replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim();
  const letters = [...line];
  return letters.length > LONGEST ? `${letters.slice(0, LONGEST - 1).join('').trimEnd()}…` : line;
}

/** A session's title where it says who something is from: an agent titles its own conversation, so one that poses, or says nothing, is told by its id. */
export function titleAsSender(title: string | null | undefined, uid: string): string {
  const line = titleLine(title ?? '');
  return !line || posesAs(title!) || posesAs(line) ? `session ${uid}` : line;
}

/** The same among `others` (id and title each): one that another session has too, to the eye, has its id beside it. */
export function titleAmong(title: string | null | undefined, uid: string, others: Iterable<readonly [string, string | null | undefined]>): string {
  const line = titleAsSender(title, uid);
  const own = seen(line);
  if (own) for (const [id, its] of others) if (id !== uid && its && seen(titleLine(its)) === own) return `${line} (${uid})`;
  return line;
}

/** Where that title (`titleAsSender`) stands alone, as an alert's, it says it's a session's: once, when it's told by its id. */
export const asSession = (title: string, uid: string): string => (title === `session ${uid}` ? `Session ${uid}` : `Session ${title}`);

/** The same inside a sentence of ah's own ("rolled back by …"): in quotes it can't close, its id beside it. */
export function namedSession(title: string | null | undefined, uid: string): string {
  const line = titleAsSender(title, uid);
  return line === `session ${uid}` ? line : `session "${line}" (${uid})`;
}

/** A session's name as asked for, by you or by anyone: one line, and nobody else's. '' when there's none. */
export function sessionName(v: unknown, field: string, yours = false): string {
  if (typeof v !== 'string') throw new DomainError(400, `invalid ${field}`);
  if (v.length > 80) throw new DomainError(400, `${field} too long: ${v.length} characters, at most 80`, 'too_long');
  const name = v.trim();
  if (/[\p{Cc}\u2028\u2029]/u.test(name)) throw new DomainError(400, `${field} is one line of text`, 'invalid_name');
  if (posesAs(name, yours)) throw new DomainError(400, `a session can't be called "${name.replace(/\p{Cf}/gu, '')}": it would read as someone else's word`, 'invalid_name');
  return name;
}

/** Marks that say "verified" beside a name: a claimed name or icon may not carry one. */
const VERIFIED = /[\u2705\u2611\u2714\u{1F512}\u{1F510}\u{1F6E1}\u{1F451}]/u;

/** A name a sender without a session says is its own: one line, at most 40 characters, nobody else's to the eye. */
export function claimedName(v: unknown, sessions: Iterable<readonly [string, string | null | undefined]> = []): string {
  if (typeof v !== 'string') throw new DomainError(400, 'invalid from', 'invalid_sender');
  const name = titleLine(v);
  if (!name) throw new DomainError(400, 'from says a name, or is left out', 'invalid_sender');
  if ([...name].length > 40) throw new DomainError(400, `from is at most 40 characters`, 'invalid_sender');
  if (VERIFIED.test(v)) throw new DomainError(400, `a sender can't say it is "${name}": a mark beside it would read as verified`, 'invalid_sender');
  if (/\p{M}{3,}/u.test(v)) throw new DomainError(400, 'from carries no tower of combining marks: at most two in a row', 'invalid_sender');
  if (posesAs(v) || posesAs(name)) throw new DomainError(400, `a sender can't say it is "${name}": that would read as someone else's word`, 'invalid_sender');
  const own = seen(name);
  for (const [id, title] of sessions) if (own === seen(id) || (title && own === seen(titleLine(title)))) throw new DomainError(400, `a sender can't say it is "${name}": a session here is called that`, 'invalid_sender');
  return name;
}

/** One emoji, exactly as emoji are drawn (RGI): no combining tower, no endless ZWJ chain, no verified mark. */
export function claimedIcon(v: unknown): string {
  if (typeof v !== 'string') throw new DomainError(400, 'invalid icon', 'invalid_sender');
  const icon = v.trim();
  // Exactly /^\p{RGI_Emoji}$/v; the constructor, as tsc's target predates the v flag.
  if (VERIFIED.test(icon)) throw new DomainError(400, 'icon may not be a mark that reads as verified', 'invalid_sender');
  if (!new RegExp('^\\p{RGI_Emoji}$', 'v').test(icon)) throw new DomainError(400, 'icon is exactly one emoji', 'invalid_sender');
  return icon;
}

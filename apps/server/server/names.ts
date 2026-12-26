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
  [...name.normalize('NFKC')].map((c) => ALIKE[c] ?? c).join('').normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const seen = (name: string): string => wordsSeen(name).join('');

/** Drawn as a session's id (`Registry.newId`, 8 of 0-9a-f): o, i and l pass for digits beside a real one. A date isn't one. */
const drawnAsId = (word: string): boolean =>
  /^[0-9a-foil]{8}$/.test(word) && (/\d/.test(word) || !/[oil]/.test(word)) && !/^(?:19|2[o0])\d\d(?:[o0][1-9]|1[o0-2])(?:[o0][1-9]|[12][\do]|3[o01])$/.test(word);
/** It starts as a session told by its id does: "session 19e31447", or the id alone. */
function readsAsId(words: string[]): boolean {
  const rest = words.join(' ').replace(/^(?:session ?)+/, '').split(' ');
  return drawnAsId(rest[0]!) || drawnAsId(rest.join(''));
}

const TAKEN = new Set(['Agent House', 'ah', SENDER_UNKNOWN, 'You', 'User', 'Owner', 'Me'].map(seen));

/** It reads as Agent House's, as yours, as nobody's, or as the id of a session, whichever one's. */
export function posesAs(name: string): boolean {
  const poses = (words: string[]) => TAKEN.has(words.join('')) || readsAsId(words);
  const words = wordsSeen(name);
  return poses(words) || (TURNS.test(name) && poses(words.map((w) => [...w].reverse().join('')).reverse()));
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

/** Where that title (`titleAsSender`) stands alone, as an alert's, it says it's a session's: once, when it's told by its id. */
export const asSession = (title: string, uid: string): string => (title === `session ${uid}` ? `Session ${uid}` : `Session ${title}`);

/** The same inside a sentence of ah's own ("rolled back by …"): in quotes it can't close, its id beside it. */
export function namedSession(title: string | null | undefined, uid: string): string {
  const line = titleAsSender(title, uid);
  return line === `session ${uid}` ? line : `session "${line}" (${uid})`;
}

/** A session's name as asked for: one line, and nobody else's. '' when there's none. */
export function sessionName(v: unknown, field: string): string {
  if (typeof v !== 'string') throw new DomainError(400, `invalid ${field}`);
  if (v.length > 80) throw new DomainError(400, `${field} too long: ${v.length} characters, at most 80`, 'too_long');
  const name = v.trim();
  if (/[\p{Cc}\u2028\u2029]/u.test(name)) throw new DomainError(400, `${field} is one line of text`, 'invalid_name');
  if (posesAs(name)) throw new DomainError(400, `a session can't be called "${name.replace(/\p{Cf}/gu, '')}": it would read as someone else's word`, 'invalid_name');
  return name;
}

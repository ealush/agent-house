// What a session may be called. A name says whose words something is (a message's sender, an alert, a
// question in the Inbox), so none may read as Agent House's, yours, or as nobody's: not in other
// letters that look the same, and not written backwards behind a mark that turns the line round.
import { HttpError, str } from './http.ts';
import { SENDER_UNKNOWN } from './envelope.ts';

/** Letters of other alphabets drawn as these Latin ones, small and capital: only those the names below are made of. */
const ALIKE: Record<string, string> = Object.fromEntries(
  Object.entries({
    a: 'аАαΑɑАᴀ', g: 'ɡցԌ', e: 'еЕεΕҽєᴇ', n: 'ոպΝᴎɴ', t: 'тТτΤᴛ', h: 'һНΗհʜнԋ', o: 'оОοΟօՕσ0ᴏ〇', u: 'υսʋцᴜ', s: 'ѕЅʂꜱՏ',
    r: 'гᴦʀ', d: 'ԁժɗᴅ', k: 'кКκΚᴋ', w: 'ԝωѡᴡ', y: 'уУγΥүҮʏ',
  }).flatMap(([latin, others]) => [...others].map((c) => [c, latin])),
);
/** Marks that turn the direction of what follows them. */
const TURNS = /[\u200f\u061c\u202b\u202d\u202e\u2066-\u2069]/;

/** A name's letters as an eye takes them: no case, accents, spaces, marks or look-alikes. */
const seen = (name: string): string =>
  [...name.normalize('NFKC')].map((c) => ALIKE[c] ?? c).join('').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const TAKEN = new Set(['Agent House', SENDER_UNKNOWN, 'You', 'User'].map(seen));

/** It reads as Agent House's, as yours, or as nobody's. */
export function posesAs(name: string): boolean {
  const read = seen(name);
  return TAKEN.has(read) || (TURNS.test(name) && TAKEN.has([...read].reverse().join('')));
}

/** A session's title where it says who something is from: an agent titles its own conversation, so one that poses is told by its id. */
export const titleAsSender = (title: string, uid: string): string => (posesAs(title) ? `session ${uid}` : title);

/** A session's name as asked for: one line, and nobody else's. '' when there's none. */
export function sessionName(v: unknown, field: string): string {
  const name = str(v, field, 80).trim();
  if (/[\p{Cc}\u2028\u2029]/u.test(name)) throw new HttpError(400, `${field} is one line of text`, 'invalid_name');
  if (posesAs(name)) throw new HttpError(400, `a session can't be called "${name.replace(/\p{Cf}/gu, '')}": it would read as someone else's word`, 'invalid_name');
  return name;
}

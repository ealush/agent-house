// A claimed sender's picture, chosen by this host: a sender without a session may say what
// kind of agent it is (`type`) and what it's doing (`intent`), and the host resolves that to
// one of its own pictures (`avatar`, a path on this host). Clients render whatever path the
// host sends and know no list of types, so a new type or intent is a server change alone:
// add the picture under assets/avatars and its name here. The claim is still only said,
// never checked: it opens nothing, and "name not verified" stands beside it as before.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DomainError } from './errors.ts';

export const AVATAR_TYPES = ['muse', 'grokbot', 'duet', 'dots', 'instinct', 'hermes', 'openclaw'] as const;
export const AVATAR_INTENTS = ['idle', 'question', 'panic', 'notice', 'working', 'done', 'error', 'sleeping'] as const;

/** What kind of agent a sender says it is: one this host has pictures for, or refused plainly. */
export function claimedType(v: unknown): string {
  const type = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!(AVATAR_TYPES as readonly string[]).includes(type))
    throw new DomainError(400, `type is one of ${AVATAR_TYPES.join(', ')} (or left out, with an icon of its own)`, 'invalid_sender');
  return type;
}

/** What it's doing, as a picture: one this host has, or refused plainly. */
export function claimedIntent(v: unknown): string {
  const intent = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!(AVATAR_INTENTS as readonly string[]).includes(intent))
    throw new DomainError(400, `intent is one of ${AVATAR_INTENTS.join(', ')}`, 'invalid_sender');
  return intent;
}

/** The picture for a type and intent, as a path on this host. Versioned: its bytes never change. */
export const avatarPath = (type: string, intent = 'idle'): string => `/api/avatars/v1/${type}-${intent}.png`;

const FILE = new RegExp(`^(${AVATAR_TYPES.join('|')})-(${AVATAR_INTENTS.join('|')})\\.png$`);
const DIR = fileURLToPath(new URL('../assets/avatars/', import.meta.url));

/** The picture's bytes, or null where the name is none of this host's. */
export async function avatarBytes(file: string): Promise<Buffer | null> {
  if (!FILE.test(file)) return null;
  try {
    return await readFile(`${DIR}${file}`);
  } catch {
    return null;
  }
}

// Unsent composer text, per session, kept on the host: start a message on the
// phone and finish it at the desk, or reload without losing it. Drafts change
// at typing speed, so they live in memory with a small owner-only file of their own,
// not in the session registry (which rewrites every record per flush).
import { readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { MESSAGE_MAX } from './http.ts';
import { plain } from './replies.ts';
import { Owned, unescaped } from './uploadReferences.ts';

/**
 * A chip the draft's box held over its words (a quoted reply, a reused prompt, a long paste),
 * in order: the text begins with what each sends, so a client that draws chips can put them
 * back, and one that doesn't still has the whole message (`draftParts`).
 */
export type DraftPart = { kind: 'quote' | 'reuse' | 'paste'; body: string; source?: string };
/**
 * Who put the words in the box, as ah knows them, never as they say. `you`: a person signed in, on
 * `device`; `here` on the way out, when that's the sign-in asking. `unknown`: nobody ah can name (a
 * session that names itself is refused). Not there: sign-in is off, or it's from before ah kept this.
 */
export type DraftBy = { kind: 'you'; here?: true } | { kind: 'unknown' };
/** `device`: for a client from before `by`, whose line is "Continued from <device>": whoever it is, by the name ah has for them. */
export type Draft = { text: string; at: number; device: string; client: string; parts?: DraftPart[]; by?: DraftBy };
/** Who a PUT is from: `signin` is the person's own, kept so the same one isn't told of itself. */
export type DraftWriter = { by: DraftBy; name: string; signin?: string } | null;
type Kept = Draft & { said?: string; signin?: string };
const named = (name: string) => name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40);

const PART_KINDS = new Set(['quote', 'reuse', 'paste']);
const PARTS_MAX = 20;

/** A PUT's `parts`, kept only as far as they make sense: none at all is no `parts`. */
export function draftParts(raw: unknown): DraftPart[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parts: DraftPart[] = [];
  for (const part of raw.slice(0, PARTS_MAX)) {
    if (!part || typeof part !== 'object') continue;
    const { kind, body, source } = part as Record<string, unknown>;
    if (typeof kind !== 'string' || !PART_KINDS.has(kind) || typeof body !== 'string' || !body.trim()) continue;
    parts.push({ kind: kind as DraftPart['kind'], body: body.slice(0, MESSAGE_MAX), ...(typeof source === 'string' && source.trim() ? { source: source.slice(0, 80) } : {}) });
  }
  return parts.length ? parts : undefined;
}

const FILE = join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'ah', 'drafts.json');
/** A draft nobody touched for this long is dropped at start. */
const KEEP_MS = 14 * 86400_000;

export class Drafts {
  private map = new Map<string, Kept>();
  private writing: Promise<unknown> = Promise.resolve(true);
  private next: Promise<boolean> | null = null;
  private file: string;
  /**
   * The raw text of drafts files that couldn't be read as drafts and were moved aside (`drafts.json.damaged-<time>`),
   * for as long as a draft in them would have been kept: Clear still spares the files they name.
   */
  private aside: string[] = [];
  /** A file of drafts that can't be read at all, and why: until it can, Clear deletes nothing. */
  private unreadable: string | null = null;

  constructor(file = FILE) {
    this.file = file;
    let raw: string | null = null;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.moveAside();
    }
    if (raw?.trim()) {
      let rows: unknown = null;
      try {
        rows = JSON.parse(raw);
      } catch {}
      if (!rows || typeof rows !== 'object' || Array.isArray(rows)) this.moveAside();
      else {
        // A row that makes no sense is left out, not the file: the other drafts are as good as ever.
        const cutoff = Date.now() - KEEP_MS;
        for (const [uid, d] of Object.entries(rows as Record<string, Kept>)) if (d && typeof d.text === 'string' && typeof d.at === 'number' && d.at > cutoff) this.map.set(uid, d);
      }
    }
    this.readAside();
  }

  /**
   * A file that is no drafts is kept as it was under another name, never written over: whoever wants it back
   * finds it, and drafts go on being saved meanwhile.
   */
  private moveAside(): void {
    const aside = `${this.file}.damaged-${Date.now()}`;
    try {
      renameSync(this.file, aside);
      console.error(`${this.file} couldn't be read as drafts: it's kept as ${aside}, and drafts start afresh`);
    } catch (err) {
      console.error(`${this.file} couldn't be read as drafts, nor moved aside:`, err);
    }
  }

  private readAside(): void {
    const dir = dirname(this.file);
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {}
    for (const name of names) {
      if (!name.startsWith(`${basename(this.file)}.damaged-`)) continue;
      const path = join(dir, name);
      try {
        if (statSync(path).mtimeMs < Date.now() - KEEP_MS) continue;
        const raw = readFileSync(path, 'utf8');
        this.aside.push(raw);
        if (unescaped(raw) !== raw) this.aside.push(unescaped(raw));
      } catch (err) {
        this.unreadable = `${path} could not be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`;
      }
    }
  }

  /** `signin`: the one asking, if it's a person's. Its own draft names the device as its page did, which an older page compares. */
  get(uid: string, signin?: string): Draft | null {
    const kept = this.map.get(uid);
    if (!kept) return null;
    const { said, signin: by, ...draft } = kept;
    return by && by === signin ? { ...draft, device: said ?? draft.device, by: { kind: 'you', here: true } } : draft;
  }

  /**
   * The draft a save would write over without its writer having seen it: another window's, and not the one the
   * words were written over (`over`, its `at`; null for none). The same words are no loss, nor its own earlier ones.
   */
  unseen(uid: string, over: number | null, text: string, client: string, signin?: string): Draft | null {
    const d = this.map.get(uid);
    return d && d.at !== over && d.client !== client.slice(0, 40) && d.text !== text ? this.get(uid, signin) : null;
  }

  /** Words in the box that may be a person's: all but those ah knew no name for. One from before it kept that counts as yours. */
  yours(uid: string): boolean {
    const kept = this.map.get(uid);
    return !!kept && kept.by?.kind !== 'unknown';
  }

  /**
   * Every unsent box, including ones addressed to a discovered conversation rather than a registry uid. Each is its
   * session's own (`titleOf`: the name it goes by): a draft about the whole upload folder keeps all of it.
   */
  uploadContent(titleOf: (uid: string) => string = () => ''): unknown[] {
    if (this.unreadable) throw new Error(`Clear stopped: ${this.unreadable}. Nothing was deleted.`);
    // What was set aside is read for the files it names only: nobody will send it as it stands.
    return [...[...this.map].map(([uid, draft]) => new Owned({ kind: 'draft', title: titleOf(uid) }, [draft])), ...this.aside];
  }

  /** What lists show of it (`WindowView.draft`): its words plain and clipped, as a last message is. */
  preview(uid: string): { text: string; at: number } | null {
    const d = this.map.get(uid);
    const text = d ? plain(d.text) : '';
    return d && text ? { text, at: d.at } : null;
  }

  /** In memory: `save` puts it on disk. Its `at` is another each time: a save names the one it's over by it. Blank text clears the draft. Saved without `parts` (a client with no chips), it has none. */
  set(uid: string, text: string, device: string, client: string, parts?: DraftPart[], writer: DraftWriter = null): Draft | null {
    if (!text.trim()) this.map.delete(uid);
    else {
      const said = device.replace(/[^\w .-]/g, '').slice(0, 24) || 'browser';
      this.map.set(uid, {
        text: text.slice(0, MESSAGE_MAX), at: Math.max(Date.now(), (this.map.get(uid)?.at ?? 0) + 1), device: writer ? named(writer.name) || 'another device' : said, client: client.slice(0, 40),
        ...(parts ? { parts } : {}), ...(writer ? { by: writer.by } : {}), ...(writer?.signin ? { said, signin: writer.signin } : {}),
      });
    }
    return this.get(uid, writer?.signin);
  }

  /**
   * A session that goes on under a new id (a relaunch) takes its draft along. One already written there in the
   * seconds the relaunch took stays (but nobody's doesn't take the place of yours), and the old one is then out of reach: reads of the old id go to the new.
   */
  async rekey(oldUid: string, newUid: string): Promise<void> {
    const d = this.map.get(oldUid);
    if (!d || (this.map.has(newUid) && !(this.yours(oldUid) && !this.yours(newUid)))) return;
    this.map.delete(oldUid);
    // Later than the one it takes the place of, so a page that has read that one reads this too.
    this.map.set(newUid, { ...d, at: Math.max(d.at, (this.map.get(newUid)?.at ?? 0) + 1) });
    await this.save();
  }

  /**
   * On disk, with every change made before this was asked: only then is a draft said to be saved, as the
   * device that wrote it lets go of its own copy. False when the disk didn't take it. One write at a time;
   * those asked meanwhile share the next one. Written beside the file, then put in its place, so a host
   * that dies in the middle leaves the last whole one.
   */
  save(): Promise<boolean> {
    this.next ??= this.writing.then(() => {
      this.next = null;
      return this.write();
    });
    this.writing = this.next;
    return this.next;
  }

  private async write(): Promise<boolean> {
    const part = `${this.file}.${process.pid}.part`;
    try {
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      await writeFile(part, JSON.stringify(Object.fromEntries(this.map)), { mode: 0o600, flush: true });
      await rename(part, this.file);
      return true;
    } catch (err) {
      console.error(`writing ${this.file} failed:`, err);
      await rm(part, { force: true }).catch(() => {});
      return false;
    }
  }
}

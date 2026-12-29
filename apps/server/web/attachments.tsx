// Files going into a message: picked, pasted or dropped, they upload to the host at
// once and wait as tiles (a thumbnail for an image), not as paths in the text. In a
// session's composer each is also a chip where it was put ("@paste.png", its token),
// and sending puts its path in that place; one with no token in the text (New
// dialog's, or its chip deleted as text) goes in front of the message.
import { flushSync } from 'react-dom';
import { showError } from './ask.tsx';
import { onHost, type HostApi } from './api.ts';
import type { Upload } from './uploads.ts';
import { withoutFile, type Attachment } from './attachmentText.ts';
import { toast } from './toast.tsx';

export { attachmentChips, follow, namesIn, withAttachments, withoutFile, type Attachment } from './attachmentText.ts';

/** Changes the list the tiles are in. `refused`: the one that goes because it couldn't be put there; its chip goes too. */
export type EditAttachments = (edit: (list: Attachment[]) => Attachment[], refused?: number) => void;

/** A refused file's chip out of the box you may be writing in: what you've selected, or your caret, stays where it is, and so does the keyboard. */
export function loseChip(file: Attachment | undefined, box: HTMLTextAreaElement, set: (text: string) => void): void {
  const { selectionStart, selectionEnd } = box;
  const next = withoutFile(file, box.value);
  if (!next) return;
  flushSync(() => set(next.text));
  // Safari takes the keyboard to a box whose selection is set.
  if (document.activeElement === box) box.setSelectionRange(next.still(selectionStart), next.still(selectionEnd));
}

let attachmentId = 0;

/** Each running upload, by attachment: a send that waits on it (Send pressed mid-upload). */
const running = new Map<number, Promise<string>>();
/** How far each running upload is, and who's watching. */
const progress = new Map<number, number>();
const watchers = new Set<() => void>();

/** The upload of a tile still on its way: its path once it lands, or its failure. */
export const uploadOf = (id: number) => running.get(id);

/** Told the mean of these uploads' progress as it moves (whole percents); returns the stop. */
export function watchUploads(ids: number[], told: (fraction: number) => void): () => void {
  let last = -1;
  const check = () => {
    const mean = ids.reduce((n, id) => n + (progress.get(id) ?? 1), 0) / Math.max(1, ids.length);
    const pct = Math.floor(mean * 100);
    if (pct !== last) told((last = pct) / 100);
  };
  watchers.add(check);
  check();
  return () => void watchers.delete(check);
}

/** A small data: URL of an image, for its tile. The CSP allows data: images but not blob:. */
export async function thumbnail(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 192 / Math.min(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/png');
}

/** Puts one file on the client's machine, its tile following along. A tile whose upload fails goes, and says so. */
async function put(client: Pick<HostApi, 'upload'>, { id, name }: Pick<Attachment, 'id' | 'name'>, file: () => File | Promise<File>, edit: EditAttachments): Promise<void> {
  // Sent to another machine meanwhile, it's that upload's to follow (`moveAttachments`).
  let upload: Promise<string>;
  const mine = () => running.get(id) === upload;
  const set = (patch: Partial<Attachment>) => mine() && edit((l) => l.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  let shown = 0;
  const send = (f: File) =>
    client.upload(f, (fraction) => {
      if (!mine()) return;
      progress.set(id, fraction);
      for (const w of watchers) w();
      // Its tile's ring, a whole percent at a time.
      const pct = Math.floor(fraction * 100);
      if (pct !== shown) set({ progress: (shown = pct) / 100 });
    });
  const got = file();
  upload = got instanceof File ? send(got) : got.then(send);
  progress.set(id, 0);
  running.set(id, upload);
  // A send waiting on it hears of a failure through its own copy of the promise.
  upload.catch(() => {});
  try {
    set({ path: await upload });
  } catch (e) {
    if (!mine()) return;
    edit((l) => l.filter((x) => x.id !== id), id);
    showError(e, `Couldn't attach ${name}`);
  } finally {
    if (mine()) {
      running.delete(id);
      progress.set(id, 1);
      for (const w of watchers) w();
      progress.delete(id);
    }
  }
}

/** Tiles for `files` at once, from the local files, and their uploads to the host behind them. */
export async function uploadAttachments(client: Pick<HostApi, 'upload' | 'machine'>, files: File[], edit: EditAttachments, place?: (added: Attachment[]) => void): Promise<void> {
  const added: Attachment[] = files.map((f) => ({ id: ++attachmentId, name: f.name || 'paste', image: f.type.startsWith('image/'), on: client.machine, file: f }));
  // Given their tokens and put in the text (the composer), before the tiles show.
  place?.(added);
  edit((l) => [...l, ...added]);
  await Promise.all(
    added.map((a) => {
      if (a.image) thumbnail(a.file!).then((src) => edit((l) => l.map((x) => (x.id === a.id ? { ...x, src } : x))), () => {});
      return put(client, a, () => a.file!, edit);
    }),
  );
}

/** A file already on a machine, to put on another. */
export async function fetched(from: Pick<HostApi, 'fs'>, path: string, name: string): Promise<File> {
  const res = await fetch(from.fs.url(path));
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `${res.status}`);
  return new File([await res.blob()], name);
}

/**
 * The message goes to a session on another machine now, whose agent can't read what's on the first:
 * each file is put on that one too, under the same tile and chip.
 */
export function moveAttachments(client: HostApi, files: Attachment[], edit: EditAttachments): void {
  const moved = files.filter((f) => (f.on ?? '') !== client.machine);
  if (!moved.length) return;
  for (const f of moved) {
    // Still on its way to the last one, it's where it came from.
    const from = f.path ? { on: f.on ?? '', path: f.path } : f.from;
    const set = (patch: Partial<Attachment>) => edit((l) => l.map((x) => (x.id === f.id ? { ...x, on: client.machine, from, ...patch } : x)));
    if (from?.on === client.machine) {
      running.delete(f.id);
      progress.delete(f.id);
      set({ path: from.path, progress: undefined });
      continue;
    }
    set({ path: undefined, progress: 0 });
    void put(client, f, () => f.file ?? fetched(onHost(client, from!.on), from!.path, f.name), edit);
  }
}

/** Tiles again for uploads a message already carries (Edit on a queued one), with their tokens. `on`: the machine they're on. */
export function uploadedAttachments(uploads: (Upload & { token?: string })[], client: Pick<HostApi, 'fs' | 'machine'>, on = client.machine): Attachment[] {
  // On a machine whose files this ah can't show, a picture is its name.
  const seen = on === client.machine;
  return uploads.map((u) => ({ id: ++attachmentId, name: u.name, image: u.image && seen, path: u.path, token: u.token, on, src: u.image && seen ? client.fs.url(u.path) : undefined }));
}

/** Words back without the files that were still uploading when their page went: said which, and no chip left naming nothing. */
export function withoutLost(text: string, lost?: string[]): string {
  if (!lost?.length) return text;
  // Not in the middle of drawing the box that asks.
  queueMicrotask(() => toast({ text: `${lost.length === 1 ? `${lost[0]} wasn't` : `${lost.join(', ')} weren't`} uploaded. Attach ${lost.length === 1 ? 'it' : 'them'} again.`, tone: 'error' }));
  return lost.reduce((t, name) => t.replace(`@${name} `, '').replace(`@${name}`, ''), text);
}

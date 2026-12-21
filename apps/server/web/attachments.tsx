// Files going into a message: picked, pasted or dropped, they upload to the host at
// once and wait as tiles (a thumbnail for an image), not as paths in the text. In a
// session's composer each is also a chip where it was put ("@paste.png", its token),
// and sending puts its path in that place; one with no token in the text (New
// dialog's, or its chip deleted as text) goes in front of the message.
import { memo } from 'react';
import { showError } from './ask.tsx';
import { Icon } from './icons.tsx';
import { onHost, shellQuote, type HostApi } from './api.ts';
import { splitUploads, type Upload } from './uploads.ts';
import type { Attachment } from './attachmentText.ts';

export { attachmentChips, withAttachments, type Attachment } from './attachmentText.ts';

/** Changes the list the tiles are in. */
export type EditAttachments = (edit: (list: Attachment[]) => Attachment[]) => void;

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
    edit((l) => l.filter((x) => x.id !== id));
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
async function fetched(from: Pick<HostApi, 'fs'>, path: string, name: string): Promise<File> {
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

/** Whether a file is on the client's machine; null when that can't be told now (it's away). */
async function holds(client: Pick<HostApi, 'fs'>, path: string): Promise<boolean | null> {
  const res = await fetch(client.fs.url(path)).catch(() => null);
  void res?.body?.cancel().catch(() => {});
  return res?.ok ? true : res && [400, 403, 404].includes(res.status) ? false : null;
}

/**
 * A draft keeps its files' paths and not which machine they're on, and its session may have moved since:
 * one that isn't on the session's machine is looked for on `others`, and put there from the one that has it.
 */
export async function findAttachments(client: HostApi, files: Attachment[], others: string[], edit: EditAttachments): Promise<void> {
  await Promise.all(
    files.map(async (f) => {
      if (!f.path || (await holds(client, f.path)) !== false) return;
      for (const on of others) {
        if (on === client.machine || !(await holds(onHost(client, on), f.path))) continue;
        // Taken out, or on its way to yet another machine meanwhile: that stands.
        let still = false;
        edit((l) => ((still = l.some((x) => x.id === f.id && x.path === f.path && x.on === client.machine)), l));
        return still ? moveAttachments(client, [{ ...f, on }], edit) : undefined;
      }
    }),
  );
}

/** Words for a session on another machine: the uploads they name put there, and named where they are then. */
export async function moveUploads(text: string, from: HostApi, to: HostApi): Promise<string> {
  if (from.machine === to.machine) return text;
  let out = text;
  for (const u of splitUploads(text).uploads) {
    const path = await to.upload(await fetched(from, u.path, u.name));
    out = out.replaceAll(shellQuote(u.path), () => shellQuote(path));
  }
  return out;
}

/** Tiles again for uploads a message already carries (Edit on a queued one), with their tokens. `on`: the machine they're on. */
export function uploadedAttachments(uploads: (Upload & { token?: string })[], client: Pick<HostApi, 'fs' | 'machine'>, on = client.machine): Attachment[] {
  // On a machine whose files this ah can't show, a picture is its name.
  const seen = on === client.machine;
  return uploads.map((u) => ({ id: ++attachmentId, name: u.name, image: u.image && seen, path: u.path, token: u.token, on, src: u.image && seen ? client.fs.url(u.path) : undefined }));
}

export const AttachmentTiles = memo(function AttachmentTiles({ files, onRemove, onOpen }: { files: Attachment[]; onRemove: (id: number) => void; /** A tile pressed: its file. */ onOpen?: (id: number) => void }) {
  if (!files.length) return null;
  return (
    <div className="composer-files">
      {files.map((f) => (
        <div key={f.id} className={`composer-file ${f.image ? 'image' : ''} ${f.path ? '' : 'uploading'}`} title={f.path ?? `Uploading ${f.name}…`}>
          <button type="button" className="composer-file-open" aria-label={`Open ${f.name}`} disabled={!onOpen} onClick={() => onOpen?.(f.id)}>
            {f.image ? (
              f.src && <img src={f.src} alt="" />
            ) : (
              <>
                {/* A file, not the Files tab's folder. */}
                <Icon name="file" size={16} />
                <span className="composer-file-name">{f.name}</span>
              </>
            )}
          </button>
          {!f.path && <span className="upload-ring composer-file-ring" style={{ '--upload': f.progress ?? 0 } as React.CSSProperties} role="progressbar" aria-label={`Uploading ${f.name}`} aria-valuenow={Math.round((f.progress ?? 0) * 100)} />}
          <button type="button" className="composer-file-remove" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => onRemove(f.id)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
});

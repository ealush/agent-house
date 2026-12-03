// Files going into a message: picked, pasted or dropped, they upload to the host at
// once and wait as tiles (a thumbnail for an image), not as paths in the text. In a
// session's composer each is also a chip where it was put ("@paste.png", its token),
// and sending puts its path in that place; one with no token in the text (New
// dialog's, or its chip deleted as text) goes in front of the message.
import { memo } from 'react';
import { showError } from './ask.tsx';
import { Icon } from './icons.tsx';
import type { HostApi } from './api.ts';
import type { Upload } from './uploads.ts';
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

/**
 * Tiles for `files` at once, from the local files, and their uploads to the host
 * behind them. A tile whose upload fails goes, and says so.
 */
export async function uploadAttachments(client: Pick<HostApi, 'upload'>, files: File[], edit: EditAttachments, place?: (added: Attachment[]) => void): Promise<void> {
  const added: Attachment[] = files.map((f) => ({ id: ++attachmentId, name: f.name || 'paste', image: f.type.startsWith('image/') }));
  // Given their tokens and put in the text (the composer), before the tiles show.
  place?.(added);
  edit((l) => [...l, ...added]);
  const set = (id: number, patch: Partial<Attachment>) => edit((l) => l.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  await Promise.all(
    files.map(async (f, i) => {
      const { id, image } = added[i];
      if (image) thumbnail(f).then((src) => set(id, { src }), () => {});
      progress.set(id, 0);
      let shown = 0;
      const upload = client.upload(f, (fraction) => {
        progress.set(id, fraction);
        for (const w of watchers) w();
        // Its tile's ring, a whole percent at a time.
        const pct = Math.floor(fraction * 100);
        if (pct !== shown) set(id, { progress: (shown = pct) / 100 });
      });
      running.set(id, upload);
      // A send waiting on it hears of a failure through its own copy of the promise.
      upload.catch(() => {});
      try {
        set(id, { path: await upload });
      } catch (e) {
        edit((l) => l.filter((x) => x.id !== id));
        showError(e, `Couldn't attach ${added[i].name}`);
      } finally {
        running.delete(id);
        progress.set(id, 1);
        for (const w of watchers) w();
        progress.delete(id);
      }
    }),
  );
}

/** Tiles again for uploads a message already carries (Edit on a queued one), with their tokens. */
export function uploadedAttachments(uploads: (Upload & { token?: string })[], client: Pick<HostApi, 'fs'>): Attachment[] {
  return uploads.map((u) => ({ id: ++attachmentId, name: u.name, image: u.image, path: u.path, token: u.token, src: u.image ? client.fs.url(u.path) : undefined }));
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

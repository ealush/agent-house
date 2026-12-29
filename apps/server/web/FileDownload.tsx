import { useEffect, useRef, useState } from 'react';
import { errorText } from './errors.ts';

export type DownloadFile = { name: string; url: string };
// Web Share requires File objects. Bound this optional copy; ordinary downloads stream
// through the browser's download manager, including files much larger than device RAM.
const SHARE_MAX = 50 * 1024 * 1024;

export function downloadFiles(files: DownloadFile[], inPlace = false) {
  // After an await, no new tab and no page change: Chromium and WebKit do
  // not take a programmatic download link then, so one file goes through a
  // hidden frame. An attachment downloads; a refusal lands in the frame,
  // not over the app as location.href would put it.
  if (inPlace && files.length === 1) {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.onload = () => setTimeout(() => frame.remove(), 1000);
    document.body.append(frame);
    frame.src = files[0].url;
    setTimeout(() => frame.remove(), 30_000);
    return;
  }
  for (const file of files) {
    const a = document.createElement('a');
    a.href = file.url;
    a.download = file.name;
    a.rel = 'noopener';
    // After an await the press may no longer count, and a new tab can be
    // refused as a pop-up; an attachment from this origin stays on the page.
    if (!inPlace) a.target = '_blank';
    document.body.append(a);
    a.click();
    a.remove();
  }
}

/**
 * Only a page opened from a home screen on iPhone or iPad needs the share sheet:
 * there a plain download does not end in a file. Everywhere else the browser's own
 * download is the one Download button, with no second "Save or share…" beside it.
 */
export function needsShareDownload(): boolean {
  if (typeof navigator.canShare !== 'function' || typeof navigator.share !== 'function') return false;
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (!standalone) return false;
  // iPadOS reports a Mac platform; its touch points give it away.
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** The Download button on a home-screen iPhone/iPad: prepare with progress first,
 * then a fresh tap opens the system sheet (Save to Files). Never await a network
 * read inside that final tap. */
function ShareDownload({ files, className, ariaLabel, disabled, resolve, onError }: {
  files: DownloadFile[]; className: string; ariaLabel?: string; disabled?: boolean;
  /** Asked again on the press (a folder's fresh plan); its refusal is said where the press was. */
  resolve?: () => Promise<DownloadFile[]>; onError?: (message: string) => void;
}) {
  const [ready, setReady] = useState<File[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const key = JSON.stringify(files);
  useEffect(() => {
    setReady(null);
    setError('');
    setProgress(null);
    return () => request.current?.abort();
  }, [key]);
  const busy = progress !== null;

  async function prepare() {
    request.current?.abort();
    const ask = request.current = new AbortController();
    setProgress({ done: 0, total: 0 });
    setError('');
    let done = 0;
    let total = 0;
    try {
      const asked = resolve ? await resolve() : files;
      const copied: File[] = [];
      for (const file of asked) {
        const res = await fetch(file.url, { signal: ask.signal });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Couldn't read ${file.name} (${res.status})`);
        const reader = res.body?.getReader();
        if (!reader) throw new Error("Couldn't read this file");
        const length = Number(res.headers.get('content-length'));
        if (length > SHARE_MAX - done) throw new Error('Too large to save from the home screen (over 50 MB).');
        if (length > 0) total += length;
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        try {
          for (;;) {
            const { value, done: ended } = await reader.read();
            if (ended) break;
            done += value.byteLength;
            if (done > SHARE_MAX) throw new Error('Too large to save from the home screen (over 50 MB).');
            chunks.push(value);
            if (!ask.signal.aborted) setProgress({ done, total });
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        copied.push(new File(chunks, file.name, { type: res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream' }));
      }
      if (!navigator.canShare({ files: copied })) throw new Error('This device cannot save these files.');
      if (!ask.signal.aborted) setReady(copied);
    } catch (e) {
      if (!ask.signal.aborted) { setError(errorText(e)); onError?.(errorText(e)); }
    } finally {
      if (!ask.signal.aborted) setProgress(null);
    }
  }

  function share() {
    if (!ready) return;
    // Must remain synchronous up to navigator.share: Safari consumes the tap here.
    void navigator.share({ files: ready }).then(() => setReady(null), (e) => {
      if (e?.name !== 'AbortError') setError(errorText(e));
    });
  }

  const label = busy
    ? progress.total > 0
      ? `Preparing… ${Math.min(99, Math.floor((progress.done / progress.total) * 100))}%`
      : `Preparing… ${(progress.done / (1024 * 1024)).toFixed(1)} MB`
    : 'Download';
  return <>
    <button type="button" className={className} disabled={disabled || busy || !files.length}
      aria-label={ariaLabel} aria-live="polite" onClick={ready ? share : prepare}>{label}</button>
    {busy && <button type="button" className="btn ghost small"
      onClick={() => { request.current?.abort(); setProgress(null); }}>Cancel</button>}
    {error && <span className="form-error" role="alert">{error}</span>}
  </>;
}

/** One file's Download: the filled ink button where the Chief asked for it
 * (`filled`), a quiet row action elsewhere. On a home-screen iPhone/iPad the
 * same button prepares, then opens the sheet. */
export function FileDownload({ url, name, label = 'Download', ariaLabel, filled, resolve, onError }: DownloadFile & {
  label?: string; ariaLabel?: string; filled?: boolean;
  resolve?: () => Promise<DownloadFile[]>; onError?: (message: string) => void;
}) {
  const className = filled ? 'btn light small fs-download' : 'btn ghost small fs-download';
  if (needsShareDownload()) return <ShareDownload files={[{ url, name }]} className={className} ariaLabel={ariaLabel} resolve={resolve} onError={onError} />;
  if (resolve) return <button type="button" className={className} aria-label={ariaLabel} onClick={() => {
    void resolve().then((files) => downloadFiles(files, true), (e) => onError?.(errorText(e)));
  }}>{label}</button>;
  return <a className={className} href={url} download={name} target="_blank" rel="noopener" aria-label={ariaLabel}>{label}</a>;
}

/** Several files' one Download button (the selection bar). */
export function FilesDownload({ files, filled, disabled }: { files: DownloadFile[]; filled?: boolean; disabled?: boolean }) {
  const className = filled ? 'btn light small' : 'btn small';
  if (needsShareDownload()) return <ShareDownload files={files} className={className} disabled={disabled} />;
  return <button type="button" className={className} disabled={disabled || !files.length}
    onClick={() => downloadFiles(files)}>Download</button>;
}

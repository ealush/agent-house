import { useEffect, useRef, useState } from 'react';
import { errorText } from './errors.ts';

export type DownloadFile = { name: string; url: string };
// Web Share requires File objects. Bound this optional copy; ordinary downloads stream
// through the browser's download manager, including files much larger than device RAM.
const SHARE_MAX = 50 * 1024 * 1024;

export function downloadFiles(files: DownloadFile[]) {
  for (const file of files) {
    const a = document.createElement('a');
    a.href = file.url;
    a.download = file.name;
    a.rel = 'noopener';
    a.target = '_blank';
    document.body.append(a);
    a.click();
    a.remove();
  }
}

/** A fallback for home-screen pages: preparation first, then a fresh tap opens the
 * system sheet (Save to Files). Never await a network read inside that final tap. */
export function FileShare({ files }: { files: DownloadFile[] }) {
  const [ready, setReady] = useState<File[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const key = JSON.stringify(files);
  useEffect(() => {
    setReady(null);
    setError('');
    setBusy(false);
    return () => request.current?.abort();
  }, [key]);
  if (typeof navigator.canShare !== 'function' || typeof navigator.share !== 'function') return null;

  async function prepare() {
    request.current?.abort();
    const ask = request.current = new AbortController();
    setBusy(true);
    setError('');
    let total = 0;
    try {
      const copied: File[] = [];
      for (const file of files) {
        const res = await fetch(file.url, { signal: ask.signal });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Couldn't read ${file.name} (${res.status})`);
        const reader = res.body?.getReader();
        if (!reader) throw new Error("Couldn't read this file");
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        try {
          if (Number(res.headers.get('content-length')) > SHARE_MAX - total) throw new Error('Use Download for files over 50 MB.');
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > SHARE_MAX) throw new Error('Use Download for files over 50 MB.');
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        copied.push(new File(chunks, file.name, { type: res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream' }));
      }
      if (!navigator.canShare({ files: copied })) throw new Error('This device cannot share these files. Use Download.');
      if (!ask.signal.aborted) setReady(copied);
    } catch (e) {
      if (!ask.signal.aborted) setError(errorText(e));
    } finally {
      if (!ask.signal.aborted) setBusy(false);
    }
  }

  function share() {
    if (!ready) return;
    // Must remain synchronous up to navigator.share: Safari consumes the tap here.
    void navigator.share({ files: ready }).then(() => setReady(null), (e) => {
      if (e?.name !== 'AbortError') setError(errorText(e));
    });
  }

  return <>
    {busy ? <button className="btn ghost small" onClick={() => { request.current?.abort(); setBusy(false); }}>Cancel preparation</button> :
      <button className="btn ghost small" disabled={!files.length} onClick={ready ? share : prepare}>{ready ? (ready.length === 1 ? 'Save or share file' : `Share ${ready.length} files`) : 'Save or share…'}</button>}
    {error && <span className="form-error" role="alert">{error}</span>}
  </>;
}

export function FileDownload({ url, name, label = 'Download', ariaLabel }: DownloadFile & { label?: string; ariaLabel?: string }) {
  return <a className="btn ghost small fs-download" href={url} download={name} target="_blank" rel="noopener" aria-label={ariaLabel}>{label}</a>;
}

import { useEffect, useState } from 'react';
import { Sheet } from './sheet.tsx';
import { FileDownload, FileShare } from './FileDownload.tsx';
import { errorText } from './errors.ts';

type Plan = { name: string; files: number; bytes: number; skipped: number; revision: string };
function archiveUrl(fileUrl: string, plan: boolean, include: boolean, revision?: string) {
  const url = new URL(fileUrl, location.href);
  url.pathname = url.pathname.replace(/\/fs\/file$/, '/fs/archive' + (plan ? '/plan' : ''));
  url.searchParams.delete('download');
  if (include) url.searchParams.set('includeDependencies', '1');
  if (revision) url.searchParams.set('revision', revision);
  return url.href;
}
const size = (n: number) => n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;

export function FolderDownload({ url, onClose }: { url: string; onClose: () => void }) {
  const [include, setInclude] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const ask = new AbortController();
    setPlan(null); setError('');
    void fetch(archiveUrl(url, true, include), { signal: ask.signal }).then(async (res) => {
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `Couldn't read this folder (${res.status})`);
      if (!ask.signal.aborted) setPlan(body);
    }).catch((e) => { if (!ask.signal.aborted) setError(errorText(e)); });
    return () => ask.abort();
  }, [url, include]);
  const download = plan ? archiveUrl(url, false, include, plan.revision) : '';
  return <Sheet label="Download folder" className="folder-download" onClose={onClose}>
    <div className="folder-download-body">
      <h2>Download folder</h2>
      <p className="hint">One zip file. Links are left out.</p>
      <label className="check"><input type="checkbox" checked={include} onChange={(e) => { setPlan(null); setInclude(e.target.checked); }} /><span>Include .git and node_modules</span></label>
      {error ? <p className="form-error" role="alert">{error}</p> : !plan ? <p role="status">Checking the size…</p> : <>
        <p>{plan.files} {plan.files === 1 ? 'file' : 'files'} · {size(plan.bytes)} before zip</p>
        <p className="hint">{plan.name}{plan.skipped ? ` · ${plan.skipped} left out` : ''}</p>
        <p className="hint">If a file changes or the connection stops, download again.</p>
      </>}
      <div className="folder-download-actions">
        {plan && <><FileDownload url={download} name={plan.name} label="Download zip" /><FileShare files={[{ url: download, name: plan.name }]} /></>}
        <button className="btn ghost small" onClick={onClose}>Close</button>
      </div>
    </div>
  </Sheet>;
}

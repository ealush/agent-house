import { useEffect, useState } from 'react';
import { Sheet } from './sheet.tsx';
import { FileDownload } from './FileDownload.tsx';
import { errorText } from './errors.ts';

type Plan = { name: string; files: number; bytes: number; skipped: number; links: number; excluded: number; other: number; unreadable: number; revision: string };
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
  // A folder an agent is working in changes between the question and the press:
  // ask the plan again on the press and go on with the fresh one when only files
  // changed. A refusal (409 and the rest) is said here in the sheet, not as plain
  // JSON in a new tab.
  async function freshDownload() {
    const res = await fetch(archiveUrl(url, true, include));
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || `Couldn't read this folder (${res.status})`);
    setPlan(body); setError('');
    return [{ url: archiveUrl(url, false, include, body.revision), name: body.name }];
  }
  return <Sheet label="Download folder" className="folder-download" onClose={onClose}>
    <div className="folder-download-body">
      <h2>Download folder</h2>
      <p className="hint">One zip file.</p>
      <label className="check"><input type="checkbox" checked={include} onChange={(e) => { setPlan(null); setInclude(e.target.checked); }} /><span>Include .git and node_modules</span></label>
      {error ? <p className="form-error" role="alert">{error}</p> : !plan ? <p role="status">Checking the size…</p> : <>
        <p>{plan.name} · {plan.files} {plan.files === 1 ? 'file' : 'files'} · {size(plan.bytes)} before zip</p>
        {plan.links > 0 && <p className="hint">{plan.links} {plan.links === 1 ? 'link is' : 'links are'} left out.</p>}
        {plan.excluded > 0 && <p className="hint">.git and node_modules are left out unless you include them.</p>}
        {plan.other > 0 && <p className="hint">{plan.other} {plan.other === 1 ? 'item' : 'items'} a zip cannot carry {plan.other === 1 ? 'is' : 'are'} left out.</p>}
        {plan.unreadable > 0 && <p className="hint">{plan.unreadable} {plan.unreadable === 1 ? 'file' : 'files'} ah can't read {plan.unreadable === 1 ? 'is' : 'are'} left out.</p>}
        <p className="hint">A file that grows while being sent goes in at the size shown; if one is replaced or the connection stops, download again.</p>
      </>}
      <div className="folder-download-actions">
        {plan && <FileDownload filled url={download} name={plan.name} label="Download" resolve={freshDownload} onError={setError} />}
        <button className="btn ghost small" onClick={onClose}>Cancel</button>
      </div>
    </div>
  </Sheet>;
}

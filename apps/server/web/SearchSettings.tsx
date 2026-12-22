import { useEffect, useState } from 'react';
import { api, type SearchStatus } from './api.ts';
import { askConfirm, showError } from './ask.tsx';
import { every } from './poll.ts';
import { Loading } from './states.tsx';

// Content search controls (issue #9): what is indexed, and the off switch
// that deletes the index. The index lives on this host only; the text in it
// already lives on this host in the transcripts and chat store.
export function SearchSettingsPanel() {
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => api.searchStatus().then(setStatus).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    return every(5000, load);
  }, []);

  async function toggle(on: boolean) {
    if (!on && !(await askConfirm({ title: 'Turn off content search?', body: 'The search index on this host is deleted, not just hidden. Transcripts and chats themselves are untouched.', confirm: 'Turn off and delete index', danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await api.searchSetEnabled(on));
    } catch (e) {
      showError(e, "Couldn't change content search");
    } finally {
      setBusy(false);
    }
  }

  async function rebuild() {
    setBusy(true);
    setError(null);
    try {
      setStatus(await api.searchRebuild());
    } catch (e) {
      showError(e, "Couldn't start a rebuild");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sec-card">
      <h2 className="sr-only">Search</h2>
      {error && <p className="panel-msg">{error}</p>}
      {!status && !error && <Loading className="panel-msg" />}
      {status && (
        <>
          <label className="search-toggle">
            <input type="checkbox" switch="" checked={status.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
            <span>
              Find what was said, not only titles
              <small>Transcripts and side chats, indexed on this host only.</small>
            </span>
          </label>
          {status.enabled ? (
            <>
              <p className="hint">
                {status.building
                  ? `Indexing… ${status.sourcesIndexed} of ${status.sourcesKnown} sources so far, ${status.entries} entries.`
                  : `${status.entries.toLocaleString()} entries from ${status.sourcesIndexed.toLocaleString()} conversations${status.lastBuiltAt ? `, up to date at ${new Date(status.lastBuiltAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}.`}
              </p>
              <button className="btn" disabled={busy} onClick={() => void rebuild()}>
                Rebuild index
              </button>
            </>
          ) : (
            <p className="hint">The index is deleted. Turning this on builds it again.</p>
          )}
        </>
      )}
    </div>
  );
}

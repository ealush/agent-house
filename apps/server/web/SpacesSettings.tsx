import { useEffect, useState } from 'react';
import { api, type SpacesList } from './api.ts';
import { age } from './agents.ts';
import { errorText } from './errors.ts';
import { KIND_LABEL } from './spaces.ts';
import { Loading } from './loadingStates.tsx';

// Settings → Spaces (docs/spec/17-spaces.md, SPC-6): where plain Spaces live on this host,
// and the Spaces taken off the list, each to put back.
export function SpacesPanel() {
  const [list, setList] = useState<SpacesList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () =>
    api
      .spaces()
      .then(setList)
      .catch((e) => setError(errorText(e)));
  useEffect(() => void load(), []);

  async function restore(name: string) {
    setBusy(name);
    setError(null);
    try {
      await api.restoreSpace(name);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const plain = list?.spaces.filter((s) => s.kind === 'space') ?? [];
  return (
    <div className="env-panels">
      <div className="sec-card">
        <h2 className="sr-only">Spaces</h2>
        {list && (
          <p className="hint" title="spaces.root in the host's config">
            Kept in <code>{list.root}</code>
          </p>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {!list && !error && <Loading />}
        {list && (plain.length ? (
          <ul className="worktrees">
            {plain.map((s) => (
              <li key={s.name}>
                <div className="stack">
                  <span><bdi>{s.name}</bdi></span>
                  <span className="sub">
                    {[(s.conversations > 0 || !s.live) && (s.conversations === 1 ? '1 conversation' : `${s.conversations.toLocaleString()} conversations`), s.live > 0 && `${s.live.toLocaleString()} running`].filter(Boolean).join(' · ')}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint">No Spaces yet. Make one from the Inbox’s title menu, for sessions about one thing: they share its preferences and memory.</p>
        ))}
      </div>
      {list && list.removed.length > 0 && (
        <div className="sec-card">
          <h2>Removed</h2>
          <p className="hint">Restore brings back the folder and the conversations.</p>
          <ul className="worktrees">
            {list.removed.map((r) => (
              <li key={r.name}>
                <div className="stack">
                  <span>{r.name}</span>
                  <span className="sub">
                    {KIND_LABEL[r.kind]} · {r.conversations === 1 ? '1 conversation' : `${r.conversations} conversations`} · removed {age(r.removedAt)}
                    {r.path ? (
                      <>
                        {' · '}
                        <span className="mono">{r.path}</span>
                      </>
                    ) : null}
                  </span>
                </div>
                <button className="btn small" disabled={busy === r.name} onClick={() => void restore(r.name)}>
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

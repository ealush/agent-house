import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { api, onHost, type ProjectSummary, type State, type StorageKind, type StorageSummary, type StoredFile, type StoredSession } from './api.ts';
import { Icon, type IconName } from './icons.tsx';
import { dayYear } from './dates.ts';
import { machinesOf, HOST_PAGES } from './machines.ts';
import { errorText } from './errors.ts';
import './storage.css';

const KINDS: Array<{ kind: StorageKind; name: string; color: string }> = [
  { kind: 'search', name: 'Search', color: 'var(--project-3)' },
  { kind: 'archive', name: 'Archive', color: 'var(--project-5)' },
  { kind: 'copies', name: 'Copies', color: 'var(--project-1)' },
  { kind: 'attachments', name: 'Attachments', color: 'var(--run)' },
  { kind: 'other', name: 'Other', color: 'var(--faint)' },
];
const bytes = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.ceil(n / 1e3)} KB` : `${n} B`;
const used = (at: number) => {
  if (!at) return 'Not recorded';
  const days = Math.floor((Date.now() - new Date(at).setHours(0, 0, 0, 0)) / 86400_000);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : dayYear(at);
};
const screenOf = () => location.hash.replace(/^#settings\/storage\/?/, '');
const go = (screen = '') => { location.hash = `settings/storage${screen ? '/' + screen : ''}`; };

function Parts({ parts }: { parts: StorageSummary['parts'] }) {
  const values = KINDS.map((k) => ({ ...k, bytes: parts.find((p) => p.kind === k.kind)?.bytes ?? 0 }));
  return <>
      <div className="storage-bar" role="img" aria-label={values.map((v) => `${v.name}: ${bytes(v.bytes)}`).join(', ')}>{values.filter((v) => v.bytes > 0).map((v) => <span key={v.kind} style={{ flexGrow: v.bytes, background: v.color }} />)}</div>
      <div className="storage-legend">{values.filter((v) => v.bytes > 0).map((v) => <span key={v.kind}>
      <i style={{ background: v.color }} />{v.name} · {bytes(v.bytes)}</span>)}</div>
      </>;
}

function Row({ title, detail, size, icon = 'files', onClick }: { title: string; detail?: string; size: string; icon?: IconName; onClick?: () => void }) {
  const words = <>
      <span className="storage-mark">
      <Icon name={icon} size={19} />
      </span>
      <span className="storage-words">
      <strong>{title}</strong>{detail && <small>{detail}</small>}</span>
      <span className="storage-size">{size}</span>{onClick && <Icon name="chevron-right" size={16} />}</>;
  return onClick ? <button className="storage-row" onClick={onClick}>{words}</button> : <div className="storage-row">{words}</div>;
}

export default function StoragePanel({ state }: { state?: State | null }) {
  const [machine, setMachine] = useState('');
  const client = useMemo(() => onHost(api, machine), [machine]);
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [files, setFiles] = useState<StoredFile[]>([]);
  const [total, setTotal] = useState(0);
  const [screen, setScreen] = useState(screenOf);
  const [q, setQuery] = useState('');
  const [sort, setSort] = useState('size');
  const limit = 50;
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const machines = machinesOf(state, HOST_PAGES);
  useEffect(() => { const changed = () => { setScreen(screenOf()); setOffset(0); setQuery(''); }; window.addEventListener('hashchange', changed); return () => window.removeEventListener('hashchange', changed); }, []);
  useEffect(() => { setSummary(null); setProject(null); setProjects([]); setSessions([]); setFiles([]); setError(''); }, [client]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const next = await client.storage();
        if (!alive) return;
        setSummary(next);
        if (screen.startsWith('project/')) {
          const found = await client.storageProject(screen.slice(8), limit, offset);
          if (alive) { setProject(found.project); setSessions(found.items); setTotal(found.total); }
        } else if (screen.startsWith('files/')) {
          const found = await client.storageFiles(screen.slice(6) as StorageKind, q, limit, offset);
          if (alive) { setFiles(found.items); setTotal(found.total); }
        } else if (!screen) {
          const found = await client.storageProjects(q, sort, limit, offset);
          if (alive) { setProjects(found.items); setTotal(found.total); }
        }
        if (alive) setError('');
      } catch (e) { if (alive) setError(errorText(e)); }
    };
    void load();
    const interval = setInterval(() => void load(), summary?.state === 'counting' || !summary ? 2000 : 30_000);
    return () => { alive = false; clearInterval(interval); };
  }, [client, screen, q, sort, limit, offset, summary?.state]);

  const part = (kind: StorageKind) => summary?.parts.find((p) => p.kind === kind)?.bytes ?? 0;
  const assigned = (kind: StorageKind) => summary?.assignedParts.find((p) => p.kind === kind)?.bytes ?? 0;
  const counted = summary?.countedAt ? `Counted ${Math.max(0, Math.floor((Date.now() - summary.countedAt) / 60_000))} min ago` : 'Counting…';
  const back = screen ? <button className="storage-back" onClick={() => go()}>
      <Icon name="back" size={18} />Storage</button> : null;
  const remaining = Math.max(0, (summary?.totalBytes ?? 0) - (summary?.projectBytes ?? 0) - Math.max(0, part('copies') - assigned('copies')) - part('attachments') - Math.max(0, part('archive') - assigned('archive')));
  const matches = (title: string) => !q || title.toLocaleLowerCase().includes(q.toLocaleLowerCase());
  const categories = summary?.countedAt ? [
    { title: 'Backups and copies', detail: 'Shared backups and exports', size: Math.max(0, part('copies') - assigned('copies')), icon: 'copy' as const, kind: 'copies' },
    { title: 'Attachments', detail: 'Pictures, videos and files', size: part('attachments'), icon: 'attach' as const, kind: 'attachments' },
    ...(part('archive') - assigned('archive') > 0 ? [{ title: 'Unassigned archives', detail: '', size: part('archive') - assigned('archive'), icon: 'history' as const, kind: 'archive' }] : []),
    { title: 'Other shared data', detail: 'Index overhead and logs', size: remaining, icon: 'stack' as const, kind: 'other' },
  ].filter((c) => matches(c.title)) : [];
  const search = <div className="storage-find">
      <label>
      <Icon name="search" size={18} />
      <input type="search" value={q} onChange={(e) => { setQuery(e.target.value); setOffset(0); }} placeholder={screen ? "Search files" : "Search storage"} aria-label={screen ? "Search files" : "Search projects and categories"} />
      </label>{!screen && <select value={sort} onChange={(e) => { setSort(e.target.value); setOffset(0); }} aria-label="Sort projects">
      <option value="size">Size</option>
      <option value="used">Last used</option>
      <option value="name">Name</option>
      </select>}</div>;
  let content: ReactNode;
  if (screen === 'cleanup') content = <>
      <h2 className="storage-title">Automatic cleanup</h2>
      <div className="storage-card storage-policy">
      <Row title="Clean up automatically" size="Off" icon="clock" />
      </div>
      <p className="storage-foot">Your files stay until you choose to clear them.</p>
      </>;
  else if (screen.startsWith('project/')) content = project ? <>
      <div className="storage-card">
      <div className="storage-card-title">
      <h2>{project.name}</h2>
      <strong>{bytes(project.bytes)}</strong>
      </div>
      <Parts parts={project.parts} />
      <p className="storage-card-foot">{project.sessionCount} sessions · Estimated size</p>
      </div>
      <div className="storage-list-head">
      <h3>Sessions</h3>
      <span>Size <Icon name="arrow-down" size={13} />
      </span>
      </div>
      <div className="storage-card storage-list">{sessions.map((s) => <Row key={s.id} title={s.title} detail={`Last used: ${used(s.lastUsedAt)}`} size={bytes(s.bytes)} icon="chat" />)}</div>
      <p className="storage-foot">Project files and agents’ own files are not counted here.</p>
      </> : <p className="storage-empty" role="status">Loading project…</p>;
  else if (screen.startsWith('files/')) { const kind = screen.slice(6) as StorageKind; content = <>
      <div className="storage-card-title">
      <h2 className="storage-title">{kind === 'copies' ? 'Backups and copies' : KINDS.find((k) => k.kind === kind)?.name ?? 'Files'}</h2>
      <span>{bytes(kind === 'other' ? remaining : Math.max(0, part(kind) - assigned(kind)))}</span>
      </div>{search}<div className="storage-card storage-list">{files.map((f) => <Row key={f.id} title={f.name} detail={`Last changed: ${used(f.changedAt)}`} size={bytes(f.bytes)} icon={kind === 'attachments' ? 'attach' : 'file'} />)}{!files.length && <p className="storage-empty">{q ? 'No matching files.' : 'No files in this category.'}</p>}</div>
      </>; }
  else content = <>{machines.length > 1 && <div className="storage-machine">
      <label htmlFor="storage-machine">Computer</label>
      <select id="storage-machine" value={machine} onChange={(e) => { setMachine(e.target.value); setOffset(0); }}>{machines.map((m) => <option key={m.id} value={m.kind === 'local' ? '' : m.id} disabled={!m.online}>{m.name}{!m.online ? ' · Offline' : ''}</option>)}</select>
      </div>}<section className="storage-card">
      <div className="storage-card-title">
      <h2>{summary?.host || 'This computer'}</h2>
      <span>{summary?.countedAt ? `${bytes(summary.totalBytes)} used by ah` : summary?.partial ? 'Count unavailable' : 'Counting…'}</span>
      </div>{summary?.countedAt ? <>
      <Parts parts={summary.parts} />
      <div className="storage-card-foot">
      <span>{bytes(summary.availableBytes)} available on disk</span>
      <span>{counted}</span>
      </div>
      </> : <p className="storage-empty" role="status">{summary?.partial ? 'Storage could not be counted. Trying again shortly.' : 'Counting storage in the background…'}</p>}</section>{summary?.countedAt ? <p className="storage-outside">Agents’ own files: {bytes(summary.agentBytes)}, not counted here</p> : null}<div className="storage-card storage-list storage-auto">
      <Row title="Clean up automatically" size="Off" icon="clock" onClick={() => go('cleanup')} />
      </div>{search}<div className="storage-card storage-list">{projects.map((p) => <Row key={p.id} title={p.name} detail={`Last used: ${used(p.lastUsedAt)}${p.worktrees ? ` · ${p.worktrees} ${p.worktrees === 1 ? 'worktree' : 'worktrees'}` : ''}`} size={bytes(p.bytes)} onClick={() => { setProject(null); go('project/' + p.id); }} />)}{categories.map((c) => <Row key={c.kind} title={c.title} detail={c.detail} size={bytes(c.size)} icon={c.icon} onClick={() => go('files/' + c.kind)} />)}{!projects.length && !categories.length && q && <p className="storage-empty">No matching projects or categories.</p>}</div>
      <p className="storage-foot">{summary?.partial ? 'Some files could not be counted.' : 'Estimates. Shared files counted once.'}</p>
      </>;
  return <div className="storage-panel" style={{ '--storage-target': '44px' } as CSSProperties}>{back}{error && <p className="panel-msg" role="alert">{error}</p>}{content}{screen !== 'cleanup' && (offset > 0 || total > limit) && <div className="storage-paging">{offset > 0 && <button className="btn" onClick={() => setOffset((n) => Math.max(0, n - limit))}>Previous</button>}<span>{offset + 1}–{Math.min(total, offset + limit)} of {total}</span>{offset + limit < total && <button className="btn" onClick={() => setOffset((n) => n + limit)}>Next</button>}</div>}</div>;
}

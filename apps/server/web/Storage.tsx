import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, onHost, type ProjectSummary, type State, type StorageKind, type StorageSummary, type StoredFile, type StoredSession, type UploadAgeDays, type UploadAgePreview, type UploadAgeSetting } from './api.ts';
import { Icon, type IconName } from './icons.tsx';
import { dayYear } from './dates.ts';
import { MachineSelect } from './MachineSelect.tsx';
import { machinesOf, HOST_PAGES, MACHINE_GONE } from './machines.ts';
import { errorText } from './errors.ts';
import './storage.css';

const KINDS: Array<{ kind: StorageKind; name: string; color: string }> = [
  { kind: 'search', name: 'Conversations', color: 'var(--project-3)' },
  { kind: 'archive', name: 'Archive', color: 'var(--project-5)' },
  { kind: 'copies', name: 'Copies', color: 'var(--project-1)' },
  { kind: 'attachments', name: 'Attachments', color: 'var(--run)' },
  { kind: 'other', name: 'Other', color: 'var(--faint)' },
];

const formatNum = (n: number, wholeAt: number) => (n >= wholeAt ? String(Math.round(n)) : String(+n.toFixed(1)));
const bytes = (n: number) =>
  n >= 1e9 ? `${formatNum(n / 1e9, 100)} GB`
    : n >= 1e6 ? `${formatNum(n / 1e6, 10)} MB`
      : n >= 1e3 ? `${Math.ceil(n / 1e3)} KB`
        : `${n} B`;

const used = (at: number) => {
  if (!at) return 'Not recorded';
  const days = Math.floor((Date.now() - new Date(at).setHours(0, 0, 0, 0)) / 86400_000);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : dayYear(at);
};

const countedText = (at: number) => {
  if (!at) return 'Counting…';
  const mins = Math.floor((Date.now() - at) / 60_000);
  if (mins < 1) return 'Counted just now';
  if (mins < 60) return `Counted ${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  return `Counted ${hrs} ${hrs === 1 ? 'hr' : 'hrs'} ago`;
};

const AGE_CHOICES: Array<[string, string, string?]> = [
  ['', 'Never'], ['7', 'After a week', 'a week'], ['14', 'After two weeks', 'two weeks'],
  ['30', 'After a month', 'a month'], ['180', 'After six months', 'six months'],
];
const agePhrase = (days: Exclude<UploadAgeDays, null>) => AGE_CHOICES.find(([v]) => Number(v) === days)?.[2] ?? 'a month';
const filesCount = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'file' : 'files'}`;

const screenOf = () => location.hash.replace(/^#settings\/storage\/?/, '');
const go = (screen = '') => { location.hash = `settings/storage${screen ? '/' + screen : ''}`; };

function Parts({ parts }: { parts: StorageSummary['parts'] }) {
  const values = KINDS.map((k) => ({ ...k, bytes: parts.find((p) => p.kind === k.kind)?.bytes ?? 0 }));
  const shown = values.filter((v) => v.bytes > 0);
  return (
    <>
      <div className="storage-bar" role="img" aria-label={values.map((v) => `${v.name}: ${bytes(v.bytes)}`).join(', ')}>
        {shown.map((v) => <span key={v.kind} style={{ flexGrow: v.bytes, background: v.color }} />)}
      </div>
      {shown.length > 0 && (
        <div className="storage-legend">
          {shown.map((v) => (
            <span key={v.kind}>
              <i style={{ background: v.color }} />
              {v.name} · {bytes(v.bytes)}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function Row({ title, detail, size, icon = 'files', onClick }: { title: string; detail?: string; size: string; icon?: IconName; onClick?: () => void }) {
  const words = (
    <>
      <span className="storage-mark">
        <Icon name={icon} size={18} />
      </span>
      <span className="storage-words">
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      <span className="storage-size">{size}</span>
      {onClick && <Icon name="chevron-right" size={16} />}
    </>
  );
  return onClick ? <button type="button" className="storage-row" onClick={onClick}>{words}</button> : <div className="storage-row">{words}</div>;
}

export default function StoragePanel({ state }: { state?: State | null }) {
  const [machine, setMachine] = useState('');
  const machines = machinesOf(state, HOST_PAGES);
  const picked = machines.find((m) => (machine ? m.id === machine : m.kind === 'local'));
  const gone = !!machine && !machines.some((m) => m.id === machine);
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
  const [ageInfo, setAgeInfo] = useState<(UploadAgeSetting & { preview: UploadAgePreview }) | null>(null);
  const [ageChoice, setAgeChoice] = useState<UploadAgeDays>(30);
  const [ageLoaded, setAgeLoaded] = useState(false);
  const [ageBusy, setAgeBusy] = useState(false);
  const [ageError, setAgeError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const changed = () => {
      setScreen(screenOf());
      setOffset(0);
      setQuery('');
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);

  useEffect(() => {
    setSummary(null);
    setProject(null);
    setProjects([]);
    setSessions([]);
    setFiles([]);
    setTotal(0);
    setError('');
    setAgeInfo(null);
    setAgeChoice(30);
    setAgeLoaded(false);
    setAgeError('');
  }, [client]);

  useEffect(() => {
    if (gone) {
      setError(MACHINE_GONE);
      return;
    }
    let alive = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      if (alive) timer = setTimeout(() => void load(), ms);
    };
    const load = async () => {
      if (!alive || inFlight) return;
      inFlight = true;
      if (timer) { clearTimeout(timer); timer = null; }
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
        } else {
          const found = await client.storageProjects(q, sort, limit, offset);
          if (alive) { setProjects(found.items); setTotal(found.total); }
        }
        if (alive) {
          setError('');
          schedule(next.state === 'counting' ? 2000 : 30_000);
        }
      } catch (e) {
        if (alive) {
          setError(errorText(e));
          schedule(10_000);
        }
      } finally {
        inFlight = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [client, gone, screen, q, sort, limit, offset, reloadTick]);

  useEffect(() => {
    if (gone || screen !== 'files/attachments') return;
    let alive = true;
    setAgeError('');
    void client.storageAttachments(ageChoice ?? 30).then((res) => {
      if (!alive) return;
      setAgeInfo(res);
      if (!ageLoaded) { setAgeLoaded(true); if (res.days !== null) setAgeChoice(res.days); }
    }).catch(() => { if (alive) setAgeInfo(null); });
    return () => { alive = false; };
  }, [client, gone, screen, ageChoice, ageLoaded, reloadTick]);

  const needsAgeConfirm = (cur: UploadAgeDays, next: UploadAgeDays) => next !== null && (cur === null || next < cur);
  const applyAge = async (days: UploadAgeDays, confirm = false) => {
    setAgeBusy(true);
    setAgeError('');
    try { await client.setStorageAttachments(days, confirm); setAgeChoice(days); setReloadTick((n) => n + 1); }
    catch (e) { setAgeError(errorText(e)); }
    finally { setAgeBusy(false); }
  };

  const part = (kind: StorageKind) => summary?.parts.find((p) => p.kind === kind)?.bytes ?? 0;
  const assigned = (kind: StorageKind) => summary?.assignedParts.find((p) => p.kind === kind)?.bytes ?? 0;
  const unreadableParts = summary?.unreadableParts ?? [];
  const isUnreadable = (kind: StorageKind) => unreadableParts.includes(kind);
  const counted = countedText(summary?.countedAt ?? 0);
  const hostLabel = picked?.name || summary?.host || 'This computer';
  const back = screen ? (
    <button type="button" className="storage-back" onClick={() => go()}>
      <Icon name="back" size={18} />
      Storage
    </button>
  ) : null;

  const remaining = Math.max(0, (summary?.totalBytes ?? 0) - (summary?.projectBytes ?? 0) - Math.max(0, part('copies') - assigned('copies')) - part('attachments') - Math.max(0, part('archive') - assigned('archive')));
  const matches = (title: string) => !q || title.toLocaleLowerCase().includes(q.toLocaleLowerCase());
  const formatCategory = (size: number, kind: StorageKind, detail: string) => {
    if (!isUnreadable(kind)) return { sizeText: bytes(size), detailText: detail };
    return {
      sizeText: size > 0 ? `${bytes(size)}+` : 'Could not read',
      detailText: size > 0 ? 'Incomplete · some folders could not be read' : 'Some folders could not be read',
    };
  };
  const categories = summary?.countedAt ? [
    { title: 'Backups and copies', detail: 'Shared backups and exports', size: Math.max(0, part('copies') - assigned('copies')), icon: 'copy' as const, kind: 'copies' as StorageKind },
    { title: 'Attachments', detail: 'Pictures, videos and files', size: part('attachments'), icon: 'attach' as const, kind: 'attachments' as StorageKind },
    ...(part('archive') - assigned('archive') > 0 || isUnreadable('archive') ? [{ title: 'Unassigned archives', detail: 'Saved archives outside listed projects', size: Math.max(0, part('archive') - assigned('archive')), icon: 'history' as const, kind: 'archive' as StorageKind }] : []),
    { title: 'Other shared data', detail: 'Index overhead and logs', size: remaining, icon: 'more' as const, kind: 'other' as StorageKind },
  ].filter((c) => matches(c.title)) : [];

  const agentsLine = summary?.countedAt
    ? summary.agentPartial
      ? summary.agentBytes > 0
        ? `Agents’ own files: ${bytes(summary.agentBytes)}+ (some folders could not be read), not counted here`
        : 'Agents’ own files: could not be read, not counted here'
      : summary.agentBytes > 0
        ? `Agents’ own files: ${bytes(summary.agentBytes)}, not counted here`
        : 'Agents’ own files: not counted here'
    : null;

  const partialNotice = summary?.partial
    ? summary.unreadableCount > 0
      ? `${summary.unreadableCount === 1 ? '1 folder could not be read.' : `${summary.unreadableCount} folders could not be read.`} Totals are incomplete.`
      : 'Some data could not be counted. Totals are incomplete.'
    : null;

  const search = (
    <div className="storage-find">
      <label>
        <Icon name="search" size={16} />
        <input
          type="search"
          value={q}
          onChange={(e) => { setQuery(e.target.value); setOffset(0); }}
          placeholder={screen ? 'Search files' : 'Search storage'}
          aria-label={screen ? 'Search files' : 'Search projects and categories'}
        />
      </label>
      {!screen && (
        <select value={sort} onChange={(e) => { setSort(e.target.value); setOffset(0); }} aria-label="Sort projects">
          <option value="size">Size</option>
          <option value="used">Last used</option>
          <option value="name">Name</option>
        </select>
      )}
    </div>
  );

  let content: ReactNode;
  if (screen.startsWith('project/')) {
    content = project ? (
      <>
        <div className="storage-card">
          <div className="storage-card-title">
            <h2>{project.name}</h2>
            <strong>{bytes(project.bytes)}</strong>
          </div>
          <Parts parts={project.parts} />
          <p className="storage-card-foot">{project.sessionCount} {project.sessionCount === 1 ? 'session' : 'sessions'} · Estimated size</p>
        </div>
        <div className="storage-list-head">
          <h3>Sessions</h3>
          <span>Size <Icon name="arrow-down" size={14} /></span>
        </div>
        <div className="storage-card storage-list">
          {sessions.map((s) => <Row key={s.id} title={s.title} detail={`Last used: ${used(s.lastUsedAt)}`} size={bytes(s.bytes)} icon="chat" />)}
          {!sessions.length && <p className="storage-empty">No recorded sessions for this project.</p>}
        </div>
        <p className="storage-foot">Project files and agents’ own files are not counted here.</p>
      </>
    ) : error ? null : (
      <p className="storage-empty" role="status">Loading project…</p>
    );
  } else if (screen.startsWith('files/')) {
    const kind = screen.slice(6) as StorageKind;
    const catBytes = kind === 'other' ? remaining : Math.max(0, part(kind) - assigned(kind));
    const catHeader = isUnreadable(kind) ? (catBytes > 0 ? `${bytes(catBytes)}+` : 'Could not read') : bytes(catBytes);
    content = (
      <>
        <div className="storage-card-title">
          <h2 className="storage-title">{kind === 'copies' ? 'Backups and copies' : KINDS.find((k) => k.kind === kind)?.name ?? 'Files'}</h2>
          <span>{catHeader}</span>
        </div>
        {isUnreadable(kind) && (
          <p className="storage-note" role="status">
            <Icon name="alert" size={16} />
            Some folders in this category could not be read.
          </p>
        )}
        {kind === 'attachments' && ageInfo && (
          <section className="storage-card storage-age">
            <div className="storage-age-row">
              <span className="storage-words">
                <label htmlFor="storage-age-select"><strong>Remove old attachments</strong></label>
                <small>
                  {ageInfo.days === null
                    ? 'Off. Files stay until you remove them.'
                    : `On: after ${agePhrase(ageInfo.days)}.${ageInfo.lastRunAt > 0 ? ` Last time ${filesCount(ageInfo.lastRemoved)}, ${bytes(ageInfo.lastBytes)}.` : ''}`}
                </small>
              </span>
              <select
                id="storage-age-select"
                value={ageChoice ? String(ageChoice) : ''}
                disabled={ageBusy}
                onChange={(e) => {
                  const next = e.target.value ? (Number(e.target.value) as Exclude<UploadAgeDays, null>) : null;
                  if (needsAgeConfirm(ageInfo.days, next)) setAgeChoice(next);
                  else if (next !== ageInfo.days) void applyAge(next, false);
                  else setAgeChoice(next);
                }}
              >
                {AGE_CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </div>
            {needsAgeConfirm(ageInfo.days, ageChoice) && ageInfo.preview.days === ageChoice && (
              <div className="storage-age-confirm">
                <p>
                  {filesCount(ageInfo.preview.files)}, {bytes(ageInfo.preview.bytes)}, sent more than {agePhrase(ageChoice!)} ago.
                  {' '}Files waiting in a draft, queue, note or job stay. The text of your conversations stays.
                </p>
                <button type="button" className="btn primary" disabled={ageBusy} onClick={() => void applyAge(ageChoice, true)}>
                  {ageBusy ? 'Removing…' : 'Remove Them and Keep Doing So'}
                </button>
              </div>
            )}
            {ageError && <p className="storage-note" role="alert"><Icon name="alert" size={16} />{ageError}</p>}
          </section>
        )}
        {search}
        <div className="storage-card storage-list">
          {files.map((f) => <Row key={f.id} title={f.name} detail={`Last changed: ${used(f.changedAt)}`} size={bytes(f.bytes)} icon={kind === 'attachments' ? 'attach' : 'file'} />)}
          {!files.length && <p className="storage-empty">{q ? 'No matching files.' : isUnreadable(kind) ? 'Some folders in this category could not be read.' : 'No files in this category.'}</p>}
        </div>
      </>
    );
  } else {
    const hasCount = !!summary?.countedAt;
    const totalLabel = hasCount
      ? summary!.partial && summary!.totalBytes === 0
        ? 'Could not be read'
        : `${bytes(summary!.totalBytes)} used by ah`
      : error
        ? 'Unavailable'
        : summary?.partial
          ? 'Count unavailable'
          : 'Counting…';
    content = (
      <>
        {machines.length > 1 && (
          <div className="storage-machine">
            <label htmlFor="storage-machine">Computer</label>
            <MachineSelect id="storage-machine" machines={machines} value={machine} onChange={(v) => { setMachine(v); setOffset(0); }} />
          </div>
        )}
        <section className="storage-card">
          <div className="storage-card-title">
            <h2>{hostLabel}</h2>
            <span>{totalLabel}</span>
          </div>
          {hasCount ? (
            <>
              <Parts parts={summary!.parts} />
              {error && (
                <p className="storage-note" role="alert">
                  <Icon name="alert" size={16} />
                  {error}
                </p>
              )}
              {partialNotice && (
                <p className="storage-note" role="status">
                  <Icon name="alert" size={16} />
                  {partialNotice}
                </p>
              )}
              <div className="storage-card-foot">
                <span>{bytes(summary!.availableBytes)} available on disk</span>
                <span>{counted}</span>
              </div>
            </>
          ) : error ? (
            <p className="storage-empty" role="alert">{error}</p>
          ) : (
            <p className="storage-empty" role="status">
              {summary?.partial ? 'Storage could not be counted. Trying again shortly.' : 'Counting storage in the background…'}
            </p>
          )}
        </section>
        {agentsLine && <p className="storage-outside">{agentsLine}</p>}
        {hasCount ? (
          <>
            {search}
            <div className="storage-card storage-list">
              {projects.map((p) => (
                <Row
                  key={p.id}
                  title={p.name}
                  detail={`Last used: ${used(p.lastUsedAt)}${p.worktrees ? ` · ${p.worktrees} ${p.worktrees === 1 ? 'worktree' : 'worktrees'}` : ''}`}
                  size={bytes(p.bytes)}
                  onClick={() => { setProject(null); go('project/' + p.id); }}
                />
              ))}
              {categories.map((c) => {
                const { sizeText, detailText } = formatCategory(c.size, c.kind, c.detail);
                return <Row key={c.kind} title={c.title} detail={detailText} size={sizeText} icon={c.icon} onClick={() => go('files/' + c.kind)} />;
              })}
              {!projects.length && !categories.length && q && <p className="storage-empty">No matching projects or categories.</p>}
            </div>
            <p className="storage-foot">{summary!.partial ? 'Estimates. Some folders could not be read.' : 'Estimates. Shared files counted once.'}</p>
          </>
        ) : null}
      </>
    );
  }

  return (
    <div className="storage-panel">
      {back}
      {error && screen && <p className="panel-msg" role="alert">{error}</p>}
      {content}
      {(offset > 0 || total > limit) && (
        <div className="storage-paging">
          {offset > 0 && <button type="button" className="btn" onClick={() => setOffset((n) => Math.max(0, n - limit))}>Previous</button>}
          <span>{offset + 1}–{Math.min(total, offset + limit)} of {total}</span>
          {offset + limit < total && <button type="button" className="btn" onClick={() => setOffset((n) => n + limit)}>Next</button>}
        </div>
      )}
    </div>
  );
}

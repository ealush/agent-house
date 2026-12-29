import { useEffect, useRef, useState } from 'react';
import { ConfirmButton } from './ConfirmButton.tsx';
import type { HostApi, MemoryFile, SpacesList, SpaceView, Win } from './api.ts';
import { askConfirm } from './ask.tsx';
import { Icon } from './icons.tsx';
import { errorText } from './errors.ts';
import { SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { KIND_LABEL, newSpace } from './spaces.ts';
import { attachedSpaceFor, knownProjects, projectName, removalText } from './spaceProjects.ts';
import { canonicalProjectPath } from './inboxProject.ts';
import { Loading } from './loadingStates.tsx';
import { useBriefly } from './useBriefly.ts';

/** The projects to offer: what New session offers on this host (`/api/projects`) and `extra` (live sessions' projects). */
function useKnownProjects(client: HostApi, extra: string[], root: string, on: boolean): string[] {
  const [listed, setListed] = useState<string[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    client.projects().then(
      (p) => live && setListed(p),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [client, on]);
  return knownProjects([...extra, ...listed], root);
}

// Spaces (docs/spec/17-spaces.md, SPC-6): a new plain Space, and a Space's settings: what it
// is, its preferences and memory (plain Spaces), and Remove, said before it's done.

/**
 * The projects attached to a Space (SPC-8): each a chip to detach, then a picker of the known
 * ones (or any folder's path) to attach.
 */
export function ProjectsPicker({ value, known, onChange, disabled }: { value: string[]; known: string[]; onChange: (projects: string[]) => void; disabled?: boolean }) {
  const [typed, setTyped] = useState('');
  // A folder that isn't in the list is typed: its field comes when it's asked for, or there's no list.
  const [typing, setTyping] = useState(false);
  const offer = known.filter((p) => !value.includes(p));
  const add = (p: string) => {
    const clean = p.trim().replace(/\/+$/, '');
    if (!clean || value.includes(clean)) return;
    onChange([...value, clean]);
    setTyped('');
    setTyping(false);
  };
  return (
    <div className="space-projects">
      {value.length > 0 ? (
        <ul className="space-project-list">
          {value.map((p) => (
            <li key={p}>
              <span className="grow">
                <strong>{projectName(p)}</strong> <code>{p}</code>
              </span>
              <button type="button" className="icon-btn small" disabled={disabled} aria-label={`Detach ${projectName(p)}`} title="Detach: its sessions leave this Space" onClick={() => onChange(value.filter((x) => x !== p))}>
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">Sessions in a project you attach are in the Space, now and later. Without one, you put them in it yourself.</p>
      )}
      <div className="space-project-add">
        {offer.length > 0 && (
          <select value="" disabled={disabled} aria-label="Attach a project" onChange={(e) => (e.target.value === 'folder' ? setTyping(true) : e.target.value && add(e.target.value))}>
            <option value="">Attach a project…</option>
            {offer.map((p) => (
              <option key={p} value={p}>
                {projectName(p)} — {p}
              </option>
            ))}
            <option value="folder">Another folder…</option>
          </select>
        )}
        {(typing || offer.length === 0) && (
          <>
            <input
              autoFocus={typing}
              value={typed}
              disabled={disabled}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add(typed);
                }
              }}
              placeholder="Its folder: ~/code/app"
              aria-label="Attach a folder by its path"
              autoCapitalize="off"
              spellCheck={false}
            />
            <button type="button" className="btn small" disabled={disabled || !/^(~|\/)/.test(typed.trim())} onClick={() => add(typed)}>
              Attach
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * New Space: a name, the projects whose sessions belong in it, and optionally the preferences every
 * agent in it reads. From a project (`project`), it's named after it and has it attached: what
 * happens to the sessions running there is said before it's made. It makes a Space and starts no
 * session; asked for one that's there, it opens that.
 */
export function NewSpaceDialog({ client, project, windows, onClose, onOpen }: { client: HostApi; project?: string; windows: Win[]; onClose: () => void; onOpen: (name: string) => void }) {
  const [list, setList] = useState<SpacesList | null>(null);
  const root = list?.root ?? '~/spaces';
  const known = useKnownProjects(client, windows.map((w) => w.projectPath), root, true);
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const from = project ? canonicalProjectPath(project) : null;
  const [name, setName] = useState(from && from !== '~' ? projectName(from) : '');
  const [projects, setProjects] = useState<string[]>(from ? [from] : []);
  const [preferences, setPreferences] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    let live = true;
    client.spaces().then(
      (l) => live && setList(l),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [client]);
  const joining = windows.filter((w) => projects.includes(w.projectPath) && (!w.space || list?.spaces.some((s) => s.name === w.space && s.projects?.includes(w.projectPath)))).length;
  const moving = projects.flatMap((p) => (list?.spaces ?? []).filter((s) => s.projects?.includes(p)).map((s) => ({ project: projectName(p), space: s.name })));
  /** The Space that has this name already, once it was refused for it. */
  const there = error ? list?.spaces.find((s) => s.name.toLowerCase() === name.trim().toLowerCase()) : undefined;

  function attach(next: string[]) {
    // The first project names it, until it has a name of its own.
    if (!name.trim() && next.length === 1 && next[0] !== '~') setName(projectName(next[0]));
    setProjects(next);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { space } = await client.createSpace(name.trim(), preferences.trim() ? preferences : undefined, projects);
      onOpen(space.name);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      client.spaces().then(setList, () => {});
    }
  }

  return (
    <dialog ref={dialog} className="dialog new-session space-dialog" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={submit}>
        <header className="ns-head">
          <h2>New Space</h2>
        </header>
        <p className="hint">
          The sessions about one thing, from any of your projects. Their agents share preferences and a memory.
        </p>
        <label className="field">
          <span>Name</span>
          <input
            data-ahead
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            maxLength={64}
            required
            autoFocus
            placeholder="Trips"
            autoCapitalize="words"
          />
        </label>
        <div className="field">
          <span>Projects</span>
          <ProjectsPicker value={projects} known={known} onChange={attach} disabled={busy} />
          {joining > 0 && (
            <p className="hint" role="status">
              {joining === 1 ? '1 session running there joins it' : `${joining} sessions running there join it`}; each reads what it shares from its next conversation.
            </p>
          )}
          {moving.map((m) => (
            <p className="hint" key={m.project}>
              {m.project} is in {m.space} now. A project is in one Space: it moves here.
            </p>
          ))}
        </div>
        <label className="field">
          <span>Preferences</span>
          <textarea value={preferences} onChange={(e) => setPreferences(e.target.value)} rows={5} placeholder="What it's for and how agents should work here. You can write it later." />
        </label>
        {error && (
          <div className="form-error" role="alert">
            <span>{error}</span>
            {there && (
              <button type="button" className="btn small" onClick={() => onOpen(there.name)}>
                Open {there.name}
              </button>
            )}
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
          <ConfirmButton type="submit" className="btn primary" disabled={busy || !name.trim()}>
            Create Space
          </ConfirmButton>
        </div>
      </form>
    </dialog>
  );
}

/** One memory file: open to read or change it, delete it (not the index). */
function MemoryRow({ file, onSave, onDelete }: { file: MemoryFile; onSave: (text: string) => Promise<void>; onDelete?: () => Promise<void> }) {
  const [text, setText] = useState(file.text);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(file.text), [file.text]);
  const dirty = text !== file.text;
  return (
    <details className="space-memory">
      <summary>
        <span className="mono">{file.name}</span>
        <span className="sub">{file.text.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') ?? 'Empty'}</span>
      </summary>
      {file.truncated && <p className="hint">Only the first 256 KB is shown; saving keeps only what's here.</p>}
      <div className="field">
        <textarea data-saved={file.text} value={text} onChange={(e) => setText(e.target.value)} rows={8} className="mono" aria-label={file.name} />
      </div>
      <div className="actions">
        {onDelete && (
          <button
            type="button"
            className="btn ghost danger"
            disabled={busy}
            onClick={async () => {
              if (!(await askConfirm({ title: `Delete ${file.name}?`, body: 'Agents in this Space stop reading it. It can’t be undone.', confirm: 'Delete', danger: true }))) return;
              setBusy(true);
              await onDelete().finally(() => setBusy(false));
            }}
          >
            Delete
          </button>
        )}
        <button type="button" className="btn small" disabled={!dirty || busy} onClick={() => void (setBusy(true), onSave(text).finally(() => setBusy(false)))}>
          Save
        </button>
      </div>
    </details>
  );
}

type SettingsPage = 'preferences' | 'memory' | 'remove';
const PAGE_TITLE: Record<SettingsPage, string> = { preferences: 'Preferences', memory: 'Memory', remove: 'Remove' };

/** What opens a page of the dialog: its name, a word about what's in it. */
function PageRow({ page, sub, onOpen }: { page: SettingsPage; sub?: string; onOpen: (p: SettingsPage) => void }) {
  return (
    <li>
      <button type="button" data-page={page} onClick={() => onOpen(page)}>
        <span className="name">{PAGE_TITLE[page]}</span>
        {sub && <span className="sub">{sub}</span>}
        <Icon name="chevron-right" size={16} />
      </button>
    </li>
  );
}

/**
 * A Space's settings: its name and projects, and a page each for its preferences, its memory (all
 * Space kinds on spaces >= 2) and Remove. The pages stay drawn, so what's typed in one is kept
 * while you look at another.
 */
export function SpaceSettingsDialog({
  client,
  host,
  space,
  multiHost,
  supportsSpaceContext = false,
  extra = [],
  onClose,
  onRemoved,
  onRenamed,
  onChanged,
}: {
  client: HostApi;
  host: string;
  space: SpaceView;
  multiHost: boolean;
  supportsSpaceContext?: boolean;
  /** Live sessions' projects, offered for attaching (spaces 3) with what New session offers. */
  extra?: string[];
  onClose: () => void;
  onRemoved: () => void;
  /** It has another name now; absent: this host can't rename one (before `spaces` 4). */
  onRenamed?: (name: string) => void;
  /** The Space changed (its projects): read the list again. */
  onChanged?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const plain = space.kind === 'space';
  // A spaces 3 host lists each Space's projects; there a Space is only removed from its folder's sessions.
  const attachable = Array.isArray(space.projects);
  const known = useKnownProjects(client, extra, space.path ? space.path.replace(/\/[^/]*$/, '') : '~/spaces', attachable);
  const [projects, setProjects] = useState<string[]>(space.projects ?? []);
  useEffect(() => setProjects(space.projects ?? []), [space.projects]);
  const hasContext = plain || supportsSpaceContext;
  const [title, setTitle] = useState(space.name);
  const [prefs, setPrefs] = useState<{ text: string; saved: string; updatedAt: number } | null>(null);
  const [memory, setMemory] = useState<MemoryFile[] | null>(null);
  const [newFile, setNewFile] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useBriefly<true>(1600);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<SettingsPage | null>(null);
  const from = useRef<SettingsPage | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  // The way back is under the keyboard on a page, and the row it came from after it.
  useEffect(() => {
    const was = from.current;
    from.current = page;
    if (page === was) return;
    dialog.current?.scrollTo(0, 0);
    const to = page ? '.sheet-back, .space-back' : `[data-page="${was}"]`;
    [...(dialog.current?.querySelectorAll<HTMLElement>(to) ?? [])].find((e) => e.offsetParent)?.focus();
  }, [page]);
  const open = (p: SettingsPage | null) => {
    setError(null);
    setPage(p);
  };
  const loadMemory = () =>
    client
      .spaceMemory(space.name)
      .then((m) => setMemory(m.files))
      .catch((e) => setError(errorText(e)));
  useEffect(() => {
    if (!hasContext) return;
    client
      .spacePreferences(space.name)
      .then((p) => setPrefs({ text: p.text, saved: p.text, updatedAt: p.updatedAt }))
      .catch((e) => setError(errorText(e)));
    void loadMemory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [space.name, hasContext]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
  };

  async function savePreferences() {
    if (!prefs) return;
    setBusy(true);
    await run(async () => {
      const p = await client.putSpacePreferences(space.name, prefs.text, prefs.updatedAt > 0 ? prefs.updatedAt : undefined);
      setPrefs({ text: p.text, saved: p.text, updatedAt: p.updatedAt });
      setSaved(true);
    });
    setBusy(false);
  }

  async function saveProjects(next: string[]) {
    const before = projects;
    setProjects(next);
    setBusy(true);
    await run(async () => {
      try {
        const { space: got } = await client.setSpaceProjects(space.name, next);
        setProjects(got.projects ?? next);
        onChanged?.();
      } catch (e) {
        setProjects(before);
        throw e;
      }
    });
    setBusy(false);
  }

  async function remove() {
    setBusy(true);
    await run(async () => {
      await client.removeSpace(space.name);
      onRemoved();
    });
    setBusy(false);
  }

  const name = newFile.trim().replace(/\.md$/i, '');
  return (
    <dialog ref={dialog} className="dialog space-dialog space-settings-dialog" data-page={page ?? undefined} {...dialogProps}>
      <SheetBar onClose={dismiss} title={page ? PAGE_TITLE[page] : undefined} onBack={page ? () => open(null) : undefined} backLabel={space.name} />
      <div className="space-settings">
        <header className="ns-head">
          {page && (
            <button type="button" className="icon-btn space-back" onClick={() => open(null)} aria-label={`Back to ${space.name}`}>
              <Icon name="back" size={18} />
            </button>
          )}
          <h2>{page ? PAGE_TITLE[page] : space.name}</h2>
        </header>
        {!page && <p className="hint">
          {attachable ? 'Space' : KIND_LABEL[space.kind]}
          {multiHost ? ` on ${host}` : ''}
          {space.path ? (
            <>
              {' · '}
              <code>{space.path}</code>
              {!space.exists && ' (gone)'}
            </>
          ) : null}
          {' · '}
          {space.live === 1 ? '1 session running' : `${space.live} sessions running`}
          {space.conversations > 0 && (space.conversations === 1 ? ' · 1 conversation' : ` · ${space.conversations} conversations`)}
        </p>}
        {error && <p className="form-error" role="alert">{error}</p>}

        {!page && onRenamed && (
          <form
            className="inline-form space-section space-rename"
            onSubmit={(e) => {
              e.preventDefault();
              setBusy(true);
              void run(async () => {
                const { space: got } = await client.renameSpace(space.name, title.trim());
                onRenamed(got.name);
              }).finally(() => setBusy(false));
            }}
          >
            <label className="field">
              <span>Name</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={64} required autoCapitalize="words" />
            </label>
            <button type="submit" className="btn small" disabled={busy || !title.trim() || title.trim() === space.name}>
              Rename
            </button>
          </form>
        )}

        {!page && attachable && (
          <section className="space-section">
            <h3>Projects</h3>
            <p className="hint">
              A project is in one Space: attached here, it leaves the other.
            </p>
            <div className="field">
              <ProjectsPicker value={projects} known={known} onChange={(next) => void saveProjects(next)} disabled={busy} />
            </div>
          </section>
        )}

        {!page && (
          <ul className="space-pages">
            {hasContext && <PageRow page="preferences" onOpen={open} sub={prefs && prefs.text !== prefs.saved ? 'Not saved' : undefined} />}
            {hasContext && <PageRow page="memory" onOpen={open} sub={memory ? (memory.length === 1 ? '1 file' : `${memory.length} files`) : undefined} />}
            <PageRow page="remove" onOpen={open} />
          </ul>
        )}

        {hasContext ? (
          <>
            <section className="space-section" hidden={page !== 'preferences'}>
              <p className="hint">
                Every agent here reads this first, a running one from its next conversation.{!plain && ' It stays out of your Git repository.'}
              </p>
              {prefs ? (
                <>
                  <div className="field">
                    <textarea data-saved={prefs.saved} className="mono" rows={12} value={prefs.text} onChange={(e) => setPrefs({ ...prefs, text: e.target.value })} aria-label="Preferences" />
                  </div>
                  <div className="actions">
                    {saved && <span className="hint" role="status">Saved</span>}
                    <button type="button" className="btn primary small" disabled={busy || prefs.text === prefs.saved} onClick={() => void savePreferences()}>
                      Save preferences
                    </button>
                  </div>
                </>
              ) : (
                !error && <Loading />
              )}
            </section>
            <section className="space-section" hidden={page !== 'memory'}>
              <p className="hint">
                What agents here keep for one another, from one conversation to the next.
              </p>
              {memory === null ? (
                !error && <Loading />
              ) : (
                memory.map((f) => (
                  <MemoryRow
                    key={f.name}
                    file={f}
                    onSave={(text) =>
                      run(async () => {
                        const got = await client.putSpaceMemory(space.name, f.name, text, f.updatedAt > 0 ? f.updatedAt : undefined);
                        setMemory((m) => m && m.map((x) => (x.name === f.name ? got : x)));
                      })
                    }
                    onDelete={
                      f.name === 'MEMORY.md'
                        ? undefined
                        : () =>
                            run(async () => {
                              await client.deleteSpaceMemory(space.name, f.name);
                              await loadMemory();
                            })
                    }
                  />
                ))
              )}
              <form
                className="inline-form space-new-memory field"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!name) return;
                  if (name.toUpperCase() === 'MEMORY') {
                    setError('MEMORY.md is the memory index: edit it above instead of adding a file named MEMORY.');
                    return;
                  }
                  void run(async () => {
                    await client.putSpaceMemory(space.name, `${name}.md`, `# ${name}\n`);
                    setNewFile('');
                    await loadMemory();
                  });
                }}
              >
                <input value={newFile} onChange={(e) => setNewFile(e.target.value)} placeholder="New file, like decisions" aria-label="New memory file" maxLength={77} autoCapitalize="off" spellCheck={false} />
                <button type="submit" className="btn small" disabled={!name}>
                  Add
                </button>
              </form>
            </section>
          </>
        ) : !page && (
          <p className="note">
            <span>
              {space.kind === 'repo'
                ? "Agents here read the repository's own AGENTS.md and CLAUDE.md; ah doesn't write into it."
                : 'A folder sessions ran in. Its own files, if any, are what agents read.'}
            </span>
          </p>
        )}

        <section className="space-section" hidden={page !== 'remove'}>
          <p className="hint">{space.live > 0 && !attachable ? `End its ${space.live === 1 ? 'session' : `${space.live} sessions`} first.` : removalText(space)}</p>
          <div className="actions">
            <button type="button" className="btn danger" disabled={busy || (space.live > 0 && !attachable)} onClick={() => void remove()}>
              <span className="ellipsis">Remove {space.name}</span>
            </button>
          </div>
        </section>
      </div>
    </dialog>
  );
}


/**
 * Move to Space… (SPC-6): any Space on the session's host, back to its project's (when attached),
 * or none. `spaced`: a spaces 3 host (an older one has no "its project's" and no "none").
 */
export function MoveToSpaceDialog({ client, host, uid, title, current, projectPath, home, spaced, onClose, onMoved }: { client: HostApi; host: string; uid: string; title: string; current: string | null; projectPath: string; home: string; spaced: boolean; onClose: () => void; onMoved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(dialog, onClose);
  const [list, setList] = useState<SpaceView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    let live = true;
    client.spaces().then(
      (l) => live && setList(l.spaces.filter((s) => s.kind === 'space')),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
  }, [client]);
  const own = spaced && list ? attachedSpaceFor(list, projectPath, home) : null;
  async function move(space: string | null) {
    setBusy(true);
    setError(null);
    try {
      await client.setSessionSpace(uid, space);
      onMoved();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  const option = (key: string, label: string, detail: string | null, on: boolean, value: string | null) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={on} disabled={busy} className="space-move-option" onClick={() => void move(value)}>
      <span className="grow menu-item-text">
        <span dir="auto">{label}</span>
        {detail && <span className="menu-item-detail">{detail}</span>}
      </span>
      {on && <Icon name="check" size={15} />}
    </button>
  );
  return (
    <dialog ref={dialog} className="dialog space-dialog" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <form onSubmit={(e) => e.preventDefault()}>
        <header className="ns-head">
          <h2>Move to Space</h2>
        </header>
        <p className="hint">
          Where <strong>{title}</strong> belongs: its Space's preferences, memory and Chief of Staff apply from its next conversation.
        </p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="menu space-move-list" role="menu" aria-label="Spaces">
          {list === null && !error && <Loading />}
          {(list ?? []).map((s) => option(s.name, s.name, (s.projects ?? []).map(projectName).join(', ') || null, current === s.name, s.name))}
          {spaced && own && own !== current && option('own', `Back to ${own}`, `the Space ${projectName(projectPath)} is attached to`, false, null)}
          {spaced && (
            <button
              type="button"
              role="menuitem"
              disabled={busy}
              className="space-move-option"
              onClick={() => {
                onClose();
                newSpace({ project: projectPath, host });
              }}
            >
              <span className="grow menu-item-text">
                <span>New Space…</span>
                <span className="menu-item-detail">{projectPath === '~' ? 'and choose what belongs in it' : `with the sessions of ${projectName(projectPath)}`}</span>
              </span>
              <Icon name="plus" size={15} />
            </button>
          )}
          {option('none', 'No Space', spaced && own ? `even though ${projectName(projectPath)} is attached to ${own}` : null, !current, spaced ? '' : null)}
        </div>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={dismiss}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}

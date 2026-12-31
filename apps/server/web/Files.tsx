import { useEffect, useRef, useState } from 'react';
import { age } from './agents.ts';
import { shellQuote, type FsEntry, type FsListing, type HostApi } from './api.ts';
import { askText } from './askMore.ts';
import { AhMenu } from './AhMenu.tsx';
import { Icon } from './icons.tsx';
import { Popover } from './ModelPicker.tsx';
import { errorText } from './errors.ts';
import { FileDownload, FilesDownload, downloadFiles } from './FileDownload.tsx';
import { PathName } from './PathName.tsx';
import { FolderDownload } from './FolderDownload.tsx';

// File explorer + transfer. Browse the host from the session's folder, pull files
// down to this device, push files up into any folder, and hand a path to the
// session: as an @mention for agents that support it, a quoted path otherwise.
type Props = {
  fs: HostApi['fs'];
  /** Absolute (or ~) folder to open in; usually the session's cwd. */
  start: string;
  /** The session's cwd, so inserted paths can be relative to it. */
  cwd: string;
  agent: string | null;
  onInsert: (text: string) => void;
  /** Opens a file to read where you are (FilePreview), in place of the panel's own plain look. */
  onOpenFile?: (path: string) => void;
  /**
   * What a row's actions are, in place of Insert (a Space's: Send to its Chief, Copy Path):
   * each its button's words and what it says to a screen reader about this file.
   */
  rowActions?: (path: string, name: string) => Array<{ label: string; aria: string; run: () => void }>;
  archives?: boolean;
};

const MENTION_AGENTS = new Set(['claude', 'codex', 'gemini', 'opencode']);

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

const isImage = (name: string) => /\.(png|jpe?g|gif|webp|avif)$/i.test(name);

export function relativeTo(cwd: string, path: string): string {
  if (path === cwd) return '.';
  return path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path;
}

export function FilesPanel({ fs, start, cwd, agent, onInsert, onOpenFile, rowActions, archives = false }: Props) {
  const [listing, setListing] = useState<FsListing | null>(null);
  const [path, setPath] = useState(start);
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ path: string; text?: string } | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [mention, setMention] = useState(() => MENTION_AGENTS.has(agent ?? ''));
  const [rootList, setRootList] = useState<string[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [folderDownload, setFolderDownload] = useState<string | null>(null);
  const crumbsRef = useRef<HTMLElement>(null);

  const load = (p = path) => {
    setError(null);
    fs.list(p, hidden)
      .then((l) => {
        setListing(l);
        setPath(l.path);
        if (l.roots) setRootList(l.roots);
      })
      .catch((e) => {
        setError(e.message);
        // Learn the browsable roots even when this folder is off-limits.
        if (!rootList.length) fs.list('', false).then((l) => setRootList(l.roots ?? [])).catch(() => {});
      });
  };
  useEffect(() => load(path), [path, hidden]);
  useEffect(() => setSelected(new Set()), [path, hidden]);
  const chosen = (listing?.entries ?? []).filter((e) => e.type === 'file' && selected.has(e.name)).map((e) => ({ name: e.name, url: fs.url(`${listing!.path}/${e.name}`.replace(/\/+/g, '/'), true) }));

  function insert(abs: string) {
    const rel = relativeTo(cwd, abs);
    onInsert(mention ? `@${rel} ` : `${shellQuote(rel)} `);
  }

  async function open(e: FsEntry) {
    const abs = `${listing!.path}/${e.name}`.replace(/\/+/g, '/');
    if (e.type === 'dir') return setPath(abs);
    if (onOpenFile) return onOpenFile(abs);
    if (isImage(e.name)) return setPreview({ path: abs });
    if (e.size > 1024 * 1024) return setPreview({ path: abs, text: '(too large to preview — download it instead)' });
    const res = await fetch(fs.url(abs));
    const type = res.headers.get('content-type') ?? '';
    setPreview({ path: abs, text: type.startsWith('text/') ? await res.text() : '(binary file — download it instead)' });
  }

  async function uploadFiles(files: FileList | File[]) {
    if (!listing) return;
    const done: string[] = [];
    try {
      for (const f of files) {
        setUploading(f.name);
        done.push(await fs.upload(listing.path, f));
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setUploading(null);
      load();
    }
    return done;
  }

  async function newFolder() {
    if (!listing) return;
    await askText({
      title: 'New folder',
      label: 'Name',
      placeholder: 'notes',
      confirm: 'Create',
      failed: "Couldn't make it",
      save: async (name) => {
        await fs.mkdir(`${listing.path}/${name}`);
        load();
      },
    });
  }

  const crumbs = (listing?.path ?? path).split('/').filter(Boolean);
  // Long paths: keep the current folder in view, not the root.
  useEffect(() => {
    const el = crumbsRef.current;
    if (!el) return;
    el.scrollLeft = el.scrollWidth;
    // The start is cut off: fade it, as the phone's tabs and key bar do, so it reads as more.
    el.classList.toggle('clipped', el.scrollWidth > el.clientWidth + 1);
  }, [listing]);

  return (
    <div
      className="fs"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        setDragging(false);
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          uploadFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="fs-bar">
        <button className="icon-btn small" disabled={!listing?.parent} onClick={() => listing?.parent && setPath(listing.parent)} title="Up" aria-label="Up">
          <Icon name="up" size={14} />
        </button>
        <nav className="crumbs" aria-label="Path" ref={crumbsRef}>
          <button className="linkish" onClick={() => setPath('/')}>
            /
          </button>
          {crumbs.map((c, i) => (
            <span key={i}>
              <button className="linkish" onClick={() => setPath('/' + crumbs.slice(0, i + 1).join('/'))}>
                {c}
              </button>
              {i < crumbs.length - 1 ? '/' : ''}
            </span>
          ))}
        </nav>
        {/* Its room until the host has said where you can go: the path doesn't move aside for it. */}
        {!rootList.length && !listing && <span className="icon-btn small fs-room" aria-hidden="true" />}
        {rootList.length > 0 && (
          <Popover className="icon-btn small" title="Go to…" label={<Icon name="files" size={15} />} up={false} align="right" menu="Browsable folders">
            {(close) => (
              <div className="picker panel-menu mono">
                {rootList.map((r) => (
                  <button key={r} type="button" role="menuitem" onClick={() => { close(); setPath(r); }}>
                    <span>{r}</span>
                  </button>
                ))}
              </div>
            )}
          </Popover>
        )}
        <button className="icon-btn small" onClick={() => setPath(cwd)} title="Session folder" aria-label="Session folder">
          <Icon name="home" size={15} />
        </button>
        <button className={`icon-btn small ${hidden ? 'on' : ''}`} onClick={() => setHidden(!hidden)} title="Show hidden files" aria-label="Show hidden files" aria-pressed={hidden}>
          <Icon name="view" size={15} />
        </button>
        <button className="icon-btn small" onClick={newFolder} title="New folder" aria-label="New folder">
          <Icon name="folder-plus" size={15} />
        </button>
      </div>

      <div className="fs-transfer">
        {selecting ? <>
          <span className="fs-selected" role="status">{chosen.length} selected</span>
          <FilesDownload files={chosen} filled disabled={!chosen.length} />
          <button className="btn ghost small" onClick={() => { setSelecting(false); setSelected(new Set()); }}>Cancel</button>
        </> : <button className="btn ghost small" aria-pressed={selecting} onClick={() => setSelecting(true)}>Select files</button>}
        {archives && listing && !selecting && <><span className="spacer" /><FolderHeadMenu onDownload={() => setFolderDownload(listing.path)} /></>}
      </div>

      <div className="fs-list">
        {error && <p className="form-error" role="alert">{error}</p>}
        {listing && listing.entries.length === 0 && <p className="hint">Empty folder. Drop files here to upload them.</p>}
        <ul>
          {listing?.entries.map((e) => {
            const abs = `${listing.path}/${e.name}`.replace(/\/+/g, '/');
            return (
              <li key={e.name} className={`fs-row ${e.type}`}>
                {selecting && e.type === 'file' && <label className="fs-select"><input type="checkbox" aria-label={`Select ${e.name}`} checked={selected.has(e.name)} onChange={(ev) => setSelected((s) => { const next = new Set(s); if (ev.target.checked) next.add(e.name); else next.delete(e.name); return next; })} /></label>}
                <button className="fs-name" onClick={() => open(e)}>
                  <span aria-hidden className="fs-icon">
                    {e.type === 'dir' ? '▸' : isImage(e.name) ? '▣' : ''}
                  </span>
                  <span className="fs-label">{e.name}</span>
                  {e.type === 'file' && (
                    <span className="fs-size">
                      {size(e.size)}
                      {e.mtime ? ` · ${age(e.mtime)}` : ''}
                    </span>
                  )}
                </button>
                {rowActions ? (
                  <>
                    {rowActions(abs, e.name).map((a) => (
                      <button key={a.label} className="btn ghost small fs-act" onClick={a.run} aria-label={a.aria}>
                        {a.label}
                      </button>
                    ))}
                    <RowMenu name={e.name} actions={rowActions(abs, e.name)} download={e.type === 'file' ? fs.url(abs, true) : null} downloadFolder={archives && e.type === 'dir' ? () => setFolderDownload(abs) : undefined} />
                  </>
                ) : (
                  <button className="btn ghost small fs-insert" onClick={() => insert(abs)} title={`Insert ${mention ? '@mention' : 'path'} into the session`}>
                    Insert
                  </button>
                )}
                {e.type === 'file' && (
                  <FileDownload url={fs.url(abs, true)} name={e.name} ariaLabel={`Download ${e.name}`} />
                )}
                {archives && e.type === 'dir' && !rowActions && <RowMenu name={e.name} actions={[]} download={null} downloadFolder={() => setFolderDownload(abs)} />}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="fs-foot">
        <label className="check">
          <input type="checkbox" switch="" checked={mention} onChange={(e) => setMention(e.target.checked)} />
          <span>@mention</span>
        </label>
        <span className="spacer" />
        {rowActions ? (
          rowActions(listing?.path ?? path, crumbs.at(-1) ?? '/').map((a) => (
            <button key={a.label} className="btn ghost small" onClick={a.run} aria-label={`${a.aria} (this folder)`}>
              {a.label}
            </button>
          ))
        ) : (
          <button className="btn ghost small" onClick={() => insert(listing?.path ?? path)}>
            Insert folder
          </button>
        )}
        <label className="btn small">
          {uploading ? `Uploading ${uploading}…` : 'Upload here'}
          <input type="file" multiple hidden onChange={(e) => e.target.files && uploadFiles(e.target.files)} />
        </label>
      </div>

      {dragging && <div className="drop-hint">Drop to upload into {crumbs.at(-1) ?? '/'}</div>}
      {folderDownload && <FolderDownload url={fs.url(folderDownload)} onClose={() => setFolderDownload(null)} />}

      {preview && (
        <div className="fs-preview" onClick={() => setPreview(null)}>
          <div className="fs-preview-card" onClick={(e) => e.stopPropagation()}>
            <div className="capture-head fs-preview-head">
              <h2 className="fs-preview-name">{preview.path.split('/').at(-1)}</h2>
              <span className="fs-preview-path mono"><PathName path={preview.path} folderOnly /></span>
              <div className="fs-preview-actions">
                <FileDownload filled url={fs.url(preview.path, true)} name={preview.path.split('/').at(-1)!} />
                <button className="btn ghost small" onClick={() => insert(preview.path)}>
                  Insert
                </button>
                <span className="spacer" />
                <button className="icon-btn small" aria-label="Close" onClick={() => setPreview(null)}>
                  <Icon name="close" size={16} />
                </button>
              </div>
            </div>
            {preview.text !== undefined ? <pre>{preview.text}</pre> : <img src={fs.url(preview.path)} alt="" />}
          </div>
        </div>
      )}
    </div>
  );
}

/** A phone's row: its actions in a menu (an action sheet), not buttons that push its name off. */
function RowMenu({ name, actions, download, downloadFolder }: { name: string; actions: Array<{ label: string; run: () => void }>; download: string | null; downloadFolder?: () => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const items = [
    ...actions.map((a) => ({ id: a.label, label: a.label, onAction: a.run })),
    ...(download
      ? [
          {
            id: 'download',
            label: 'Download',
            onAction: () => {
              downloadFiles([{ url: download, name }]);
            },
          },
        ]
      : []),
    ...(downloadFolder ? [{ id: 'download-folder', label: 'Download folder', onAction: downloadFolder }] : []),
  ];
  return (
    <span className={`menu-wrap fs-row-menu${downloadFolder ? ' fs-row-menu-always' : ''}`}>
      <button ref={button} className="icon-btn small" aria-label={`${name}: more`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="more" size={16} />
      </button>
      <AhMenu label={name} trigger={button} open={open} onOpenChange={setOpen} sheet items={items} />
    </span>
  );
}

/** The folder head's "…": downloading the folder lives here, not in the transfer bar. */
function FolderHeadMenu({ onDownload }: { onDownload: () => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span className="menu-wrap">
      <button ref={button} className="icon-btn small" aria-label="This folder: more" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="more" size={16} />
      </button>
      <AhMenu label="This folder" trigger={button} open={open} onOpenChange={setOpen} sheet
        items={[{ id: 'download-folder', label: 'Download folder', onAction: onDownload }]} />
    </span>
  );
}

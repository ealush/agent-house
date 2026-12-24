// A layer's files before its lines, by folder, with what you've marked viewed: What changed the
// biggest first, the Files menu in the diff's order. The app's "What changed" and its Files menu; Viewed is GitHub's box, per
// layer at its head (a new revision starts over), kept while the tab lives.
import { useState } from 'react';
import type { FileDiff } from '../patch.ts';
import { Icon } from '../icons.tsx';
import { Popover } from '../ModelPicker.tsx';

export type Folder = { dir: string; files: FileDiff[]; size: number };

const size = (f: FileDiff) => f.add + f.del;
const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const nameOf = (path: string) => path.split('/').pop() ?? path;

/** Files by folder: the folder with the most change first, and in each the biggest file first. */
export function groupFiles(files: FileDiff[]): Folder[] {
  const by = new Map<string, FileDiff[]>();
  for (const f of files) by.set(dirOf(f.path), [...(by.get(dirOf(f.path)) ?? []), f]);
  return [...by]
    .map(([dir, fs]) => ({ dir, files: fs.toSorted((a, b) => size(b) - size(a)), size: fs.reduce((n, f) => n + size(f), 0) }))
    .toSorted((a, b) => b.size - a.size);
}

/** Files as the diff has them, under their folder's name each time it changes. */
export function filesInOrder(files: FileDiff[]): { dir: string; files: FileDiff[] }[] {
  const out: { dir: string; files: FileDiff[] }[] = [];
  for (const f of files) {
    const last = out.at(-1);
    if (last?.dir === dirOf(f.path)) last.files.push(f);
    else out.push({ dir: dirOf(f.path), files: [f] });
  }
  return out;
}

// ---------- Viewed: per stack, layer and head; in memory, and in this tab's sessionStorage

const marks = new Map<string, Set<string>>();
const slot = (key: string) => `ah.review.viewed:${key}`;
function read(key: string): Set<string> {
  let v = marks.get(key);
  if (!v) {
    try {
      v = new Set(JSON.parse(sessionStorage.getItem(slot(key)) ?? '[]') as string[]);
    } catch {
      v = new Set();
    }
    marks.set(key, v);
  }
  return v;
}

/** The files marked viewed at `key` (stack, layer and head), and how to mark one. */
export function useViewed(key: string): [Set<string>, (path: string, on: boolean) => void] {
  const [, redraw] = useState(0);
  return [
    read(key),
    (path, on) => {
      const next = new Set(read(key));
      if (on) next.add(path);
      else next.delete(path);
      marks.set(key, next);
      try {
        sessionStorage.setItem(slot(key), JSON.stringify([...next]));
      } catch {}
      redraw((n) => n + 1);
    },
  ];
}

function Counts({ f }: { f: FileDiff }) {
  return (
    <span className="inv-counts mono">
      <span className="add-n">+{f.add}</span> <span className="del-n">−{f.del}</span>
    </span>
  );
}

/** "What changed": a phone's Overview, before the diff. Four folders, then the rest on asking. */
export function FileInventory({ files, viewed, onOpen }: { files: FileDiff[]; viewed: Set<string>; onOpen: (path: string) => void }) {
  const [all, setAll] = useState(false);
  if (!files.length) return null;
  const folders = groupFiles(files);
  const shown = all ? folders : folders.slice(0, 4);
  const add = files.reduce((n, f) => n + f.add, 0);
  const del = files.reduce((n, f) => n + f.del, 0);
  return (
    <section className="inventory" aria-label="What changed">
      <h3 className="card-label inv-head">
        <span className="grow">What changed</span>
        <span className="mono faint">
          {files.length} file{files.length === 1 ? '' : 's'} · {[...viewed].filter((p) => files.some((f) => f.path === p)).length} viewed · +{add} −{del}
        </span>
      </h3>
      {shown.map((d) => (
        <div key={d.dir} className="inv-folder">
          <p className="inv-dir mono" title={d.dir || 'The top of the repository'}>
            {d.dir ? `${d.dir}/` : '(top)'}
          </p>
          <ul>
            {d.files.map((f) => (
              <li key={f.path}>
                <button type="button" className={`inv-file ${viewed.has(f.path) ? 'viewed' : ''}`} onClick={() => onOpen(f.path)} aria-label={`${nameOf(f.path)}${viewed.has(f.path) ? ', viewed' : ''}, +${f.add} −${f.del}: open it in the diff`}>
                  <Icon name={viewed.has(f.path) ? 'check' : 'file'} size={14} />
                  <span className="inv-name ellipsis">{nameOf(f.path)}</span>
                  <Counts f={f} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {folders.length > 4 && (
        <button type="button" className="btn ghost small" onClick={() => setAll(!all)}>
          {all ? 'Fewer folders' : `All ${folders.length} folders`}
        </button>
      )}
    </section>
  );
}

/** Above the diff: every file in its order there, a pick away, with what you've viewed. */
export function FilesMenu({ files, viewed, onOpen }: { files: FileDiff[]; viewed: Set<string>; onOpen: (path: string) => void }) {
  if (files.length < 2) return null;
  return (
    <Popover
      label={
        <>
          <Icon name="files" size={14} /> Files
          <span className="sr-only">
            , {files.filter((f) => viewed.has(f.path)).length} of {files.length} viewed
          </span>
          <span className="files-seen" aria-hidden>
            {files.filter((f) => viewed.has(f.path)).length}/{files.length}
          </span>
        </>
      }
      className="btn ghost small files-btn"
      align="right"
      up={false}
      title="Jump to a file"
    >
      {(close) => (
        <div className="review-menu files-menu" role="menu" aria-label="Files">
          {filesInOrder(files).map((d) => (
            <div key={d.files[0].path} role="group" aria-label={d.dir || 'The top of the repository'}>
              <p className="inv-dir mono">{d.dir ? `${d.dir}/` : '(top)'}</p>
              {d.files.map((f) => (
                <button key={f.path} type="button" role="menuitem" onClick={() => (close(), onOpen(f.path))}>
                  <Icon name={viewed.has(f.path) ? 'check' : 'file'} size={14} />
                  <span className="grow">{nameOf(f.path)}</span>
                  <Counts f={f} />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </Popover>
  );
}

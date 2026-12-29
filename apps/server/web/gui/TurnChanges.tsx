import { useCallback, useRef, useState, type MouseEvent } from 'react';
import { DiffView } from './DiffView.tsx';
import { lineCount, type Edited } from './turnEdits.ts';

/** What opens does so under the line pressed: the conversation doesn't follow its end past it (GuiSurface.tsx hears this). */
const staysPut = (e: MouseEvent<HTMLElement>) => e.currentTarget.dispatchEvent(new Event('beforematch', { bubbles: true }));

/** And once it's there, the conversation brings it into view. */
const comesIntoView = (el: HTMLElement | null) => void el?.dispatchEvent(new Event('ah:opened', { bubbles: true }));

/** "3 files +24 −6", or the one file's name, on the line that says when a turn ended. Pressed, the lines are under it.
 *  Of a turn that began before what's loaded (`cut`), it's "3+ files": there may be more. */
export function ChangesButton({ files, cut, open, onOpen }: { files: Edited[]; cut: boolean; open: boolean; onOpen: () => void }) {
  const count = lineCount(files);
  const several = `${files.length}${cut ? '+' : ''} files`;
  const one = files.length === 1 && !cut;
  const said = `Edited ${one ? files[0].path : cut ? `at least ${files.length} file${files.length === 1 ? '' : 's'}` : several}${count && `: ${count.replace('+', 'added ').replace('−', 'removed ')}`}`;
  return (
    <button type="button" className={`turn-changes-button${open ? ' open' : ''}`} aria-expanded={open} aria-label={said} onClick={(e) => { if (!open) staysPut(e); onOpen(); }}>
      <span className={one ? 'turn-files' : undefined} dir="auto">{one ? files[0].path.split('/').pop() : several}</span>
      {count && <span className="turn-count">{count}</span>}
      <span className="tool-caret" aria-hidden>
        ›
      </span>
    </button>
  );
}

function File({ file, alone }: { file: Edited; alone: boolean }) {
  const [open, setOpen] = useState(alone);
  const pressed = useRef(false);
  const body = useCallback((el: HTMLElement | null) => (pressed.current ? comesIntoView(el) : undefined), []);
  return (
    <div className={`tool${open ? ' open' : ''}`}>
      <button type="button" className="tool-head" aria-expanded={open} onClick={(e) => { if (!open) staysPut(e); pressed.current = true; setOpen(!open); }}>
        <span className="tool-summary mono" dir="auto">{file.path}</span>
        <span className="turn-count">{lineCount([file])}</span>
        <span className="tool-caret" aria-hidden>
          ›
        </span>
      </button>
      {open && <div ref={body} className="tool-body">{file.lines.length ? <DiffView lines={file.lines} /> : <p className="muted">Its lines aren’t here.</p>}</div>}
    </div>
  );
}

export const TurnChanges = ({ files }: { files: Edited[] }) => (
  <div ref={comesIntoView} className="turn-changes">
    {files.map((f) => (
      <File key={f.path} file={f} alone={files.length === 1} />
    ))}
  </div>
);

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HostApi, State } from './api.ts';
import { age } from './agents.ts';
import { askConfirm } from './ask.tsx';
import { HANDOFF_MAX, fileNameFor } from './NoteActions.tsx';
import { FileUnder, HandToSession, SaveAsFile } from './NoteSheets.tsx';
import { AhMenu, dangerApart, type MenuEntry } from './AhMenu.tsx';
import { Icon } from './icons.tsx';
import { NotePreview, NoteText, useNoteFiles, type NoteTextHandle } from './NoteText.tsx';
import { noteTitle, type Note, type NoteSession, type NotesBook } from './notes.ts';
import { NewButton, SectionLabel } from './PageHead.tsx';
import { PageHead } from './PageTitle.tsx';
import { usePullRefresh } from './pull.ts';
import { useReading } from './reading.ts';
import { EmptyState } from './loadingStates.tsx';
import { useNotes } from './useNotes.ts';
import { canShare, shareLink } from './share.ts';
import { focusWhenThere } from './keepKeyboard.ts';
import { holdKeyboard } from './holdKeyboard.ts';
import { usePressMenu, type PressItem } from './PressMenu.tsx';
import { Swipe, type SwipeAction } from './Swipe.tsx';
import { announce } from './announce.ts';
import { copyText } from './selection.ts';

const toast = (text: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: text }));
const ago = (t: number) => (age(t) === 'now' ? 'just now' : `${age(t)} ago`);
const folder = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

/** #notes, or #notes/<id>: the note open on this page. */
export const notesHash = (id?: string | null) => (id ? `notes/${id}` : 'notes');
function parseNotesHash(hash: string): string | null {
  const m = hash.replace(/^#/, '').match(/^notes\/([0-9a-fA-F-]{36})$/);
  return m ? m[1].toLowerCase() : null;
}

function useOpenNote() {
  const [id, setId] = useState(() => parseNotesHash(location.hash));
  useEffect(() => {
    const on = () => setId(parseNotesHash(location.hash));
    window.addEventListener('popstate', on);
    window.addEventListener('hashchange', on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener('hashchange', on);
    };
  }, []);
  /** Opening a note is a history entry (Back goes to the list on a phone); fixing up the current one replaces it. */
  const go = useCallback((next: string | null, opts: { replace?: boolean } = {}) => {
    const entry = { ah: { page: 'notes', selected: null }, back: { page: 'notes', selected: null } };
    const url = `#${notesHash(next)}`;
    if (opts.replace) history.replaceState({ ...history.state, ...entry }, '', url);
    else history.pushState(entry, '', url);
    setId(next);
  }, []);
  return [id, go] as const;
}

/** Notes by project, as the sidebar groups sessions: the unfiled first, then each project by name. */
export function noteGroups(notes: Note[], multiHost: boolean): Array<{ key: string; label: string; notes: Note[] }> {
  const groups = new Map<string, { key: string; label: string; notes: Note[] }>();
  for (const n of notes) {
    const key = n.project ? `${n.project.host}:${n.project.path}` : '';
    const label = n.project ? (multiHost ? `${folder(n.project.path)} · ${n.project.host}` : folder(n.project.path)) : 'Notes';
    if (!groups.has(key)) groups.set(key, { key, label, notes: [] });
    groups.get(key)!.notes.push(n);
  }
  return [...groups.values()].sort((a, b) => (a.key === '' ? -1 : b.key === '' ? 1 : a.label.localeCompare(b.label)));
}

/** Who wrote a note's version (server/notes/api.ts `who`), as you'd say it. */
const writerName = (w: string) => (w.startsWith('device:') ? w.slice(7) : w.startsWith('token:') ? `The ${w.slice(6)} token` : 'The host itself');

/** A saved file's path inside the note's project, or from its folder's name. */
const shortPath = (path: string, project?: string) => (project && path.startsWith(`${project.replace(/\/+$/, '')}/`) ? path.slice(project.replace(/\/+$/, '').length + 1) : path.split('/').slice(-2).join('/'));

/**
 * The session a note went to last (SCR-8): its title as it's called now when it's running,
 * its key to open it by, or `ended` when it isn't.
 */
function wentTo(n: Note, state: State): { title: string; key: string | null; via: NoteSession['via'] } | null {
  const s = n.sessions[0];
  if (!s) return null;
  const live = state.windows.find((w) => w.uid === s.uid && (w.host || state.hostname) === s.host);
  return { title: live?.title || s.title || 'a session', key: live ? (s.host === state.hostname ? s.uid : `${s.host}/${s.uid}`) : null, via: s.via };
}

const SYNC_WORD = { synced: 'Saved', saving: 'Saving…', offline: 'Offline', conflict: 'Changed elsewhere too', refused: 'Kept here only' } as const;

/** What a row's menu asks of the note it opens: one of its sheets, or a session started from it. */
export type NoteAsk = 'send' | 'box' | 'file' | 'project' | 'start';
const asks = new Map<string, NoteAsk>();
/** Its editor, as it opens, does what the row's menu asked (once). */
export const askOnOpen = (id: string, ask: NoteAsk) => asks.set(id, ask);

/**
 * A note row's long-press menu, as the app's (NoteRowMenu): Open, then what the note's own
 * menu does. `open` opens it (with what to do once it's open); `head`: what its place adds.
 */
export function noteRowItems(note: Note, book: NotesBook, o: { open: (ask?: NoteAsk) => void; remove: () => void; head?: PressItem[] }): PressItem[] {
  const ready = !!note.markdown.trim();
  return [
    { label: 'Open', icon: 'external', run: () => o.open() },
    ...(o.head ?? []),
    ...(ready
      ? ([
          { label: 'Send to an agent…', icon: 'send', run: () => o.open('send') },
          { label: "Put in a session's box…", icon: 'reply', run: () => o.open('box') },
          { label: 'Start a session from this…', icon: 'plus', run: () => o.open('start') },
          { label: 'Save as file…', icon: 'file', run: () => o.open('file') },
        ] satisfies PressItem[])
      : []),
    { label: note.project ? `Space: ${folder(note.project.path)}…` : 'File under a Space…', icon: 'files', run: () => o.open('project') },
    ...(ready ? [{ label: 'Copy text', icon: 'copy', run: () => void copyText(note.markdown).then((ok) => toast(ok ? 'Copied the note' : "Couldn't copy")) } satisfies PressItem] : []),
    { label: 'Duplicate', icon: 'copy', run: () => void book.duplicate(note.id) },
    { label: 'Delete', icon: 'trash', danger: true, run: o.remove },
  ];
}

/** Asks first when the note has words in it: it goes from every device. True once it's gone. */
export async function removeNote(book: NotesBook, note: Note): Promise<boolean> {
  if (note.markdown.trim() && !(await askConfirm({ title: `Delete “${noteTitle(note)}”?`, body: 'It goes from every device.', confirm: 'Delete', danger: true }))) return false;
  book.remove(note.id);
  return true;
}

/**
 * A note in a list: its name and when it changed, its sync when that needs saying, and where it went
 * (SCR-8). `menu`: what a right click or its ··· does, for a list that has no ··· of its own.
 */
export function NoteRow({ note, book, state, on, onOpen, press, menu }: { note: Note; book: NotesBook; state: State; on: boolean; onOpen: () => void; /** A finger held on it (usePressMenu's bind). */ press?: object; menu?: () => PressItem[] }) {
  const word = book.syncWord(note);
  const went = wentTo(note, state);
  const [open, setOpen] = useState(false);
  const main = useRef<HTMLButtonElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  // Saving is said in the note itself: a row that grew a line at every pause would push the others about.
  const kept = word !== 'synced' && word !== 'saving';
  const said = kept || went;
  return (
    <div
      className={`list-row${on ? ' on' : ''}`}
      onContextMenu={
        menu &&
        ((e) => {
          e.preventDefault();
          setOpen(true);
        })
      }
    >
      <button ref={main} type="button" className={`list-row-main note-row${said ? ' two' : ''}`} aria-current={on || undefined} onClick={onOpen} {...press}>
        <span className="list-row-text">
          <span className="list-row-title name" dir="auto">
            {noteTitle(note)}
          </span>
          {said && (
            <span className="list-row-sub">
              {kept && <span className={`note-sync ${word}`}>{SYNC_WORD[word]}</span>}
              {kept && went && ' · '}
              {went && (
                <span className="note-went" title={`${went.via === 'start' ? 'Started' : 'Sent to'} ${went.title}`}>
                  <Icon name="chat" size={12} />
                  {went.title}
                </span>
              )}
            </span>
          )}
        </span>
        <span className="list-row-trail">{age(note.updatedAt)}</span>
      </button>
      {menu && (
        <span className="list-row-acts">
          <button ref={more} type="button" className="icon-btn small" aria-label={`${noteTitle(note)}: more`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name="more" size={16} />
          </button>
          <AhMenu label={noteTitle(note)} trigger={more} returnFocus={main} open={open} onOpenChange={setOpen} items={open ? dangerApart(menu().map((it) => ({ id: it.label, label: it.label, icon: it.icon && <Icon name={it.icon} size={16} />, danger: it.danger, onAction: it.run }))) : []} />
        </span>
      )}
    </div>
  );
}

/** What a note can start: a session there (New session, the note as its first message or a file), or one it's handed to. */
type Props = {
  state: State;
  narrow: boolean;
  client: HostApi;
  onNewSession: (o: { cwd?: string; host?: string; prompt: string; noteId: string }) => void;
  onOpenSession: (key: string) => void;
  /** A note in a pane beside the session last open (the app's Open as new pane); not on a phone. */
  onOpenAsPane?: (id: string) => void;
};

/** Scratchpads (docs/spec/15-scratchpads.md): Markdown notes with no agent behind them. */
export function NotesView({ state, narrow, client, onNewSession, onOpenSession, onOpenAsPane }: Props) {
  const book = useNotes();
  // Pulled down from its top on a phone: what changed on the host, then what changed here (pull.ts).
  const pageRef = useRef<HTMLDivElement>(null);
  usePullRefresh(pageRef, () => book.sync());
  const [openId, go] = useOpenNote();
  const notes = book.list();
  const open = openId ? book.get(book.current(openId)) : null;

  // A note kept under a new id (its edits met a deletion elsewhere): the view follows it.
  useEffect(() => {
    if (openId && !open && book.current(openId) !== openId) go(book.current(openId), { replace: true });
  });
  useEffect(() => {
    for (const n of book.takeNotices()) toast(n);
  });
  // On a wide screen the list sits beside the latest note, so the page is never empty beside it.
  useEffect(() => {
    // Not when the address has just moved on to another page: that would bring you back here.
    if (!narrow && !openId && notes[0] && /^#notes\b/.test(location.hash)) go(notes[0].id, { replace: true });
  }, [narrow, openId, notes[0]?.id]);

  const create = () => {
    // Inside the tap, so a phone's keyboard comes up for the note that mounts after it.
    holdKeyboard();
    const n = book.create();
    go(n.id);
    focusWhenThere('.note-text');
  };
  // A finger held on a row: the note's menu; swiped left: Delete (as the app's list).
  const { bind, menu } = usePressMenu();
  const remove = async (n: Note) => {
    if ((await removeNote(book, n)) && openId === n.id) go(null, { replace: true });
  };
  const swipes = (n: Note): SwipeAction[] => [{ label: 'Delete', icon: 'trash', tone: 'danger', run: () => void remove(n) }];
  const openRow = (n: Note, ask?: NoteAsk) => {
    if (ask) askOnOpen(n.id, ask);
    go(n.id, { replace: !narrow && !!openId });
  };

  const items = (n: Note) => noteRowItems(n, book, { open: (ask) => openRow(n, ask), remove: () => void remove(n) });

  const list = (
    <div className="notes-list">
      {notes.length === 0 ? (
        <EmptyState icon="note" title="No notes yet" detail={`Think something through here, then hand it to an agent or keep it in a Space. Notes work offline and are kept on ${state.hostname}.`} action={<NewButton label="New note" onClick={create} />} />
      ) : (
        noteGroups(notes, state.hosts.length > 1).map((g, _, all) => (
          <section key={g.key || 'none'} className="notes-group">
            {/* Projects get a heading; notes in none, alone, need no "Notes" under the page's own title. */}
            {(g.key || all.length > 1) && (
              <SectionLabel first={g === all[0]} count={g.notes.length}>
                {g.key ? g.label : 'Not in a Space'}
              </SectionLabel>
            )}
            <ul className="list-rows" data-rove=".list-row-main">
              {g.notes.map((n) => (
                <li key={n.id}>
                  <Swipe actions={swipes(n)}>
                    <NoteRow note={n} book={book} state={state} on={open?.id === n.id} onOpen={() => openRow(n)} press={bind(() => items(n))} menu={narrow ? undefined : () => items(n)} />
                  </Swipe>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );

  return (
    <div className={`page notes-page ${open ? 'has-note' : ''}`} data-title="Notes" ref={pageRef}>
      {menu}
      {(!narrow || !open) && (
        <PageHead title="Notes">{notes.length > 0 && <NewButton label="New note" round={narrow} onClick={create} />}</PageHead>
      )}
      <div className="notes-body">
        {(!narrow || !open) && list}
        {open && <NoteEditor key={open.id} note={open} book={book} narrow={narrow} offline={book.offline} state={state} client={client} onNewSession={onNewSession} onOpenSession={onOpenSession} onBack={() => (history.state?.back ? history.back() : go(null, { replace: true }))} onGone={() => go(null, { replace: true })} onOpen={(id) => go(id)} onOpenAsPane={!narrow && onOpenAsPane ? () => onOpenAsPane(open.id) : undefined} />}
      </div>
    </div>
  );
}

/**
 * A note in a pane beside sessions (Workspace.tsx, a `note:<id>` leaf): its editor, with the
 * pane's own Replace and Close in its menu. Followed to its new id when it's kept under one.
 */
export function NotePane({ id, state, client, onNewSession, onOpenSession, onShow, onReplace, onClose }: Omit<Props, 'narrow' | 'onOpenAsPane'> & { id: string; onShow: (id: string) => void; onReplace: () => void; onClose: () => void }) {
  const book = useNotes();
  const note = book.get(book.current(id));
  useEffect(() => {
    for (const n of book.takeNotices()) toast(n);
  });
  if (!note)
    return (
      <div className="pane-note-gone">
        <p className="hint">This note was deleted.</p>
        <button className="btn small" onClick={onClose}>
          Close pane
        </button>
      </div>
    );
  return (
    <NoteEditor
      key={note.id}
      note={note}
      book={book}
      narrow={false}
      offline={book.offline}
      state={state}
      client={client}
      onNewSession={onNewSession}
      onOpenSession={onOpenSession}
      onBack={onClose}
      onGone={onClose}
      onOpen={onShow}
      extra={[
        { label: 'Replace Pane…', icon: 'pane', run: onReplace },
        { label: 'Close Pane', icon: 'close', run: onClose },
      ]}
    />
  );
}

type EditorProps = Omit<Props, 'narrow' | 'onOpenAsPane'> & {
  onOpenAsPane?: () => void;
  note: Note;
  book: NotesBook;
  narrow: boolean;
  offline: boolean;
  onBack: () => void;
  onGone: () => void;
  onOpen: (id: string) => void;
  /** What its place adds at the head of its menu (a Space's: send to its Chief, promote). */
  extra?: MenuItem[];
};

/** A note open to write in, with what it does in its bar and menu: the Notes page's, and a Space's. */
export function NoteEditor({ note, book, narrow, offline, state, client, onNewSession, onOpenSession, onBack, onGone, onOpen, onOpenAsPane, extra = [] }: EditorProps) {
  const [preview, setPreview] = useState(false);
  const [sheet, setSheet] = useState<'send' | 'box' | 'file' | 'project' | null>(null);
  useReading(narrow);
  const word = book.syncWord(note);
  // Left for another note or another page: what's typed goes now, not after the pause.
  useEffect(() => () => void book.flush(), [book]);
  // Saving… and Saved come and go with every pause, so they're only shown; a note that can't reach
  // the host, or was refused, is said.
  const said = useRef(word);
  useEffect(() => {
    if (word === said.current) return;
    said.current = word;
    if (word === 'offline') announce('Offline. The note is kept on this device until the host is back.');
    if (word === 'refused') announce(`Not saved on the host: ${note.error ?? 'it was refused'}`);
  }, [word, note.error]);
  /** Back or Done on a phone: sent now, and a word that it's saved, as the app's Done says (iOS #52). */
  const edited = useRef(note.version);
  const leave = () => {
    const changed = book.get(note.id)?.version !== edited.current;
    // A host that's slow to answer: said once it has, or after a few seconds as kept here.
    void Promise.race([book.flush(), new Promise((r) => setTimeout(r, 3000))]).then(() => {
      if (!changed) return;
      const now = book.get(note.id);
      const where = now?.project ? ` to ${folder(now.project.path)}` : '';
      toast(!now || book.syncWord(now) === 'synced' ? `Saved${where}` : "Saved on this device; it goes to the host once it's back");
    });
    onBack();
  };
  const went = wentTo(note, state);
  // What it carries (SCR-7): its "@path"s are in its Space when it's filed under one here, else home.
  const files = useNoteFiles(note, book, client);
  const here = note.project && note.project.host === state.hostname ? note.project.path : null;
  const dir = here ?? state.home;
  const text = useRef<NoteTextHandle>(null);
  // A note is named by its first line until you give it a title: the title's box is there only then.
  const [naming, setNaming] = useState(false);
  const titled = !!note.title || naming;
  const titleBox = useRef<HTMLTextAreaElement>(null);
  // As tall as the title: by itself where the browser can (field-sizing), measured otherwise.
  useLayoutEffect(() => {
    const box = titleBox.current;
    if (!box || CSS.supports('field-sizing', 'content')) return;
    const fit = () => {
      box.style.height = 'auto';
      box.style.height = `${box.scrollHeight}px`;
    };
    fit();
    let width = box.clientWidth;
    const watch = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      fit();
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, [titled, note.title]);
  const addTitle = () => {
    setNaming(true);
    // Once the menu has closed and given its focus back.
    setTimeout(() => titleBox.current?.focus(), 50);
  };
  const fileInput = useRef<HTMLInputElement>(null);
  /** Picked files: where the caret is, or at the end while the preview shows. */
  const attach = (list: File[]) => {
    if (!list.length) return;
    if (text.current) return text.current.attach(list);
    files.attach(list, files.shown.text.length);
    setPreview(false);
  };
  // A message can't go while one of its files is still on its way.
  const ready = !!note.markdown.trim() && !files.uploading;
  // Opened from a row's menu to do something: done as it opens.
  useEffect(() => {
    const ask = asks.get(note.id);
    asks.delete(note.id);
    if (ask === 'start') void startSession();
    else if (ask) setSheet(ask);
  }, []);

  /** New session there: the project and host chosen, the note its first message, or a Markdown file of it when long. */
  const startSession = async () => {
    let prompt = note.markdown;
    if (prompt.length > HANDOFF_MAX) {
      try {
        const path = await client.upload(new File([note.markdown], fileNameFor(noteTitle(note)), { type: 'text/markdown' }));
        prompt = `${path} ${noteTitle(note)}`;
      } catch {
        toast("Couldn't attach the note; it's in the box as words instead.");
      }
    }
    onNewSession({ cwd: note.project?.path, host: note.project?.host, prompt, noteId: note.id });
  };

  const remove = async () => {
    if (await removeNote(book, note)) onGone();
  };

  return (
    <article className="note-editor" aria-label={noteTitle(note)}>
      <div className="note-bar">
        {narrow && (
          <button className="icon-btn" onClick={leave} aria-label={history.state?.back && history.state.back.page !== 'notes' ? 'Back' : 'Notes'} data-back>
            <Icon name="back" />
          </button>
        )}
        <span className="grow" />
        <div className="seg" role="radiogroup" aria-label="Show">
          <button role="radio" aria-checked={!preview} className={preview ? '' : 'on'} onClick={() => setPreview(false)}>
            Edit
          </button>
          <button role="radio" aria-checked={preview} className={preview ? 'on' : ''} onClick={() => setPreview(true)}>
            Preview
          </button>
        </div>
        <button className="icon-btn" title="Attach pictures or files (uploaded to the host, kept in the note)" aria-label="Attach files" onClick={() => fileInput.current?.click()}>
          <Icon name="attach" />
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            attach([...(e.target.files ?? [])]);
            // Picking the same file again attaches it again.
            e.target.value = '';
          }}
        />
        <button className="icon-btn" title={files.uploading ? 'Uploading…' : 'Send to an agent'} aria-label="Send to an agent" disabled={!ready} onClick={() => setSheet('send')}>
          <Icon name="send" />
        </button>
        <NoteMenu
          narrow={narrow}
          items={[
            ...(onOpenAsPane ? [{ label: 'Open as new pane', icon: 'pane', run: onOpenAsPane } satisfies MenuItem, null] : []),
            ...(extra.length ? [...extra, null] : []),
            ...(titled ? [] : [{ label: 'Add title', icon: 'edit', run: addTitle } satisfies MenuItem, null]),
            { label: "Put in a session's box…", icon: 'reply', off: !ready, run: () => setSheet('box') },
            { label: 'Start a session from this…', icon: 'plus', off: !ready, run: () => void startSession() },
            null,
            { label: 'Save as file…', icon: 'file', off: !ready, run: () => setSheet('file') },
            // Another device opens it once the host has it.
            ...(canShare ? [{ label: 'Share link…', icon: 'share' as const, off: !note.synced, run: () => shareLink(`${location.origin}/#notes/${note.id}`, noteTitle(note)) }] : []),
            { label: note.project ? `Space: ${note.project.path.split('/').pop()}…` : 'File under a Space…', icon: 'files', run: () => setSheet('project') },
            null,
            { label: 'Copy text', icon: 'copy', off: !ready, run: () => void copyText(note.markdown).then((ok) => toast(ok ? 'Copied the note' : "Couldn't copy")) },
            {
              label: 'Duplicate',
              icon: 'copy',
              run: () => {
                const copy = book.duplicate(note.id);
                if (copy) onOpen(copy.id);
              },
            },
            null,
            { label: 'Delete', icon: 'trash', danger: true, run: () => void remove() },
          ]}
        />
      </div>
      {titled && (
        <textarea
          ref={titleBox}
          className="note-title"
          rows={1}
          value={note.title}
          placeholder="Title"
          aria-label="Title"
          enterKeyHint="next"
          maxLength={200}
          onChange={(e) => {
            const box = e.target;
            // One line, however many it's shown on: a pasted line break is a space, and the caret stays.
            if (/[\r\n]/.test(box.value)) {
              const at = box.selectionStart;
              box.value = box.value.replace(/[\r\n]/g, ' ');
              box.setSelectionRange(at, at);
            }
            // Emptied, it stays while you're in it.
            setNaming(true);
            book.edit(note.id, { title: box.value });
          }}
          onBlur={() => setNaming(false)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            text.current?.focus();
          }}
        />
      )}
      {note.conflict && (
        <div className="note-conflict" role="alert">
          <p>
            <strong>Changed on another device too.</strong> {writerName(note.conflict.writer)} changed it {ago(note.conflict.updatedAt)}, while this one had changes of its own. Nothing was merged: choose which to keep.
          </p>
          <details>
            <summary>Their version</summary>
            <pre className="note-theirs">{note.conflict.markdown}</pre>
          </details>
          <div className="note-conflict-actions">
            <button className="btn small primary" onClick={() => book.resolve(note.id, 'mine')}>
              Keep mine
            </button>
            <button className="btn small" onClick={() => book.resolve(note.id, 'theirs')}>
              Keep theirs
            </button>
            <button className="btn small ghost" onClick={() => book.resolve(note.id, 'both')}>
              Keep both
            </button>
          </div>
        </div>
      )}
      {preview ? (
        <div className="note-preview gui">{note.markdown.trim() ? <NotePreview markdown={note.markdown} client={client} dir={dir} /> : <p className="hint">Nothing written yet.</p>}</div>
      ) : (
        <NoteText ref={text} files={files} client={client} dir={dir} absolute={!here} noteId={note.id} />
      )}
      <footer className="note-foot">
        <span className={`note-sync ${word}`} title={word === 'synced' ? `On ${state.hostname}` : word === 'offline' ? "Kept on this device; it goes to the host once it's back" : undefined}>
          {word === 'refused' ? note.error : word === 'offline' ? 'Offline · kept on this device' : SYNC_WORD[word]}
        </span>
        <span className="grow" />
        {went &&
          (went.key ? (
            <button className="linkish meta note-went" onClick={() => onOpenSession(went.key!)} title={`Open ${went.title}`}>
              <Icon name="chat" size={12} />
              In {went.title}
            </button>
          ) : (
            <span className="meta note-went">
              <Icon name="chat" size={12} />
              Went to {went.title} · ended
            </span>
          ))}
        {note.exports.length > 0 && <span className="meta">Saved as {shortPath(note.exports.at(-1)!.path, note.project?.path)}</span>}
        <span className="meta">Edited {ago(note.updatedAt)}</span>
      </footer>
      {(sheet === 'send' || sheet === 'box') && <HandToSession note={note} state={state} client={client} mode={sheet} onClose={() => setSheet(null)} onOpenSession={onOpenSession} />}
      {sheet === 'file' && <SaveAsFile note={note} state={state} client={client} book={book} onClose={() => setSheet(null)} />}
      {sheet === 'project' && <FileUnder note={note} state={state} client={client} book={book} onClose={() => setSheet(null)} />}
    </article>
  );
}

export type MenuItem = { label: string; icon: Parameters<typeof Icon>[0]['name']; run: () => void; off?: boolean; danger?: boolean } | null;

/** The note's ••• menu (AhMenu): a dropdown on a desktop, an action sheet on a phone. */
function NoteMenu({ items, narrow }: { items: MenuItem[]; narrow: boolean }) {
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const entries: MenuEntry[] = items.map((it, i) =>
    it ? { id: it.label, label: it.label, onAction: it.run, disabled: it.off, danger: it.danger, end: <Icon name={it.icon} size={16} /> } : { separator: true, id: `sep${i}` },
  );
  return (
    <span className="menu-wrap">
      <button ref={more} className="icon-btn" title="More" aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="more" />
      </button>
      <AhMenu label="Note" trigger={more} open={open} onOpenChange={setOpen} sheet={narrow} items={entries} className="note-menu" />
    </span>
  );
}

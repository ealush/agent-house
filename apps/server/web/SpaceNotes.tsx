// A Space's notes (SpacePortal.tsx's Notes tab): the Notes page's own rows and editor
// (NotesView.tsx), with what a Space adds, as the app's Space page has it: a note goes to the
// Space's Chief or into its shared memory from its row, its menu or its editor's menu.
// Loaded when the tab first shows, not with the page; the hand-off to a Chief is the portal's.
import { useEffect, useRef, useState } from 'react';
import type { HostApi, State, Win } from './api.ts';
import { AhMenu } from './AhMenu.tsx';
import { errorText } from './errors.ts';
import { Icon } from './icons.tsx';
import { askOnOpen, noteRowItems, NoteEditor, NoteRow, removeNote, type MenuItem, type NoteAsk } from './NotesView.tsx';
import { usePressMenu } from './PressMenu.tsx';
import { Swipe } from './Swipe.tsx';
import { noteTitle, type Note } from './notes.ts';
import { useNotes } from './useNotes.ts';

const toast = (text: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail: text }));

export type SpaceNotesProps = {
  spaceName: string;
  host: string;
  notes: Note[];
  openId: string | null;
  setOpenId: (id: string | null) => void;
  onCreate: () => void;
  state: State;
  client: HostApi;
  narrow: boolean;
  chiefs: Win[];
  canPromote: boolean;
  onOpenKey: (key: string) => void;
  /** A phone opens a note as the Notes page does, a step Back leaves. */
  onOpenNote: (id: string) => void;
  onNewSession: (o: { cwd?: string; host?: string; prompt: string; noteId: string }) => void;
  /** Hands a note to one of the Space's Chiefs, saying what the host answers (SpacePortal.tsx). */
  sendToChief: (note: Note, chief: Win) => Promise<void>;
};

/** Space-scoped Notes: notes made here are filed under the Space. */
export function SpaceNotesPane({ spaceName, notes, openId, setOpenId, onCreate, state, client, narrow, chiefs, canPromote, onOpenKey, onOpenNote, onNewSession, sendToChief }: SpaceNotesProps) {
  const book = useNotes();
  const [promoting, setPromoting] = useState<string | null>(null);
  // A note kept under a new id (its edits met a deletion elsewhere) stays open as that one.
  const current = openId ? book.current(openId) : null;
  const selected = narrow ? null : ((current ? notes.find((n) => n.id === current) : null) ?? notes[0] ?? null);
  useEffect(() => {
    for (const n of book.takeNotices()) toast(n);
  });

  async function promote(note: Note) {
    setPromoting(note.id);
    try {
      const res = await client.promoteSpaceKnowledge(spaceName, { title: noteTitle(note), markdown: note.markdown, source: `note:${note.id}` });
      toast(`Promoted to Space memory (${res.file.name})`);
    } catch (e) {
      toast(errorText(e));
    } finally {
      setPromoting(null);
    }
  }

  /** What the Space adds to a note's menu: its Chief(s), and its shared memory. */
  const spaceItems = (note: Note): MenuItem[] => {
    const empty = !note.markdown.trim();
    return [
      ...chiefs.map((c): MenuItem => ({ label: `Send to ${c.title || 'Chief'}`, icon: 'send', off: empty, run: () => void sendToChief(note, c) })),
      ...(canPromote ? [{ label: 'Promote to Space Knowledge', icon: 'sparkle', off: empty || promoting !== null, run: () => void promote(note) } satisfies MenuItem] : []),
    ];
  };

  // A finger held on a row: the Space's items, then the note's (as the app's); swiped: Promote, Delete.
  const { bind, menu } = usePressMenu();
  const openRow = (n: Note, ask?: NoteAsk) => {
    if (ask) askOnOpen(n.id, ask);
    if (narrow) onOpenNote(n.id);
    else setOpenId(n.id);
  };
  const remove = async (n: Note) => {
    if ((await removeNote(book, n)) && selected?.id === n.id) setOpenId(null);
  };

  return (
    <div className={`space-pane space-notes-pane ${selected ? 'has-note' : ''}`}>
      {menu}
      <div className="space-notes-list">
        <div className="space-pane-head">
          <span className="hint">
            Notes in <strong>{spaceName}</strong> ({notes.length})
          </span>
          <button className="btn primary small" onClick={onCreate}>
            New note
          </button>
        </div>
        {notes.length === 0 ? (
          <div className="empty-state compact">
            <p className="empty-title">No notes in {spaceName} yet.</p>
            <p className="hint">Create specs, briefs, or scratchpads scoped to this Space and hand them straight to its Chief of Staff or any session.</p>
            <button className="btn primary small" onClick={onCreate}>
              New note in {spaceName}
            </button>
          </div>
        ) : (
          <ul className="rows">
            {notes.map((n) => {
              const title = noteTitle(n);
              const empty = !n.markdown.trim();
              return (
                <li key={n.id} className="space-note-row">
                  <Swipe
                    actions={[
                      ...(canPromote && !empty ? [{ label: 'Promote', icon: 'sparkle' as const, tone: 'accent' as const, run: () => void promote(n) }] : []),
                      { label: 'Delete', icon: 'trash', tone: 'danger', run: () => void remove(n) },
                    ]}
                  >
                    <NoteRow
                      note={n}
                      book={book}
                      state={state}
                      on={selected?.id === n.id}
                      onOpen={() => openRow(n)}
                      press={bind(() =>
                        noteRowItems(n, book, {
                          open: (ask) => openRow(n, ask),
                          remove: () => void remove(n),
                          head: spaceItems(n)
                            .filter((it): it is NonNullable<MenuItem> => !!it && !it.off)
                            .map((it) => ({ label: it.label, icon: it.icon, run: it.run })),
                        }),
                      )}
                    />
                  </Swipe>
                  {chiefs.length === 1 && (
                    <button className="icon-btn small" title={`Send to ${chiefs[0].title}`} aria-label={`Send ${title} to ${chiefs[0].title}`} disabled={empty} onClick={() => void sendToChief(n, chiefs[0])}>
                      <Icon name="send" size={16} />
                    </button>
                  )}
                  {chiefs.length > 1 && <ChiefPick title={title} chiefs={chiefs} disabled={empty} narrow={narrow} onPick={(c) => void sendToChief(n, c)} />}
                  {canPromote && (
                    <button className="icon-btn small" title="Promote to Space Knowledge" aria-label={`Promote ${title} to Space Knowledge`} disabled={empty || promoting !== null} onClick={() => void promote(n)}>
                      <Icon name="sparkle" size={16} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {selected && (
        <NoteEditor
          key={selected.id}
          note={selected}
          book={book}
          narrow={false}
          offline={book.offline}
          state={state}
          client={client}
          extra={spaceItems(selected)}
          onNewSession={onNewSession}
          onOpenSession={onOpenKey}
          onBack={() => setOpenId(null)}
          onGone={() => setOpenId(null)}
          onOpen={setOpenId}
        />
      )}
    </div>
  );
}

/** Which Chief, when the Space has more than one: a menu of them. */
function ChiefPick({ title, chiefs, disabled, narrow, onPick }: { title: string; chiefs: Win[]; disabled: boolean; narrow: boolean; onPick: (c: Win) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <span className="menu-wrap">
      <button ref={button} className="icon-btn small" title="Send to a Chief" aria-label={`Send ${title} to Chief`} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        <Icon name="send" size={16} />
      </button>
      <AhMenu label={`Send ${title} to`} trigger={button} open={open} onOpenChange={setOpen} sheet={narrow} items={chiefs.map((c) => ({ id: c.uid, label: c.title || c.name, onAction: () => onPick(c) }))} />
    </span>
  );
}


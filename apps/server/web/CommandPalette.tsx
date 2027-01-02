// The command palette and the shortcut table: what opens with ⌘⇧P and ⌘/ (and Settings →
// Shortcuts), loaded when one opens, not with the page (App and Settings import it on demand).
import { Fragment, useEffect, useRef, useState } from 'react';
import { chose } from './askGuard.ts';
import { DETAILS } from './commandDetails.ts';
import { Icon, type IconName } from './icons.tsx';
import { loadRecent, noteRecent, recentKey, recentRows, resolveTree, searchTree, type PaletteNode } from './palette.ts';
import { COMMANDS, chordFromEvent, commandActive, commandDetail, formatChord, hintChord, isMac, modLabel, haveCommandDetails, loadOverrides, matchShortcut, setShortcutCapture, returnKey, type Chord, type CommandId, type Overrides } from './shortcuts.ts';
import { bindingError, isOverridden, resetAllOverrides, resetOverride, setOverride, whenLabel } from './shortcutEditing.ts';
// What the palette offers of Settings, projects and the queue comes with it (App.tsx and Session.tsx register it).
export { settingsNodes } from './settingsNodes.ts';
export { projectRows, queueRows } from './paletteRows.ts';
import { Keycaps, useShortcutRevision } from './shortcuts.tsx';
import { PHONE, SheetBar } from './sheet.tsx';
import { useAhDialog } from './dialog.tsx';
import { useCombobox } from './combobox.ts';
import { AgentLogo } from './logos.tsx';
import { Loading } from './loadingStates.tsx';
// Go to lists the notes (App's provider): they come with the palette, if they aren't here yet.
import './useNotes.ts';
// And what its rows of models, efforts and permissions do.
import './launchChange.ts';

/** One icon per catalog action. The type fails the build when a command has none. */
const BASE_ICONS = {
  'command-palette': 'commands',
  switcher: 'search',
  'cycle-prev': 'chevron-up',
  'cycle-next': 'chevron-down',
  'new-session': 'plus',
  'new-project': 'folder-plus',
  'toggle-sidebar': 'panel',
  'go-inbox': 'inbox',
  'go-settings': 'gear',
  'go-review': 'stack',
  'go-jobs': 'queue',
  'go-usage': 'effort',
  'go-notes': 'note',
  'new-note': 'note',
  'go-search': 'search',
  worktrees: 'branch',
  'switch-branch': 'branch',
  'show-shortcuts': 'keyboard',
  'toggle-view': 'view',
  'toggle-steps': 'queue',
  'toggle-panel': 'panel-right',
  reply: 'reply',
  approve: 'check',
  deny: 'ban',
  terminate: 'trash',
  interrupt: 'stop',
  'send-now': 'send',
  'clear-queue': 'close',
  rename: 'edit',
  'move-machine': 'reload',
  fork: 'fork',
  'send-to': 'send',
  pin: 'pin',
  'panel-diff': 'diff',
  'panel-files': 'files',
  'panel-chat': 'chat',
  'panel-queue': 'queue',
  'panel-snapshots': 'history',
  'panel-preview': 'globe',
  'panel-inbox': 'inbox',
  'panel-stack': 'stack',
  'panel-terminal': 'terminal',
  'pick-model': 'model',
  'pick-effort': 'effort',
  'copy-last': 'copy',
  'jump-latest': 'chevron-down',
  'browse-messages': 'chat',
  scrollback: 'terminal',
  'copy-attach': 'copy',
  'toggle-keys': 'keyboard',
  'session-menu': 'more',
  'focus-sidebar': 'panel',
  'focus-main': 'view',
  'reload-page': 'recall',
  'split-right': 'split-right',
  'split-below': 'split-below',
  'split-left': 'split-right',
  'split-above': 'split-below',
  'balance-panes': 'split-right',
  'swap-pane-left': 'pane-left',
  'swap-pane-right': 'pane-right',
  'swap-pane-up': 'pane-up',
  'swap-pane-down': 'pane-down',
  'focus-pane-next': 'pane-right',
  'focus-pane-prev': 'pane-left',
  'close-pane': 'pane-close',
  'focus-pane-left': 'pane-left',
  'focus-pane-right': 'pane-right',
  'focus-pane-up': 'pane-up',
  'focus-pane-down': 'pane-down',
  'move-pane-left': 'pane-left',
  'move-pane-right': 'pane-right',
  'move-pane-up': 'pane-up',
  'move-pane-down': 'pane-down',
  'toggle-split': 'split-flip',
  'resize-left': 'pane-left',
  'resize-right': 'pane-right',
  'resize-up': 'pane-up',
  'resize-down': 'pane-down',
  'resize-mode': 'split-right',
  'maximize-pane': 'pane',
  'pane-mode': 'pane',
  'open-in-pane': 'split-right',
  'replace-pane': 'view',
  'scratchpad': 'terminal',
  'exit-split': 'pane',
} as const satisfies Record<Exclude<CommandId, `workspace-${string}` | `to-workspace-${string}`>, IconName>;

const COMMAND_ICONS = Object.fromEntries([
  ...Object.entries(BASE_ICONS),
  ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].flatMap((d) => [
    [`workspace-${d}`, 'pane'],
    [`to-workspace-${d}`, 'send'],
  ]),
]) as Record<CommandId, IconName>;

/** How soon a second key has to follow the first, when recording, to make a two-key chord (the app's). */
const SECOND_KEY_MS = 1400;

function resolved(id: CommandId, overrides: Overrides): Chord[] {
  if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id] ?? [];
  return COMMANDS.find((c) => c.id === id)?.chords ?? [];
}

// Each row's sentence is here with the table and the palette, so no row grows once it's drawn.
haveCommandDetails(DETAILS);

function stopRecording(setRecording: (id: CommandId | null) => void, setPending: (c: Chord | null) => void, setError: (s: string | null) => void) {
  setRecording(null);
  setPending(null);
  setError(null);
}

/** A stack's own keys, read by its page (review/ReviewPage.tsx): shown here, not to be changed. Arrows go the way the rail does, trunk at the bottom. */
const LAYER_KEYS = [
  { label: 'Next layer', detail: 'Up the stack', arrow: 'ArrowUp', key: 'J' },
  { label: 'Previous layer', detail: 'Down the stack, towards its trunk', arrow: 'ArrowDown', key: 'K' },
];

/** Searchable shortcut table. Click a keybinding to record; Enter saves, Escape cancels, Backspace clears. */
export function ShortcutsPanel({ focusSearch = false }: { focusSearch?: boolean }) {
  useShortcutRevision();
  const mac = isMac();
  const overrides = loadOverrides();
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<CommandId | null>(null);
  const [pending, setPending] = useState<Chord | null>(null);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const firstAt = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const any = COMMANDS.some((c) => isOverridden(c.id, overrides));
  const q = query.trim().toLowerCase();

  useEffect(() => {
    if (!recording) return;
    setShortcutCapture((e) => {
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (e.key === 'Escape' && plain) {
        stopRecording(setRecording, setPending, setError);
        return;
      }
      if (e.key === 'Enter' && plain) {
        const chord = pendingRef.current;
        if (!chord) return;
        const problem = setOverride(recording, [chord]);
        setError(problem);
        if (!problem) stopRecording(setRecording, setPending, setError);
        return;
      }
      // Unmodified Backspace clears. A modified Backspace is a chord (Deny, Close pane).
      if ((e.key === 'Backspace' || e.key === 'Delete') && plain) {
        const problem = setOverride(recording, null);
        setError(problem);
        if (!problem) stopRecording(setRecording, setPending, setError);
        return;
      }
      const chord = chordFromEvent(e);
      if (!chord) return;
      // A second key soon after the first makes a two-key chord (⌃K ⌃S), as the app records one.
      const first = pendingRef.current;
      const next = first && !first.then && performance.now() - firstAt.current < SECOND_KEY_MS ? { ...first, then: chord } : chord;
      if (next === chord) firstAt.current = performance.now();
      setPending(next);
      setError(bindingError(recording, next, loadOverrides(), mac));
    });
    return () => setShortcutCapture(null);
  }, [recording, mac]);

  const rows = COMMANDS.filter((cmd) => {
    if (!q) return true;
    const chords = resolved(cmd.id, overrides).map((c) => formatChord(c, mac));
    return [cmd.label, commandDetail(cmd.id), cmd.group, whenLabel(cmd.id), ...chords].join('\n').toLowerCase().includes(q);
  });

  const layerKeys = LAYER_KEYS.map((k) => ({ ...k, chord: { key: k.arrow, alt: true, ...(mac ? { meta: true } : { ctrl: true }) } })).filter((k) => !q || ['Review', k.label, k.detail, k.key, formatChord(k.chord, mac)].join('\n').toLowerCase().includes(q));

  const start = (id: CommandId) => {
    setError(null);
    setPending(null);
    setRecording(id);
  };

  let group = '';
  return (
    <div className="keymap">
      <div className="keymap-bar">
        <label className="field keymap-search">
          <input
            data-ahead
            autoFocus={focusSearch}
            value={query}
            placeholder="Search commands and keys"
            enterKeyHint="search"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-unsent="search"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {any && (
          <button
            className="btn ghost small"
            onClick={() => {
              resetAllOverrides();
              setError(null);
            }}
          >
            Reset all
          </button>
        )}
      </div>
      <div className="keymap-scroll">
        <table className="keymap-table">
          <thead className="sr-only">
            <tr>
              <th>Command</th>
              <th>Change</th>
              <th>Keys</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((cmd) => {
              const head = cmd.group !== group;
              group = cmd.group;
              const user = isOverridden(cmd.id, overrides);
              // Off a Mac, ⌘ is the window manager's Super key: show the chords that work here.
              const all = resolved(cmd.id, overrides);
              const here = mac || user ? all : all.filter((c) => !c.meta);
              const chords = here.length ? here : all;
              const live = recording === cmd.id;
              // Nothing on screen offers it right now (Approve with no question, Close pane with no split).
              const off = !commandActive(cmd.id);
              return (
                <Fragment key={cmd.id}>
                  {head && (
                    <tr className="keymap-group">
                      <td colSpan={3}>{cmd.group}</td>
                    </tr>
                  )}
                  <tr className={[live && 'recording', off && 'unavailable'].filter(Boolean).join(' ') || undefined}>
                    <td>
                      <div className="keymap-name">{cmd.label}</div>
                      <div className="hint" title={commandDetail(cmd.id)}>
                        {commandDetail(cmd.id)}
                      </div>
                      {off && <div className="keymap-when">Not available here</div>}
                    </td>
                    <td className="keymap-actions">
                      {user && (
                        <button
                          type="button"
                          className="btn ghost small"
                          onClick={() => {
                            resetOverride(cmd.id);
                            setError(null);
                          }}
                        >
                          Reset
                        </button>
                      )}
                      {chords.length > 0 && (
                        <button
                          type="button"
                          className="btn ghost small"
                          aria-label={`Clear ${cmd.label}`}
                          title="Take its keys away"
                          onClick={() => {
                            setOverride(cmd.id, null);
                            setError(null);
                          }}
                        >
                          Clear
                        </button>
                      )}
                    </td>
                    <td className="keymap-keys">
                      {live ? (
                        <div className="keymap-record">
                          {pending ? <Keycaps chord={pending} /> : <span className="hint">Press a shortcut (a second key right after makes a two-key chord), then Enter</span>}
                          <span className="hint keymap-how">
                            <Keycaps keys={[returnKey()]} /> saves
                            <Keycaps keys={['Esc']} /> cancels
                            <Keycaps keys={['Backspace']} /> clears
                          </span>
                          {error && <span className="keymap-error">{error}</span>}
                        </div>
                      ) : (
                        <button type="button" className="keymap-bind" onClick={() => start(cmd.id)} title={`Change ${cmd.label} (${whenLabel(cmd.id)})`}>
                          {chords.length ? chords.map((c, i) => <Keycaps key={i} chord={c} />) : <span className="hint">Record</span>}
                        </button>
                      )}
                    </td>
                  </tr>
                </Fragment>
              );
            })}
            {layerKeys.length > 0 && (
              <tr className="keymap-group">
                <td colSpan={3}>Review</td>
              </tr>
            )}
            {layerKeys.map((k) => (
              <tr key={k.label}>
                <td>
                  <div className="keymap-name">{k.label}</div>
                  <div className="hint" title={k.detail}>
                    {k.detail}
                  </div>
                </td>
                <td />
                <td className="keymap-keys">
                  <Keycaps chord={k.chord} /> <Keycaps keys={[k.key]} />
                </td>
              </tr>
            ))}
            {rows.length === 0 && layerKeys.length === 0 && (
              <tr>
                <td colSpan={3} className="hint">
                  No shortcuts match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Register a live palette branch while mounted and `enabled`. The latest `fn` is used. */
function nodeIcon(node: PaletteNode): IconName {
  if (node.icon) return node.icon;
  if (node.command) return COMMAND_ICONS[node.command];
  return node.children ? 'commands' : 'more';
}

/**
 * The command palette as a tree (Omarchy-style): categories you walk into with →
 * or Enter and out of with ← or Backspace; typing searches everything below where
 * you are, categories included, each hit with its breadcrumb. A command's chord
 * sits on its row.
 *
 * On a phone it is a full-screen sheet you browse with a finger: the bar names the
 * level you are on and steps back out of it, and the keyboard stays down until you
 * tap the search field. A command runs once the sheet has gone down.
 */
export function CommandPalette({ onClose, onRun }: { onClose: () => void; onRun: (node: PaletteNode) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  // The command chosen, run when the sheet is gone; nothing, when it was just closed.
  const chosen = useRef<PaletteNode | null>(null);
  const { dismiss, choose: leave, props: dialogProps } = useAhDialog(ref, () => (chosen.current ? onRun(chosen.current) : onClose()), true);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [root, setRoot] = useState<PaletteNode | null>(null);
  const [stack, setStack] = useState<PaletteNode[]>([]);
  const [drill, setDrill] = useState<'in' | 'out' | null>(null);
  const [query, setQuery] = useState('');
  const [i, setI] = useState(0);
  useShortcutRevision();
  const mac = isMac();
  const overrides = loadOverrides();

  useEffect(() => {
    ref.current?.showModal();
    // Focus after showModal, which would otherwise take it to the sheet's first button.
    // A phone gets the whole tree to look at, not a keyboard over half of it.
    if (matchMedia(PHONE).matches) ref.current?.focus({ preventScroll: true });
    else input.current?.focus();
    let live = true;
    void resolveTree().then((tree) => {
      if (!live) return;
      setRoot(tree);
      setStack([tree]);
    });
    return () => {
      live = false;
    };
  }, []);

  const here = stack.at(-1) ?? null;
  // Where a row sits, as Recent remembers it: the keys from the top, its own last.
  const pathOf = (node: PaletteNode, trail: PaletteNode[]) => [...stack.slice(1), ...trail, node].map((n) => n.key);
  const recent = loadRecent();
  const rank = (node: PaletteNode, trail: PaletteNode[]) => {
    const at = recent.indexOf(recentKey(node, pathOf(node, trail)) ?? '');
    return at < 0 ? Infinity : at;
  };
  const hits = here && query.trim() ? searchTree(here, query, rank) : null;
  // At the top, what you ran lately comes first (the app's Recent), then everything.
  const lately = !hits && here && stack.length === 1 ? recentRows(here, recent) : [];
  type Row = { node: PaletteNode; trail: PaletteNode[]; section?: string; path?: string[] };
  const rows: Row[] =
    hits ??
    [
      ...lately.map(({ node, trail }, at) => ({ node, trail: [], path: [...trail, node].map((n) => n.key), section: at === 0 ? 'Recent' : undefined })),
      ...(here?.children ?? []).map((node, at) => ({ node, trail: [], section: lately.length && at === 0 ? 'All commands' : undefined })),
    ];
  const index = rows.length ? Math.min(i, rows.length - 1) : 0;
  const selected = rows[index];

  // Keep the selected row in view by scrolling the list only, and only when it is out of
  // view: scrollIntoView walked every scrolling ancestor on each keystroke.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !row) return;
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (r.top < l.top) list.scrollTop -= l.top - r.top;
    else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom;
  }, [index, rows.length, here]);

  // A click gives the row, or the way back, the focus, and it goes with its level: the keys would
  // fall to the page, where Escape shuts the whole palette and typing is lost. Back to where they started.
  useEffect(() => {
    const sheet = ref.current;
    if (!drill || !sheet?.open || sheet.contains(document.activeElement)) return;
    (matchMedia(PHONE).matches ? sheet : input.current)?.focus({ preventScroll: true });
  }, [here, drill]);

  const enter = (node: PaletteNode, trail: PaletteNode[] = []) => {
    setDrill('in');
    setStack((st) => [...st, ...trail, node]);
    setQuery('');
    setI(0);
  };
  const up = (levels = 1) => {
    if (stack.length < 2) return;
    const next = stack.slice(0, Math.max(1, stack.length - levels));
    const leaving = stack[next.length];
    setDrill('out');
    setStack(next);
    setQuery('');
    // Land on the category you came out of.
    setI(Math.max(0, (next.at(-1)?.children ?? []).indexOf(leaving)));
  };
  const choose = (row: Row | undefined, beside = false) => {
    if (!row) return;
    if (row.node.children) return enter(row.node, row.trail);
    if (beside) {
      if (!row.node.beside) return;
      // Beside is a one-off (a session as a new pane): Recent keeps the row itself.
      chosen.current = { key: row.node.key, label: row.node.label, run: row.node.beside };
    } else {
      const key = recentKey(row.node, row.path ?? pathOf(row.node, row.trail));
      if (key) noteRecent(key);
      chosen.current = row.node;
    }
    leave();
  };
  const caretAt = (pos: 'start' | 'end') => {
    const el = input.current;
    if (!el) return true;
    return el.selectionStart === el.selectionEnd && el.selectionStart === (pos === 'start' ? 0 : el.value.length);
  };

  // A combobox to a screen reader: the current command is read as the arrows move (combobox.ts).
  const cb = useCombobox(index, rows.length, { label: here?.label ?? 'Commands', scroll: false });
  return (
    <dialog
      ref={ref}
      className="dialog switcher commands palette-tree"
      aria-label="Command palette"
      tabIndex={-1}
      {...dialogProps}
      onKeyDown={(e) => {
        // A key typed with focus on the sheet itself (a phone's, opened with a tap) searches.
        if (e.target !== input.current && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          input.current?.focus();
          return;
        }
        // The palette is a dialog, so its own chord is not stolen by the global listener. Pressing it again closes.
        if (matchShortcut(e, 'app', overrides) === 'command-palette') {
          e.preventDefault();
          onClose();
          return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const step = e.key === 'ArrowDown' ? 1 : -1;
          setI(() => (rows.length ? (index + step + rows.length) % rows.length : 0));
        } else if (e.key === 'ArrowRight' && selected?.node.children && caretAt('end')) {
          enter(selected.node, selected.trail);
        } else if (e.key === 'ArrowLeft' && stack.length > 1 && caretAt('start')) {
          up();
        } else if (e.key === 'Backspace' && !query && stack.length > 1) {
          up();
        } else if (e.key === 'Enter') {
          chose();
          choose(selected, e.metaKey || e.ctrlKey);
        } else if (e.key === 'Escape' && query) {
          // Escape steps back one level: the search, then out of a category, then the palette closes.
          setQuery('');
          setI(0);
        } else if (e.key === 'Escape' && stack.length > 1) {
          up();
        } else if (e.key === 'Home' && !query) {
          setI(0);
        } else if (e.key === 'End' && !query) {
          setI(Math.max(0, rows.length - 1));
        } else return;
        e.preventDefault();
      }}
    >
      <SheetBar onClose={dismiss} title={here?.label ?? 'Commands'} onBack={stack.length > 1 ? () => up() : undefined} backLabel={stack.at(-2)?.label} />
      {stack.length > 1 && <nav className="palette-crumbs" aria-label="Where you are">
        {stack.map((n, at) => (
          <Fragment key={n.key + at}>
            {at > 0 && <span className="palette-sep" aria-hidden>›</span>}
            <button type="button" className={at === stack.length - 1 ? 'on' : ''} tabIndex={-1} onClick={() => up(stack.length - 1 - at)}>
              {n.label}
            </button>
          </Fragment>
        ))}
      </nav>}
      <input
        data-ahead
        ref={input}
        value={query}
        placeholder={here && stack.length > 1 ? `Search ${here.label}…` : 'Search commands…'}
        enterKeyHint="go"
        aria-label="Search"
        {...cb.input}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        data-unsent="search"
        onChange={(e) => {
          setQuery(e.target.value);
          setI(0);
        }}
      />
      {/* A new level slides in from the side it lives on: deeper from the right, back from the left. */}
      <ul ref={listRef} {...cb.list} key={stack.map((n) => n.key).join('/')} className={drill ? `drill-${drill}` : ''}>
        {rows.map((row, idx) => {
          const { node, trail } = row;
          const chord = node.command ? hintChord(node.command, mac, overrides) : null;
          return (
            <li key={[row.path ? 'recent' : '', ...trail.map((t) => t.key), node.key].join('/')} role="presentation">
              {row.section && <div className="palette-section" aria-hidden>{row.section}</div>}
              <button
                type="button"
                {...cb.option(idx)}
                className={`cmd-row ${idx === index ? 'on' : ''} ${node.children ? 'group' : ''}`}
                aria-description={node.detail}
                onMouseMove={() => idx !== index && setI(idx)}
                onClick={() => choose(row)}
              >
                <span className="cmd-icon">
                  {node.agent !== undefined ? <AgentLogo id={node.agent} size={16} /> : <Icon name={nodeIcon(node)} size={16} />}
                </span>
                <span className="cmd-text">
                  {trail.length > 0 && <span className="cmd-trail">{trail.map((t) => t.label).join(' › ')} ›</span>}
                  <span className="name">{node.label}</span>
                  {node.detail && <span className={`cmd-detail ${node.command || node.children ? 'about' : ''}`}>{node.detail}</span>}
                </span>
                {chord && <Keycaps chord={chord} />}
                {node.children && (
                  <span className="cmd-more">
                    <span aria-hidden>›</span>
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {root && rows.length === 0 && <p className="cmd-empty">{query ? `Nothing in ${here?.label ?? 'here'} matches “${query}”.` : 'Nothing to run here right now.'}</p>}
      {!root && <Loading className="cmd-empty" />}
      <footer className="palette-keys" aria-hidden>
        {/* What the current one does: said once, here, not under every row. */}
        <span className="cmd-about">{selected?.node.command || selected?.node.children ? selected.node.detail : ''}</span>
        <span><Keycaps keys={[returnKey()]} /> {selected?.node.children ? 'open' : 'run'}</span>
        {selected?.node.beside && (
          <span>
            <Keycaps keys={[modLabel(mac ? 'meta' : 'ctrl'), returnKey()]} /> beside
          </span>
        )}
        {stack.length > 1 && !query && <span><Keycaps keys={['Esc']} /> back</span>}
      </footer>
    </dialog>
  );
}

/** The shortcut table as a dialog, opened from its own shortcut. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { dismiss, props: dialogProps } = useAhDialog(ref, onClose);
  useEffect(() => {
    ref.current?.showModal();
    // showModal focuses the first button (Close); the table opens to be searched.
    ref.current?.querySelector<HTMLInputElement>('.keymap-search input')?.focus();
  }, []);
  return (
    <dialog ref={ref} className="dialog keymap-dialog" {...dialogProps}>
      <SheetBar onClose={dismiss} />
      <header className="keymap-head">
        <h2>Keyboard shortcuts</h2>
        <button type="button" className="btn ghost small desk-close" onClick={dismiss}>
          Close
        </button>
      </header>
      <ShortcutsPanel focusSearch />
    </dialog>
  );
}

/** ⌘↵ on a main button (confirm.ts presses it). Hidden on touch screens. */

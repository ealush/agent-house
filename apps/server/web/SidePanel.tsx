// The frame of a session's side panel: its edge to drag, its tabs, its menu (docs/spec/04-session.md, "Side panels").
// With the panel, not with the page: Session.tsx holds its place until this is here.
import { useEffect, useRef, type ReactNode } from 'react';
import { Glide } from './Glide.tsx';
import { Icon, type IconName } from './icons.tsx';
import { Popover } from './ModelPicker.tsx';
import { commandLabel, type CommandId } from './shortcuts.ts';
import { ShortcutHint, shortcutTitle } from './shortcuts.tsx';
import { needWords } from './status.ts';

export type Panel = 'inbox' | 'diff' | 'files' | 'chat' | 'queue' | 'snapshots' | 'preview' | 'stack' | 'terminal';
/** In one order everywhere. `main`: a tab by its name; the others are in the menu, and beside the tabs while open. */
const PANELS: Array<{ id: Panel; icon: IconName; main?: true }> = [
  { id: 'inbox', icon: 'inbox', main: true },
  { id: 'diff', icon: 'diff', main: true },
  { id: 'files', icon: 'files', main: true },
  { id: 'terminal', icon: 'terminal', main: true },
  { id: 'preview', icon: 'globe', main: true },
  { id: 'stack', icon: 'stack' },
  { id: 'chat', icon: 'sparkle' },
  { id: 'queue', icon: 'queue' },
  { id: 'snapshots', icon: 'history' },
];
/** Its command's name; two are shorter on a tab. */
const nameOf = (id: Panel) => (id === 'terminal' ? 'Terminal' : id === 'inbox' ? 'Inbox' : commandLabel(`panel-${id}`));

/** Drag handle on the side panel's edge. Double-click resets the width. */
function PanelDivider({ onResize, onReset }: { onResize: (dx: number) => void; onReset: () => void }) {
  const dragging = useRef<number | null>(null);
  const lastX = useRef(0);
  return (
    <div
      className="divider v panel-divider"
      title="Drag to resize (double-click to reset). Focused: arrows resize, Home resets."
      tabIndex={0}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize side panel"
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          onResize((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 120 : 40));
        } else if (e.key === 'Home') {
          e.preventDefault();
          onReset();
        }
      }}
      onPointerDown={(e) => {
        dragging.current = e.pointerId;
        lastX.current = e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        if (dragging.current !== e.pointerId) return;
        onResize(e.clientX - lastX.current);
        lastX.current = e.clientX;
      }}
      onPointerUp={() => {
        dragging.current = null;
      }}
      onPointerCancel={() => {
        dragging.current = null;
      }}
      onLostPointerCapture={() => {
        dragging.current = null;
      }}
      onDoubleClick={onReset}
    />
  );
}

type Props = {
  /** Which there are in this session. */
  has: Record<Panel, boolean>;
  panel: Panel;
  onPanel: (p: Panel) => void;
  width: number;
  onResize: (dx: number) => void;
  onReset: () => void;
  /** Opened just now: it comes in from the edge. */
  arrive: boolean;
  /** Messages queued for this session, and how many others need you: on their tabs. */
  queued: number;
  needs: number;
  /** In the side chat: whether its past chats show. Null in any other panel. */
  chats: boolean | null;
  onChats: (on: boolean) => void;
  onClose: () => void;
  children: ReactNode;
};

export function SidePanel({ has, panel, onPanel, width, onResize, onReset, arrive, queued, needs, chats, onChats, onClose, children }: Props) {
  const box = useRef<HTMLElement>(null);
  // The open one in view, in a panel too narrow for all their names.
  // Braces: scrolling returns a promise in newer browsers, which React would call as the effect's cleanup.
  useEffect(() => {
    box.current?.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [panel]);
  const [inbox, ...others] = PANELS.map((p) => ({ ...p, label: nameOf(p.id) }));
  const rest = others.filter((p) => has[p.id]);
  const more = rest.filter((p) => !p.main);
  return (
    <>
      <PanelDivider onResize={onResize} onReset={onReset} />
      <aside ref={box} className={`side-panel ${arrive ? 'arrive' : ''}`} style={{ width }}>
        <div className="tabs" data-rove>
          {/* The panels you go between, by name; the others in a menu, and beside them while open.
              In a narrow panel the names scroll; the buttons on the right always stay. */}
          <div className="tabs-scroll" role="tablist" aria-label="Side panels">
            <Glide match="[aria-selected='true']" />
            {/* What's everybody's, apart from what's this session's. */}
            {has.inbox && (
              <button role="tab" aria-selected={panel === 'inbox'} aria-label={needs ? `${inbox.label}, ${needWords(needs)} elsewhere` : inbox.label} title={shortcutTitle(inbox.label, 'panel-inbox')} className="panel-tab panel-tab-inbox" onClick={() => onPanel('inbox')}>
                <Icon name={inbox.icon} size={16} />
                {needs > 0 && <span className="panel-needs">{needs}</span>}
              </button>
            )}
            {has.inbox && <span className="panel-rule" aria-hidden />}
            {rest.filter((p) => p.main || p.id === panel || (p.id === 'queue' && queued > 0)).map(({ id, label }) => (
              <button key={id} role="tab" aria-selected={panel === id} title={shortcutTitle(label, `panel-${id}`)} className="panel-tab" onClick={() => onPanel(id)}>
                {label}
                {id === 'queue' && queued > 0 && <span className="panel-count">{queued}</span>}
              </button>
            ))}
          </div>
          {more.length > 0 && (
            <Popover className="icon-btn small" title="More panels" label={<Icon name="more" size={16} />} up={false} align="right" menu="More panels">
              {(close) => (
                <div className="picker panel-menu">
                  {more.map(({ id, icon, label }) => (
                    <button key={id} type="button" role="menuitem" aria-current={panel === id || undefined} onClick={() => { close(); onPanel(id); }}>
                      <Icon name={icon} size={16} />
                      <span>{label}</span>
                      <ShortcutHint id={`panel-${id}` as CommandId} />
                    </button>
                  ))}
                </div>
              )}
            </Popover>
          )}
          {chats !== null && (
            <button className="icon-btn small" onClick={() => onChats(!chats)} aria-label={chats ? 'Back to current chat' : 'Past chats'} aria-pressed={chats} title={chats ? 'Back to current chat' : 'Past chats'}>
              <Icon name="history" size={14} />
            </button>
          )}
          <button className="icon-btn small" onClick={onClose} aria-label="Close panel" title="Close panel">
            <Icon name="close" size={14} />
          </button>
        </div>
        {children}
      </aside>
    </>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import { focusFirst } from './rove.ts';
import { chordParts, hintChord, isMac, loadOverrides, runCommand } from './shortcuts.ts';
import { uploadSummary } from './uploads.ts';

type Props = {
  close: () => void;
  shell: boolean;
  /** An agent's box: it has commands, the palette's actions and what you've sent. */
  agent: boolean;
  /** Under a finger no key is named. */
  touch: boolean;
  /** Why no file can go in, if none can. */
  noFiles?: string | null;
  /** The box is empty: only then does "/" name a command. */
  bare: boolean;
  recalled: boolean;
  recent: () => string[];
  /** The session's settings, on a phone whose words or Stop have the room: its button is the sign alone then. */
  onOptions?: () => void;
  onFiles: () => void;
  onType: (sign: '/' | '@') => void;
  onPrevious: () => void;
  onRestore: () => void;
  onReuse: (message: string) => void;
};

/** Everything that goes into the box besides words, behind its +: files, commands, what you sent before. */
export function AddMenu({ close, shell, agent, touch, noFiles, bare, recalled, recent, onOptions, onFiles, onType, onPrevious, onRestore, onReuse }: Props) {
  const [page, setPage] = useState<'menu' | 'recent'>('menu');
  const list = useRef<HTMLDivElement>(null);
  const turned = useRef(false);
  useLayoutEffect(() => {
    if (turned.current && !touch) focusFirst(list.current);
    turned.current = true;
  }, [page, touch]);
  // Its code came only now: the Popover has looked for a line to stand on already, and found none.
  useEffect(() => {
    if (touch) return;
    const id = requestAnimationFrame(() => list.current?.contains(document.activeElement) || focusFirst(list.current?.closest<HTMLElement>('[data-rove]') ?? null));
    return () => cancelAnimationFrame(id);
  }, []);
  const pick = (run: () => void) => () => {
    close();
    run();
  };
  if (page === 'recent') {
    const sent = recent().slice(0, 12);
    return (
      <div ref={list} className="picker composer-add-menu recent">
        <button type="button" role="menuitem" onClick={() => setPage('menu')}><Icon name="back" size={18} /><span>Recent messages</span></button>
        {sent.length === 0 && <p className="hint">Send a message to reuse it here.</p>}
        {sent.map((message, i) => (
          <button key={i} type="button" role="menuitem" title={message} onClick={pick(() => onReuse(message))}><bdi>{uploadSummary(message)}</bdi></button>
        ))}
      </div>
    );
  }
  const actions = touch ? null : hintChord('command-palette', isMac(), loadOverrides());
  const key = (label: string) => !touch && <kbd>{label}</kbd>;
  return (
    <div ref={list} className="picker composer-add-menu">
      <button type="button" role="menuitem" title={noFiles ?? undefined} aria-disabled={!!noFiles || undefined} onClick={pick(onFiles)}><Icon name="attach" size={18} /><span>{shell ? 'Attach files (their paths go in)' : 'Attach files'}</span></button>
      {!shell && !noFiles && <button type="button" role="menuitem" onClick={pick(() => onType('@'))}><Icon name="files" size={18} /><span>Mention a file</span>{key('@')}</button>}
      {agent && bare && <button type="button" role="menuitem" onClick={pick(() => onType('/'))}><Icon name="terminal" size={18} /><span>Agent commands</span>{key('/')}</button>}
      {agent && <button type="button" role="menuitem" onClick={pick(() => runCommand('command-palette'))}><Icon name="commands" size={18} /><span>Actions</span>{actions && key(chordParts(actions).join(isMac() ? '' : '+'))}</button>}
      <button type="button" role="menuitem" onClick={pick(onPrevious)}><Icon name="recall" size={18} /><span>Previous message</span>{key('↑')}</button>
      {onOptions && matchMedia('(max-width: 480px)').matches && <button type="button" role="menuitem" aria-haspopup="dialog" onClick={pick(onOptions)}><Icon name="sliders" size={18} /><span>Session settings</span></button>}
      {recalled && <button type="button" role="menuitem" onClick={pick(onRestore)}><Icon name="edit" size={18} /><span>Restore draft</span>{key('↓')}</button>}
      {agent && <button type="button" role="menuitem" aria-haspopup="menu" onClick={() => setPage('recent')}><Icon name="chat" size={18} /><span>Recent messages</span><Icon name="chevron-right" size={14} /></button>}
    </div>
  );
}

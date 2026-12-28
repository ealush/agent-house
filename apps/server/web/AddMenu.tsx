import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import { focusFirst } from './rove.ts';
import { chordParts, hintChord, isMac, loadOverrides, runCommand } from './shortcuts.ts';
import { uploadSummary } from './uploads.ts';

type Props = {
  close: () => void;
  shell: boolean;
  /** An agent's box: it has commands, what the three signs name, and what you've sent. */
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
  /** Whose commands "/" runs. */
  whose: string;
  /** `photos`: from the device's pictures. */
  onFiles: (photos?: boolean) => void;
  onType: (sign: '/' | '#' | '@') => void;
  onPrevious: () => void;
  onRestore: () => void;
  onReuse: (message: string) => void;
};

/** Everything that goes into the box besides words, behind its +: files, commands, what you sent before. */
export function AddMenu({ close, shell, agent, touch, noFiles, bare, recalled, recent, onOptions, whose, onFiles, onType, onPrevious, onRestore, onReuse }: Props) {
  const [page, setPage] = useState<'menu' | 'recent'>('menu');
  const options = !!onOptions && matchMedia('(max-width: 480px)').matches;
  const list = useRef<HTMLDivElement>(null);
  const turned = useRef(false);
  useLayoutEffect(() => {
    if (turned.current && !touch) start();
    turned.current = true;
  }, [page, touch]);
  /** An agent's box is read from its foot: what you want most is nearest your words. */
  function start() {
    const first = list.current?.querySelector<HTMLElement>('[data-first]');
    if (first) first.focus();
    else focusFirst(list.current);
  }
  // Where a phone's keyboard leaves less than all of it, it shows its foot: what's nearest your words.
  useLayoutEffect(() => {
    const over = list.current?.parentElement;
    if (agent && page === 'menu' && over) over.scrollTop = over.scrollHeight;
  }, [agent, page]);
  // Its code came only now: the Popover has looked for a line to stand on already, and found none.
  useEffect(() => {
    if (touch) return;
    const id = requestAnimationFrame(() => !list.current?.contains(document.activeElement) && start());
    return () => cancelAnimationFrame(id);
  }, []);
  const pick = (run: () => void) => () => {
    close();
    run();
  };
  if (page === 'recent') {
    const sent = recent().slice(0, 12);
    return (
      <div ref={list} className="box-rows recent">
        <button type="button" role="menuitem" className="box-row box-lately" onClick={() => setPage('menu')}><Icon name="back" size={18} /><span className="box-row-said"><strong>Recent messages</strong></span></button>
        {sent.length === 0 && <p className="hint">Send a message to reuse it here.</p>}
        {sent.map((message, i) => (
          <button key={i} type="button" role="menuitem" className="box-row box-again" title={message} onClick={pick(() => onReuse(message))}><bdi>{uploadSummary(message)}</bdi></button>
        ))}
      </div>
    );
  }
  const key = (label: string) => !touch && <kbd>{label}</kbd>;
  if (agent) {
    const lately = recent().slice(0, 2);
    const sign = (is: '/' | '#' | '@', name: string, aside?: string) => (
      <button type="button" role="menuitem" className="box-row" onClick={pick(() => onType(is))}>
        <span className="box-sign" aria-hidden>{is}</span>
        <span className="box-row-said"><strong>{name}</strong></span>
        {aside && <span className="box-row-aside">{aside}</span>}
      </button>
    );
    const does = (icon: string, name: string, keys: string | null, run: () => void) => (
      <button type="button" role="menuitem" className="box-row" onClick={pick(run)}>
        <span className="box-sign" aria-hidden><Icon name={icon} size={16} /></span>
        <span className="box-row-said"><strong>{name}</strong></span>
        {keys && !touch && <span className="box-row-aside"><kbd>{keys}</kbd></span>}
      </button>
    );
    const actions = hintChord('command-palette', isMac(), loadOverrides());
    const tile = (icon: string, name: string, photos: boolean) => (
      <button type="button" role="menuitem" data-first={photos === touch ? '' : undefined} className="box-tile" title={noFiles ?? undefined} aria-disabled={!!noFiles || undefined} onClick={pick(() => onFiles(photos))}><Icon name={icon} size={20} /><span>{name}</span></button>
    );
    return (
      <div ref={list} className="box-rows box-add">
        <button type="button" role="menuitem" aria-haspopup="menu" className="box-row box-lately" onClick={() => setPage('recent')}><span className="box-row-said"><span>You sent lately</span></span><Icon name="chevron-right" size={16} /></button>
        {/* The newest is the nearest to your words. */}
        {lately.reverse().map((message, i) => (
          <button key={i} type="button" role="menuitem" className="box-row box-again" title={message} onClick={pick(() => onReuse(message))}><bdi>{uploadSummary(message)}</bdi></button>
        ))}
        <hr />
        {bare && sign('/', 'Run a command', `for ${whose}`)}
        {sign('#', 'Name a session or pull request')}
        {!noFiles && sign('@', 'Name a file of the project')}
        {does('commands', 'Actions', actions && chordParts(actions).join(isMac() ? '' : '+'), () => runCommand('command-palette'))}
        {options && does('sliders', 'Session settings', null, onOptions)}
        {does('recall', 'Previous message', '↑', onPrevious)}
        {recalled && does('edit', 'Restore draft', '↓', onRestore)}
        <div className="box-tiles">
          {/* A phone's pictures are somewhere else than its files; with a pointer it's one place. */}
          {touch && tile('image', 'Photos', true)}
          {tile('attach', 'Attach a file', false)}
        </div>
      </div>
    );
  }
  return (
    <div ref={list} className="picker composer-add-menu">
      <button type="button" role="menuitem" title={noFiles ?? undefined} aria-disabled={!!noFiles || undefined} onClick={pick(() => onFiles())}><Icon name="attach" size={18} /><span>{shell ? 'Attach files (their paths go in)' : 'Attach files'}</span></button>
      {!shell && !noFiles && <button type="button" role="menuitem" onClick={pick(() => onType('@'))}><Icon name="files" size={18} /><span>Mention a file</span>{key('@')}</button>}
      <button type="button" role="menuitem" onClick={pick(onPrevious)}><Icon name="recall" size={18} /><span>Previous message</span>{key('↑')}</button>
      {options && <button type="button" role="menuitem" aria-haspopup="dialog" onClick={pick(onOptions)}><Icon name="sliders" size={18} /><span>Session settings</span></button>}
      {recalled && <button type="button" role="menuitem" onClick={pick(onRestore)}><Icon name="edit" size={18} /><span>Restore draft</span>{key('↓')}</button>}
    </div>
  );
}

import { useContext, useEffect, useRef, useState } from 'react';
import { askConfirm, showError } from './ask.tsx';
import type { AttachedTerminal, HostApi, Win } from './api.ts';
import { Icon } from './icons.tsx';
import { TerminalSurface } from './TerminalSurface.tsx';
import type { SurfaceHandle } from './surface.ts';
import { AhMenu, type MenuEntry } from './AhMenu.tsx';
import { HostFeaturesContext } from './ModelPicker.tsx';
import { copyText } from './selection.ts';
import { toast } from './toast.tsx';
import { errorText } from './errors.ts';

type TerminalText = Awaited<ReturnType<HostApi['terminalText']>>;
type Piece = 'last' | 'selection' | 'screen';

/** A terminal's text as the chat takes it (the app's TerminalQuote): fenced, a command with what it printed. */
function quoteOf(piece: Piece, text: TerminalText | null, selection: string): string {
  if (piece === 'selection') return '```\n' + selection.replace(/\s+$/, '') + '\n```';
  if (piece === 'screen') return '```\n' + (text?.screen ?? '').replace(/\s+$/, '') + '\n```';
  const last = text?.last;
  if (!last) return '';
  const block = '```console\n' + `${last.line || `$ ${last.command}`}\n${last.output.replace(/\s+$/, '')}`.trim() + '\n```';
  return last.running ? `Still running; what it has printed so far:\n\n${block}` : block;
}

const PIECE_WORDS: Record<Piece, string> = { last: 'the last command', selection: 'the selection', screen: 'the screen' };

/** A companion shell shown inside its owner's panel, never a workspace/session tile. */
export function AttachedTerminalPanel({ w, client, refresh, showKeys, focusOnOpen, onChat }: { w: Win; client: HostApi; refresh: () => void; showKeys: boolean; focusOnOpen: boolean; /** Into the conversation's box went something: show the conversation (a phone: close the panel). */ onChat?: () => void }) {
  const surface = useRef<SurfaceHandle>(null);
  const [terminal, setTerminal] = useState<AttachedTerminal | null>(w.terminal ?? null);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const mounted = useRef(false);
  const generation = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setTerminal(w.terminal ?? null); }, [w.terminal]);

  async function open() {
    const request = ++generation.current;
    setOpening(true);
    setError('');
    try {
      const result = await client.openTerminal(w.uid);
      if (mounted.current && generation.current === request) setTerminal(result.terminal);
      refresh();
    } catch (e) {
      if (mounted.current && generation.current === request) setError(e instanceof Error ? e.message : 'Could not open the terminal.');
    } finally { if (mounted.current && generation.current === request) setOpening(false); }
  }
  useEffect(() => { void open(); return () => { generation.current++; }; }, [client, w.uid]);
  useEffect(() => {
    if (!terminal || !focusOnOpen) return;
    const frame = requestAnimationFrame(() => surface.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [terminal?.id, focusOnOpen]);

  async function stop() {
    if (!(await askConfirm({ title: 'Stop attached terminal?', body: 'The shell and anything running in it will be stopped.', confirm: 'Stop terminal', danger: true }))) return;
    try { await client.closeTerminal(w.uid); setTerminal(null); refresh(); }
    catch (e) { showError(e, 'Could not stop the terminal'); }
  }

  // Send to Chat (SES-14, the app's TerminalActivity): the last command and what it printed, the
  // selection, or the screen, into the conversation's box or the clipboard. Read when the menu opens.
  const features = useContext(HostFeaturesContext)(w.host);
  const readsText = (features?.attachedTerminal ?? 0) >= 2;
  const toChat = !!w.agent && !!w.feed;
  const chatButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ text: TerminalText | null; selection: string; failed?: string } | null>(null);
  async function openMenu() {
    const selection = surface.current?.selection?.() ?? '';
    if (!readsText) return setMenu({ text: null, selection });
    try {
      setMenu({ text: await client.terminalText(w.uid), selection });
    } catch (e) {
      setMenu({ text: null, selection, failed: errorText(e) });
    }
  }
  const take = (piece: Piece, into: 'chat' | 'copy') => {
    if (!menu) return;
    const quote = quoteOf(piece, menu.text, menu.selection);
    if (!quote) return;
    if (into === 'copy') {
      void copyText(piece === 'selection' ? menu.selection : piece === 'screen' ? (menu.text?.screen ?? '') : quote).then((ok) => toast(ok ? `Copied ${PIECE_WORDS[piece]}` : "Couldn't copy"));
      return;
    }
    window.dispatchEvent(new CustomEvent('ah:snippet', { detail: { uid: w.uid, kind: 'paste', body: quote, source: piece === 'last' ? 'Last command' : piece === 'selection' ? 'Selection' : 'Screen' } }));
    onChat?.();
    toast(`Added ${PIECE_WORDS[piece]} to your message`);
  };
  const items = (into: 'chat' | 'copy'): MenuEntry[] => {
    const last = menu?.text?.last;
    const note = menu?.failed ? `Couldn't read the terminal: ${menu.failed}` : !readsText ? 'Last command and screen need a newer ah on the host' : undefined;
    return [
      { id: `${into}-last`, label: 'Last Command and Its Output', icon: <Icon name="terminal" size={15} />, detail: note ?? (last ? `${last.command.slice(0, 48)}${last.running ? ' · running' : ''}` : 'None yet'), disabled: !last, onAction: () => take('last', into) },
      { id: `${into}-selection`, label: 'Selection', icon: <Icon name="copy" size={15} />, detail: menu?.selection ? undefined : 'Nothing selected', disabled: !menu?.selection, onAction: () => take('selection', into) },
      { id: `${into}-screen`, label: "What's on Screen", icon: <Icon name="view" size={15} />, detail: note, disabled: !menu?.text?.screen, onAction: () => take('screen', into) },
    ];
  };

  const shell: Win | null = terminal ? {
    ...w, id: terminal.id, key: `${w.key}:terminal:${terminal.id}`, agent: null, feed: null,
    command: terminal.command, cwd: terminal.cwd, status: terminal.busy ? 'busy' : 'idle', ask: null, answerable: false,
  } : null;
  return (
    <div className="attached-terminal" aria-label="Attached terminal">
      <div className="attached-terminal-bar">
        <span className={`terminal-indicator${terminal?.busy ? ' busy' : ''}`} aria-label={terminal?.busy ? 'Terminal active' : 'Terminal idle'}><Icon name="terminal" size={14} /></span>
        <span className="grow mono">{terminal?.cwd ?? w.cwd}</span>
        {terminal && (
          <button ref={chatButton} className="icon-btn small" onClick={() => void openMenu()} title="Send to Chat" aria-label="Send to Chat" aria-haspopup="menu" aria-expanded={!!menu}>
            <Icon name="chat" size={14} />
          </button>
        )}
        {terminal && <button className="icon-btn small" onClick={() => void stop()} title="Stop attached terminal" aria-label="Stop attached terminal"><Icon name="close" size={14} /></button>}
      </div>
      {menu && (
        <AhMenu
          label="Send to Chat"
          trigger={chatButton}
          open
          onOpenChange={(o) => !o && setMenu(null)}
          items={[...(toChat ? [{ section: 'Send to Chat', id: 'chat', items: items('chat') as Extract<MenuEntry, { onAction: () => void }>[] }] : []), { section: 'Copy', id: 'copy', items: items('copy') as Extract<MenuEntry, { onAction: () => void }>[] }]}
        />
      )}
      {shell ? <TerminalSurface ref={surface} w={shell} client={client} hidden={false} showKeys={showKeys} onUseTerminal={() => {}} onAnswer={() => {}} onReply={() => {}} refresh={() => { setTerminal(null); refresh(); }} /> : (
        <div className="panel-msg">
          {error && <p role="alert">{error}</p>}
          <button className="btn" disabled={opening} onClick={() => void open()}>{opening ? 'Opening terminal…' : 'Open terminal'}</button>
        </div>
      )}
    </div>
  );
}

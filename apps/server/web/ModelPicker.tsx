import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { menuRoot } from './AhMenu.tsx';
import { ActionSheet } from './sheet.tsx';
import type { Preset } from './api.ts';
import { effectiveModel, effortsFor } from './presets.ts';
import type { CommandId } from './shortcuts.ts';
import { shortcutTitle, useCommand } from './shortcuts.tsx';
import { focusFirst } from './rove.ts';
import { onPressOutside } from './closingPress.ts';

/** The machine joined to a host that something runs on; none when it's the host itself. */
type On = { id: string } | null;
/** Resolves an agent's preset (with its live model catalog) on a given host, or a machine joined to it. */
export const PresetsContext = createContext<(host: string, id: string | null, on?: On) => Preset | undefined>(() => undefined);
export const usePreset = (host: string, id: string | null, on?: On) => useContext(PresetsContext)(host, id, on);
/** Every preset a host, or a machine joined to it, offers (to start or continue a conversation in another agent). */
export const HostPresetsContext = createContext<(host: string, on?: On) => Preset[]>(() => []);
/** What each host supports (its state's `features`): a host without an entry doesn't have it. */
export const HostFeaturesContext = createContext<(host: string) => Record<string, number> | undefined>(() => undefined);

export type Pick = { model?: string; effort?: string };

const EFFORT_HINT: Record<string, string> = {
  none: 'No extra reasoning',
  minimal: 'Fastest, least reasoning',
  low: 'Fast responses with lighter reasoning',
  medium: 'Balanced speed and depth',
  high: 'Deeper reasoning for harder problems',
  xhigh: 'Extended reasoning for long, agentic work',
  max: 'Maximum reasoning',
  ultra: 'Everything it has',
  ultracode: 'Extra-high effort with multi-agent orchestration',
  persistent: 'Runs autonomously for hours until verified',
};

const SHOWN = 5;

/** Model aliases, discovered versions, and an explicit model id. */
export function ModelPicker({ preset, value, onPick, footer, disabled = false }: { preset: Preset; value: Pick; onPick: (p: Pick) => void; footer?: React.ReactNode; disabled?: boolean }) {
  const models = preset.models ?? [];
  const current = effectiveModel(preset, value.model);
  const [all, setAll] = useState(() => models.findIndex((m) => m.id === current?.id) >= SHOWN);
  const [custom, setCustom] = useState('');
  const shown = all ? models : models.slice(0, SHOWN);

  function choose(id?: string) {
    const next = effectiveModel(preset, id);
    onPick({ model: id, effort: effortsFor(preset, next).includes(value.effort ?? '') ? value.effort : undefined });
  }

  return (
    <div className="picker" aria-label="Model">
      <div className="picker-title">Model</div>
      <button type="button" className="picker-name" disabled={disabled} onClick={() => choose()}>
        Default{preset.defaultModel ? ` · ${effectiveModel(preset, preset.defaultModel)?.name}` : ''}
        {!value.model && <span className="check">✓</span>}
      </button>
      {shown.map((m) => (
        <div key={m.id} className={`picker-row ${m.id === current?.id ? 'on' : ''}`}>
          <button type="button" className="picker-name" disabled={disabled} onClick={() => choose(m.id)} title={m.description}>
            {/* The Default row above already names the default; no "(default)" twice. */}
            <span>{m.name}</span>
            {value.model === m.id && <span className="check">✓</span>}
          </button>
        </div>
      ))}
      {models.length > SHOWN && (
        <button type="button" className="picker-more" onClick={() => setAll(!all)}>
          {all ? 'Fewer models' : 'More models'} <span aria-hidden>{all ? '▴' : '▾'}</span>
        </button>
      )}
      {preset.modelArgs && !disabled && (
        <div className="picker-custom">
          <label className="field">
            <span>Other model version</span>
            <input aria-label="Model ID" value={custom} onChange={(e) => setCustom(e.target.value)}
              placeholder="Exact model ID" maxLength={80} autoCapitalize="off" autoCorrect="off" spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (/^[A-Za-z0-9][\w.:/@-]{0,79}$/.test(custom.trim())) choose(custom.trim()); }
              }} />
          </label>
          <button type="button" className="btn ghost" disabled={!/^[A-Za-z0-9][\w.:/@-]{0,79}$/.test(custom.trim())} onClick={() => choose(custom.trim())}>Use model</button>
        </div>
      )}
      {footer && <div className="picker-foot">{footer}</div>}
    </div>
  );
}

/** An effort as a person says it: agents call one "xhigh". */
export const effortName = (effort: string) => (effort.toLowerCase() === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1));

export function EffortPicker({ levels, value, onPick, disabled = false, footer }: { levels: string[]; value?: string; onPick: (level?: string) => void; disabled?: boolean; footer?: React.ReactNode }) {
  return (
    <div className="picker" aria-label="Reasoning effort">
      <div className="picker-title">Reasoning effort</div>
      {[undefined, ...levels].map((level) => (
        <button type="button" key={level ?? 'default'} className="picker-name" disabled={disabled}
          onClick={() => onPick(level)}>
          <span className="picker-label">
            {level ? effortName(level) : 'Default'}
            {/* A phone shows no title tooltip: its sheet shows what each level means. */}
            <span className="picker-hint">{level ? EFFORT_HINT[level] : 'The agent’s own default'}</span>
          </span>
          {level === value && <span className="check">✓</span>}
        </button>
      ))}
      {footer && <div className="picker-foot">{footer}</div>}
    </div>
  );
}

/** A button that opens a popover; a press outside it, or Escape, closes it and does nothing else. */
export function Popover({ label, name, className, children, up = true, align = 'left', title, command, active = false, tabIndex, keepFocus = false, menu, sheet = false }: { label: React.ReactNode; /** What a screen reader calls it, when its label is a value (a branch). */ name?: string; className?: string; children: (close: () => void) => React.ReactNode; up?: boolean; align?: 'left' | 'right'; title?: string; command?: CommandId; active?: boolean; tabIndex?: number; /** Pressing it leaves focus (and a phone's keyboard) where it was. */ keepFocus?: boolean; /** A menu of actions (its name): a menu to a screen reader, its buttons role="menuitem". */ menu?: string; /** A phone's: it rises from the bottom edge, as AhMenu's does. */ sheet?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useCommand(command ?? 'pick-model', () => setOpen((v) => !v), !!command && active);
  useEffect(() => {
    if (!open) return;
    // Opens on the current choice, as a native menu does; arrows move from there.
    const before = document.activeElement as HTMLElement | null;
    // keepFocus under a finger: the menu opens without taking focus from the box (and its keyboard).
    const stay = keepFocus && matchMedia('(hover: none)').matches;
    const current = body.current?.querySelector<HTMLElement>('.check')?.closest<HTMLElement>('button');
    if (stay) {
      // nothing: a tap chooses
    } else if (current) current.focus();
    else focusFirst(body.current);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Claimed: whatever holds the picker (a screen, a composer) doesn't also close.
      e.preventDefault();
      setOpen(false);
    };
    // A sheet has its own ways out: Cancel, the page behind it, a finger down.
    const unpress = sheet ? () => {} : onPressOutside((t) => !!ref.current?.contains(t), () => setOpen(false));
    document.addEventListener('keydown', esc);
    return () => {
      unpress();
      document.removeEventListener('keydown', esc);
      // Closed by a choice or Escape: the keyboard goes back where it was (the composer,
      // when the picker came from a shortcut there), or to the button that opened it.
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected && !body.current?.contains(a) && a !== button.current) return;
      const back = before && before.isConnected && !body.current?.contains(before) ? before : button.current;
      requestAnimationFrame(() => back?.focus({ preventScroll: true }));
    };
  }, [open]);
  return (
    <div className="popover-wrap" ref={ref}>
      <button ref={button} type="button" className={className} tabIndex={tabIndex} aria-label={name} aria-expanded={open} aria-haspopup={menu ? 'menu' : undefined} title={command ? shortcutTitle(title ?? '', command) : title} onMouseDown={keepFocus ? (e) => e.preventDefault() : undefined} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && sheet && createPortal(
        <ActionSheet label={menu ?? title ?? ''} onClose={() => setOpen(false)}>
          <div ref={body} data-rove role={menu ? 'menu' : undefined} aria-label={menu} className="menu sheet">
            {children(() => setOpen(false))}
          </div>
        </ActionSheet>,
        menuRoot(button),
      )}
      {open && !sheet && (
        <div ref={body} data-rove role={menu ? 'menu' : undefined} aria-label={menu} className={`popover ${up ? 'up' : 'down'} ${align === 'right' ? 'right' : ''}`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

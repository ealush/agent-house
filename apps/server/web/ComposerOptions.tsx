import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { effortName } from './ModelPicker.tsx';
import { lazyPage } from './hostReach.ts';
import { whenIdle } from './idle.ts';
import { Icon } from './icons.tsx';
import { Sheet } from './sheet.tsx';
import { useCommand } from './shortcuts.tsx';
import type { Launch } from './useLaunch.ts';

// Its model and effort pages load once the page is idle. Opened before that, the menu is there at once, and has the keys, and its page fills as it comes.
const ModelPicker = lazyPage(() => import('./pickerPages.tsx').then((m) => ({ default: m.ModelPicker })));
const EffortPicker = lazyPage(() => import('./pickerPages.tsx').then((m) => ({ default: m.EffortPicker })));
if (typeof window !== 'undefined') whenIdle(() => [ModelPicker, EffortPicker].forEach((page) => page.fetch()));

/** Whether a session has settings to show (the box's options button lists them): a model, an effort or a choice of permissions. */
export function hasSettings({ preset, models, levels }: Pick<Launch, 'preset' | 'models' | 'levels'>): boolean {
  return !!preset && (!!(models.length || preset.modelArgs || preset.settingsCommands?.model) || !!(levels.length || preset.settingsCommands?.effort) || (preset.modes?.length ?? 0) > 1);
}

/** What the box's placeholder says a message goes out with (the app's): the model, and the effort, once chosen. */
export function inForce({ modelLabel, effort }: Pick<Launch, 'modelLabel' | 'effort'>): string[] {
  return [modelLabel, effort ? effortName(effort) : null].filter((v): v is string => !!v);
}

/** Where the menu opens (styles.css): from a button in the box, up over the box, clear of its edge, with the button's end;
 *  from a value under the box, down; `start`: with the button's start. On a phone it's a sheet, and this says nothing. */
export function anchorFor(at: HTMLElement, below = false, start = false): React.CSSProperties {
  const r = at.getBoundingClientRect();
  const top = (at.closest('.composer') ?? at).getBoundingClientRect().top;
  return {
    '--anchor-left': `${Math.round(Math.max(12, Math.min(below || start ? r.left : r.right - 360, innerWidth - 372)))}px`,
    ...(below ? { '--anchor-top': `${Math.round(r.bottom + 4)}px` } : { '--anchor-bottom': `${Math.round(innerHeight - top + 8)}px` }),
  } as Record<string, string> as React.CSSProperties;
}

/**
 * The box's one options button, and its menu: each setting with what it's at, and what the session
 * committed; a popover over the button, a sheet on a phone.
 */
export const ComposerOptions = memo(function ComposerOptions({ launch, settings, commits, onCommits, active, openFrom, short = false }: { launch: Launch; /** The session has any to choose. */ settings: boolean; commits: number; onCommits: () => void; active: boolean; /** Opens it from elsewhere: the box's +. */ openFrom: React.RefObject<(() => void) | null>; /** No room for what it's at: its button is the sign alone. */ short?: boolean }) {
  const { preset, models, model, modelLabel, effort, mode, levels, choose, chooseMode, openSettings } = launch;
  const [section, setSection] = useState<'settings' | 'model' | 'effort' | 'permissions' | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<React.CSSProperties | undefined>(undefined);
  const show = (to: 'settings' | 'model' | 'effort') => {
    if (button.current) setAnchor(anchorFor(button.current, false, true));
    setSection(to);
  };
  openFrom.current = () => show('settings');
  const hasModel = !!preset && !!(models.length || preset.modelArgs || preset.settingsCommands?.model);
  const hasEffort = !!preset && !!(levels.length || preset.settingsCommands?.effort);
  const hasModes = (preset?.modes?.length ?? 0) > 1;
  useCommand('pick-model', () => show('model'), settings && active && hasModel);
  useCommand('pick-effort', () => show('effort'), settings && active && hasEffort);
  // Moving between its pages, the sheet keeps the height it has reached, as an iOS sheet does:
  // a shorter page no longer drops its top edge, a taller one raises it once.
  const tallest = useRef(0);
  useLayoutEffect(() => {
    const d = document.querySelector<HTMLElement>('dialog.composer-options');
    if (!section || !d) {
      tallest.current = 0;
      return;
    }
    d.style.minHeight = '';
    tallest.current = Math.max(tallest.current, d.getBoundingClientRect().height);
    // Never past the sheet's own cap (76dvh, or what a keyboard leaves): min-height would win.
    d.style.minHeight = `min(${tallest.current}px, 76dvh, var(--keyboard-vh, 100dvh))`;
  }, [section]);
  if (!settings && !commits) return null;

  const close = () => setSection(null);
  const effortLabel = effort ? effortName(effort) : 'Default';
  // The mode's own name: Claude Code's default is "Ask before changes", not "Default".
  const modeLabel = mode?.name ?? 'Default';
  const modelsView = (done: () => void) => (
    <ModelPicker preset={preset!} value={{ model: model?.id, effort }}
      disabled={!preset!.switchModel && !preset!.modelArgs}
      onPick={(p) => void choose({ model: p.model ?? 'default' }, done)}
      footer={!models.length && preset!.settingsCommands?.model
        ? <button type="button" className="picker-native" onClick={() => openSettings('model', done)}>Choose model in terminal…</button>
        : <span>{preset!.switchModel ? 'Changes this session' : 'Restarts this session with it'}</span>} />
  );
  const effortsView = (done: () => void) => (
    <EffortPicker levels={levels} value={effort} disabled={!preset!.switchEffort && !preset!.effort}
      onPick={(level) => void choose({ effort: level ?? 'default' }, done)}
      footer={!levels.length && preset!.settingsCommands?.effort
        ? <button type="button" className="picker-native" onClick={() => openSettings('effort', done)}>Choose effort in terminal…</button>
        : <span>{preset!.switchEffort ? 'Changes this session' : 'Restarts this session with it'}</span>} />
  );
  const modesView = (done: () => void) => (
    <div className="picker" aria-label="Permissions">
      <div className="picker-title">Permissions</div>
      {preset!.modes!.map((m) => (
        <div key={m.id} className={`picker-row ${m.id === mode?.id ? 'on' : ''}`}>
          <button type="button" className="picker-name" onClick={() => void chooseMode(m.id, done)}>
            <span>{m.dangerous ? '⚠ ' : ''}{m.name}{m.description ? <span className="hint"> — {m.description}</span> : null}</span>
            {m.id === mode?.id && <span className="check">✓</span>}
          </button>
        </div>
      ))}
      <div className="picker-foot"><span>{preset!.modeCycle ? 'Changes this session' : 'Restarts this session with it'}</span></div>
    </div>
  );

  const title = section === 'model' ? 'Model' : section === 'effort' ? 'Effort' : section === 'permissions' ? 'Permissions' : 'Session settings';
  return (
    <>
      <button ref={button} type="button" className="icon-btn composer-options-btn" aria-label={['Session settings', settings && inForce(launch).join(', ')].filter(Boolean).join(': ')} aria-haspopup="dialog" aria-expanded={!!section} title={settings ? ['Model, effort and permissions', inForce(launch).join(', ')].filter(Boolean).join('\n') : 'Commits'} onMouseDown={(e) => e.preventDefault()} onClick={() => show('settings')}>
        {!short && settings && inForce(launch).length ? <span>{inForce(launch).join(' · ')}</span> : <Icon name="sliders" size={18} />}
      </button>
      {section && createPortal(
        <Sheet label="Session settings" title={title} className="composer-options" style={anchor} onClose={close}
          onBack={section !== 'settings' ? () => setSection('settings') : undefined} backLabel="Session settings">
          <div className="composer-options-head">
            {section !== 'settings' && <button type="button" className="icon-btn" aria-label="Back to Session settings" onClick={() => setSection('settings')}><Icon name="back" /></button>}
            <h2>{title}</h2>
            <button type="button" className="icon-btn" aria-label="Close session settings" onClick={close}><Icon name="close" /></button>
          </div>
          <div className="composer-options-body">
            {section === 'settings' ? (
              <>
                {settings && hasModel && <Setting icon="model" label="Model" value={modelLabel ?? 'Default'} onClick={() => setSection('model')} />}
                {settings && hasEffort && <Setting icon="effort" label="Effort" value={effortLabel} onClick={() => setSection('effort')} />}
                {settings && hasModes && <Setting icon="shield" label="Permissions" value={`${mode?.dangerous ? '⚠ ' : ''}${modeLabel}`} onClick={() => setSection('permissions')} />}
                {commits > 0 && <Setting icon="branch" label="Commits" value={String(commits)} onClick={() => { close(); onCommits(); }} />}
              </>
            ) : section === 'permissions' ? modesView(close) : <Late key={section} page={section === 'model' ? ModelPicker : EffortPicker}>{section === 'model' ? modelsView(close) : effortsView(close)}</Late>}
          </div>
        </Sheet>, document.body)}
    </>
  );
});

/** A page of the menu once it's here. One that can't be had says so in its place: the rest of what's on screen is none the worse. */
function Late({ page, children }: { page: typeof ModelPicker | typeof EffortPicker; children: ReactNode }) {
  const [is, setIs] = useState<'coming' | 'here' | 'missing' | 'again'>(() => (page.here() ? 'here' : 'coming'));
  const said = useRef<HTMLDivElement>(null);
  const bring = () => void page.wait().then(() => {
    // The button goes: the menu keeps the keys.
    if (said.current?.contains(document.activeElement)) said.current.closest('dialog')?.focus({ preventScroll: true });
    setIs('here');
  }, () => setIs('missing'));
  useEffect(() => void (is === 'coming' && bring()), []);
  if (is === 'here') return children;
  if (is === 'coming') return null;
  return (
    <div ref={said} className="picker picker-missing" role="alert">
      <span>This page couldn’t load.</span>
      <button type="button" className="btn small" onClick={() => is === 'missing' && (setIs('again'), bring())}>{is === 'again' ? 'Trying…' : 'Try again'}</button>
    </div>
  );
}

/** One setting in the list of them: what it is, what it's at, and its page behind it. */
export function Setting({ icon, label, value, onClick }: { icon: string; label: string; value: string; onClick: () => void }) {
  return <button type="button" className="composer-option-row" onClick={onClick}><Icon name={icon} size={20} /><span><strong>{label}</strong><span>{value}</span></span><Icon name="chevron-right" size={16} /></button>;
}

// What you choose a model and an effort from, and a session's own menu of them. That menu's button (ComposerOptions.tsx) brings all of it once the page is idle.
import { useLayoutEffect, useRef, useState } from 'react';
import type { Preset } from './api.ts';
import { offers, type Section } from './ComposerOptions.tsx';
import { Icon } from './icons.tsx';
import { effectiveModel, effortsFor } from './presets.ts';
import { type Pick, effortName } from './ModelPicker.tsx';
import { focusFirst } from './rove.ts';
import type { Launch } from './useLaunch.ts';
// What a choice does comes with the choices.
import './launchChange.ts';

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

/**
 * What the box's options button opens (ComposerOptions.tsx): each setting with what it's at, its page behind it, and what the
 * session committed; the nearest to your words is what's chosen most.
 */
export function SettingsMenu({ launch, settings, commits, onCommits, section, onSection, close }: { launch: Launch; settings: boolean; commits: number; onCommits: () => void; section: Section; onSection: (to: Section) => void; close: () => void }) {
  const { preset, models, model, modelLabel, effort, mode, levels, choose, chooseMode, openSettings } = launch;
  const has = offers(launch);
  // From one page to the next the keyboard goes along: to what's chosen there, else the page's first. Come late, it's the menu's own till then.
  const body = useRef<HTMLDivElement>(null);
  const turned = useRef(false);
  useLayoutEffect(() => {
    if (turned.current || document.activeElement === body.current?.closest('[role="dialog"]')) land(body.current);
    turned.current = true;
  }, [section]);
  const effortLabel = effort ? effortName(effort) : 'Default';
  // The mode's own name: Claude Code's default is "Ask before changes", not "Default".
  const modeLabel = mode?.name ?? 'Default';
  const modelsView = () => (
    <ModelPicker preset={preset!} value={{ model: model?.id, effort }}
      disabled={!preset!.switchModel && !preset!.modelArgs}
      onPick={(p) => void choose({ model: p.model ?? 'default' }, close)}
      footer={!models.length && preset!.settingsCommands?.model
        ? <button type="button" className="picker-native" onClick={() => openSettings('model', close)}>Choose model in terminal…</button>
        : <span>{preset!.switchModel ? 'Changes this session' : 'Restarts this session with it'}</span>} />
  );
  const effortsView = () => (
    <EffortPicker levels={levels} value={effort} disabled={!preset!.switchEffort && !preset!.effort}
      onPick={(level) => void choose({ effort: level ?? 'default' }, close)}
      footer={!levels.length && preset!.settingsCommands?.effort
        ? <button type="button" className="picker-native" onClick={() => openSettings('effort', close)}>Choose effort in terminal…</button>
        : <span>{preset!.switchEffort ? 'Changes this session' : 'Restarts this session with it'}</span>} />
  );
  const modesView = () => (
    <div className="picker" aria-label="Permissions">
      <div className="picker-title">Permissions</div>
      {preset!.modes!.map((m) => (
        <div key={m.id} className={`picker-row ${m.id === mode?.id ? 'on' : ''}`}>
          <button type="button" className="picker-name" onClick={() => void chooseMode(m.id, close)}>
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
    <div ref={body} className="composer-options box-rows">
      <header className="composer-options-head">
        {section !== 'settings' && <button type="button" className="icon-btn" aria-label="Back to Session settings" onMouseDown={(e) => e.preventDefault()} onClick={() => onSection('settings')}><Icon name="back" /></button>}
        <h2>{title}</h2>
        <button type="button" className="icon-btn" aria-label="Close session settings" onMouseDown={(e) => e.preventDefault()} onClick={close}><Icon name="close" /></button>
      </header>
      {section === 'settings' ? (
        <>
          {commits > 0 && <Setting icon="branch" label="Commits" value={String(commits)} onClick={() => { close(); onCommits(); }} />}
          {settings && has.modes && <Setting icon="shield" label="Permissions" value={`${mode?.dangerous ? '⚠ ' : ''}${modeLabel}`} onClick={() => onSection('permissions')} />}
          {settings && has.effort && <Setting icon="effort" label="Effort" value={effortLabel} onClick={() => onSection('effort')} />}
          {settings && has.model && <Setting icon="model" label="Model" value={modelLabel ?? 'Default'} onClick={() => onSection('model')} />}
        </>
      ) : section === 'permissions' ? modesView() : section === 'model' ? modelsView() : effortsView()}
    </div>
  );
}

/** The keyboard in the settings: on what's chosen, else on the first there is. Under a finger it stays where it was. */
function land(body: HTMLElement | null) {
  if (matchMedia('(hover: none)').matches) return;
  const chosen = body?.querySelector<HTMLElement>('.check')?.closest<HTMLElement>('button');
  if (chosen) chosen.focus();
  else focusFirst(body?.closest<HTMLElement>('[data-rove]') ?? null);
}

/** One setting in the list of them: what it is, what it's at, and its page behind it. */
function Setting({ icon, label, value, onClick }: { icon: string; label: string; value: string; onClick: () => void }) {
  return <button type="button" className="composer-option-row" onClick={onClick}><Icon name={icon} size={20} /><span><strong>{label}</strong><span>{value}</span></span><Icon name="chevron-right" size={16} /></button>;
}

// What you choose a model and an effort from. A session's own menu (ComposerOptions.tsx) brings them once the page is idle.
import { useState } from 'react';
import type { Preset } from './api.ts';
import { effectiveModel, effortsFor } from './presets.ts';
import { type Pick, effortName } from './ModelPicker.tsx';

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

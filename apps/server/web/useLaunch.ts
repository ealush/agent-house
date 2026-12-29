import { useContext, useMemo, useRef } from 'react';
import type { HostApi, ModelChoice, Preset, SendResult, Win } from './api.ts';
import { showError } from './ask.tsx';
import { HostFeaturesContext, usePreset } from './ModelPicker.tsx';
import { effectiveModel, effortsFor } from './presets.ts';
import { SESSION_THERE, liveOnly } from './machines.ts';
import { useWorks } from './useMachine.ts';
import { runningModel, shortModel } from './agents.ts';
import type { PaletteNode } from './paletteProviders.ts';
import { usePaletteProvider } from './shortcuts.tsx';

// A session's model, effort and mode, and how to change them. Shared by the GUI composer's chips
// and, in either view, the palette's Model, effort and Permissions branches.

// What a choice does isn't in the first load: it comes with what you choose from (pickerPages.tsx and
// CommandPalette.tsx import it), so it's here before there's a choice to press.
let changes: typeof import('./launchChange.ts').changes;
export const bring = (here: typeof changes) => void (changes = here);

type Opts = {
  client: HostApi;
  w: Win | undefined;
  agent: string | null;
  onNotice: (msg: string) => void;
  onSent?: (r: SendResult) => void;
  /** The agent's own picker was typed in: show its terminal. */
  onSettingsOpen?: () => void;
  /** A relaunch finished; the page goes on to the new session by itself (relaunch.ts). */
  onRelaunched?: () => void;
};

/** How a session stands, for a choice to start from. */
export type Standing = Pick<Opts, 'client' | 'w' | 'onNotice' | 'onRelaunched'> & {
  preset: Preset | undefined;
  models: ModelChoice[];
  model: ModelChoice | undefined;
  effort: string | undefined;
  mode: NonNullable<Preset['modes']>[number] | undefined;
  restarts: boolean;
  engaged: boolean;
  canInterrupt: boolean;
  openSettings: (setting: 'model' | 'effort' | 'mode', close?: () => void) => Promise<void>;
};
type Choices = ReturnType<typeof changes>;

export function useLaunch({ client, w, agent, onNotice, onSent, onSettingsOpen, onRelaunched }: Opts) {
  const agentPreset = usePreset(w?.host ?? '', agent, w?.runsOn);
  // An ah too old to restart a session on a joined host: only what the agent takes as it runs.
  const restarts = useWorks(w)(SESSION_THERE);
  const preset = useMemo(() => (agentPreset && !restarts ? liveOnly(agentPreset) : agentPreset), [agentPreset, restarts]);
  const models = preset?.models ?? NO_MODELS;
  // What the agent reports it runs beats what it was launched with: a /model in its
  // terminal, or a session ah didn't start, would otherwise show the default.
  const live = runningModel(models, w?.model);
  const model = preset ? (live ?? (w?.model ? undefined : effectiveModel(preset, w?.launchModel))) : undefined;
  const modelLabel = model?.name ?? shortModel(w?.model) ?? null;
  const effort = w?.launchEffort ?? (w?.launchModel ? undefined : preset?.defaultEffort);
  const mode = preset?.modes?.find((m) => m.id === (w?.launchMode ?? 'default'));
  const levels = preset ? effortsFor(preset, model) : [];
  const working = !!w && w.status === 'busy';
  // Working, waiting or holding queued prompts: a relaunch waits for idle, except into a mode
  // only a relaunch reaches, where the host stops the turn for it (features.relaunchInterrupt).
  const engaged = !!w && (working || w.status === 'waiting' || w.queued > 0);
  const canInterrupt = (useContext(HostFeaturesContext)(w?.host ?? '')?.relaunchInterrupt ?? 0) >= 1;

  async function openSettings(setting: 'model' | 'effort' | 'mode', close: () => void = () => {}) {
    close();
    if (!w) return;
    try {
      const r = await client.openSettings(w.uid, setting);
      if (r.outcome === 'delivered') {
        onSent?.(r);
        onSettingsOpen?.();
      }
      onNotice(r.outcome === 'queued' ? 'Settings will open in the terminal when the agent is free' : 'Choose the setting in the terminal');
    } catch (e) {
      showError(e, "Couldn't open settings");
    }
  }

  // The same object while what it says is the same, its actions always the newest: the box's
  // settings (ComposerOptions) don't draw again on each key typed beside them.
  const latest = useRef<Standing>(null!);
  latest.current = { client, w, onNotice, onRelaunched, preset, models, model, effort, mode, restarts, engaged, canInterrupt, openSettings };
  const actions = useMemo(
    () => ({
      openSettings: (...a: Parameters<typeof openSettings>) => latest.current.openSettings(...a),
      choose: (...a: Parameters<Choices['choose']>) => changes(latest.current).choose(...a),
      chooseMode: (...a: Parameters<Choices['chooseMode']>) => changes(latest.current).chooseMode(...a),
    }),
    [],
  );
  const levelsKey = levels.join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ preset, models, model, modelLabel, effort, mode, levels, working, ...actions }), [preset, models, model, modelLabel, effort, mode, levelsKey, working, actions]);
}

const NO_MODELS: never[] = [];

export type Launch = ReturnType<typeof useLaunch>;

/** Palette → Session → Model and effort: every choice as a row, while `enabled`. */
export function useLaunchPalette(l: Launch, enabled: boolean) {
  const { preset, models, model, modelLabel, effort, mode, levels } = l;
  usePaletteProvider(
    'modes',
    (): PaletteNode[] =>
      preset && (preset.modes?.length ?? 0) > 1
        ? [
            {
              key: 'modes',
              label: 'Permissions',
              icon: 'shield',
              detail: `Now ${mode?.name ?? 'default'}`,
              children: preset.modes!.map((m) => ({
                key: m.id,
                label: `${m.dangerous ? '⚠ ' : ''}${m.name}`,
                icon: 'shield',
                detail: [m.id === mode?.id ? 'current' : '', m.description ?? ''].filter(Boolean).join(' · '),
                run: () => void l.chooseMode(m.id),
              })),
            },
          ]
        : [],
    enabled,
  );
  usePaletteProvider(
    'models',
    (): PaletteNode[] =>
      preset && models.length && (preset.switchModel || preset.modelArgs)
        ? [
            {
              key: 'models',
              label: 'Model',
              icon: 'model',
              detail: `Now ${modelLabel ?? 'default'}`,
              children: models.map((m) => ({
                key: m.id,
                label: m.name,
                icon: 'model',
                detail: [m.id === model?.id ? 'current' : '', m.description ?? ''].filter(Boolean).join(' · '),
                run: () => void l.choose({ model: m.id }),
              })),
            },
          ]
        : [],
    enabled,
  );
  usePaletteProvider(
    'efforts',
    (): PaletteNode[] =>
      preset && levels.length && (preset.switchEffort || preset.effort)
        ? [
            {
              key: 'efforts',
              label: 'Reasoning effort',
              icon: 'effort',
              detail: `Now ${effort ?? 'default'}`,
              children: levels.map((level) => ({
                key: level,
                label: level,
                icon: 'effort',
                detail: level === effort ? 'current' : '',
                run: () => void l.choose({ effort: level }),
              })),
            },
          ]
        : [],
    enabled,
  );
}

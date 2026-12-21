// An agent's models, efforts and modes, as the machine it runs on has them (docs/spec/20-one-house.md,
// HSE-3 and HSE-7): two machines of a House can have different CLIs, versions and config.
import type { ExecutionHost, ModelChoice, Preset, State } from './api.ts';

/** Effort levels a model accepts: its own list, else the preset's. */
export function effortsFor(preset: Preset, model: ModelChoice | undefined): string[] {
  return model?.efforts ?? preset.effort?.levels ?? [];
}

/** The model actually in effect: the chosen one, else the harness default. */
export function effectiveModel(preset: Preset, id: string | undefined | null): ModelChoice | undefined {
  const models = preset.models ?? [];
  return models.find((m) => m.id === id) ?? (id && id !== 'default' ? { id, name: id, args: [] } : models.find((m) => m.isDefault));
}

// The same list for the same state: what's drawn from it isn't worked out again.
const kept = new WeakMap<ExecutionHost, { here: Preset[]; there: Preset[] }>();

/**
 * Every preset of the machine sessions run on: the ah's own, or a joined host's as it said them
 * (`hostPresets` 1). One too old to say has this ah's, for the agents it has. How a running agent is
 * switched (`/model`) isn't said, being the same agent: it's this ah's.
 */
export function catalogOf(state: Pick<State, 'presets'>, on: ExecutionHost | null | undefined): Preset[] {
  const here = state.presets;
  if (!on || on.kind === 'local') return here;
  const had = kept.get(on);
  if (had?.here === here) return had.there;
  const has = (id: string) => !!on.agents?.includes(id);
  const there = on.presets
    ? on.presets.map((p): Preset => {
        const { switchModel, switchEffort, resetModel, resetEffort, modeCycle, settingsCommands } = here.find((x) => x.id === p.id) ?? ({} as Partial<Preset>);
        return { switchModel, switchEffort, resetModel, resetEffort, modeCycle, settingsCommands, ...p, models: p.models?.map((m) => ({ ...m, args: [] })), available: has(p.id) };
      })
    : here.map((p) => ({ ...p, available: has(p.id) }));
  kept.set(on, { here, there });
  return there;
}

export type Choice = { mode?: string; model?: string; effort?: string };

/**
 * What of a choice an agent takes, and by name what it doesn't. A model that isn't in its list can be
 * one typed by hand; one that `here`, this ah's own preset, lists was picked from there, and isn't.
 */
export function fitting(preset: Preset, c: Choice, here?: Preset): { choice: Choice; lacks: string[] } {
  const lacks: string[] = [];
  const mode = c.mode && c.mode !== 'default' ? c.mode : undefined;
  const modeThere = preset.modes?.some((m) => m.id === mode);
  if (mode && !modeThere) lacks.push(here?.modes?.find((m) => m.id === mode)?.name ?? mode);
  const picked = here?.models?.find((m) => m.id === c.model);
  const modelThere = !!c.model && (!!preset.models?.some((m) => m.id === c.model) || (!!preset.modelArgs && !picked && /^[A-Za-z0-9][\w.:/@-]{0,79}$/.test(c.model)));
  if (c.model && !modelThere) lacks.push(picked?.name ?? c.model);
  const model = modelThere ? c.model : undefined;
  const effortThere = !!c.effort && effortsFor(preset, effectiveModel(preset, model)).includes(c.effort);
  if (c.effort && !effortThere) lacks.push(`${c.effort} effort`);
  return { choice: { mode: modeThere ? mode : undefined, model, effort: effortThere ? c.effort : undefined }, lacks };
}

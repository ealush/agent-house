import type { Preset } from './api.ts';
import { effortsFor, effectiveModel, type Choice } from './presets.ts';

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

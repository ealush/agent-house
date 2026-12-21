// What a joined host can start, as it says it to its hub and the hub serves it to clients
// (docs/spec/20-one-house.md, HSE-3): its agents as its own CLIs and config describe them. Pure.
// The shape is a client's preset, less how anything is run: a command line on another machine is
// that machine's business, and one written by hand can hold a key.
import type { Preset } from '../config.ts';
import { resolvePermissionMode } from '../launch.ts';
import { programName } from '../program.ts';

type Choice = { id: string; name: string; description?: string; dangerous?: boolean };
type Model = { id: string; name: string; description?: string; efforts?: string[]; isDefault?: boolean };

export type HostPreset = {
  id: string;
  name: string;
  /** The program alone ("claude"), never its arguments or what's set for it; the agent's id when it can't be told, empty for a shell. */
  command: string;
  /** What its CLI there says its version is; null when it hasn't said. */
  version: string | null;
  available: boolean;
  /** Kept out of New session, there or on the hub. */
  hidden?: boolean;
  modes?: Choice[];
  models?: Model[];
  effort?: { levels: string[] };
  defaultModel?: string;
  defaultEffort?: string;
  /** There when it takes a model id that isn't in the list. Always empty: the flag is that machine's. */
  modelArgs?: string[];
  /** The program, when it can go on with the last conversation of a folder. */
  resume?: string;
  /** There when it opens on a folder-trust prompt its ah can accept for you. */
  trust?: { pattern: string; accept: string };
  /** The transcript adapter, when it has a conversation view. */
  feed?: string;
};

const PRESETS_MAX = 40;
const MODELS_MAX = 400;
const CHOICES_MAX = 40;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max) : '');
const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []);
const words = (v: unknown) => [...new Set(list(v, CHOICES_MAX).map((s) => text(s, 40)).filter(Boolean))];

/** Named things, one of each id: clients key their lists by it. */
function named<T>(v: unknown, max: number, more: (o: Record<string, unknown>) => T): Array<{ id: string; name: string; description?: string } & T> {
  const seen = new Set<string>();
  return list(v, max).filter(isObject).flatMap((o) => {
    // An id that would have to be cut is another id: left out.
    const id = text(o.id, 201);
    if (!id || id.length > 200 || seen.has(id)) return [];
    seen.add(id);
    const description = text(o.description, 400);
    return [{ id, name: text(o.name, 200) || id, ...(description ? { description } : {}), ...more(o) }];
  });
}

/** The presets a host said, every field checked and bounded; null when it said none (an older ah). */
export function parseOffers(v: unknown): HostPreset[] | null {
  if (!Array.isArray(v)) return null;
  return named(v, PRESETS_MAX, (p) => ({
    command: text(p.command, 80),
    version: text(p.version, 120) || null,
    available: p.available === true,
    ...(p.hidden === true ? { hidden: true } : {}),
    ...(Array.isArray(p.modes) ? { modes: named(p.modes, CHOICES_MAX, (m) => (m.dangerous === true ? { dangerous: true } : {})) } : {}),
    ...(Array.isArray(p.models)
      ? { models: named(p.models, MODELS_MAX, (m) => ({ ...(Array.isArray(m.efforts) ? { efforts: words(m.efforts) } : {}), ...(m.isDefault === true ? { isDefault: true } : {}) })) }
      : {}),
    ...(isObject(p.effort) ? { effort: { levels: words(p.effort.levels) } } : {}),
    ...(text(p.defaultModel, 200) ? { defaultModel: text(p.defaultModel, 200) } : {}),
    ...(text(p.defaultEffort, 40) ? { defaultEffort: text(p.defaultEffort, 40) } : {}),
    ...(Array.isArray(p.modelArgs) ? { modelArgs: [] } : {}),
    ...(text(p.resume, 80) ? { resume: text(p.resume, 80) } : {}),
    ...(isObject(p.trust) ? { trust: { pattern: text(p.trust.pattern, 400), accept: text(p.trust.accept, 400) } } : {}),
    ...(text(p.feed, 40) ? { feed: text(p.feed, 40) } : {}),
  })).map(({ description: _, ...p }) => p);
}

/** This machine's presets, as its hub is told them. */
export function offersOf(presets: Array<Preset & { available: boolean; hidden?: boolean }>, versionOf: (p: Preset) => string | null): HostPreset[] {
  // Written out field by field, so one added to Preset stays here until it's meant to cross.
  return parseOffers(
    presets.map((p) => ({ ...p, command: programName(p.command, p.id), resume: p.resume ? programName(p.resume, p.id) : undefined, version: versionOf(p) })),
  )!;
}

/** What a start asks for, as its request has it. */
export type StartAsk = { preset: string; mode?: unknown; model?: unknown; effort?: unknown; resume?: unknown };
/** A host by what it said of itself: `presets` from one new enough to say. */
export type Offering = { name: string; agents: Array<{ id: string; name: string; available: boolean }>; presets?: HostPreset[] };

const said = (v: unknown) => (typeof v === 'string' && v.trim() && v.trim() !== 'default' ? v.trim() : null);
const among = (names: string[]) => {
  const shown = names.slice(0, 8);
  const more = names.length - shown.length;
  return more ? `${shown.join(', ')} and ${more} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
};

/**
 * Why a host can't start what's asked, naming it, what it lacks and what to do; null when it can,
 * or when it's too old to say (its own answer says, then). `here`: this ah's own presets. A model
 * only they list isn't one typed by hand, which any agent that takes one is given as it is.
 */
export function lacking(host: Offering, ask: StartAsk, here: ReadonlyArray<Pick<Preset, 'id' | 'name' | 'models'>>): string | null {
  const known = here.find((p) => p.id === ask.preset);
  const offer = host.presets?.find((p) => p.id === ask.preset);
  const agent = host.agents.find((a) => a.id === ask.preset);
  const elsewhere = 'pick another agent or another machine';
  if (!offer && !agent) return `${host.name} has no agent called ${known?.name ?? ask.preset}: ${elsewhere}.`;
  // An ah too old to say its presets took `exec claude` for a program that isn't there: not its word alone.
  if (offer && !offer.available) return `${offer.name} isn't installed on ${host.name}. Install it there and check that machine's agents again (Settings → Hosts), or ${elsewhere}.`;
  // Going on with a conversation, a choice that's gone is dropped, not refused (launch.ts).
  if (!offer || ask.resume === true) return null;
  const on = `${offer.name} on ${host.name}${offer.version ? ` (${offer.version})` : ''}`;
  const update = `Update ${offer.name} there, or`;
  const mode = said(ask.mode);
  if (mode && !resolvePermissionMode(offer, mode)) {
    const modes = (offer.modes ?? []).map((m) => m.id);
    return modes.length ? `${on} has no mode "${mode}": it has ${among(modes)}. ${update} pick one of those.` : `${on} has no modes to choose: leave "${mode}" out.`;
  }
  const model = said(ask.model);
  const models = offer.models ?? [];
  const found = models.find((m) => m.id === model);
  if (model && !found && (!offer.modelArgs || known?.models?.some((m) => m.id === model))) {
    return models.length ? `${on} doesn't have the model ${known?.models?.find((m) => m.id === model)?.name ?? model}: it has ${among(models.map((m) => m.name))}. ${update} pick one of those.` : `${on} takes no choice of model: leave "${model}" out.`;
  }
  const effort = said(ask.effort);
  if (effort) {
    const runs = found ?? (model ? undefined : models.find((m) => m.isDefault));
    const levels = runs?.efforts ?? offer.effort?.levels ?? [];
    if (!offer.effort || !levels.length) return `${on} has no effort setting${runs ? ` for ${runs.name}` : ''}: leave "${effort}" out.`;
    if (!levels.includes(effort)) return `${on} doesn't take effort "${effort}"${runs ? ` for ${runs.name}` : ''}: it takes ${among(levels)}. ${update} pick one of those.`;
  }
  return null;
}

/** Whether a mode lets an agent act without asking. One nobody here knows could: it's taken for one that does. */
export function asksNothing(mode: string | undefined, preset: Pick<Preset, 'id' | 'modes'> | undefined): boolean {
  if (!mode || mode === 'default') return false;
  const choice = preset && resolvePermissionMode(preset, mode);
  return choice ? !!choice.dangerous : true;
}

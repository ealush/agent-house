// What a joined host can start, as it says it to its hub and the hub serves it to clients
// (docs/spec/20-one-house.md, HSE-3): its agents as its own CLIs and config describe them. Pure.
// The shape is a client's preset, less how anything is run: a command line on another machine is
// that machine's business, and one written by hand can hold a key.
import type { Preset } from '../config.ts';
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

// Structured launch-command construction (F42).
//
// Presets declare modes/models as argv fragments; the dialog sends ids plus an
// optional free-form tail. Everything is kept as executable+args (never a
// concatenated shell string) until the final quoting step, so a model name or
// custom flag can't break out into a second command.
import type { ModelChoice, Preset, PresetChoice } from './config.ts';
import { DomainError } from './errors.ts';
import { MCP_ENV_VARS } from './mcp.ts';

/**
 * Harness-agnostic permission levels, ordered from least to most permissive:
 *   plan   — read-only research & planning
 *   ask    — asks before edits and commands
 *   edits  — edits files without asking, still asks before commands
 *   auto   — routine/safe actions run automatically; risky ones ask
 *   bypass — approves everything without asking (dangerous)
 */
export type PermissionLevel = 'plan' | 'ask' | 'edits' | 'auto' | 'bypass';
export const PERMISSION_LEVELS: readonly PermissionLevel[] = ['plan', 'ask', 'edits', 'auto', 'bypass'];

const LEVEL_ALIASES: Record<string, PermissionLevel> = {
  plan: 'plan',
  'read-only': 'plan',
  readonly: 'plan',
  ask: 'ask',
  manual: 'ask',
  edits: 'edits',
  'accept-edits': 'edits',
  auto: 'auto',
  'full-auto': 'auto',
  bypass: 'bypass',
  full: 'bypass',
  'skip-permissions': 'bypass',
  dangerous: 'bypass',
  yolo: 'bypass',
};

/** Maps a harness preset's mode choice to its canonical permission level, if it fits one. */
export function permissionLevelOf(preset: Pick<Preset, 'id' | 'modes'>, modeId: string): PermissionLevel | null {
  if (preset.id === 'shell') return null;
  const choice = (preset.modes ?? []).find((m) => m.id === modeId);
  if (!choice) return null;
  if (choice.dangerous) return 'bypass';
  const id = choice.id.toLowerCase();
  const name = choice.name.toLowerCase();
  if (id === 'plan' || name === 'plan') return 'plan';
  if (id === 'accept-edits' || name === 'accept edits') return 'edits';
  if (id === 'ask' || name === 'ask') return 'ask';
  if (id === 'auto' || id === 'auto-review' || name === 'auto' || name === 'full auto' || name === 'auto-review') return 'auto';
  return null;
}

type Modes = Pick<Preset, 'id' | 'modes'>;
/** How much a mode lets the agent do unasked, for telling a looser one. Null: ah has no level for it. */
function looseness(preset: Modes, modeId: string): number | null {
  const level = permissionLevelOf(preset, modeId);
  // Planning and asking are one: in either it does nothing without a yes, and a plain yes to its plan has it ask.
  if (level) return PERMISSION_LEVELS.indexOf(level === 'plan' ? 'ask' : level);
  const choice = (preset.modes ?? []).find((m) => m.id === modeId);
  // It runs nothing it wasn't allowed before ("Don't ask"), or only reads.
  if (choice?.args?.includes('dontAsk') || /^read-only\b/i.test(choice?.description ?? '')) return PERMISSION_LEVELS.indexOf('ask');
  return null;
}

/**
 * Whether `to` lets a session do more unasked than the mode it has (`from`; its agent's own default,
 * when that isn't known). One ah has no level for is taken for looser: it can't say it isn't.
 * `of`: the agent it has it from, when it goes on in another.
 */
export function loosens(preset: Modes, from: string | null | undefined, to: string, of: Modes = preset): boolean {
  if (preset.id === 'shell') return false;
  const has = from && of.modes?.some((m) => m.id === from) ? from : 'default';
  if (of.id === preset.id && has === to) return false;
  const [now, next] = [looseness(of, has) ?? PERMISSION_LEVELS.indexOf('ask'), looseness(preset, to)];
  return next === null || next > now;
}

/**
 * Resolves a requested mode id OR canonical permission level (plan/ask/edits/auto/bypass)
 * against `preset.modes`. Exact harness mode ids always win; canonical levels map to the
 * matching mode for that harness so orchestrators can set permissions regardless of harness.
 */
export function resolvePermissionMode(preset: Pick<Preset, 'id' | 'modes'>, requested: string | undefined): PresetChoice | undefined {
  const modes = preset.modes ?? [];
  const exact = modes.find((m) => m.id === (requested ?? 'default'));
  if (exact || !requested || preset.id === 'shell') return exact;
  const level = LEVEL_ALIASES[requested.toLowerCase()];
  if (!level) return undefined;
  return modes.find((m) => permissionLevelOf(preset, m.id) === level);
}

export type LaunchSelection = {
  mode?: string;
  model?: string;
  /** Reasoning effort level, if the preset supports one. */
  effort?: string;
  /** Free-form tail from the "Additional arguments" field, split on whitespace. */
  extraArgs?: string[] | string;
  /** Resume target: conversation id, or true for "most recent here". */
  resume?: string | true;
  /** The conversation to fork, for an agent that forks its own (`Preset.fork`). */
  fork?: string;
  /** Server-prepared Space context injection (`Preset.spaceContext`). */
  spaceContext?: {
    addDir?: string;
    pointer?: string;
  };
  /** Server-prepared built-in `ah mcp` injection (`Preset.mcp`). */
  mcp?: {
    configFile?: string;
    nodePath?: string;
    ahBinPath?: string;
    allowTools?: boolean;
  };
};

export type LaunchPlan = {
  executable: string;
  args: string[];
  /** Shell-quoted single line, safe to type into a fresh shell. Empty for a plain shell. */
  command: string;
  meta: { 'ah.launch.mode'?: string; 'ah.launch.model'?: string; 'ah.launch.effort'?: string; 'ah.launch.args': string[] };
  /** "Claude · Sonnet · Skip permissions" for the session header. */
  summary: string | null;
};

export class LaunchError extends DomainError {
  constructor(message: string) {
    super(400, message);
  }
}

function applies(choice: { appliesTo?: string }, resuming: boolean): boolean {
  const a = choice.appliesTo ?? 'both';
  if (a === 'both') return true;
  return resuming ? a === 'resume' : a === 'launch';
}

/** Tokenizer for the free-form tail: whitespace split with single/double-quote support. */
export function splitArgs(input: string): string[] {
  const out: string[] = [];
  let word = '';
  let quote: "'" | '"' | null = null;
  let started = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (char === '\\' && quote !== "'") {
      if (i + 1 === input.length) throw new LaunchError('unfinished escape in additional arguments');
      word += input[++i];
      started = true;
    } else if (quote) {
      if (char === quote) quote = null;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started) out.push(word);
      word = '';
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new LaunchError('unbalanced quote in additional arguments');
  if (started) out.push(word);
  return out;
}

// Shell metacharacters are never valid inside one argv element typed this way.
const UNSAFE = /[;&|`$(){}!#~*?<>\n\r]/;
const FLAG = /^-{1,2}[\w][\w.:=,-]*$/;

function checkExtra(args: string[]): void {
  for (const a of args) {
    if (!a) throw new LaunchError('empty argument');
    if (a.length > 256) throw new LaunchError(`argument too long: ${a.slice(0, 40)}…`);
    if (UNSAFE.test(a)) throw new LaunchError(`rejected unsafe argument: ${a}`);
    if (a.startsWith('-') && !FLAG.test(a)) throw new LaunchError(`rejected malformed flag: ${a}`);
  }
  if (args.length > 32) throw new LaunchError('too many additional arguments (max 32)');
}

/**
 * The text that switches a live session to `model`. A template with `{effort}` names
 * the model and its effort as one id (agy: "/model {model}-{effort}" → "/model
 * gemini-4-neon-high"), so the session keeps the effort it has: `current`, or the
 * nearest level below it this model offers, or "medium" when none is known. A model
 * without effort levels drops the slot and the separator before it. The effort that
 * ends up in the text comes back, for the session to record.
 */
export function modelSwitch(template: string, model: ModelChoice, current: string | null | undefined, levels: string[]): { text: string; effort?: string } {
  const named = template.replace('{model}', model.id);
  if (!named.includes('{effort}')) return { text: named };
  const offered = model.efforts ?? levels;
  if (!offered.length) return { text: named.replace(/[-_.]?\{effort\}/, '') };
  const order = levels.length ? levels : offered;
  const want = current && order.includes(current) ? current : 'medium';
  const below = order.slice(0, order.indexOf(want) + 1).reverse();
  const effort = below.find((l) => offered.includes(l)) ?? (offered.includes('medium') ? 'medium' : offered[0]);
  return { text: named.replace('{effort}', effort), effort };
}

/** Quote one argv element for POSIX shells. */
export function quoteArg(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

export function buildLaunch(preset: Preset, sel: LaunchSelection = {}): LaunchPlan {
  // A fork continues a conversation too: the flags that apply on resume apply to it.
  const resuming = sel.resume !== undefined || sel.fork !== undefined;
  const base = splitArgs(preset.command ?? '');
  const executable = base[0] ?? '';

  // Shell preset: modes select the shell binary; anything else is a plain shell.
  if (preset.id === 'shell' || !executable) {
    const mode = (preset.modes ?? []).find((m) => m.id === (sel.mode ?? 'default'));
    if (sel.mode && sel.mode !== 'default' && !mode) throw new LaunchError(`unknown mode: ${sel.mode}`);
    const extra = normalizeExtra(sel.extraArgs);
    const words = mode?.args?.length ? [...mode.args!] : [];
    words.push(...extra);
    return {
      executable: words[0] ?? '',
      args: words.slice(1),
      command: words.map(quoteArg).join(' '),
      meta: {
        ...(mode && mode.id !== 'default' ? { 'ah.launch.mode': mode.id } : {}),
        'ah.launch.args': words,
      },
      summary: mode && mode.id !== 'default' ? mode.name : null,
    };
  }

  // On resume, a stored choice the preset no longer offers is dropped, not fatal:
  // the conversation matters more than a flag that went away.
  const mode = resolvePermissionMode(preset, sel.mode);
  if (sel.mode && sel.mode !== 'default' && !mode && !resuming) throw new LaunchError(`unknown mode: ${sel.mode}`);
  // A model id outside the list ("Other model…") is allowed when the preset says how to pass one.
  const model = (preset.models ?? []).find((m) => m.id === (sel.model ?? 'default')) ?? customModel(preset, sel.model);
  if (sel.model && sel.model !== 'default' && !model && !resuming) throw new LaunchError(`unknown model: ${sel.model}`);
  let effort: string | undefined;
  if (sel.effort && sel.effort !== 'default') {
    const effective = model ?? preset.models?.find((m) => m.isDefault);
    const levels = effective?.efforts ?? preset.effort?.levels ?? [];
    if (preset.effort && levels.includes(sel.effort)) effort = sel.effort;
    else if (!resuming) throw new LaunchError(preset.effort ? `${model?.name ?? 'this model'} doesn't support effort "${sel.effort}"` : `${preset.name} has no effort setting`);
  }

  // Resume base: exact conversation when we know its id, else "most recent here".
  let words: string[];
  if (sel.fork !== undefined) {
    if (!preset.fork) throw new LaunchError(`${preset.name} doesn't fork its own conversations`);
    if (!/^[\w:.-]{1,80}$/.test(sel.fork)) throw new LaunchError('invalid conversation id');
    words = splitArgs(preset.fork.replace('{id}', sel.fork));
  } else if (typeof sel.resume === 'string' && preset.resumeId) {
    if (!/^[\w:.-]{1,80}$/.test(sel.resume)) throw new LaunchError('invalid resume id');
    words = splitArgs(preset.resumeId.replace('{id}', sel.resume));
  } else if (resuming && preset.resume) {
    words = splitArgs(preset.resume);
  } else {
    words = [...base];
  }

  if (mode && applies(mode, resuming)) words.push(...(mode.args ?? []));
  if (model && applies(model, resuming)) words.push(...model.args);
  if (effort && preset.effort && applies(preset.effort, resuming)) words.push(...preset.effort.args.map((a) => a.replace('{level}', effort!)));
  const extra = normalizeExtra(sel.extraArgs);
  const storedArgs = [...words.slice(1), ...extra];
  if (sel.spaceContext?.addDir && preset.spaceContext?.addDirArgs?.length) {
    const dir = sel.spaceContext.addDir;
    words.push(...preset.spaceContext.addDirArgs.map((a) => a.replace('{tomlDir}', JSON.stringify(dir)).replace('{dir}', dir)));
  }
  if (sel.spaceContext?.pointer && preset.spaceContext?.promptArgs?.length) {
    const pointer = sel.spaceContext.pointer;
    const tomlPointer = JSON.stringify(pointer);
    words.push(
      ...preset.spaceContext.promptArgs.map((a) =>
        a.replace('{tomlPointer}', tomlPointer).replace('{pointer}', pointer),
      ),
    );
  }
  if (sel.mcp && preset.mcp) {
    if (sel.mcp.configFile && preset.mcp.configArgs?.length) {
      words.push(...preset.mcp.configArgs.map((a) => a.replace('{configFile}', sel.mcp!.configFile!)));
    }
    if (sel.mcp.allowTools && preset.mcp.allowToolsArgs?.length) {
      words.push(...preset.mcp.allowToolsArgs);
    }
    if (sel.mcp.nodePath && sel.mcp.ahBinPath && preset.mcp.inlineArgs?.length) {
      const tomlNode = JSON.stringify(sel.mcp.nodePath);
      const tomlArgs = JSON.stringify([sel.mcp.ahBinPath, 'mcp']);
      const tomlEnvVars = JSON.stringify([...MCP_ENV_VARS]);
      words.push(
        ...preset.mcp.inlineArgs.map((a) =>
          a
            .replace('{tomlNode}', tomlNode)
            .replace('{tomlArgs}', tomlArgs)
            .replace('{tomlEnvVars}', tomlEnvVars),
        ),
      );
    }
  }
  words.push(...extra);

  const summaryParts = [
    model && model.id !== 'default' ? model.name : null,
    effort ?? null,
    mode && mode.id !== 'default' ? mode.name : null,
  ].filter(Boolean);

  return {
    executable: words[0] ?? '',
    args: words.slice(1),
    command: words.map(quoteArg).join(' '),
    meta: {
      ...(mode && mode.id !== 'default' ? { 'ah.launch.mode': mode.id } : {}),
      ...(model && model.id !== 'default' ? { 'ah.launch.model': model.id } : {}),
      ...(effort ? { 'ah.launch.effort': effort } : {}),
      'ah.launch.args': storedArgs,
    },
    summary: summaryParts.length ? summaryParts.join(' · ') : null,
  };
}

/** A model's id, as an agent takes one: never words. */
const MODEL_ID = /^[A-Za-z0-9][\w.:/@-]{0,79}$/;
/** A free-form model id, validated and turned into argv via the preset's template. */
export function customModel(preset: Preset, id: string | undefined): ModelChoice | undefined {
  if (!id || id === 'default' || !preset.modelArgs) return undefined;
  if (!MODEL_ID.test(id)) throw new LaunchError(`invalid model id: ${id}`);
  return { id, name: id, args: preset.modelArgs.map((a) => a.replace('{model}', id)) };
}

function normalizeExtra(extra: LaunchSelection['extraArgs']): string[] {
  const list = Array.isArray(extra) ? extra : extra ? splitArgs(extra) : [];
  checkExtra(list);
  return list;
}

/** `words` from `at` on, as the preset writes them (`template`), with what stands where its `{slot}` is; null when they aren't. */
function written(template: readonly string[], words: readonly string[], at: number, slot = ''): string | null {
  let value = '';
  for (const [i, part] of template.entries()) {
    const word = words[at + i];
    const j = slot ? part.indexOf(slot) : -1;
    if (word === undefined || (j < 0 && word !== part)) return null;
    if (j < 0) continue;
    const [before, after] = [part.slice(0, j), part.slice(j + slot.length)];
    if (word.length <= before.length + after.length || !word.startsWith(before) || !word.endsWith(after)) return null;
    value = word.slice(before.length, word.length - after.length);
  }
  return template.length ? value : null;
}

/**
 * Additional arguments that say no more than a start's own fields do, as those fields: the agent's
 * model, its effort, or a mode that still asks. Null when anything else is among them. An agent's
 * arguments carry a first message, a conversation, settings: whoever isn't the owner gets these only.
 */
export function plainArgs(preset: Pick<Preset, 'id' | 'modes' | 'modelArgs' | 'effort'>, extra: string): Pick<LaunchSelection, 'mode' | 'model' | 'effort'> | null {
  const out: Pick<LaunchSelection, 'mode' | 'model' | 'effort'> = {};
  if (preset.id === 'shell') return splitArgs(extra).length ? null : out;
  const asks = (preset.modes ?? []).filter((m) => m.args?.length && looseness(preset, m.id) === PERMISSION_LEVELS.indexOf('ask'));
  // `--model=opus` is `--model opus`.
  const words = splitArgs(extra).flatMap((w) => (/^--[\w-]+=/.test(w) ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w]));
  for (let at = 0; at < words.length; ) {
    const model = written(preset.modelArgs ?? [], words, at, '{model}');
    const effort = written(preset.effort?.args ?? [], words, at, '{level}');
    const mode = asks.find((m) => written(m.args!, words, at) !== null);
    if (model !== null && MODEL_ID.test(model)) (out.model = model), (at += preset.modelArgs!.length);
    else if (effort !== null && preset.effort!.levels.includes(effort)) (out.effort = effort), (at += preset.effort!.args.length);
    else if (mode) (out.mode = mode.id), (at += mode.args!.length);
    else return null;
  }
  return out;
}

/** Rebuild the launch flags for resume from stored registry meta (F42). */
/**
 * Whether resuming opens the conversation again: by its id, or as the most recent here. An
 * agent with neither command (Muse) just starts, in a new conversation of its own.
 */
export function resumesConversation(preset: Pick<Preset, 'resume' | 'resumeId'>, harnessId?: string): boolean {
  return !!(harnessId && preset.resumeId) || !!preset.resume;
}

export function resumeSelection(meta: Record<string, unknown>): Pick<LaunchSelection, 'mode' | 'model' | 'effort'> {
  const mode = meta['ah.launch.mode'];
  const model = meta['ah.launch.model'];
  const effort = meta['ah.launch.effort'];
  return {
    ...(typeof mode === 'string' ? { mode } : {}),
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof effort === 'string' ? { effort } : {}),
  };
}

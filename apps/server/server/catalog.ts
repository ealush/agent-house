// Live model catalogs: each agent's own list of models and its configured
// defaults, read from the files and commands the CLIs themselves use. Presets
// keep the argv shapes; this only fills in *which* models exist and which one
// (and which effort) the harness will use if you don't choose.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ModelChoice, Preset } from './config.ts';

const exec = promisify(execFile);
const TTL_MS = 5 * 60_000;

export type Catalog = { models: ModelChoice[]; defaultModel?: string; defaultEffort?: string };

async function json(path: string): Promise<any> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Minimal `key = "value"` reader for the top level of a TOML file. */
async function tomlTop(path: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const text = await readFile(path, 'utf8').catch(() => '');
  for (const line of text.split('\n')) {
    if (line.startsWith('[')) break;
    const m = line.match(/^\s*([\w.-]+)\s*=\s*"([^"]*)"/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** "muse-spark-1.3-contributor" → "Muse Spark 1.3 Contributor"; "gpt-6.1-sol" → "GPT-6.1 Sol"; "claude-sonnet-5-5" → "Claude Sonnet 5.5". */
export function prettyModel(id: string): string {
  return id
    .split('-')
    .map((w) => (/^gpt$/i.test(w) ? 'GPT' : /^\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ')
    .replace(/^GPT (\d)/, 'GPT-$1')
    .replace(/\b(\d+)\s+(\d+)\b/g, '$1.$2');
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * `agy models` prints one line per model and effort ("gemini-4-neon-high\tGemini 4 Neon
 * (High)"). Each model is offered once, by the id `--model` takes without the effort
 * ("gemini-4-neon"), with the efforts it listed; a model listed without one has none.
 * `saved` is the pick /model writes to agy's settings, by its label ("Gemini 4 Neon (Low)").
 */
export function agyCatalog(list: string, saved?: unknown): Catalog {
  const models: ModelChoice[] = [];
  for (const line of list.split('\n')) {
    const [id, label] = line.split('\t').map((s) => s?.trim());
    if (!id || !label || !/^[\w.:-]+$/.test(id)) continue;
    const level = id.match(/-(low|medium|high|xhigh|max)$/)?.[1];
    const base = level ? id.slice(0, -level.length - 1) : id;
    const name = level ? label.replace(/\s*\([^)]*\)\s*$/, '') : label;
    let m = models.find((x) => x.id === base);
    if (!m) models.push((m = { id: base, name, args: ['--model', base], efforts: [] }));
    if (level && !m.efforts!.includes(level)) m.efforts!.push(level);
  }
  for (const m of models) m.efforts!.sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
  const pick = typeof saved === 'string' ? saved.match(/^(.*?)\s*\(([^)]*)\)\s*$/) : null;
  const chosen = pick ? models.find((m) => m.name === pick[1]) : typeof saved === 'string' ? models.find((m) => m.name === saved) : undefined;
  const effort = pick?.[2].toLowerCase();
  return { models, defaultModel: chosen?.id, defaultEffort: chosen && effort && chosen.efforts!.includes(effort) ? effort : undefined };
}

/**
 * `opencode models` prints one `provider/model` id per line (e.g. "anthropic/claude-sonnet-5-5").
 * Each valid line becomes a choice passing `-m <id>`.
 */
export function opencodeCatalog(list: string): Catalog {
  const models: ModelChoice[] = [];
  const seen = new Set<string>();
  for (const line of list.split('\n')) {
    const id = line.trim().split(/\s+/)[0];
    if (!id || !id.includes('/') || !/^[\w.:/@-]+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const [provider, ...rest] = id.split('/');
    const short = rest.join('/');
    models.push({ id, name: prettyModel(short), args: ['-m', id], description: provider });
  }
  return { models };
}

const readers: Record<string, (preset: Preset) => Promise<Catalog>> = {
  // Claude: aliases from the preset; your default from ~/.claude/settings.json.
  async claude(preset) {
    const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
    const settings = await json(join(dir, 'settings.json'));
    const models = [...(preset.models ?? [])];
    const def = typeof settings?.model === 'string' ? settings.model : undefined;
    if (def && !models.some((m) => m.id === def)) models.push({ id: def, name: prettyModel(def), args: ['--model', def] });
    // Effort is stored per full model id: modelSettings["claude-opus-5-5"].effortLevel.
    const perModel = Object.entries<any>(settings?.modelSettings ?? {}).find(([id]) => def && id.includes(def));
    return { models, defaultModel: def, defaultEffort: perModel?.[1]?.effortLevel ?? settings?.effortLevel };
  },

  // Codex publishes its catalog (with each model's effort levels) in models_cache.json.
  // Without one (a fresh install, or a cache Codex hasn't rewritten yet) the preset's
  // lineup stands in, so your configured model alone never becomes the whole list.
  async codex(preset) {
    const dir = process.env.CODEX_HOME ?? join(homedir(), '.codex');
    const [cache, cfg] = await Promise.all([json(join(dir, 'models_cache.json')), tomlTop(join(dir, 'config.toml'))]);
    const live: ModelChoice[] = (cache?.models ?? [])
      .filter((m: any) => m.visibility !== 'hide' && typeof m.slug === 'string')
      .sort((a: any, b: any) => (a.priority ?? 99) - (b.priority ?? 99))
      .map((m: any) => ({
        id: m.slug,
        name: String(m.display_name ?? m.slug).replace(/-(?=[A-Z][a-z])/g, ' '),
        description: m.description,
        args: ['--model', m.slug],
        efforts: (m.supported_reasoning_levels ?? []).map((l: any) => l.effort).filter((e: unknown) => typeof e === 'string'),
      }));
    const models = live.length ? live : [...(preset.models ?? [])];
    if (cfg.model && !models.some((m) => m.id === cfg.model)) models.unshift({ id: cfg.model, name: prettyModel(cfg.model), args: ['--model', cfg.model] });
    return { models, defaultModel: cfg.model, defaultEffort: cfg.model_reasoning_effort };
  },

  // Muse: the configured model (and its base variant), merged with the preset's lineup.
  async muse(preset) {
    const settings = await json(join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'muse', 'settings.json'));
    const def: string | undefined = settings?.model;
    const base = def?.replace(/-(contributor|preview)$/, '');
    const models: ModelChoice[] = [...(preset.models ?? [])];
    for (const id of [base, def]) {
      if (id && !models.some((m) => m.id === id)) models.unshift({ id, name: prettyModel(id), args: ['--model', id] });
    }
    return {
      models,
      defaultModel: def,
      defaultEffort: settings?.reasoning_effort,
    };
  },

  // Grok prints its list: "* grok-4.7 (default)" / "- grok-4.6".
  async grok() {
    // Not under test (AH_HARNESS_CHECK=0, test/helpers.ts): the real CLI's shim installed
    // it, ~250 MB, into every throwaway home and outlived the test that made it.
    if (process.env.AH_HARNESS_CHECK === '0') return { models: [] };
    const { stdout } = await exec('grok', ['models'], { timeout: 5000 }).catch(() => ({ stdout: '' }));
    let defaultModel: string | undefined;
    const models: ModelChoice[] = [];
    for (const line of stdout.split('\n')) {
      const m = line.match(/^\s*[*-]\s+([\w.:-]+)(\s+\(default\))?/);
      if (!m) continue;
      if (m[2] || line.trim().startsWith('*')) defaultModel ??= m[1];
      models.push({ id: m[1], name: prettyModel(m[1]), args: ['-m', m[1]] });
    }
    return { models, defaultModel };
  },

  // Antigravity CLI: the models your account has, from `agy models`; your /model pick from its settings.
  async agy() {
    // Not under test (AH_HARNESS_CHECK=0, test/helpers.ts): the real CLI signs in and updates itself.
    if (process.env.AH_HARNESS_CHECK === '0') return { models: [] };
    const [{ stdout }, settings] = await Promise.all([
      exec('agy', ['models'], { timeout: 15_000 }).catch(() => ({ stdout: '' })),
      json(join(homedir(), '.gemini', 'antigravity-cli', 'settings.json')),
    ]);
    return agyCatalog(stdout, settings?.model);
  },

  // opencode lists models from every configured provider via `opencode models`.
  async opencode() {
    if (process.env.AH_HARNESS_CHECK === '0') return { models: [] };
    const { stdout } = await exec('opencode', ['models'], { timeout: 5000 }).catch(() => ({ stdout: '' }));
    return opencodeCatalog(stdout);
  },
};

const cache = new Map<string, { at: number; value: Promise<Catalog> }>();

/** The preset with its live model list, default model and default effort filled in. */
export async function withCatalog(preset: Preset): Promise<Preset & { defaultModel?: string; defaultEffort?: string }> {
  const reader = preset.catalog && readers[preset.catalog];
  if (!reader) return preset;
  let hit = cache.get(preset.id);
  if (!hit || Date.now() - hit.at > TTL_MS) {
    hit = { at: Date.now(), value: reader(preset).catch(() => ({ models: preset.models ?? [] })) };
    cache.set(preset.id, hit);
  }
  const cat = await hit.value;
  const models = (cat.models.length ? cat.models : (preset.models ?? [])).map((m) => ({ ...m, isDefault: m.id === cat.defaultModel }));
  return { ...preset, models, defaultModel: cat.defaultModel, defaultEffort: cat.defaultEffort };
}

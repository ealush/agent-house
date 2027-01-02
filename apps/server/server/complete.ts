// Composer autocomplete: the agent's slash commands (built in, plus the commands
// and skills on disk for this session's folder) and files in the project for
// @mentions. Read-only and cached briefly; nothing here runs the agent.
import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import type { Dirent } from 'node:fs';
import type { Preset } from './config.ts';

export type SlashCommand = { name: string; description: string; source: 'built-in' | 'project' | 'user' | 'skill' };

/**
 * What each agent's own prompt accepts. Claude, Codex and Gemini stay the short
 * list you'd type from a phone. Grok is its whole menu (the pager's and the
 * shell's); skills, command files and workflows on disk are added beside it.
 */
/** A command, the words under it, and the other names that run it (`clear` for `new`). */
const BUILT_IN: Record<string, ReadonlyArray<readonly [string, string, string?]>> = {
  claude: [
    ['clear', 'Start a fresh conversation'],
    ['compact', 'Summarize the conversation to free context'],
    ['context', 'Show what fills the context window'],
    ['cost', 'Token usage and cost of this session'],
    ['model', 'Switch the model'],
    ['effort', 'Set reasoning effort'],
    ['permissions', 'Review tool permissions'],
    ['review', 'Review a pull request'],
    ['init', 'Write a CLAUDE.md for this project'],
    ['memory', 'Edit memory files'],
    ['mcp', 'Manage MCP servers'],
    ['agents', 'Manage subagents'],
    ['hooks', 'Manage hooks'],
    ['rewind', 'Rewind the conversation or code'],
    ['status', 'Version, model, account'],
    ['usage', 'Plan usage limits'],
    ['todos', 'Current todo list'],
    ['export', 'Export the conversation'],
    ['doctor', 'Check the installation'],
    ['help', 'All commands'],
  ],
  codex: [
    ['model', 'Choose model and reasoning effort'],
    ['persistent', 'Toggle persistent autonomous mode (GPT-6.3 Astra)'],
    ['goal', 'Run a long-horizon goal in persistent mode'],
    ['permissions', 'Choose what Codex may do without asking'],
    ['approvals', 'Choose what Codex may do without asking'],
    ['new', 'Start a new conversation'],
    ['compact', 'Summarize the conversation to free context'],
    ['review', 'Review current changes'],
    ['diff', 'Show the git diff'],
    ['init', 'Write an AGENTS.md for this project'],
    ['status', 'Session configuration and token usage'],
    ['mention', 'Mention a file'],
    ['mcp', 'List MCP tools'],
  ],
  // agy 1.5.14's /help.
  gemini: [
    ['clear', 'Start a new conversation'],
    ['compact', 'Summarize the conversation to free context'],
    ['model', 'Switch the model'],
    ['effort', 'Set the reasoning effort'],
    ['plan', 'Explore and draft a plan to review'],
    ['context', 'Context usage'],
    ['diff', 'Uncommitted changes and per-turn diffs'],
    ['rewind', 'Roll back to an earlier message'],
    ['fork', 'Branch the conversation'],
    ['btw', 'Ask a side question without interrupting'],
    ['usage', 'Model quota usage'],
    ['skills', 'Loaded skills'],
    ['mcp', 'MCP servers'],
    ['permissions', 'Tool permissions'],
    ['help', 'All commands'],
  ],
  // Grok's own menu (docs/user-guide/04-slash-commands.md): every command the
  // prompt accepts, aliases included. Typing an alias finds the row and inserts
  // the command itself (`/clear` inserts `/new`).
  grok: [
    ['new', 'Start a fresh conversation', 'clear'],
    ['resume', 'Open a previous session'],
    ['dashboard', 'Sessions on this computer', 'sessions agents-dashboard'],
    ['compact', 'Summarize the conversation to free context'],
    ['context', 'What fills the context window'],
    ['session-info', 'Model, account and token usage', 'status info'],
    ['fork', 'Branch this session, keeping its history'],
    ['rewind', 'Roll back to an earlier turn', 'undo'],
    ['tree', "This session's history as a tree"],
    ['copy', 'Copy the latest reply'],
    ['export', 'Export the conversation'],
    ['quit', 'Quit', 'exit'],
    ['home', 'Leave for the welcome screen', 'welcome'],
    ['delete', "Delete this session's history"],
    ['rename', 'Rename this session', 'title'],
    ['model', 'Switch the model', 'm'],
    ['models', 'Read the model list again'],
    ['effort', 'Set reasoning effort'],
    ['context-window', 'Set the context window'],
    ['always-approve', 'Skip permission prompts'],
    ['auto-review', 'Approve safe tools and ask for the rest'],
    ['multiline', 'Enter starts a new line', 'ml'],
    ['history', 'Search what you have sent'],
    ['compact-mode', 'Tighter spacing'],
    ['density', 'How much of each tool call is shown'],
    ['vim-mode', 'Vim keys'],
    ['edit-prompt', 'Edit the draft in another editor'],
    ['minimal', 'Scrollback-native view'],
    ['fullscreen', 'Standard full screen', 'full'],
    ['find', 'Search this session (fullscreen)'],
    ['jump', 'Jump to a turn (fullscreen)'],
    ['timeline', 'This session as a timeline (fullscreen)'],
    ['expand', 'Show a folded block in full (minimal)'],
    ['plan', 'Enter plan mode'],
    ['view-plan', 'Preview the saved plan', 'show-plan plan-view'],
    ['memory', 'Browse saved memories', 'mem'],
    ['flush', 'Save this session\'s memory now'],
    ['dream', 'Consolidate memory'],
    ['remember', 'Save a note to memory'],
    ['hooks', 'Hooks'],
    ['plugins', 'Plugins'],
    ['marketplace', 'Browse plugins'],
    ['skills', 'Installed skills'],
    ['imagine', 'Generate an image'],
    ['imagine-video', 'Generate a video'],
    ['loop', 'Run a prompt on a repeating interval'],
    ['goal', 'Set or check an autonomous goal'],
    ['deep-research', 'Research a question in the background'],
    ['workflow', 'Run or manage a workflow'],
    ['workflows', 'Saved workflows'],
    ['theme', 'Switch the color theme', 't'],
    ['feedback', 'Report an issue'],
    ['btw', 'A side question, without interrupting'],
    ['mcps', 'MCP servers', 'connectors'],
    ['doctor', 'Check the installation', 'terminal-setup'],
    ['release-notes', 'Release notes', 'changelog'],
    ['docs', 'How-to guides', 'howto guides'],
    ['tutorial', 'A short tour', 'tour onboarding'],
    ['import-claude', 'Bring over Claude settings'],
    ['remote', 'Control this computer from your phone', 'rc remote-control'],
    ['config-agents', 'Agent definitions', 'agents'],
    ['personas', 'Personas'],
    ['login', 'Sign in again'],
    ['logout', 'Sign out'],
    ['team', 'Switch team'],
    ['usage', 'Credit and token usage', 'cost'],
    ['privacy', 'Coding data and training'],
    ['settings', 'Settings', 'config preferences prefs'],
    ['timestamps', 'Which rows show the time'],
  ],
};

/** The menu for one harness, and every name that already means one of its commands. */
function builtInMenu(harness: string): { commands: SlashCommand[]; reserved: Set<string> } {
  const reserved = new Set<string>();
  const commands = (BUILT_IN[harness] ?? []).map(([name, description, aliases]) => {
    reserved.add(name);
    const extra = aliases ? aliases.split(' ').filter(Boolean) : [];
    for (const alias of extra) reserved.add(alias);
    return { name, description: extra.length ? `${description} (/${extra.join(', /')})` : description, source: 'built-in' as const };
  });
  return { commands, reserved };
}

/** `name:`, `description:` and `user-invocable:` from YAML front matter, folded blocks included. */
export function frontMatter(text: string): { name?: string; description?: string; invocable?: boolean } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: { name?: string; description?: string; invocable?: boolean } = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^(name|description|user-invocable):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^[>|][-+]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) block.push(lines[++i].trim());
      value = block.join(' ');
    }
    if (kv[1] === 'user-invocable') {
      const flag = value.replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
      out.invocable = !/^(false|no|0)$/i.test(flag);
    } else if (kv[1] === 'name' || kv[1] === 'description') {
      out[kv[1]] = value.replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function commandDir(dir: string, source: SlashCommand['source'], prefix = ''): Promise<SlashCommand[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: SlashCommand[] = [];
  for (const e of entries) {
    if (e.isDirectory()) {
      // Claude namespaces nested commands: commands/git/commit.md is /git:commit.
      out.push(...(await commandDir(join(dir, e.name), source, `${prefix}${e.name}:`)));
    } else if (e.name.endsWith('.md')) {
      const text = await readFile(join(dir, e.name), 'utf8').catch(() => '');
      const fm = frontMatter(text);
      const firstLine = text.replace(/^---[\s\S]*?---\s*/, '').split('\n').find((l) => l.trim())?.trim() ?? '';
      out.push({ name: `${prefix}${basename(e.name, '.md')}`, description: clip(fm.description ?? firstLine), source });
    }
  }
  return out;
}

async function skillDir(dir: string): Promise<SlashCommand[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: SlashCommand[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const fm = frontMatter(await readFile(join(dir, e.name, 'SKILL.md'), 'utf8').catch(() => ''));
    // A skill you can't type (`user-invocable: false`) is not a slash command.
    if (fm.invocable === false) continue;
    if (fm.name || fm.description) out.push({ name: fm.name ?? e.name, description: clip(fm.description ?? ''), source: 'skill' });
  }
  return out;
}

/** A token `/` can complete: letters, digits, and `_:.-`, as the composer's trigger allows. */
function commandName(raw: string): string | null {
  const name = raw.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9:.-]/g, '');
  return /^[a-z0-9][\w:.-]*$/.test(name) ? name : null;
}

type GrokScope = 'local' | 'repo' | 'user' | 'bundled';
type GrokFound = { name: string; description: string; scope: GrokScope; source: SlashCommand['source']; workflow?: boolean };

const GROK_DIRS = ['.grok', '.agents', '.claude', '.cursor'];
const SKIP_DIR = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', '.venv', '__pycache__', '.cache']);

function prose(text: string): string {
  return text.replace(/^---[\s\S]*?---\s*/, '').split('\n').find((l) => l.trim())?.trim() ?? '';
}

/** A workflow's name and description: a JSDoc front matter, or a Rhai `meta` map. */
function workflowMeta(text: string): { name?: string; description?: string } {
  const head = text.slice(0, 2500);
  const comment = head.match(/\/\*\*([\s\S]*?)\*\//);
  if (comment) {
    const fm = frontMatter(comment[1].replace(/^[ \t]*\*[ \t]?/gm, '').trim());
    if (fm.name || fm.description) return fm;
  }
  const name = head.match(/\bname:\s*["']([a-z0-9]+(?:-[a-z0-9]+)*)["']/i)?.[1];
  // The closer is the quote that opened the string, so an apostrophe can sit inside it.
  const quoted = head.match(/\bdescription:\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/i);
  const description = quoted?.[2].replace(/\\(["'\\])/g, '$1');
  return { name, description };
}

async function isDirectory(path: string, entry: Dirent): Promise<boolean> {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  return stat(path).then((s) => s.isDirectory(), () => false);
}

/** This folder, then each parent up to the git root. Outside a git repo, just this folder. */
async function projectRoots(cwd: string): Promise<string[]> {
  const roots = [cwd];
  let dir = cwd;
  let top: string | null = null;
  for (let i = 0; i < 24; i++) {
    if (await stat(join(dir, '.git')).then(() => true, () => false)) {
      top = dir;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (!top || top === cwd) return roots;
  dir = dirname(cwd);
  for (let i = 0; i < 24 && dir !== dirname(top); i++) {
    roots.push(dir);
    if (dir === top) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return roots;
}

/** Skills under `dir`, nested folders included, skipping ones you can't type. */
async function skillTree(root: string, scope: GrokScope, source: SlashCommand['source'], budget: { n: number }, seenReal: Set<string>): Promise<GrokFound[]> {
  const out: GrokFound[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > 6 || budget.n <= 0) return;
    const real = await realpath(dir).catch(() => '');
    if (!real || seenReal.has(real)) return;
    seenReal.add(real);
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (SKIP_DIR.has(entry.name) || budget.n <= 0) continue;
      const path = join(dir, entry.name);
      if (!(await isDirectory(path, entry))) continue;
      const text = await readFile(join(path, 'SKILL.md'), 'utf8').catch(() => '');
      if (text) {
        const fm = frontMatter(text);
        // A name the composer cannot type falls back to the folder. A hidden skill is skipped.
        const name = fm.invocable === false ? null : (commandName(fm.name ?? '') ?? commandName(entry.name));
        if (name) {
          budget.n--;
          out.push({ name, description: clip(fm.description || prose(text)), scope, source });
        }
      }
      await walk(path, depth + 1);
    }
  };
  await walk(root, 0);
  return out;
}

/** Command files directly in `dir` (Grok does not search subfolders). */
async function commandFiles(dir: string, scope: GrokScope, source: SlashCommand['source'], budget: { n: number }): Promise<GrokFound[]> {
  const out: GrokFound[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || !entry.name.endsWith('.md') || budget.n <= 0) continue;
    const text = await readFile(join(dir, entry.name), 'utf8').catch(() => '');
    const fm = frontMatter(text);
    if (fm.invocable === false) continue;
    const name = commandName(fm.name ?? '') ?? commandName(basename(entry.name, '.md'));
    if (!name) continue;
    budget.n--;
    out.push({ name, description: clip(fm.description || prose(text)), scope, source });
  }
  return out;
}

async function workflowFiles(dir: string, scope: GrokScope, source: SlashCommand['source'], budget: { n: number }): Promise<GrokFound[]> {
  const out: GrokFound[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || budget.n <= 0 || (!entry.name.endsWith('.js') && !entry.name.endsWith('.rhai'))) continue;
    const text = await readFile(join(dir, entry.name), 'utf8').catch(() => '');
    const meta = workflowMeta(text);
    const name = commandName(meta.name ?? '') ?? commandName(entry.name.replace(/\.(?:js|rhai)$/, ''));
    if (!name) continue;
    budget.n--;
    out.push({ name, description: clip(meta.description || ''), scope, source, workflow: true });
  }
  return out;
}

/**
 * What Grok's own `/` lists besides its built-ins: skills, command files and workflows
 * in this session's folder (and parents up to the git root), then the same in your home,
 * then the copy Grok ships. A skill you can't type is left out.
 */
/** The directory's real path, the first time it is scanned. A missing directory, or one already seen, is skipped. */
async function freshDir(dir: string, seen: Set<string>): Promise<boolean> {
  const real = await realpath(dir).catch(() => '');
  if (!real || seen.has(real)) return false;
  seen.add(real);
  return true;
}

async function grokFound(cwd: string, home: string): Promise<GrokFound[]> {
  const budget = { n: 300 };
  const seenReal = new Set<string>();
  const out: GrokFound[] = [];
  const roots = await projectRoots(cwd);
  // Home is one place. Scanning it again as the session folder (or as a parent
  // git root, a dotfiles repo) would list every command twice and drop the bare name.
  const homeKey = await realpath(home).catch(() => home);
  const take = async (dir: string, scope: GrokScope, source: SlashCommand['source'], workflows: boolean) => {
    for (const name of GROK_DIRS) {
      out.push(...(await skillTree(join(dir, name, 'skills'), scope, source, budget, seenReal)));
      const commands = join(dir, name, 'commands');
      if (await freshDir(commands, seenReal)) out.push(...(await commandFiles(commands, scope, source, budget)));
    }
    if (workflows) {
      const flows = join(dir, '.grok', 'workflows');
      if (await freshDir(flows, seenReal)) out.push(...(await workflowFiles(flows, scope, source, budget)));
    }
  };
  for (let i = 0; i < roots.length; i++) {
    if ((await realpath(roots[i]).catch(() => roots[i])) === homeKey) continue;
    await take(roots[i], i === 0 ? 'local' : 'repo', 'project', true);
  }
  await take(home, 'user', 'user', true);
  out.push(...(await skillTree(join(home, '.grok', 'bundled', 'skills'), 'bundled', 'skill', budget, seenReal)));
  const bundledFlows = join(home, '.grok', 'bundled', 'workflows');
  if (await freshDir(bundledFlows, seenReal)) out.push(...(await workflowFiles(bundledFlows, 'bundled', 'skill', budget)));
  // The same folder twice (a skill and a command of one name) keeps the skill, which was read first.
  const once = new Set<string>();
  return out.filter((f) => {
    const key = `${f.scope}\0${f.name}`;
    if (once.has(key)) return false;
    once.add(key);
    return true;
  });
}

/**
 * Built-ins keep their bare name, and so do their aliases (`/clear` stays `/new`).
 * A skill that shares one of those names, or a name with a skill from another place,
 * is `/local:name`, `/repo:name`, `/user:name` or `/bundled:name`.
 */
function qualify(builtIn: SlashCommand[], found: GrokFound[], reserved: Set<string>): SlashCommand[] {
  const taken = new Set(reserved);
  // A bundled workflow that repeats a built-in (`deep-research`) is that command's
  // implementation. The prefixed name is not something Grok runs.
  const listed = found.filter((f) => !(f.workflow && f.scope === 'bundled' && taken.has(f.name)));
  const counts = new Map<string, number>();
  for (const f of listed) counts.set(f.name, (counts.get(f.name) ?? 0) + 1);
  const extra: SlashCommand[] = [];
  for (const f of listed) {
    const name = taken.has(f.name) || (counts.get(f.name) ?? 0) > 1 ? `${f.scope}:${f.name}` : f.name;
    if (taken.has(name)) continue;
    taken.add(name);
    extra.push({ name, description: f.description, source: f.source });
  }
  return [...builtIn, ...extra];
}

const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Slash commands for an agent in a directory: its own menu, then this session's skills and commands. */
export function slashCommands(preset: Preset, cwd: string, home = homedir()): Promise<SlashCommand[]> {
  const harness = preset.id === 'grok' || preset.catalog === 'grok' ? 'grok' : preset.id;
  return cached(`cmd:${harness}:${cwd}:${home}`, 10_000, async () => {
    const { commands: builtIn, reserved } = builtInMenu(harness);
    if (harness === 'grok') return qualify(builtIn, await grokFound(cwd, home), reserved);
    if (harness !== 'claude') return builtIn;
    const found = [
      ...(await commandDir(join(cwd, '.claude', 'commands'), 'project')),
      ...(await commandDir(join(home, '.claude', 'commands'), 'user')),
      ...(await skillDir(join(cwd, '.claude', 'skills'))),
      ...(await skillDir(join(home, '.claude', 'skills'))),
    ];
    const seen = new Set<string>();
    return [...found, ...builtIn].filter((c) => !seen.has(c.name) && seen.add(c.name));
  });
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    // No optional locks: a completion lookup must never hold index.lock in an agent's checkout.
    execFile('git', args, { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 5000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, out) => resolve(err ? '' : out));
  });
}

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', '.venv', '__pycache__', '.cache']);

/** Every file the project tracks (or, outside git, a bounded walk), relative to `cwd`. */
async function listFiles(cwd: string): Promise<string[]> {
  return cached(`files:${cwd}`, 15_000, async () => {
    const tracked = await git(cwd, ['ls-files', '--cached', '--others', '--exclude-standard']);
    if (tracked) return tracked.split('\n').filter(Boolean).slice(0, 50_000);
    const out: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (depth > 6 || out.length > 5000) return;
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p, depth + 1);
        else out.push(relative(cwd, p));
      }
    };
    await walk(cwd, 0);
    return out;
  });
}

/** Subsequence score with a bonus for matches in the file name and at word starts; 0 = no match. */
export function fileScore(query: string, path: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const p = path.toLowerCase();
  const name = p.slice(p.lastIndexOf('/') + 1);
  if (name.startsWith(q)) return 1000 - p.length;
  if (name.includes(q)) return 800 - p.length;
  if (p.includes(q)) return 600 - p.length;
  let at = 0;
  let score = 0;
  for (const ch of q) {
    const found = p.indexOf(ch, at);
    if (found < 0) return 0;
    score += found === at ? 3 : /[/._-]/.test(p[found - 1] ?? '/') ? 2 : 1;
    at = found + 1;
  }
  return score * 10 - p.length / 10;
}

export async function projectFiles(cwd: string, query: string, limit = 30): Promise<string[]> {
  const files = await listFiles(cwd);
  if (!query) return files.slice(0, limit);
  return files
    .map((f) => ({ f, s: fileScore(query, f) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.f);
}

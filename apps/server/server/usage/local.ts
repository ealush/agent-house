// Only local reports, on demand. No agent invocations, sign-in files or
// provider requests. Never log parse errors: the profile holds other data.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { latestClaudeWindows, panelWindows, type UsageWindow } from './windows.ts';

async function readReport(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
    return JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

async function claudeProfile(home: string, configured?: string) {
  const dir = configured || join(home, '.claude');
  try {
    return await readReport(join(dir, '.config.json'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    return readReport(join(configured || home, '.claude.json'));
  }
}

export async function localWindows(home = homedir(), env = process.env): Promise<UsageWindow[]> {
  const panel = join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'omarchy', 'agents', 'usage');
  // Only the current panel records, never a directory of past accounts.
  const readPanel = (id: string) => readReport(join(panel, id + '.json')).catch(() => null);
  const ids = ['agy', 'grok', 'muse', 'copilot', 'cursor', 'kimi', 'qwen', 'vibe', 'opencode', 'hermes'];
  const [profile, claude, others] = await Promise.all([
    claudeProfile(home, env.CLAUDE_CONFIG_DIR).catch(() => null),
    readPanel('claude'),
    Promise.all(ids.map(async (id) => panelWindows(id, await readPanel(id)))),
  ]);
  return [...latestClaudeWindows(profile, claude), ...others.flat()];
}

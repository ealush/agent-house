// A disposable ah whose agent is the stand-in Codex (fixtures/codex-tui.js), running ah's real hook.
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { http, startAh, until, type Ah } from './helpers.ts';

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export async function startCodexAh(config: object = {}): Promise<Ah> {
  const dir = mkdtempSync(join(tmpdir(), 'ah-it-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  copyFileSync(at('./fixtures/codex-tui.js'), join(bin, 'codex'));
  chmodSync(join(bin, 'codex'), 0o755);
  const command = `env AH_TEST_HOOK=${at('../bin/ah-hook.js')} CODEX_HOME=${join(dir, 'codex')} ${join(bin, 'codex')}`;
  return startAh({ ...config, auth: { mode: 'off' }, idleAfter: 1, presets: [{ id: 'codex', name: 'Codex', command, match: '^codex$', feed: 'codex', waitingPatterns: ['Would you like to (run|make|apply)'], approveKeys: ['y'], denyKeys: ['Escape'], interruptKeys: ['Escape'] }] }, dir);
}

/** What's asked of it over HTTP. */
export function codexHost(ah: Ah) {
  const win = async (uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === uid);
  const send = async (uid: string, text: string) => (await http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text } })).json();
  const said = async (uid: string): Promise<string[]> => {
    const page = (await http(ah, 'GET', `/api/sessions/${uid}/feed?limit=50`)).json();
    return (page.entries ?? []).filter((e: any) => e.role === 'user').map((e: any) => e.parts.map((p: any) => p.text ?? '').join(''));
  };
  const settled = (uid: string, ms = 15_000) => until(async () => ['attention', 'idle'].includes((await win(uid)).status), ms);
  /** A session past its first turn: "done" from its hook stands, and its title's thread has ended too. */
  const secondTurn = async (): Promise<string> => {
    const { uid } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'codex', cwd: join(ah.dir, 'files') } })).json();
    await send(uid, 'hello');
    await until(async () => (await said(uid)).includes('hello') && ['attention', 'idle'].includes((await win(uid)).status), 20_000);
    // Past the grace a send gets.
    await new Promise((r) => setTimeout(r, 5500));
    return uid;
  };
  return { win, send, said, settled, secondTurn };
}

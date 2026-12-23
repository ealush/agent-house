// ah's background service, written for this machine: systemd's user units on Linux (from contrib/,
// with this machine's folders in them), launchd's jobs on a Mac (the ones its app writes,
// apps/ios/Sources/Domain/LocalHostConfig.swift). Two of them, so sessions outlive ah: tmux has its own.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LABEL = { ah: 'dev.ealush.ah', tmux: 'dev.ealush.ah-tmux' };
const BY = 'Written by `ah setup`';

export type Place = {
  home: string;
  /** The checkout's root, in full. */
  root: string;
  /** The folder `node` runs from, first on the service's PATH. */
  nodeDir: string;
  tmux: string;
  path: string;
  /** What the server must be told that this terminal knows (XDG folders set to something of the user's). */
  env: Record<string, string>;
};
export type File = { path: string; text: string };

const contrib = (name: string) => readFileSync(new URL(`../contrib/${name}`, import.meta.url), 'utf8');
/** `%` starts a specifier in a unit file. */
const percent = (s: string) => s.replaceAll('%', '%%');
const quoted = (s: string) => `"${percent(s).replace(/["\\]/g, '\\$&')}"`;

export function systemdUnits(p: Place, dir: string): { ah: File; tmux: File } {
  const write = (name: string, lines: [RegExp, string][]) => {
    let text = contrib(name).replace(/^(#.*\n)+/, `# ${BY}.\n`);
    for (const [line, by] of lines) {
      if (!line.test(text)) throw new Error(`contrib/${name} has no line for ${line}`);
      text = text.replace(line, () => by);
    }
    return { path: join(dir, name), text };
  };
  const env = Object.entries(p.env).map(([k, v]) => `\nEnvironment=${quoted(`${k}=${v}`)}`);
  return {
    ah: write('ah.service', [
      [/^WorkingDirectory=.*$/m, `WorkingDirectory=${percent(p.root)}`],
      [/^Environment=PATH=.*$/m, `Environment=${quoted(`PATH=${p.path}`)}${env.join('')}`],
    ]),
    tmux: write('ah-tmux.service', [[/^ExecStart=\S+/m, `ExecStart=${quoted(p.tmux)}`]]),
  };
}

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const str = (s: string) => `<string>${xml(s)}</string>`;
const dict = (o: Record<string, string>) => `<dict>${Object.entries(o).map(([k, v]) => `<key>${xml(k)}</key>${str(v)}`).join('')}</dict>`;
const plist = (entries: Record<string, string>) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${BY}. -->
<plist version="1.0">
<dict>
${Object.entries(entries).map(([k, v]) => `    <key>${k}</key>${v}`).join('\n')}
</dict>
</plist>
`;

export function launchdJobs(p: Place): { ah: File; tmux: File } {
  const log = (name: string) => join(p.home, '.local/state/ah', name);
  const file = (label: string) => join(p.home, 'Library/LaunchAgents', `${label}.plist`);
  const sh = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  const job = `gui/$(id -u)/${LABEL.ah}`;
  const args = (...a: string[]) => `<array>${a.map(str).join('')}</array>`;
  const logs = (name: string) => ({ StandardOutPath: str(log(name)), StandardErrorPath: str(log(name)) });
  return {
    ah: {
      path: file(LABEL.ah),
      text: plist({
        Label: str(LABEL.ah),
        WorkingDirectory: str(p.root),
        ProgramArguments: args(join(p.nodeDir, 'node'), 'bin/ah.js', 'serve'),
        // How ah restarts, stops and starts itself and reads its log: without them it asks systemd.
        EnvironmentVariables: dict({
          HOME: p.home,
          PATH: p.path,
          ...p.env,
          AH_RESTART_CMD: `/bin/launchctl kickstart -k ${job}`,
          AH_STOP_CMD: `/bin/launchctl bootout ${job}`,
          AH_START_CMD: `/bin/launchctl bootstrap gui/$(id -u) ${sh(file(LABEL.ah))}`,
          AH_UPDATE_LOG_CMD: `/usr/bin/tail -n 40 ${sh(log('ah.log'))}`,
        }),
        RunAtLoad: '<true/>',
        KeepAlive: '<dict><key>SuccessfulExit</key><false/></dict>',
        ThrottleInterval: '<integer>3</integer>',
        AbandonProcessGroup: '<true/>',
        ...logs('ah.log'),
      }),
    },
    tmux: {
      path: file(LABEL.tmux),
      text: plist({
        Label: str(LABEL.tmux),
        ProgramArguments: args(p.tmux, 'start-server', ';', 'set-option', '-s', 'exit-empty', 'off'),
        EnvironmentVariables: dict({ HOME: p.home, PATH: p.path }),
        RunAtLoad: '<true/>',
        AbandonProcessGroup: '<true/>',
        ...logs('tmux.log'),
      }),
    },
  };
}

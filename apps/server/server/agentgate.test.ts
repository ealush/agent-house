import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayBeAsking, ownBoxUp, callbackFor, compileGates, pickerAtBottom, pickerLast, readGate, readLinks, holdsOwn, holdsText, rowAbove, takesStill } from './agentgate.ts';

// Screens captured from Codex 0.162.1 signed out, at 90 columns and at 49 (a phone
// attached to the window), blank lines dropped as screenTail does.
const lines = (s: string) => s.split('\n').filter((l) => l.trim());
const none = { rules: [] };

const CODEX_SIGNIN = lines(`
                      ⠉⠉⠛⠋⢻⣿⣿⣿⣿⣶⣶⣾⣿⣿⣿⠟⠁
                           ⠈⠙⠻⠿⠿⠿⠿⠿⠛⠁
  Welcome to Codex, OpenAI's command-line coding agent
  Sign in with ChatGPT to use Codex as part of your paid plan
  or connect an API key for usage-based billing
> 1. Sign in with ChatGPT
     Usage included with Plus, Pro, Business, and Enterprise plans
  2. Sign in with Device Code
     Sign in from another device with a one-time code
  3. Provide your own API key
     Pay for what you use
  Press enter to continue`);

const CODEX_SIGNIN_NARROW = lines(`
  Welcome to Codex, OpenAI's command-line coding
agent
  Sign in with ChatGPT to use Codex as part of
your paid plan
  or connect an API key for usage-based billing
> 1. Sign in with ChatGPT
     Usage included with Plus, Pro, Business, and
Enterprise plans
  2. Sign in with Device Code
     Sign in from another device with a one-time
code
  3. Provide your own API key
     Pay for what you use
  Press enter to continue
Login timed out`);

const CODEX_BROWSER_NARROW = lines(`
  Welcome to Codex, OpenAI's command-line coding
agent
  Finish signing in via your browser
  If the link doesn't open automatically, press c
to copy it:
  https://auth.openai.com/oauth/authorize?respons
e_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hran
n&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fau
th%2Fcallback&code_challenge=8Ka5qAoLbl3zgtpFbYX8
oXPIQXUPkrRoXPtmOFnRDaU&code_challenge_method=S25
6&state=nRVcFgFJpQJz0jfLKAxonc1zwpXDhOBopAxVmTQxf
O4&scope=openid+profile+email+offline_access+api.
connectors.read+api.connectors.invoke&id_token_ad
d_organizations=true&codex_cli_simplified_flow=tr
ue&originator=codex-tui
  On a remote or headless machine? Press esc and
choose Sign in with Device Code.
  Press esc to cancel`);

const CODEX_DEVICE = lines(`
  Welcome to Codex, OpenAI's command-line coding agent
  Finish signing in via your browser
  1. Open this link in your browser and sign in
  https://auth.openai.com/codex/device
  2. Enter this one-time code after you are signed in (expires in 15 minutes)
  JUC6-GKWC4
  Continue only if you started this login in Codex. If a website or another person gave
you this code, cancel.
  Press esc to cancel`);

const CODEX_API_KEY = lines(`
                            ⠈⠙⠛⠿⠿⠿⠿⠛⠉
  Welcome to Codex, OpenAI's command-line coding agent
> Use your own OpenAI API key for usage-based billing
  Paste or type your API key below.
╭API key─────────────────────────────────────────────────────────────────────────────────╮
│Paste or type your API key                                                              │
╰────────────────────────────────────────────────────────────────────────────────────────╯
  Press enter to save
  Press esc to go back`);

const SIGNIN_ROWS = [
  { key: '1', label: 'Sign in with ChatGPT', description: 'Usage included with Plus, Pro, Business, and Enterprise plans' },
  { key: '2', label: 'Sign in with Device Code', description: 'Sign in from another device with a one-time code' },
  { key: '3', label: 'Provide your own API key', description: 'Pay for what you use' },
];

test("any agent's sign-in picker is a gate, with its rows and what they're about", () => {
  const g = readGate(CODEX_SIGNIN, none)!;
  assert.equal(g.gate.kind, 'signin');
  assert.deepEqual(g.options, SIGNIN_ROWS);
  assert.equal(g.text, "Welcome to Codex, OpenAI's command-line coding agent\nSign in with ChatGPT to use Codex as part of your paid plan\nor connect an API key for usage-based billing", 'no logo');
});

test('a phone-width window wraps rows to the first column, and the picker still reads', () => {
  const g = readGate(CODEX_SIGNIN_NARROW, none)!;
  assert.equal(g.gate.kind, 'signin');
  assert.deepEqual(g.options, SIGNIN_ROWS);
});

test('a browser sign-in gives the whole link, says it returns to this host, and offers Esc', () => {
  const g = readGate(CODEX_BROWSER_NARROW, none)!;
  assert.equal(g.gate.kind, 'signin');
  assert.deepEqual(g.gate.links, [
    'https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&code_challenge=8Ka5qAoLbl3zgtpFbYX8oXPIQXUPkrRoXPtmOFnRDaU&code_challenge_method=S256&state=nRVcFgFJpQJz0jfLKAxonc1zwpXDhOBopAxVmTQxfO4&scope=openid+profile+email+offline_access+api.connectors.read+api.connectors.invoke&id_token_add_organizations=true&codex_cli_simplified_flow=true&originator=codex-tui',
  ]);
  assert.equal(g.gate.local, true);
  assert.equal(g.gate.callback, 'http://127.0.0.1:1455/auth/callback');
  assert.equal(g.gate.back, true);
  // A short window (a phone's, 21 rows) cuts "Press esc to cancel": "Press esc and choose
  // Sign in with Device Code" still says Esc goes back.
  assert.equal(readGate(CODEX_BROWSER_NARROW.slice(0, -1), none)?.gate.back, true);
  assert.equal(g.gate.code, undefined);
  assert.equal(g.options, undefined);
  assert.ok(g.text.split('\n').some((l) => l.trim().startsWith('https://auth.openai.com/oauth/authorize?response_type=code&') && l.endsWith('originator=codex-tui')), 'the link is one line of the text');
});

test('a device-code sign-in gives the link and the code', () => {
  const g = readGate(CODEX_DEVICE, none)!;
  assert.deepEqual(g.gate, { kind: 'signin', links: ['https://auth.openai.com/codex/device'], code: 'JUC6-GKWC4', back: true });
});

test('a code of letters alone, on its own line, is still the code', () => {
  // The real Codex handed out "JVSW-GRZKI" on another run.
  const g = readGate(CODEX_DEVICE.map((l) => l.replace('JUC6-GKWC4', 'JVSW-GRZKI')), none)!;
  assert.equal(g.gate.code, 'JVSW-GRZKI');
  assert.equal(readGate(CODEX_DEVICE.map((l) => l.replace('JUC6-GKWC4', 'NO-OP')), none)!.gate.code, undefined, 'short words are not a code');
  assert.equal(readGate([...CODEX_DEVICE.slice(0, -1), '  Open it READ-ONLY first', CODEX_DEVICE.at(-1)!].filter((l) => !l.includes('JUC6')), none)!.gate.code, undefined, 'nor letters inside a sentence');
});

test('a box for an API key is a gate that takes typed text', () => {
  const g = readGate(CODEX_API_KEY, none)!;
  assert.deepEqual(g.gate, { kind: 'signin', input: 'Paste or type your API key below.', back: true });
  assert.equal(g.text, 'Use your own OpenAI API key for usage-based billing\nPaste or type your API key below.\nPress enter to save\nPress esc to go back', 'from its heading on: no logo, cursor or input field');
});

test("an agent's reply about signing in, link and code included, is not a gate", () => {
  const reply = lines(`
• To sign in to the GitHub CLI, run gh auth login, open
  https://github.com/login/device and enter code ABCD-1234.
  Then press Enter to continue in that terminal.
› Ask Codex to do anything
  ⏎ send   ⇧⏎ newline   ⌃T transcript   ⌃C quit`);
  assert.equal(readGate(reply, none), null);
  assert.equal(pickerAtBottom(reply), false);
  const claude = lines(`
● Here's how to log in:
  1. Open https://example.com/login
  2. Paste the API key below
───────────────────────────────
❯
───────────────────────────────
  ? for shortcuts`);
  assert.equal(readGate(claude, none), null);
  assert.equal(pickerAtBottom(claude), false);
});

test('a permission prompt about signing in is not a sign-in', () => {
  const claude = lines(`
 Bash command
   gh auth login --web && open https://github.com/login/device
   Sign in to GitHub
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for gh auth login commands in /home/me/code/app
   3. No, and tell Claude what to do differently (esc)
 Esc to cancel · Tab to amend · ctrl+e to explain`);
  assert.equal(readGate(claude, none), null);
});

test("a preset's own screen is a gate of its kind, and its trust row is the one to accept", () => {
  const grok = lines(`
        Do you trust the contents of this directory?
/home/me/code/emoji-picker-react
  Grok Build may run or modify contents in this directory,
                   posing security risks.
               Yes, proceed                 y
               No, quit                     n
                               Grok Build  1.0.77 [stable]`);
  const g = readGate(grok, compileGates({ trust: { pattern: 'Do you trust the contents of this directory\\?', accept: '^Yes, proceed' } }))!;
  assert.equal(g.gate.kind, 'trust');
  assert.equal(g.accept, 'y');
  assert.deepEqual(g.options?.map((o) => o.key), ['y', 'n']);
  assert.equal(readGate(grok, none), null, 'not a sign-in, and no preset rule');
  const setup = compileGates({ gates: [{ kind: 'setup', pattern: 'Choose the text style' }] });
  const theme = lines(`
 Choose the text style that looks best with your terminal
 ❯ 1. Dark mode ✔
   2. Light mode
   3. Dark mode (colorblind-friendly)
 Enter to confirm · Esc to exit`);
  assert.equal(readGate(theme, setup)?.gate.kind, 'setup');
});

test('a picker counts at the bottom of the screen, under its own footer', () => {
  const update = lines(`
  ✨ Update available! 0.162.1 -> 0.163.0
  Release notes: https://github.com/openai/codex/releases/latest
› 1. Update now (runs \`npm install -g @openai/codex\`)
  2. Skip
  3. Skip until next version
  Press enter to continue`);
  assert.equal(pickerAtBottom(update), true);
  assert.equal(readGate(update, none), null, 'a picker, but not a sign-in');
  // The same rows with the agent's input box under them are its reply.
  assert.equal(pickerAtBottom([...update.slice(0, -1), '› Ask Codex to do anything', '  ⏎ send   ⌃C quit']), false);
  // Before typing, its footer's words don't matter (the next version's are its own): a picker
  // with nothing under it but a line or two is one. Not with an input box under it, a turn
  // running, more of the screen below, or no cursor on a row (a list in a reply).
  const reworded = [...update.slice(0, -1), '  enter confirm · esc skip'];
  assert.equal(pickerAtBottom(reworded), false, 'not a footer it knows');
  for (const screen of [update, reworded, update.slice(0, -1)]) assert.equal(pickerLast(screen), true, screen.at(-1) ?? '');
  assert.equal(pickerLast([...update.slice(0, -1), '› Ask Codex to do anything', '  ⏎ send   ⌃C quit']), false);
  assert.equal(pickerLast([...update.slice(0, -1), '• Working (3s • esc to interrupt)']), false);
  assert.equal(pickerLast([...update.slice(0, -1), 'a', 'b', 'c']), false);
  assert.equal(pickerLast(['Two ways:', '  1. Update now', '  2. Skip']), false);
});

test('links rejoin only from a line that reaches the edge', () => {
  assert.deepEqual(readLinks(['see https://a.example/x and', 'https://b.example/y.']), ['https://a.example/x', 'https://b.example/y']);
  assert.deepEqual(readLinks(['  https://a.example/a/very/long/path/that/reaches/the/edge/of/the/window/pa', 'th?q=1 then press enter']), ['https://a.example/a/very/long/path/that/reaches/the/edge/of/the/window/path?q=1']);
  // A list under a link that happens to be the widest line goes on as a list.
  assert.deepEqual(readLinks(['  1. Open: https://portal.example.com/manage-subscription?user_code=EP26-28KT', '  2. If prompted, enter code: EP26-28KT']), ['https://portal.example.com/manage-subscription?user_code=EP26-28KT']);
});

test("a sign-in an agent printed line by line is over once it says it's ready below it", () => {
  const rules = compileGates({ gates: [{ kind: 'signin', pattern: 'Starting Hermes login' }], ready: '^Welcome to Hermes Agent!|^❯ ' });
  const waiting = lines(`
Starting Hermes login via Nous Portal...
To continue:
  1. Open: https://portal.nousresearch.com/manage-subscription?user_code=EP26-28KT
  2. If prompted, enter code: EP26-28KT
Waiting for approval (polling every 1s)...`);
  assert.deepEqual(readGate(waiting, rules)?.gate, { kind: 'signin', links: ['https://portal.nousresearch.com/manage-subscription?user_code=EP26-28KT'], code: 'EP26-28KT' });
  const done = [...waiting, 'Login successful.', 'Welcome to Hermes Agent! Type your message or /help for commands.', '─────', '❯ ', '─────'];
  assert.equal(readGate(done, rules), null);
});


// Every agent CLI on the developer's host, captured from a private tmux at 100x45:
// signed out with an empty home, and in a folder it hasn't seen (server/fixtures/gates).
const { DEFAULT_PRESETS } = await import('./config.ts');
const { readFileSync, readdirSync } = await import('node:fs');
const screen = (name: string) => readFileSync(new URL(`./fixtures/gates/${name}.txt`, import.meta.url), 'utf8').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(-40);
const read = (agent: string, name: string) => readGate(screen(name), compileGates(DEFAULT_PRESETS.find((p) => p.id === agent) ?? {}));

test("every agent's own first-run, trust and sign-in screens are read, with what answers them", () => {
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ['claude', 'claude-1-theme', { kind: 'setup' }],
    ['claude', 'claude-2-login-method', { kind: 'signin', rows: 3 }],
    ['claude', 'claude-3-subscription-url', { kind: 'signin', link: 'https://claude.com/cai/oauth/authorize', input: 'Paste code here if prompted >' }],
    ['claude', 'trust-claude-1', { kind: 'trust', accept: 'nav:1' }],
    // Claude Code 2.1.355: "Trust this folder?" in a folder or a checkout, "Trust this repository?" in a worktree of one.
    ['claude', 'trust-claude-2-folder', { kind: 'trust', accept: 'nav:1' }],
    ['claude', 'trust-claude-3-worktree', { kind: 'trust', accept: 'nav:1' }],
    ['codex', 'trust-codex-1-git', { kind: 'trust', accept: '1' }],
    // Gemini runs in agy: its login methods, Google's page (which hands back a code to paste), its trust prompt.
    ['gemini', 'agy-0-color-scheme', { kind: 'setup' }],
    ['gemini', 'agy-0-terms', { kind: 'setup', link: 'https://antigravity.google/terms' }],
    ['gemini', 'agy-1-login-method', { kind: 'signin', rows: 2 }],
    ['gemini', 'agy-2-google-url', { kind: 'signin', link: 'https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=1071006060591-', input: "If you aren't automatically redirected, paste the authorization code below:" }],
    ['gemini', 'trust-agy-1', { kind: 'trust', accept: 'nav:0' }],
    ['grok', 'grok-1-device-code', { kind: 'signin', code: '6ARM-WJY7', link: 'https://accounts.x.ai/oauth2/device?user_code=6ARM-WJY7' }],
    ['grok', 'trust-grok-1', { kind: 'trust', accept: 'y' }],
    ['muse', 'muse-2-login-picker', { kind: 'signin' }],
    ['muse', 'muse-3-device-code', { kind: 'signin', code: 'LWJG-XLXJ', link: 'https://auth.meta.com/oauth/device/?code=LWJG-XLXJ' }],
    ['hermes', 'hermes-1-no-provider', { kind: 'setup', input: 'Set up a provider now? [Y/n]:' }],
    ['hermes', 'hermes-3-nous-device-code', { kind: 'signin', code: 'EP26-28KT', link: 'https://portal.nousresearch.com/manage-subscription?user_code=EP26-28KT' }],
    ['cursor', 'cursor-agent-2-login-link', { kind: 'signin', link: 'https://cursor.com/loginDeepControl' }],
    ['copilot', 'trust-copilot-1', { kind: 'trust', accept: '1' }],
    ['copilot', 'copilot-6-device-code', { kind: 'signin', code: '14CA-A892', link: 'https://github.com/login/device' }],
    ['crush', 'crush-1-model-picker', { kind: 'setup' }],
    ['crush', 'crush-3-anthropic-apikey-paste', { kind: 'signin', input: 'Enter your Anthropic Key.' }],
    ['pi', 'pi-2-login-method', { kind: 'signin', rows: 3 }],
    ['pi', 'pi-8-copilot-device-code', { kind: 'signin', code: 'C563-C63F', link: 'https://github.com/login/device', back: true }],
  ];
  for (const [agent, name, want] of cases) {
    const g = read(agent, name);
    assert.ok(g, `${name}: read`);
    assert.equal(g.gate.kind, want.kind, `${name}: kind`);
    if (want.rows) assert.equal(g.options?.length, want.rows, `${name}: rows`);
    if (want.accept) assert.equal(g.accept, want.accept, `${name}: the row that trusts`);
    if (want.code) assert.equal(g.gate.code, want.code, `${name}: code`);
    if (want.link) assert.ok(g.gate.links?.[0]?.startsWith(want.link as string), `${name}: first link ${g.gate.links?.[0]}`);
    if (want.input) assert.equal(g.gate.input, want.input, `${name}: input`);
    if (want.back) assert.equal(g.gate.back, true, `${name}: back`);
    assert.ok(!/Changelog|Update Available/.test(g.text), `${name}: the screen's own words, not a notice above it`);
  }
});

test("a reply or an edit that quotes a trust prompt's words is not one", () => {
  // Claude Code at rest under a reply that quotes "Yes, I trust this folder" (wide, and wrapped narrow).
  assert.equal(read('claude', 'reply-claude-quotes-trust'), null);
  assert.equal(read('claude', 'reply-claude-quotes-trust-narrow'), null);
  // Its permission dialog, over a diff with the phrase in it: a question about the edit.
  assert.equal(read('claude', 'edit-claude-quotes-trust'), null);
});

test("a sign-in link wrapped at its own margin (Gemini CLI's) is read whole, even scrolled above a short window", () => {
  const gemini = compileGates({});
  // At 49 columns (a phone), every line of the block indented two, the link's too.
  const raw = readFileSync(new URL('./fixtures/gates/gemini-oauth-49.txt', import.meta.url), 'utf8').split('\n').map((l) => l.trimEnd());
  const link = /https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?redirect_uri=\S+&client_id=681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j\.apps\.googleusercontent\.com$/;
  const whole = readGate(raw, gemini);
  assert.match(whole?.gate.links?.[0] ?? '', link);
  assert.equal(whole?.gate.callback, 'http://127.0.0.1:38637/oauth2callback');
  assert.ok(whole?.text.includes(whole.gate.links![0]), 'its words carry the link on one line');
  // The keyboard up (or the card under it) leaves only the spinner's box on the screen.
  for (const rows of [6, 9, 14]) {
    const screen = raw.slice(-rows - 1);
    assert.equal(readGate(screen, gemini), null, `${rows} rows alone: no link to read`);
    assert.match(readGate(screen, gemini, raw.slice(0, -rows - 1))?.gate.links?.[0] ?? '', link, `${rows} rows with the scrollback over them`);
  }
  // Words at the block's margin under a link that reaches the edge stay words.
  assert.deepEqual(readLinks(['  https://a.example/a/very/long/path/that/reaches/the/edg', '  then press enter to go on']), ['https://a.example/a/very/long/path/that/reaches/the/edg']);
});

test('an agent at its prompt, signed out or past a sign-in it printed, is not behind one', () => {
  for (const [agent, name] of [['hermes', 'hermes-4-prompt-after-cancel'], ['copilot', 'copilot-2-prompt-signed-out'], ['pi', 'pi-1-prompt-no-models'], ['opencode', 'opencode-1-prompt-no-signin']]) {
    assert.equal(read(agent, name), null, name);
  }
});

test("only the address this sign-in hands back to is opened, from this sign-in", () => {
  const gate = readGate(CODEX_BROWSER_NARROW, none)!.gate;
  const state = 'nRVcFgFJpQJz0jfLKAxonc1zwpXDhOBopAxVmTQxfO4';
  const ok = callbackFor(gate, `http://localhost:1455/auth/callback?code=ac_123&scope=openid&state=${state}`);
  assert.equal(ok?.href, `http://127.0.0.1:1455/auth/callback?code=ac_123&scope=openid&state=${state}`, 'opened on the redirect host itself');
  for (const bad of [
    `http://127.0.0.1:1455/auth/callback?code=ac_123&state=someone-else`,
    `http://127.0.0.1:1455/auth/callback?code=ac_123`,
    `http://127.0.0.1:22/auth/callback?code=ac_123&state=${state}`,
    `http://127.0.0.1:1455/admin?state=${state}`,
    `http://10.0.0.5:1455/auth/callback?code=ac_123&state=${state}`,
    `https://127.0.0.1:1455/auth/callback?code=ac_123&state=${state}`,
    `file:///etc/passwd`,
    'not a url',
  ]) assert.equal(callbackFor(gate, bad), null, bad);
  assert.equal(callbackFor(readGate(CODEX_DEVICE, none)!.gate, `http://127.0.0.1:1455/auth/callback?state=${state}`), null, 'a device code has no callback');
});


// On the phone (2026-11-28): a Claude Code session working read "Needs you to sign in". Its
// screen held a command with "authorization: Bearer …" beside a link, and its status line's
// "↓ 827.8k tokens" was taken for a dialog's ↑/↓ footer.
test("a working Claude's own command and status line aren't a sign-in", () => {
  const claude = compileGates(DEFAULT_PRESETS.find((p) => p.id === 'claude')!);
  const working = [
    '⏺ Bash(T=$(cat ~/.local/state/ah/local-token); curl -s -H "authorization: Bearer $T"',
    '       http://127.0.0.1:7681/api/state >/dev/null; env -u TMUX tmux show-environment -g PATH)',
    '✻ Crafting… (thinking with high effort)',
    "  ⎿  Tip: Use /btw to ask a quick side question without interrupting Claude's current work",
    'Update available! Run: mise upgrade claude',
    '────────────────────────────────────────────────────────────────',
    '❯ ',
    '────────────────────────────────────────────────────────────────',
    '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt',
    '  ● main',
    '  ◯ fork  Screenshotting… 10m 4s · ↓ 827.8k tokens',
  ];
  assert.equal(readGate(working, claude), null, 'by its words alone');
  assert.equal(readGate(working, claude, [], { hooked: true }), null, 'and with its hooks speaking');
  // Its own sign-in picker (`/login` once a sign-in has expired) still reads as one with hooks on.
  const login = ['Select login method:', '', '❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise', '  2. Anthropic Console account · API usage billing', '  3. 3rd-party platform · Amazon Bedrock, Microsoft Foundry, or Vertex AI'];
  assert.equal(readGate(login, claude, [], { hooked: true })?.gate.kind, 'signin');
});

// On the phone (2026-12-02): a message to Gemini (agy) about logging in, echoed while it worked,
// read as "Needs you to sign in": its words, agy's ">" prompt box taken for a field, and its
// "esc to cancel" turn footer taken for a modal's.
test("a message about signing in, above agy's prompt box mid-turn, isn't a sign-in", () => {
  const gemini = compileGates(DEFAULT_PRESETS.find((p) => p.id === 'gemini')!);
  const rule = '─'.repeat(46);
  const working = [
    rule,
    '> Just make sure, because the settings screen',
    '  would be after you log in to your server, but',
    "  if you haven't logged into the server yet, you",
    "  won't be able to install the server locally.",
    '  So maybe this should be before even this, the',
    '  signing or passkey screen.',
    '',
    '⣾ Generating...',
    rule,
    '>',
    rule,
    '● [12:34:36] ./scripts/check-mise.sh… running',
    'esc to cancel       auto · Gemini 4 Neon · high',
  ];
  assert.equal(readGate(working, gemini), null);
  assert.equal(readGate(working.slice(-8), gemini, working.slice(0, -8)), null, 'with its words scrolled above a short window');
});

// On the phone (2026-11-27, video): Claude Code's sign-in expired, and its code-paste screen read
// as a sign-in only while "Paste code here if prompted >" was the bottom line: the card came and
// went as Claude redrew at the phone's width, and offered no box for the code. With its hooks
// speaking (the session had been working) it wasn't read at all. Now it's Claude's own screen:
// read whatever the width, hooks or not, its box offered; quoted in a reply above Claude's prompt
// box, it's not one.
test("Claude's code-paste sign-in reads as one at any width, hooks or not, with its box", () => {
  const claude = compileGates(DEFAULT_PRESETS.find((p) => p.id === 'claude')!);
  const url = 'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key&state=wZhfhrdush';
  const screen = (width: number, pasteLine: boolean) => [
    '2 background task updates waiting while this pane is open',
    '  Login',
    "  Browser didn't open? Use the url  (c to",
    '  below to sign in                  copy)',
    ...url.match(new RegExp(`.{1,${width}}`, 'g'))!,
    '  Hold Shift (Option in iTerm2, Fn in',
    "  Terminal.app) while selecting to use your",
    "  terminal's native copy",
    ...(pasteLine ? ['', '  Paste code here if prompted >'] : []),
  ];
  for (const width of [48, 100])
    for (const pasteLine of [true, false])
      for (const hooked of [false, true]) {
        const g = readGate(screen(width, pasteLine), claude, [], { hooked });
        assert.equal(g?.gate.kind, 'signin', `width ${width}, paste line ${pasteLine}, hooks ${hooked}`);
        assert.equal(g?.gate.input, 'Paste code here if prompted >', 'its box');
        assert.match(g?.gate.links?.[0] ?? '', /^https:\/\/claude\.com\/cai\/oauth\/authorize/);
      }
  const talk = ['⏺ The screen says "Browser didn\'t open? Use the url below to sign in", then', '  "Paste code here if prompted >".', '────────────────────────────────────────', '❯ ', '────────────────────────────────────────', '  ⏵⏵ auto mode on (shift+tab to cycle)'];
  assert.equal(readGate(talk, claude), null, 'its words in a reply above the prompt box');
  assert.equal(readGate(talk, claude, [], { hooked: true }), null);
});

// In a demo (2026-12-22) a busy worker whose folder was "sign-in-on-iphone-b5a1" waited on
// "Needs you to sign in": the path was on its screen. Its folder, its branch, what you asked it and
// what you're typing to it are an agent's own words, at work and at rest.
const HR = '─'.repeat(64);
const PLACES = ['~/code/orbit', '~/code/.worktrees/orbit/sign-in-on-iphone-b5a1', 'feature/login-page', 'log-in', 'fix/authorize_url'];
const ASKED = ['Tidy the notes', 'Fix the login page', 'press enter to log in does nothing', 'type the code from the mail', 'Sign in: enter the token from https://acme.test/login', 'It says waiting for approval on https://acme.test/'];
const AT_PROMPT: Record<string, (said: string, place: string, busy: boolean, draft: string) => string[]> = {
  claude: (said, place, busy, draft) => [`❯ ${said}`, '⏺ Reading the page', ...(busy ? ['✻ Crafting… (12s · ↓ 1.2k tokens)'] : []), HR, `❯ ${draft}`, HR, `  ${place}`, `  ⏵⏵ auto mode on (shift+tab to cycle)${busy ? ' · esc to interrupt' : ''}`],
  codex: (said, place, busy, draft) => [`› ${said}`, '• Reading the page', ...(busy ? ['• Working (12s • esc to interrupt)'] : []), HR, `› ${draft || 'Ask Codex to do anything'}`, HR, `  GPT-6.2-Sol default · ${place}`, '  ← for agents · ? for shortcuts'],
  'codex, before its rules': (said, place, busy, draft) => [`› ${said}`, '• Reading the page', ...(busy ? ['• Working (12s • esc to interrupt)'] : []), `› ${draft || 'Ask Codex to do anything'}`, `  gpt-6.2-sol high · ${place}`],
  gemini: (said, place, busy, draft) => [`  ${place}`, HR, `> ${said}`, busy ? '⣾ Generating...' : '  Done.', HR, `> ${draft}`, HR, `${busy ? 'esc to cancel' : '? for shortcuts'}       auto · Gemini 4 Neon · high`],
};

test("an agent's folder, its branch, your message and your draft are never a sign-in, at work or at rest", () => {
  const taken: string[] = [];
  for (const [agent, draw] of Object.entries(AT_PROMPT)) {
    const gates = compileGates(DEFAULT_PRESETS.find((p) => p.id === agent.split(',')[0])!);
    for (const said of ASKED) for (const place of PLACES) for (const busy of [true, false]) for (const draft of ['', ...ASKED, 'On the login page, type the code from the mail\n  and press enter to continue']) {
      const tail = draw(said, place, busy, draft).join('\n').split('\n');
      if (readGate(tail, gates)) taken.push(`${agent}, ${busy ? 'working' : 'at rest'}, in ${place}: “${said}”, typing “${draft}”`);
    }
  }
  assert.equal(taken.length, 0, `${taken.length} taken for a sign-in, such as ${taken.slice(0, 3).join('; ')}`);
});

test("a path with sign-in in it, above a turn's own row, isn't a sign-in", () => {
  const claude = compileGates(DEFAULT_PRESETS.find((p) => p.id === 'claude')!);
  const demo = (said: string, row: string) => ['✻ Welcome to the demo agent', '  cwd: /home/me/code/.worktrees/orbit/sign-in-on-iphone-b5a1', '  scenario: none', `╭${'─'.repeat(50)}╮`, `│ > ${' '.repeat(47)}│`, `╰${'─'.repeat(50)}╯`, '  ? for shortcuts', `> ${said}`, row];
  for (const said of ['/delegate 200', ...ASKED]) assert.equal(readGate(demo(said, '✻ Delegating… (171s · esc to interrupt)'), claude), null, said);
  // The path alone, over a line that asks for something: no word of a sign-in on the screen.
  assert.equal(readGate(['  ~/code/sign-in-on-iphone-b5a1', '  Name the release and enter the token', '  Press enter to continue'], none), null);
  assert.equal(readGate(['  Log ~/code/orbit in', '  Enter the token', '  Press enter to continue'], none), null, 'nor two words with a path between them');
  // The same screen that does say it's a sign-in still is one, whatever its folder; so is one with a spinner of its own.
  assert.equal(readGate(['  ~/code/sign-in-on-iphone-b5a1', '  Log in to Acme', '  Enter the token', '  Press enter to continue'], none)?.gate.input, 'Enter the token');
  assert.equal(readGate(['  Sign in at https://acme.test/device', '⠙ Waiting for approval... (12s · esc to cancel)'], none)?.gate.kind, 'signin');
  // Only a link says so: still read.
  assert.equal(readGate(['  Open https://acme.test/login', '  Press esc to cancel'], none)?.gate.kind, 'signin');
  // Nor does the message that asked for it, over a screen that closes with a rule: that's no long draft.
  for (const way of ['  https://acme.test/device', '  JUC6-GKWC4']) assert.equal(readGate([HR, '> log me in', '  Finish signing in via your browser', way, HR, '  Press esc to cancel'], none)?.gate.kind, 'signin', way);
  // A turn that ended above it doesn't hide a sign-in that came after.
  assert.equal(readGate(['• Working (12s • esc to interrupt)', ...CODEX_DEVICE], none)?.gate.code, 'JUC6-GKWC4');
});

test('the Enter after a code goes to the screen it was typed into, and to nothing drawn in its place', () => {
  const requests = readdirSync(new URL('./fixtures/permission/', import.meta.url)).filter((f) => !f.includes('answered'));
  // Each agent's own screen with a field, and where what is typed stands in it: after its last ">", in place of its example, on the last row.
  const fields: Array<[string, (rows: string[], typed: string) => string[]]> = [
    ['claude-3-subscription-url', (rows, typed) => rows.map((l) => l.replace(/(if prompted >).*/, `$1 ${typed}`))],
    ['agy-2-google-url', (rows, typed) => rows.map((l) => l.replace(/authorization code\.\.\./, typed))],
    ['crush-3-anthropic-apikey-paste', (rows, typed) => rows.map((l) => l.replace(/> Enter your API key\.\.\./, `> ${typed}`))],
    ['hermes-1-no-provider', (rows, typed) => [...rows.slice(0, -1), `${rows.at(-1)} ${typed}`]],
  ];
  for (const [name, into] of fields) {
    const was = screen(name);
    for (const [typed, shown] of [['k7-orbit-code', 'k7-orbit-code'], ['k7-orbit-code', '*************'], ['k7-orbit-code', '']]) {
      const now = into(was, shown!);
      if (shown) assert.notDeepEqual(now, was, `${name}: something is typed`);
      assert.ok(takesStill(was, now, typed!), `${name}, showing "${shown}"`);
      if (shown) assert.ok(holdsText(now) && holdsOwn(was, now, typed!), `${name}: "${shown}" is seen standing in it, and is what was typed`);
      assert.ok(!holdsText(was), `${name}: an empty field, its example too, holds nothing`);
      for (const f of requests) {
        const request = readFileSync(new URL(`./fixtures/permission/${f}`, import.meta.url), 'utf8').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
        assert.ok(!takesStill(was, request.slice(-40), typed!), `${name}, then ${f}`);
        // An agent that draws line by line leaves the sign-in standing above it.
        assert.ok(!takesStill(was, [...now, ...request].slice(-40), typed!), `${name}, then ${f} under it`);
      }
    }
    assert.ok(!takesStill(was, [], 'k7-orbit-code'), 'a screen that could not be read');
    assert.ok(!takesStill(was, ['k7-orbit-code'], 'k7-orbit-code'), 'nothing left but the text');
    // A question of a line or two under it, with a "?" and rows or without.
    for (const asks of [' Delete everything? [y/N]', ' [Y/n]', ' (y/N):', ' Press Enter to approve', ' hit enter to run it', ' Allow git push --force', ' Run rm -rf ~/data', ' proceed', ' $ git push --force origin main'])
      for (const now of [was, into(was, 'k7-orbit-code'), into(was, '')]) assert.ok(!takesStill(was, [...now, asks], 'k7-orbit-code'), `${name}, "${asks}" under it`);
    // The row that asks alone still stands: a long text pushed the rest out of a small window.
    const asks = was.find((l) => /\b(?:paste|type|enter)\b.{0,40}\b(?:code|key|token)\b/i.test(l));
    if (asks) assert.ok(takesStill(was, [asks, 'k7-orbit-code'], 'k7-orbit-code') && !takesStill(was, [asks, 'k7-orbit-code', 'Run it [Y/n]'], 'k7-orbit-code'), name);
    // Whatever the words: nothing is at work before the code is sent.
    for (const says of [' ✻ Checking…', ' Waiting for your approval to run git push --force origin main, press Enter', ' Connecting to origin (Enter to allow, Esc to deny)', ' Push to main…', ' Allow…']) assert.ok(!takesStill(was, [...into(was, 'k7-orbit-code'), says], 'k7-orbit-code'), `${name}, "${says}" under it`);
    // Behind what stood there before it would be sent as one with it.
    for (const old of ['k8-atlas', '12', '91-k7', '****']) assert.ok(!takesStill(was, into(was, `${old}${old === '****' ? '*************' : 'k7-orbit-code'}x`.replace(/(\*+)x$/, '$1y')), 'k7-orbit-code'), `${name}, behind "${old}"`);
  }
});

const HEAD = ['Sign in to orbit', ' https://orbit.example/device'];
const CODE = 'k7-orbit-code';
/** Kinds of field, each with its words around `x`. */
const KINDS: Array<[string, (x: string) => string[]]> = [
  ['on the line that asks', (x) => [...HEAD, ` Paste code here if prompted > ${x}`]],
  ['a hint behind it', (x) => [...HEAD, ` Paste code here if prompted > ${x}  (esc to cancel)`]],
  ['a spinner behind it', (x) => [...HEAD, ` Paste code here if prompted > ${x}  ${x.length % 2 ? '✻' : '·'}`]],
  ['on its own row', (x) => [...HEAD, ' Enter your key.', ` > ${x}`, ' enter submit • esc exit']],
  ['on its own row, under a ":"', (x) => [...HEAD, ' Paste your token:', ` > ${x}`]],
  ['on the line that asks, broken by the window', (x) => [...HEAD, ' Paste code here if prompte', `d > ${x}`]],
  ['in a box with a hint', (x) => [...HEAD, ' Paste your token', ` ╭${'─'.repeat(36)}╮`, ` │ > ${x}   ⏎ send │`, ` ╰${'─'.repeat(36)}╯`, ' esc to cancel']],
  ['in a box of nothing else', (x) => [...HEAD, '  Paste or type your API key below.', `╭API key${'─'.repeat(38)}╮`, `│${x}`.padEnd(46) + '│', `╰${'─'.repeat(45)}╯`, '  Press enter to save']],
  ['a line that is all of the sign-in', (x) => [`Sign in to orbit, enter API key: ${x}`]],
];

test('a field holds the code alone, between its own words, or it is not sent', () => {
  for (const [what, at] of KINDS) {
    const was = at('');
    assert.ok(!holdsText(was) && takesStill(was, was, '') && takesStill(was, was, CODE), `${what}: empty`);
    for (const shown of [CODE, `${CODE}█`, '*************', '●●●●●●●●●●●●●', '• • • • • • • • • • • • •', '**********ode', 'k7-o…', '…rbit-code', '[13 characters]']) assert.ok(takesStill(was, at(shown), CODE), `${what}: "${shown}"`);
    for (const shown of [`k8-atlas${CODE}`, `12${CODE}`, `${CODE}${CODE}`, `${CODE}91`, '*'.repeat(26), 'k8-atlas-code', '[26 characters]', 'Allow this? [Y/n]', `${CODE} Allow? [Y/n]`]) assert.ok(!takesStill(was, at(shown), CODE), `${what}: "${shown}"`);
    assert.ok(!takesStill(was, at('1234'), '34') && takesStill(was, at('34'), '34'), `${what}: digits alone`);
    assert.ok([CODE, 'ab', '12', '• • •', '**', '[13 characters]'].every((x) => holdsText(at(x))), `${what}: not empty`);
    // Whose it is: more signs than ah typed letters are somebody's more.
    assert.ok(holdsText(at('**************')) && holdsOwn(was, at('*************'), CODE) && !holdsOwn(was, at('**************'), CODE), what);
  }
  // Words behind it have to be the same ones, or cut where there's no room.
  const hint = KINDS[1][1];
  assert.ok(takesStill(hint(''), [...HEAD, ` Paste code here if prompted > ${CODE}  (esc to`], CODE) && takesStill(hint(''), [...HEAD, ` Paste code here if prompted > ${CODE}`, '(esc to cancel)'], CODE));
  assert.ok(!takesStill(hint(''), [...HEAD, ` Paste code here if prompted > ${CODE}  (esc to deny)`], CODE));
});

test("what tmux looks for before the Enter: the row of the sign-in's own above its field, never the field's or one below it", () => {
  const at = (...lines: string[]) => rowAbove(lines, lines.flatMap((l) => l.match(/.{1,28}/g) ?? ['']));
  assert.equal(at('Sign in to orbit', ' Paste code here if prompted > sk-secret'), 'Sign in to orbit');
  assert.equal(at('Sign in to orbit', ' Enter your key.', ' > sk-secret and more words', ' enter submit • esc exit'), ' Enter your key.');
  assert.equal(at('Open the page in the browser of this machine, then come back', ' Enter API key: sk-secret'), 'Open the page in the browser', 'as the window breaks it');
  for (const none of [['Enter API key: sk secret words'], ['sk secret words', ' enter submit • esc exit'], []]) assert.equal(at(...none), undefined);
});

test('what may be a list is one with a cursor on a row, or with the keys to pick one', () => {
  const head = ['● The list is sorted.', '', '  Orbit has a new home for its notes.', ''];
  const keys = [['', '  enter to go on'], ['', '  [space] pick  [q] leave'], ['  esc to leave'], ['', '  ↑↓ move']];
  const none = [[], ['', '  [q] leave'], ['  Notes stay private.', '  Read more at orbit.', '  [q] leave']];
  const pointed = [['  ❯ 1. Move them now', '    2. Keep them here'], ['  ❯ Move them now', '    Keep them here'], ['    Move them now', '  ▸ Keep them here'], ['> Move them now', '  Keep them here']];
  const bare = [['  1. Move them now', '  2. Keep them here'], ['  1) Move them now', '  2) Keep them here'], ['│ ◉ Move them now │', '│ ○ Keep them here │'], ['  [x] Move them now', '  [ ] Keep them here'], ['  (m) Move them now', '  (k) Keep them here']];
  for (const rows of pointed) for (const foot of [...keys, ...none]) assert.equal(mayBeAsking([...head, ...rows, ...foot]), true, [...rows, ...foot].join('\n'));
  for (const rows of bare) for (const foot of keys) assert.equal(mayBeAsking([...head, ...rows, ...foot]), true, [...rows, ...foot].join('\n'));
  for (const rows of bare) for (const foot of [...none, ['', '› Ask anything', '  ⏎ send   ⌃C quit'], ['', '> ', '  enter to send']]) assert.equal(mayBeAsking([...head, ...rows, ...foot]), false, [...rows, ...foot].join('\n'));
  for (const l of ['Move them now? (y/n)', 'Move them now? [Y/n]', 'Move them now? [yes/no]: ']) assert.equal(mayBeAsking([...head, l]), true, l);
  for (const at of [
    [], ['READY'], head, ['> Sort the list', '', 'Sorted.'], ['- orbit', '- atlas'], ['● Sorted.', '● Tested.'], ['It took 2. seconds', 'and 3. more'],
    ['Signed in', '› Ask anything', '  ⏎ send   ⌃C quit'], ['> Write here', '  ~/code/orbit'], ['❯ Write here', '  atlas-2 · 40% left'],
  ]) assert.equal(mayBeAsking(at), false, at.join('\n'));
});

test("the agents' real pickers are held, and their real prompts take a message, whatever list the answer over them ends in", () => {
  const at = (f: string) => readFileSync(new URL(`./fixtures/gates/${f}.txt`, import.meta.url), 'utf8').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.trimEnd());
  const held = (f: string) => {
    const shown = at(f).filter((l) => l.trim()).slice(-40);
    const preset = DEFAULT_PRESETS.find((p) => f.includes(p.id) || (p.id === 'antigravity' && f.includes('agy')));
    return mayBeAsking(at(f)) || pickerLast(shown) || pickerAtBottom(shown) || !!readGate(shown, compileGates(preset ?? {}));
  };
  const pickers = ['agy-0-color-scheme', 'agy-0-terms', 'agy-1-login-method', 'claude-1-theme', 'claude-2-login-method', 'crush-1-model-picker', 'hermes-1-no-provider', 'muse-2-login-picker', 'pi-2-login-method', ...readdirSync(new URL('./fixtures/gates/', import.meta.url)).filter((f) => f.startsWith('trust-')).map((f) => f.replace('.txt', ''))];
  for (const f of pickers) assert.equal(held(f), true, f);
  // Where the box begins, and an answer in the place of what stood over it.
  const prompts: Record<string, RegExp> = { 'copilot-2-prompt-signed-out': /^─{20}/, 'hermes-4-prompt-after-cancel': /^ ⚕ unknown/, 'opencode-1-prompt-no-signin': /^\s*┃$/, 'pi-1-prompt-no-models': /^─{20}/ };
  for (const [f, begins] of Object.entries(prompts)) {
    const lines = at(f);
    assert.equal(mayBeAsking(lines), false, f);
    const ends = lines.findLastIndex((l) => l.trim());
    const from = begins.source.startsWith('^─') ? lines.slice(0, lines.findLastIndex((l) => begins.test(l))).findLastIndex((l) => begins.test(l)) : lines.findIndex((l) => begins.test(l));
    assert.ok(from > 0 && from < ends, f);
    for (const answer of [['  1. orbit', '  2. atlas', '  3. studio'], ['  [x] orbit', '  [ ] atlas', '  [ ] studio'], ['  ○ orbit', '  ◉ atlas']]) for (const gap of [[], ['']])
      assert.equal(mayBeAsking(['  Three are left:', '', ...answer, ...gap, ...lines.slice(from, ends + 1)]), false, `${f} under ${answer[0]}`);
  }
});

test("OpenCode's, Pi's, Crush's and Qwen's boxes under real answers: words, a numbered list, a checklist", () => {
  const dir = new URL('./fixtures/prompts/', import.meta.url);
  const files = readdirSync(dir);
  assert.equal(files.length, 24);
  for (const f of files) {
    const lines = readFileSync(new URL(f, dir), 'utf8').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.trimEnd());
    const shown = lines.filter((l) => l.trim()).slice(-40);
    assert.equal(ownBoxUp(shown), true, `${f}: its box is known`);
    assert.equal(mayBeAsking(lines) || pickerLast(shown) || pickerAtBottom(shown), false, `${f}: takes a message`);
    // A draft of two lines in it is no list either.
    const drafted = lines.flatMap((l) => (/^\s*>\s/.test(l) && l === lines.findLast((o) => /^\s*>\s/.test(o)) ? [`${/^\s*/.exec(l)![0]}> orbit`, `${/^\s*/.exec(l)![0]}  atlas`] : [l]));
    if (/^(?:crush|qwen)/.test(f)) assert.equal(mayBeAsking(drafted), false, `${f}: with a draft in it`);
  }
  // What Crush asks stands over the chat, its box still drawn below.
  const crush = readFileSync(new URL('crush-words-100.txt', dir), 'utf8').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  assert.equal(ownBoxUp([...crush.slice(0, 6), '  ↑/↓ choose • enter confirm', ...crush.slice(6)]), false);
});

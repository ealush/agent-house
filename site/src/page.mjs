// The landing page's content. build.mjs renders it to dist/index.html with the CSS and JS inlined.
// Plain functions returning HTML; `shot`, `clip` and `logo` come from build.mjs.

export const URL_BASE = 'https://ealush.com/agent-house/';
export const REPO = 'https://github.com/ealush/agent-house';
export const APP_STORE = 'https://apps.apple.com/app/agenthouse/id6834570872';
const doc = (path) => `${REPO}/blob/main/${path}`;
const features = (id) => doc(`docs/features.md#${id}`);

export const TITLE = 'Agent House: one Inbox for all your coding agents';
export const DESCRIPTION =
  'Run Claude Code, Codex and 14 more coding agents on your own computer. See them all in one Inbox and answer from your phone, tablet or desk. Free and open source.';

/** Every agent with a preset: [logo, name]. */
const AGENTS = [
  ['claude', 'Claude Code'], ['openai', 'Codex'], ['gemini', 'Gemini'], ['cursor', 'Cursor'],
  ['copilot', 'Copilot'], ['opencode', 'opencode'], ['grok', 'Grok'], ['meta', 'Muse'],
  ['hermes', 'Hermes'], ['kimi', 'Kimi'], ['goose', 'Goose'], ['factory', 'Droid'],
  ['vibe', 'Mistral Vibe'], ['pi', 'pi'], ['crush', 'Crush'], ['qwen', 'Qwen Code'],
];

const INSTALL = `git clone --single-branch https://github.com/ealush/agent-house.git ~/code/ah
cd ~/code/ah
node bin/ah.js setup`;

const PROMPT = `Set up Agent House on this computer: https://github.com/ealush/agent-house
Follow docs/install.md in that repository. Skip what is already done.

1. Check for git, tmux, curl, a C compiler, Node 23.6+ and pnpm 11+. Tell me what is
   missing and how you would install it, and wait for my OK.
2. If ~/code/ah doesn't exist, run:
   git clone --single-branch https://github.com/ealush/agent-house.git ~/code/ah
3. In ~/code/ah, run \`node bin/ah.js doctor\` and tell me what setup will change.
   Mention that it adds hooks to ~/.claude/settings.json and ~/.codex/config.toml, and
   that Tailscale's HTTPS puts this computer's name in public certificate logs.
   Wait for my OK.
4. Run \`node bin/ah.js setup --yes\`. If a step needs my password or a Tailscale sign-in,
   give me the exact command or link, wait, then run setup again.
5. Run \`node bin/ah.js doctor\` again. Tell me what is done, what is left, the address to
   open on my phone, and to run \`ah auth code\` for each device I add.

Don't use Tailscale Funnel, open any port, or turn off sign-in.`;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const more = (href, text) => `<a class="more" href="${href}">${text}</a>`;

/** What the desk section's window can show: [id, tab, title, text, link, link's words]. */
const DESK = [
  ['chat', 'Chat', 'Read it as a chat, or open the real terminal', 'Both show the same live session. The chat has diffs, plans and buttons. Write while the agent works, and your message waits its turn.', 'sessions', 'How sessions work'],
  ['tiles', 'Split', 'Several agents side by side', 'Split the window as often as you like, with chats, terminals and shells in any pane. Nine workspaces keep your layouts.', 'workspace', 'How the workspace works'],
  ['preview', 'Preview', 'See what it is building', 'Open the session’s dev server beside the chat, or on your phone. It reloads as the agent works.', 'files-diff-and-preview', 'How preview works'],
  ['diff', 'Diff', 'Comment on the line you mean', 'See every uncommitted change. Click a line, say what is wrong, and the agent gets your note with its place in the code.', 'files-diff-and-preview', 'What the diff can do'],
  ['review', 'Review', 'Go through a stack one layer at a time', 'Read pull requests that build on each other, with an AI reviewer if you want one. Send your notes to the agent that wrote the code, then check only what changed.', 'review', 'How review works'],
  ['usage', 'Usage', 'Know what it costs', 'Tokens and estimated cost by model, provider and day, and how close you are to your limits.', 'usage', 'What usage counts'],
  ['notes', 'Notes', 'Think before you ask', 'Markdown notes that sync between your devices. Write an idea down, then hand it to an agent.', 'notes', 'How notes work'],
];
const DESK_ALT = {
  chat: 'A chat with an agent. It added analytics events, ran the tests and shows the result: 3 events, 8 tests passed, 2 files.',
  tiles: 'A split window: a Claude Code chat on the left, a Codex chat and a shell with passing tests on the right.',
  preview: 'A chat with an agent beside a live preview of the welcome page it is building.',
  review: 'Review: a stack of three pull requests beside the diff of the first one, with a button to mark it reviewed.',
  diff: 'A chat with an agent beside its uncommitted changes, with added and removed lines.',
  usage: 'The Usage page: limits, an estimated cost of $27.37, tokens in and out, and a chart of tokens per day.',
  notes: 'The Mac app with a note open: a checklist of what has to be true before a release.',
};

/** Everything else, in the words of docs/features.md: [heading, [[name, text, link]]]. */
const ALL = [
  ['With one agent', [
    ['Queue', 'Write while it works. Edit, cancel or send now.', 'sessions'],
    ['Undo a turn', 'Files are saved before each one.', 'sessions'],
    ['Model, effort, permissions', 'Pick at the start, change later.', 'sessions'],
    ['Subagents', 'Each one with its own conversation.', 'sessions'],
    ['History and search', 'Find and resume any past session.', 'sessions'],
    ['Recovery', 'Continue after limits and crashes.', 'recovery'],
  ]],
  ['With many', [
    ['Spaces', 'Group sessions, with shared instructions, memory and files.', 'spaces'],
    ['Chief of Staff', 'One agent that runs the others.', 'chief-of-staff'],
    ['Messages and mail', 'Sessions talk, whatever agent each one runs.', 'agents-working-together'],
    ['Shared tasks', 'One list for every agent in a Space.', 'agents-working-together'],
    ['Several computers', 'Start, message and move sessions between them.', 'several-computers'],
    ['Jobs', 'On a schedule, or when something happens.', 'jobs'],
  ]],
  ['On your code', [
    ['Checkouts', 'Each session gets its own branch and folder.', 'checkouts'],
    ['Files', 'Browse, upload, download and open.', 'files-diff-and-preview'],
    ['Diff', 'Click a line to tell the agent about it.', 'files-diff-and-preview'],
    ['Live preview', 'Your dev server, on any device.', 'files-diff-and-preview'],
    ['Review', 'Stacked pull requests, one layer at a time.', 'review'],
    ['Side terminal', 'A shell in the session’s folder.', 'sessions'],
  ]],
  ['Wherever you are', [
    ['Continuity', 'Drafts and open sessions follow you.', 'continuity'],
    ['Notifications', 'When an agent needs you or finishes.', 'notifications'],
    ['Voice', 'Dictate a message. Have the reply read aloud.', 'voice'],
    ['Notes', 'In sync, and offline in the app.', 'notes'],
    ['Themes', 'Dark, light and more, for each device.', 'appearance'],
    ['Keyboard and CLI', 'A shortcut and a command for nearly everything.', null],
  ]],
];

const FAQ = [
  ['What does it cost?', `Nothing. Agent House is free and open source, under the <a href="${doc('LICENSE')}">MIT license</a>. You keep using the agent subscriptions you already pay for.`],
  ['Do I need new API keys?', `No. It runs the real command-line tools, signed in the way you already use them. Only voice and the AI reviewer need <a href="${doc('docs/configuration.md#ai-providers')}">a key of your own</a>.`],
  ['Which computer can it run on?', `A Linux computer or a Mac that stays on. You can reach it from any device with a browser. <a href="${doc('docs/install.md')}">What it needs</a>`],
  ['Which agents work?', `${AGENTS.map(([, name]) => name).join(', ')}, any shell, and <a href="${doc('docs/agents.md#add-your-own')}">any other command-line agent you add</a>. All have a terminal view, and all but Crush and Qwen Code have a chat view too.`],
  ['Will my iPhone tell me when an agent needs me?', `Yes. For alerts while it’s closed, add the web app to your Home Screen. The App Store app can alert you only while it’s open, because there is no Agent House server to send them through. <a href="${doc('docs/apps.md#notifications')}">Which client does what</a>`],
  ['What if my computer restarts?', 'Agent House starts again, and interrupted sessions come back by themselves.'],
];

const apple = `<a class="store" href="${APP_STORE}"><img src="assets/app-store.svg" width="150" height="50" alt="Download on the App Store"></a>`;
const github = `<svg class="gh" viewBox="0 0 16 16" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.88.87 2.34.66.07-.52.28-.87.5-1.07-1.77-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.19c0 .21.15.46.55.38A8 8 0 0 0 8 0"/></svg>`;
const mark = `<svg class="mark" viewBox="0 0 1024 1024" width="34" height="34" aria-hidden="true"><rect width="1024" height="1024" rx="224" fill="#d81b60"/><path d="M268 492 512 248 756 492M404 548v228M620 548v228" fill="none" stroke="#fff" stroke-width="84" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** A heading over a picture, for "Keep it moving". */
const move = (title, text, picture, cls = '') => `<div class="${cls}"><h3>${title}</h3><p>${text}</p>${picture}</div>`;

export function page({ shot, clip, logo }) {
  return `
<a class="skip" href="#main">Skip to content</a>
<header>
  <nav class="top wrap" aria-label="Main">
    <a class="brand" href="${URL_BASE}" aria-label="Agent House, home">${mark}<span>Agent House</span></a>
    <div class="links"><a href="#features">Features</a><a href="#install">Install</a><a href="${doc('docs/README.md')}">Docs</a></div>
    <a class="ghlink" href="${REPO}">${github}<span>GitHub</span></a>
  </nav>
</header>

<main id="main">
<section class="hero">
  <div class="wrap">
    <h1>One Inbox for all your coding&nbsp;agents</h1>
    <p class="lead">Claude Code wants a yes. Codex is done. Gemini has a question. See them all in one place, and answer from wherever you are.</p>
    <p class="go"><a class="btn" href="#install">Install Agent House</a>${apple}</p>
    <p class="fine">Free and open source. Runs on your own Linux computer or Mac.</p>
    ${shot('hero', 'The Agent House Inbox on a computer, with a phone in front of it. On both, an agent asks to run ./keys/rotate.sh, with buttons to allow or refuse. Below it are the sessions that are working and finished.', { sizes: '(max-width: 1240px) 92vw, 1080px', cls: 'devices', first: true })}
  </div>
</section>

<section class="who">
  <div class="wrap">
    <h2>Bring the agents you already use</h2>
    <p>Same accounts, same settings, same subscriptions. You can <a href="${doc('docs/agents.md#add-your-own')}">add your own</a>, too.</p>
    <ul class="agents">${AGENTS.map(([id, name]) => `<li>${logo(id)}${name}</li>`).join('')}</ul>
  </div>
</section>

<section class="leave">
  <div class="wrap">
    <div>
      <h2>You can leave your desk</h2>
      <p>An agent needs a yes, and you’re at lunch. Your phone shows the exact command or question, with buttons. Two taps and the agent carries on. You can, too.</p>
      ${more(features('inbox'), 'How the Inbox works')}
    </div>
    ${clip('answer', 'On a phone: answering an agent’s two questions, then allowing another agent’s command. The count of sessions that need you drops from three to one.', 'phone')}
  </div>
</section>

<section class="desk">
  <div class="wrap">
    <h2>And when you’re back at it</h2>
    <p>The same sessions, with more room. They run in <a href="https://github.com/tmux/tmux">tmux</a>, so nothing stopped while you were away.</p>
    <div class="tabs" role="tablist" aria-label="What the window can show">${DESK.map(([id, tab], i) => `<button type="button" role="tab" id="tab-${id}" aria-controls="pane-${id}" aria-selected="${i === 0}"${i ? ' tabindex="-1"' : ''}>${tab}</button>`).join('')}</div>
    ${DESK.map(([id, , title, text, link, about], i) => `<div class="pane" role="tabpanel" id="pane-${id}" aria-labelledby="tab-${id}"${i ? ' data-off' : ''}>
      <p><b>${title}.</b> ${text} ${more(features(link), about)}</p>
      ${id === 'chat' ? clip('chat', DESK_ALT.chat) : shot(id, DESK_ALT[id])}</div>`).join('')}
  </div>
</section>

<section class="chief">
  <div class="wrap">
    <div class="split">
      <h2>Too many agents? Hire one to run the rest</h2>
      <p>Tell your <a href="${features('chief-of-staff')}">Chief of Staff</a> what you want. It starts the others, gives each its part, passes their results along and reports back.</p>
    </div>
    <div class="notes">
      ${clip('chief', 'You ask the Chief of Staff to ship saved searches. It starts three sessions: Claude Code and Codex on one computer, and Claude Code on another. One reports that the API is ready, and the Chief tells the next one to start.')}
      <ul>
        <li><b>They split the work</b>Claude Code and Codex, on two computers. In a git project, each gets its own branch and folder.</li>
        <li><b>They talk to each other</b>One tells the next that the API is ready. You always see who said what. ${more(features('agents-working-together'), 'How agents talk')}</li>
        <li><b>They share a Space</b>With the same instructions, memory, files and task list. ${more(features('spaces'), 'What a Space holds')}</li>
      </ul>
    </div>
  </div>
</section>

<section class="move">
  <div class="wrap">
    <h2>Keep it moving</h2>
    <div class="grid">
      ${move('Hit a limit? Switch agents', `Take the conversation from Claude Code to Codex, or between most others, and see what carries over first. Or let Agent House <a href="${features('recovery')}">wait for the reset</a> and go on by itself. ${more(features('continue-in-another-agent'), 'Switch agents')}`, shot('continue', 'Continue in Codex: what carries over from the Claude Code conversation, with a choice of model and effort.', { sizes: '(max-width: 900px) 92vw, 570px' }))}
      ${move('Put your other computer to work', `Join your other machines, pick where each session runs, and see them all in one Inbox. Claude Code, Codex and Muse sessions can move later, too. ${more(features('several-computers'), 'Use several computers')}`, shot('machine', 'New session: a row of agents, a project, and a menu to pick which of two computers it runs on.', { sizes: '(max-width: 900px) 92vw, 570px' }))}
      ${move('Leave the night shift to it', `Jobs run on a schedule, after another job, or when a session finishes. They can stop and ask before the part that matters. ${more(features('jobs'), 'What jobs can do')}`, shot('jobs', 'Jobs: one waits for a decision, Deploy orbit-web to staging, with the buttons Go ahead and Stop here.'), 'full')}
    </div>
  </div>
</section>

<section class="screens">
  <div class="wrap">
    <div class="split"><h2>On every screen you own</h2><p>Open a session on another device and carry on where you were, down to the half-written message.</p></div>
    <div class="family">
      ${shot('mac', 'The Mac app: a review of a payments change, with two findings and a button to fix them.', { sizes: '(max-width: 900px) 92vw, 840px', cls: 'mac' })}
      ${shot('ipad', 'The iPad app, with the same review open.', { sizes: '(max-width: 900px) 50vw, 440px', cls: 'ipad' })}
      ${shot('iphone', 'The iPhone app’s Inbox, with a decision to make: Deploy orbit-web to staging?', { sizes: '(max-width: 900px) 30vw, 230px', cls: 'iphone' })}
    </div>
    <ul class="get">
      <li><b>iPhone and iPad</b><span>A native app, behind Face ID or Touch ID. iOS 26 or later.</span>${apple}</li>
      <li><b>Mac</b><span>A native app with panes and shortcuts. You build it with Xcode, for now.</span>${more(doc('docs/install.md#the-mac-app'), 'Build the Mac app')}</li>
      <li><b>Any browser</b><span>The whole of Agent House. Add it to your Home Screen for alerts.</span>${more(doc('docs/install.md#any-browser'), 'Use it in a browser')}</li>
      <li><b>Terminal</b><span>Everything has a command, for you and for your agents.</span>${more(doc('docs/cli.md'), 'See the CLI')}</li>
    </ul>
  </div>
</section>

<section class="own">
  <div class="wrap">
    <div class="split"><h2>Your computer runs the show</h2><p>There is no Agent House account, no cloud and no tracking. Your sessions, code and files stay on your own computers. Your agents still talk to their own providers.</p></div>
    <ol>
      <li><b>Your devices</b>Each one signs in with a passkey or a key of its own.</li>
      <li><b>Your private network</b>They connect over your own <a href="https://tailscale.com">Tailscale</a> network. Nothing is open to the internet.</li>
      <li><b>Your computer</b>Agent House listens only there. Signing in is as powerful as having a shell on it, so it takes both your Tailscale identity and your key.</li>
    </ol>
    <p>${more(doc('SECURITY.md'), 'Security')} ${more(doc('PRIVACY.md'), 'Privacy')}</p>
  </div>
</section>

<section class="all" id="features">
  <div class="wrap">
    <h2>All of it, on one page</h2>
    <div class="cols">${ALL.map(([h, items]) => `<div><h3>${h}</h3><ul>${items.map(([n, t, l]) => `<li><a href="${l ? features(l) : doc('docs/keyboard.md')}">${n}</a><span>${t}</span></li>`).join('')}</ul></div>`).join('')}</div>
  </div>
</section>

<section class="install" id="install">
  <div class="wrap">
    <div class="split"><h2>Three lines and you’re in</h2><p>You need a Linux computer or a Mac that stays on, with git, tmux, curl, a C compiler, Node 23.6+ and pnpm 11+. <a href="${doc('docs/install.md#1-get-the-tools')}">How to get them</a></p></div>
    <div class="code"><button type="button" class="copy" data-copy="cmd">Copy</button><pre id="cmd" tabindex="0" role="group" aria-label="Install commands"><code>${esc(INSTALL)}</code></pre></div>
    <div class="steps">
      <div>
        <h3>On your computer</h3>
        <p>Setup says what it will do and asks first. It builds Agent House, keeps it running, connects it to Claude Code and Codex, and sets up Tailscale for your other devices. It ends with a code. Open <code>localhost:7681</code> and enter it.</p>
      </div>
      <div>
        <h3>On your phone</h3>
        <p>Install <a href="https://tailscale.com/download">Tailscale</a> and sign in with the same account. Then get the app, or open the address setup gave you in a browser. Run <code>ah auth code</code> for a new code.</p>
      </div>
    </div>
    <details class="prompt">
      <summary>Or let your coding agent install it</summary>
      <p>Paste this into Claude Code, Codex or another agent. It checks with you before it changes anything.</p>
      <div class="code"><button type="button" class="copy" data-copy="ask-agent">Copy</button><pre id="ask-agent" tabindex="0" role="group" aria-label="Prompt for your coding agent"><code>${esc(PROMPT)}</code></pre></div>
    </details>
    <p class="after">Something missing? <code>ah doctor</code> says what, and how to fix it. ${more(doc('docs/install.md'), 'Read the install guide')}</p>
  </div>
</section>

<section class="faq">
  <div class="wrap">
    <h2>Good to know</h2>
    <div>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>
  </div>
</section>
</main>

<footer>
  <div class="wrap">
    <a class="brand" href="#main" aria-label="Agent House, back to the start">${mark}<span>Agent House</span></a>
    <ul>
      <li><a href="${REPO}">GitHub</a></li><li><a href="${APP_STORE}">App Store</a></li><li><a href="${doc('docs/README.md')}">Docs</a></li><li><a href="${doc('SECURITY.md')}">Security</a></li><li><a href="${doc('PRIVACY.md')}">Privacy</a></li><li><a href="${REPO}/issues">Report a problem</a></li><li><a href="https://ealush.com">Made by Evyatar Alush</a></li>
    </ul>
    <p>The screens show a demo with made-up projects. Agent names and logos belong to their owners. Apple, the Apple logo, iPhone, iPad and Mac are trademarks of Apple Inc. App Store is a service mark of Apple Inc.</p>
  </div>
</footer>`;
}

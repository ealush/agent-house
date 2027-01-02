// The landing page's content. build.mjs renders it to dist/index.html with the CSS and JS inlined.
// Plain functions returning HTML; `shot` and `logo` come from build.mjs.

export const URL_BASE = 'https://ealush.com/agent-house/';
export const REPO = 'https://github.com/ealush/agent-house';
export const APP_STORE = 'https://apps.apple.com/app/agenthouse/id6834570872';
const doc = (path) => `${REPO}/blob/main/${path}`;
const features = (id) => doc(`docs/features.md#${id}`);

export const TITLE = 'Agent House: your coding agents, working as a team';
export const DESCRIPTION =
  'Claude Code, Codex, Gemini and 13 more coding agents run on your own computer, talk to each other, and escalate only what needs you. Answer from your phone, iPad or browser. Free and open source.';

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

const FAQ = [
  ['What does it cost?', `Nothing. Agent House is free under the <a href="${doc('LICENSE')}">MIT license</a>. You keep using the agent subscriptions you already pay for.`],
  ['Do I need new API keys?', `No, not for conversations. They use the subscriptions you already pay for, through each agent’s own sign-in. Only optional features, Side chat, the AI reviewer and the speech providers, need <a href="${doc('docs/configuration.md#ai-providers')}">a key of yours</a>.`],
  ['Does my computer have to stay on?', 'Yes, that’s where the agents run. A home server or Mac mini is ideal, and your laptop can stay closed. If the host restarts, Agent House starts again and brings interrupted sessions back.'],
  ['Which agents work?', `${AGENTS.map(([, name]) => name).join(', ')}, any shell, and <a href="${doc('docs/agents.md#add-your-own')}">any other command-line agent you add</a>. All of them have a terminal view, and all but Crush and Qwen Code have a chat view too.`],
  ['Is there an Android app?', `Not a native one. The web app works on Android, and added to the Home Screen it alerts you while it’s closed. The native app is for iPhone and iPad. <a href="${doc('docs/apps.md')}">Which client does what</a>`],
  ['Will my iPhone tell me when an agent needs me?', `Yes. For alerts while it’s closed, add the web app to your Home Screen. The App Store app can alert you only while it’s open. <a href="${doc('docs/apps.md#notifications')}">Which client does what</a>`],
];

const apple = `<a class="store" href="${APP_STORE}"><img src="assets/app-store.svg" width="150" height="50" alt="Download on the App Store"></a>`;
const github = `<svg class="gh" viewBox="0 0 16 16" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.88.87 2.34.66.07-.52.28-.87.5-1.07-1.77-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.19c0 .21.15.46.55.38A8 8 0 0 0 8 0"/></svg>`;
const mark = `<svg class="mark" viewBox="0 0 1024 1024" width="34" height="34" aria-hidden="true"><rect width="1024" height="1024" rx="224" style="fill:var(--mark,#d81b60)"/><path d="M268 492 512 248 756 492M404 548v228M620 548v228" fill="none" style="stroke:var(--glyph,#fff)" stroke-width="84" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** The names and explanations of smaller features: [[name, text, link]]. */
const terms = (list) => `<dl class="terms">${list.map(([name, text, href]) => `<div><dt><a href="${href}">${name}</a></dt><dd>${text}</dd></div>`).join('')}</dl>`;

/** A chapter of the page: the Inbox's own headings, which stay beside their text while it scrolls. */
const chapter = (id, name, body) => `
<section class="chapter wrap" id="${id}">
  <h2>${name}<i>.</i></h2>
  <div class="body">${body}</div>
</section>`;

/** The app's sidebar beside the opening Inbox: a picture of it, so it is hidden from screen readers. */
const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const sidebar = (logo) => `<div class="bar" aria-hidden="true">
        <p class="ah">${mark}<b>ah.</b><small>studio-linux</small></p>
        <p class="find">${icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>')}Search or jump</p>
        <p class="at">${icon('<path d="M3 13h5l2 3h4l2-3h5M5 5h14l2 8v6H3v-6z"/>')}Inbox<span class="asks">1</span></p>
        <p>${icon('<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>')}Review</p>
        <p>${icon('<path d="M5 3h14v12l-5 6H5zM14 21v-6h5M9 8h6M9 12h4"/>')}Notes</p>
        <p>${icon('<path d="M4 6h16M4 12h16M4 18h10"/>')}Jobs</p>
        <p class="in">orbit-api</p>
        <p>${logo('claude')}Nightly tests<span class="run"></span></p>
        <p>${logo('claude')}Payments review</p>
        <p class="in">orbit-infra</p>
        <p class="mine"><b>${logo('claude')}Rotate API keys</b><span class="asks badge">Needs you</span><span class="run new"></span><span class="fin not"></span></p>
        <p>${logo('gemini')}Terraform upgrade</p>
        <p class="in">orbit-web</p>
        <p><b>${logo('openai')}Search ranking</b><span class="fin"></span></p>
        <p>${logo('claude')}Welcome flow</p>
      </div>`;

/** A row of the opening Inbox. */
const row = (icon, name, text, where, cls = '') => `<li class="${cls}">${icon}<span><b>${name}</b><span>${text}</span></span><small>${where}</small></li>`;

export function page({ shot, logo }) {
  return `
<a class="skip" href="#main">Skip to content</a>
<span class="said" id="yes"></span><span class="said" id="always"></span><span class="said" id="no"></span>
<header>
  <nav class="top wrap" aria-label="Main">
    <a class="brand" href="${URL_BASE}" aria-label="Agent House, home">${mark}<span>Agent House</span></a>
    <div class="links"><a href="#needs-you">Features</a><a href="#install">Install</a><a href="${doc('docs/README.md')}">Docs</a></div>
    <a class="ghlink" href="${REPO}">${github}<span>GitHub</span></a>
  </nav>
</header>

<main id="main">
<section class="hero">
  <div class="wrap">
    <h1><span>Your coding agents,</span> <span>working as a team<i>.</i> You make the decisions.</span></h1>
    <div class="intro">
      <p>Claude Code, Codex, Gemini and 13 more run on your own Linux computer or Mac, talk to each other, and escalate only what needs you. Answer from your phone, iPad or browser.</p>
      <p>Agent House does not run its own model, and it is not just a dashboard. It runs the agent command-line tools you already subscribe to, and gives them a shared place to work.</p>
      <p class="go"><a class="btn" href="#install">Install Agent House</a><a class="quiet" href="${doc('LICENSE')}">Free and open source</a></p>
    </div>

    <p class="hint">Go ahead, answer Claude Code. This is a demo, so nothing will run.</p>
    <div class="app" id="demo">
      ${sidebar(logo)}
      <div class="inbox">
      <p class="title" aria-hidden="true">Inbox<i>.</i></p>
      <h2 class="label ask-label">Needs you <span>1</span></h2>
      <div class="slot">
        <div class="request" role="group" aria-labelledby="ask-title">
          <p class="from">${logo('claude')}<b id="ask-title" tabindex="-1">Rotate API keys</b><small>orbit-infra</small></p>
          <div class="what">
            <p class="kind">Wants to run a command</p>
            <p class="why">Rotate the API signing keys</p>
            <pre><code><span>$</span> ./keys/rotate.sh</code></pre>
          </div>
          <p class="answers"><a class="lead" href="#yes" data-say="yes">Yes</a><a href="#always" data-say="always">Yes, and don’t ask again for ./keys commands</a><a href="#no" data-say="no">No, and tell Claude what to do differently</a></p>
        </div>
        <div class="clear">
          <h2 tabindex="-1">Nothing needs you<i>.</i></h2>
          <p class="if-yes">Claude Code has its answer and is back at work.</p>
          <p class="if-always">Claude Code is back at work, and it won’t ask about ./keys again.</p>
          <p class="if-no">Claude Code stopped before running it. You can tell it what to do instead.</p>
          <p><a class="again" href="#demo" data-say="">Ask me again</a></p>
        </div>
      </div>
      <h2 class="label working">Working <span class="one">1</span><span class="two">2</span></h2>
      <ul class="rows">
        ${row(logo('claude'), 'Rotate API keys', 'Running ./keys/rotate.sh', 'orbit-infra', 'new')}
        ${row(logo('claude'), 'Nightly tests', '212 tests in 31 files. Running them in four groups.', 'orbit-api')}
      </ul>
      <h2 class="label finished">Finished <span class="one">1</span><span class="two">2</span></h2>
      <ul class="rows">
        ${row(logo('claude'), 'Rotate API keys', 'Didn’t run ./keys/rotate.sh', 'orbit-infra', 'not')}
        ${row(logo('openai'), 'Search ranking', 'Exact title matches now rank first. 31 tests pass.', 'orbit-web')}
      </ul>
      </div>
    </div>
  </div>
</section>

<section class="screens">
  <div class="wrap">
    <h2>The same sessions on every screen you own</h2>
    <p>Start something at your desk, answer it from your phone, and pick it up again on the iPad.</p>
    <div class="devices">
      ${shot('tiles', 'Agent House on a computer. The sidebar lists every session, and three are open side by side: Welcome flow in Claude Code, Search ranking in Codex, and a shell where 38 tests pass.', { sizes: '(max-width: 700px) 150vw, (max-width: 1240px) 74vw, 912px', cls: 'desk' })}
      ${shot('ipad', 'Agent House on an iPad: a review of the payments refactor, with two findings and a button that says Fix it.', { sizes: '(max-width: 1240px) 44vw, 520px', cls: 'pad' })}
      ${shot('iphone', 'Agent House on an iPhone. The Inbox shows three sessions that need you. One asks: Deploy orbit-web to staging? Its buttons are Go Ahead and Stop Here.', { sizes: '(max-width: 700px) 54vw, 220px', cls: 'phone' })}
    </div>
    <dl class="clients">
      <div><dt>iPhone and iPad</dt><dd>A native app, behind Face ID or Touch ID. It alerts you only while it’s open. iOS&nbsp;26 or later.</dd><dd>${apple}</dd></div>
      <div><dt>Any browser</dt><dd>The whole of Agent House, on Android too. On your Home Screen, it alerts you while it’s closed too.</dd><dd><a href="${doc('docs/install.md#any-browser')}">Use it in a browser</a></dd></div>
      <div><dt>Mac</dt><dd>A native app with panes and shortcuts. It can run your agents on that Mac, too. macOS&nbsp;26 or later.</dd><dd><a href="https://github.com/ealush/agent-house/releases/latest/download/Agent-House.dmg">Download for Mac</a></dd></div>
    </dl>
  </div>
</section>

<section class="who wrap">
  <h2>Bring the agents you already use</h2>
  <p>Agent House runs their real command-line tools, signed in to your own accounts and subscriptions. You can <a href="${doc('docs/agents.md#add-your-own')}">add your own</a>, too.</p>
  <ul>${AGENTS.map(([id, name]) => `<li>${logo(id)}${name}</li>`).join('')}</ul>
</section>

<section class="team wrap" id="team">
  <h2>Let one agent run the others</h2>
  <div class="part">
    <p>Tell your <a href="${features('chief-of-staff')}">Chief of Staff</a> what you want. It starts the sessions, gives each its part and passes the results along. Claude Code can message Codex, Gemini can check Claude’s work, and the Chief brings you only the decisions that are yours.</p>
    <p>The Chief is a normal session with instructions to manage the others, running in a Space. How much it decides alone is up to those instructions. Set it cautious and it will sometimes send back work you would have approved. That false block costs a glance. A false “done” costs the bug.</p>
    ${shot('team1', 'You ask the Chief of Staff to ship saved searches. It starts three sessions: Search API in Claude Code and Search page in Codex on studio-linux, and Announcement in Claude Code on studio. The page waits for the API.', { cls: 'mist' })}
    <p class="between">When the API is ready, its agent says so, and the next one starts.</p>
    ${shot('team2', 'A message from Search API: the API is ready, 14 tests pass, the page can start. The Chief of Staff runs ah send and reports: I told Search page to start.', { cls: 'mist' })}
    ${terms([
      ['Messages and mail', 'Any session can talk to another, whatever agent each one runs. You see who said what.', features('agents-working-together')],
      ['Spaces', 'Sessions for one client or product, with shared instructions, memory, files and tasks.', features('spaces')],
    ])}
  </div>
</section>
${chapter('needs-you', 'Needs you', `
  <div class="pair first">
    <div>
      <h3>Answer from wherever you are</h3>
      <p>Your phone shows the exact question or command, with buttons. If the agent has moved on by the time you answer, nothing is typed.</p>
    </div>
    ${shot('ask', 'The Inbox on a phone. Users latency asks where sign-in sessions should be stored: Postgres, Redis, signed cookies or something else. Two more sessions wait below it.', { sizes: '(max-width: 900px) 92vw, 372px', cls: 'native solid' })}
    ${terms([
      ['Notifications', 'Hear when a session needs you or finishes. Choose which alerts each device gets.', features('notifications')],
      ['Voice', 'Dictate your answer, and have the reply read aloud.', features('voice')],
      ['The Inbox', 'Group it by Space, and search it together with past conversations.', features('inbox')],
    ])}
  </div>
  <div class="part">
    <h3>Some work starts without you</h3>
    <p>Jobs run on a schedule, after another job, or when a session finishes. A job can stop and ask before the part that matters. <a href="${features('jobs')}">What jobs can do</a></p>
    ${shot('jobs', 'Jobs. One asks: Deploy orbit-web to staging? The nightly tests passed and the release notes are drafted. Its buttons are Go ahead and Stop here. Five more jobs are scheduled.', { cls: 'mist' })}
  </div>`)}
${chapter('working', 'Working', `
  <h3>Watch it work, or take over</h3>
  <p>Every session is a real terminal, and nearly every agent has a chat view too. Switch whenever you like, and keep the page it’s building, its files or its diff beside it.</p>
  ${shot('preview', 'A session called Welcome flow. In the chat, Claude Code lists what it changed and asks whether to add analytics. Beside it is a live preview of the page it built: Name your workspace.', { sizes: '(max-width: 1240px) 92vw, 1200px', cls: 'wide' })}
  ${terms([
    ['Queue', 'Write while it works. Edit the message, cancel it, or send it now.', features('sessions')],
    ['Undo a turn', 'Your files are saved before each one.', features('sessions')],
    ['Model, effort, permissions', 'Choose them at the start and change them later.', features('sessions')],
    ['Subagents', 'Each one your agent starts has a conversation you can open.', features('sessions')],
    ['Split', 'Put as many sessions side by side as fit, and keep nine layouts.', features('workspace')],
  ])}
  <div class="part">
      <h3>When Claude Code hits its limit</h3>
      <p>Carry on in Codex, or in most other agents. You see what will come along before you start, and the original stays as it was. <a href="${features('continue-in-another-agent')}">Switch agents</a></p>
      <p>Or let Agent House <a href="${features('recovery')}">wait for the reset</a> and go on by itself. <a href="${features('usage')}">Usage</a> shows how close you are, and what it all costs at list prices.</p>
    <div class="over">
      ${shot('usage', 'Usage over 30 days: how much of the Codex limits is used and when they reset, the estimated cost, tokens per day as a bar chart, and each model’s share.')}
      ${shot('continue', 'Continue in Codex. A new Codex session starts with a record of the conversation, Claude Code’s own memory does not transfer, and the original stays as it is.', { sizes: '(max-width: 700px) 92vw, 500px', cls: 'sheet' })}
    </div>
  </div>
  <div class="part">
    <h3>Put your other computers to work</h3>
    <p>Join another Linux computer or Mac, and pick where each session runs. They all show in the same Inbox. Claude Code, Codex and Muse sessions can <a href="${features('move-a-session')}">move to another computer</a> later, with their unfinished work. <a href="${features('several-computers')}">Use several computers</a></p>
    ${shot('machine', 'New session: a row of agents to choose from, the project orbit-api, and a menu to run it on studio-linux or studio.', { cls: 'mist' })}
    <a class="btn" href="#install">Install Agent House</a>
  </div>`)}
${chapter('finished', 'Finished', `
  <h3>Say what’s wrong, on the line</h3>
  <p>Open the diff, click a line and write. The agent gets your comment with its place in the code.</p>
  ${shot('comment', 'The diff of src/router.ts, with a comment being written under a changed line: Skip this for people invited to a team. The button says Send to agent.')}
  ${terms([
    ['Checkouts', 'In a git project, each new session gets its own branch and folder, so agents don’t overwrite each other.', features('checkouts')],
    ['Files', 'Browse, upload, download, and open code, pictures and documents.', features('files-diff-and-preview')],
    ['Live preview', 'Open the session’s dev server on your phone, with the same sign-in.', features('files-diff-and-preview')],
  ])}
  <div class="part">
    <h3>Review a stack one layer at a time</h3>
    <p>Read pull requests that build on each other, with an AI reviewer if you want one. Send your notes to the agent that wrote the code, then look only at what changed. <a href="${features('review')}">How review works</a></p>
    ${shot('review', 'Review of a stack of three pull requests. The first, Cache the users query for 30 seconds, is open with its diff, two passing checks and a button to mark it reviewed.', { cls: 'mist' })}
  </div>`)}
${chapter('quiet', 'Quiet', `
  <h3>Leave in the middle of a sentence</h3>
  <p>Sessions run in <a href="https://github.com/tmux/tmux">tmux</a>, so closing the window stops nothing. Open one on another device and it’s as you left it, down to the message you were writing.</p>
  <div class="drafts">
    ${shot('draft', 'The message box on a computer, with an unfinished message: Can we keep the onboarding event names consistent with', { sizes: '(max-width: 860px) 92vw, 780px', only: true })}
    ${shot('draft-s', 'The same unfinished message on a phone, marked: Continued from Linux.', { sizes: '(max-width: 440px) 92vw, 393px', only: true })}
  </div>
  ${terms([
    ['History', 'Search every past session and resume it.', features('sessions')],
    ['Restarts', 'If the computer restarts, interrupted sessions come back by themselves.', features('continuity')],
    ['Notes', 'Write an idea down on any device, then hand it to an agent.', features('notes')],
    ['Themes', 'Dark, light and more, for each device.', features('appearance')],
    ['Keyboard', 'Work without touching the mouse.', doc('docs/keyboard.md')],
    ['Command line', 'Nearly everything has a command, for you and for your agents.', doc('docs/cli.md')],
  ])}`)}


<section class="own wrap" id="different">
  <h2>How this differs</h2>
  <p>There are good tools in this wave, and some may fit you better. <a href="https://t3code.org/">T3 Code</a> is a polished control plane with desktop, web and phone clients. <a href="https://onorca.dev">Orca</a> is a full agent IDE with parallel worktrees, coordinator agents and mobile companions. <a href="https://herdr.dev">Herdr</a> keeps agents running across your machines, lets them run helpers, and lets your agent reshape the app itself.</p>
  <p>We share a lot of ground: agents you already subscribe to, parallel sessions, phone access, worktrees and diffs in varying forms. None of that is unique here. <a href="https://getnadir.com/">Nadir</a> is a different category again: it routes each task to a cheaper model, which can sit beside any of these.</p>
  <p>Agent House is the take shaped by how its author develops at Meta: a Space per project, a Chief that escalates decisions, and your phone as the place you make them. Checked against their homepages on Jan 1, 2027.</p>
  <ol>
    <li><b>Spaces and a Chief</b><span>Sessions for a project share instructions, memory, files and tasks. The Chief is a normal session you instruct, and how much it decides alone is up to those instructions.</span></li>
    <li><b>Mail you can read</b><span>Sessions message each other across models and machines, and you see who said what. Underneath, every session is a real tmux session you can attach to.</span></li>
    <li><b>Yours, end to end</b><span>Self-hosted on your computer, reached over your own Tailscale network, signed in with a passkey. No Agent House account, no analytics. Native iPhone and iPad, plus any browser.</span></li>
  </ol>
</section>

<section class="own wrap" id="how">
  <h2>Your computer runs the show</h2>
  <p>Agent House runs there, with no account and no analytics. Your sessions, code and files stay on your own computers. Your agents still talk to their own providers.</p>
  <ol>
    <li><b>Your devices</b><span>Each one signs in with a passkey or a key of its own.</span></li>
    <li><b>Your private network</b><span>They connect over your own <a href="https://tailscale.com">Tailscale</a> network. Nothing is open to the internet.</span></li>
    <li><b>Your computer</b><span>Agent House listens only here. Signing in is as powerful as having a shell on it. <a href="${doc('SECURITY.md')}">Security</a></span></li>
  </ol>
</section>

<section class="install" id="install">
  <div class="wrap">
    <h2>Install Agent House</h2>
    <p class="need">You need a Linux computer or a Mac that stays on, with git, tmux, curl, a C compiler, Node 23.6+ and pnpm 11+. <a href="${doc('docs/install.md#1-get-the-tools')}">How to get them</a></p>
    <p>A home server or Mac mini is ideal; your laptop can stay closed. Conversations use your existing subscriptions. API keys are only for optional features such as Side chat, the AI reviewer and speech.</p>
    <div class="code"><button type="button" class="copy" data-copy="cmd">Copy</button><pre id="cmd" tabindex="0" role="group" aria-label="Install commands"><code>${esc(INSTALL)}</code></pre></div>
    <div class="steps">
      <div>
        <h3>On your computer</h3>
        <p>Setup says what it will change and asks first. It builds Agent House, connects it to Claude Code and Codex, and sets up Tailscale for your other devices. It ends with a code. Open <code>localhost:7681</code> and enter it.</p>
      </div>
      <div>
        <h3>On your phone</h3>
        <p>Install <a href="https://tailscale.com/download">Tailscale</a> and sign in with the same account. Then get the app, or open the address setup gave you in a browser. Run <code>ah auth code</code> for a new code.</p>
      </div>
    </div>
    <details class="prompt">
      <summary>Or have your coding agent install it</summary>
      <p>Paste this into Claude Code, Codex or another agent. It checks with you before it changes anything.</p>
      <div class="code"><button type="button" class="copy" data-copy="ask-agent">Copy</button><pre id="ask-agent" tabindex="0" role="group" aria-label="Prompt for your coding agent"><code>${esc(PROMPT)}</code></pre></div>
    </details>
    <p>Something missing? <code>ah doctor</code> says what, and how to fix it. <a href="${doc('docs/install.md')}">Read the install guide</a></p>
  </div>
</section>

<section class="faq wrap">
  <h2>Before you install</h2>
  <div>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>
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

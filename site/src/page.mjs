// The landing page's content. build.mjs renders it to dist/index.html with the CSS and JS inlined.
// Plain functions returning HTML; `shot`, `clip` and `logo` come from build.mjs.

export const URL_BASE = 'https://ealush.com/agent-house/';
export const REPO = 'https://github.com/ealush/agent-house';
export const APP_STORE = 'https://apps.apple.com/app/agenthouse/id6834570872';
const doc = (path) => `${REPO}/blob/main/${path}`;
const features = (id) => doc(`docs/features.md#${id}`);

export const TITLE = 'Agent House: a home for your coding agents';
export const DESCRIPTION =
  'Run Claude Code, Codex and 14 more coding agents on your own computer. See them all in one Inbox and answer from your phone, tablet or desk. Free and open source.';

/** The house's sixteen windows, row by row: [logo, name, light]. */
const RESIDENTS = [
  ['gemini', 'Gemini', 'on'], ['cursor', 'Cursor', 'off'], ['copilot', 'Copilot', 'on'], ['kimi', 'Kimi', 'off'],
  ['opencode', 'opencode', 'on'], ['claude', 'Claude Code', 'needs'], ['openai', 'Codex', 'on'], ['goose', 'Goose', 'on'],
  ['grok', 'Grok', 'off'], ['meta', 'Muse', 'on'], ['hermes', 'Hermes', 'on'], ['factory', 'Droid', 'off'],
  ['vibe', 'Mistral Vibe', 'on'], ['pi', 'pi', 'on'], ['crush', 'Crush', 'off'], ['qwen', 'Qwen Code', 'on'],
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
  ['usage', 'Usage', 'Know what it costs', 'Tokens and estimated cost by model, provider and day, and how close you are to your limits.', 'usage', 'What usage counts'],
  ['notes', 'Notes', 'Think before you ask', 'Markdown notes that sync between your devices. Write an idea down, then hand it to an agent.', 'notes', 'How notes work'],
];
const DESK_ALT = {
  chat: 'A chat with an agent. It added analytics events, ran the tests and shows the result: 3 events, 8 tests passed, 2 files.',
  tiles: 'A split window: a Claude Code chat on the left, a Codex chat and a shell with passing tests on the right.',
  preview: 'A chat with an agent beside a live preview of the welcome page it is building.',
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
  ['Which agents work?', `${RESIDENTS.map(([, name]) => name).join(', ')}, any shell, and <a href="${doc('docs/agents.md#add-your-own')}">any other command-line agent you add</a>. All have a terminal view, and all but Crush and Qwen Code have a chat view too.`],
  ['Will my iPhone tell me when an agent needs me?', `Yes. For alerts while it’s closed, add the web app to your Home Screen. The App Store app can alert you only while it’s open, because there is no Agent House server to send them through. <a href="${doc('docs/apps.md#notifications')}">Which client does what</a>`],
  ['What if my computer restarts?', 'Agent House starts again, and interrupted sessions come back by themselves.'],
];

const apple = `<a class="store" href="${APP_STORE}"><img src="assets/app-store.svg" width="150" height="50" alt="Download on the App Store"></a>`;
const github = `<svg class="gh" viewBox="0 0 16 16" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.72 1.22 1.88.87 2.34.66.07-.52.28-.87.5-1.07-1.77-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.19c0 .21.15.46.55.38A8 8 0 0 0 8 0"/></svg>`;
const mark = `<svg class="mark" viewBox="0 0 1024 1024" width="34" height="34" aria-hidden="true"><rect width="1024" height="1024" rx="224" fill="#d81b60"/><path d="M268 492 512 248 756 492M404 548v228M620 548v228" fill="none" stroke="#fff" stroke-width="84" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** The house: the logo's roof over a front with sixteen windows. */
const house = (logo) => `
<div class="house">
  <svg class="front" viewBox="0 0 640 880" aria-hidden="true">
    <defs>
      <linearGradient id="wall" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a1742"/><stop offset="1" stop-color="#260b27"/></linearGradient>
      <linearGradient id="door" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe7bd"/><stop offset="1" stop-color="#ffb877"/></linearGradient>
      <radialGradient id="spill" cx=".5" cy="0" r="1"><stop offset="0" stop-color="#ffcf94" stop-opacity=".55"/><stop offset="1" stop-color="#ffcf94" stop-opacity="0"/></radialGradient>
    </defs>
    <path d="M452 96h62v150h-62z" fill="#33102f"/><path d="M444 84h78v22h-78z" fill="#5a1d4e"/>
    <path d="M66 330 320 104 574 330V880H66z" fill="url(#wall)"/>
    <path d="M66 330 320 104 344 126 118 330V880H66z" fill="#fff" opacity=".05"/>
    <path d="M66 344 320 118 574 344v30L320 148 66 374z" fill="#14040f" opacity=".35"/>
    <path d="M34 338 320 84 606 338" fill="none" stroke="#fff3ef" stroke-width="44" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M34 350 320 96 606 350" fill="none" stroke="#f3b7c4" stroke-width="20" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>
    <circle cx="320" cy="246" r="42" fill="#260b27"/><circle cx="320" cy="246" r="35" fill="url(#door)"/><path d="M320 211v70M285 246h70" stroke="#4a1742" stroke-width="6"/>
    <path d="M200 880c10-34 56-52 120-52s110 18 120 52z" fill="url(#spill)"/>
    <path d="M274 880v-86a46 46 0 0 1 92 0v86z" fill="#1c0719"/><path d="M282 880v-86a38 38 0 0 1 76 0v86z" fill="url(#door)"/><path d="M320 756v124" stroke="#a3124a" stroke-width="5"/><circle cx="331" cy="826" r="5" fill="#a3124a"/>
  </svg>
  <ul class="rooms" aria-label="Agents that live here">${RESIDENTS.map(([id, name, light]) => `<li class="${light}" data-room="${id}"><span class="glass">${logo(id)}<b>${name}</b></span></li>`).join('')}</ul>
</div>`;

const hills = `<svg class="hills" viewBox="0 0 1440 220" preserveAspectRatio="none" aria-hidden="true"><path d="M0 96C180 40 330 60 520 92s380 34 560-14 270-40 360-20v162H0z" fill="#5c1642" opacity=".75"/><path d="M0 150c220-50 420-34 640-8s470 26 800-28v106H0z" fill="#34102f"/><path d="M0 190c300-26 520-22 760-6s460 10 680-14v50H0z" fill="#17131f"/></svg>`;

/** The same house by day, with a private lane from your devices to its gate. */
const lane = `<svg class="lane" viewBox="0 0 1160 380" aria-hidden="true">
  <circle cx="640" cy="66" r="34" fill="#fff4cf"/>
  <g fill="#fff"><path d="M300 88a22 22 0 0 1 6-43 34 34 0 0 1 65-6 26 26 0 0 1 28 49z"/><path d="M742 124a16 16 0 0 1 5-31 25 25 0 0 1 47-5 19 19 0 0 1 21 36z" opacity=".8"/></g>
  <path d="M-1400 330c400-90 800 40 1240-30 200-90 420-76 640-34s520 30 840-58c300-60 800 60 1240 20v160H-1400z" fill="#a8d9b9"/>
  <path d="M-1400 350c400 30 900 10 1240-6 280-60 540-40 760-18s480 2 720-56c300-20 800 50 1240 40v80H-1400z" fill="#7cc39a"/>
  <path d="M210 338c120-34 210 20 340 12s220-42 372-26l28 0c-140 0-240 40-396 52S330 352 236 366z" fill="#fff3df"/>
  <g><rect x="28" y="172" width="196" height="132" rx="13" fill="#10222e"/><rect x="37" y="181" width="178" height="114" rx="6" fill="#fff"/><path d="M12 304h228l-10 16H22z" fill="#1d3a4b"/><rect x="48" y="192" width="40" height="7" rx="3.5" fill="#0f2c3d"/><rect x="48" y="208" width="156" height="38" rx="8" fill="#ffdce6"/><rect x="57" y="216" width="62" height="6" rx="3" fill="#0f2c3d"/><rect x="57" y="229" width="34" height="10" rx="5" fill="#d81b60"/><path d="M48 258h110M48 272h84" stroke="#bcd3df" stroke-width="7" stroke-linecap="round"/></g>
  <g><rect x="196" y="212" width="72" height="134" rx="15" fill="#10222e"/><rect x="202" y="218" width="60" height="122" rx="10" fill="#fff"/><rect x="209" y="231" width="46" height="46" rx="8" fill="#ffdce6"/><rect x="215" y="260" width="34" height="10" rx="5" fill="#d81b60"/><path d="M212 290h38M212 303h28" stroke="#bcd3df" stroke-width="6" stroke-linecap="round"/></g>
  <g stroke="#fff" stroke-width="9" stroke-linecap="round"><path d="M424 312v-46M448 316v-46M472 319v-46M496 321v-46M664 316v-46M688 313v-46M712 310v-46M736 307v-46"/><path d="M412 284l94 12M654 291l94-10" stroke-width="7"/></g>
  <path d="M522 330V214a58 58 0 0 1 116 0v116" fill="none" stroke="#fff" stroke-width="16"/><path d="M536 330V216a44 44 0 0 1 88 0v114z" fill="#0f2c3d" opacity=".16"/>
  <rect x="556" y="240" width="48" height="42" rx="10" fill="#d81b60"/><path d="M567 242v-12a13 13 0 0 1 26 0v12" fill="none" stroke="#d81b60" stroke-width="8"/><circle cx="580" cy="258" r="5" fill="#fff"/><path d="M580 260v10" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
  <g><path d="M1048 74h26v56h-26z" fill="#e9b9b3"/><path d="M884 168 1000 66l116 102v164H884z" fill="#fff6f2"/><path d="M1000 66l116 102v164h-54V120z" fill="#f3d9d6"/><path d="M866 172 1000 54l134 118" fill="none" stroke="#d81b60" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><g fill="#0f2c3d"><rect x="908" y="178" width="38" height="34" rx="5"/><rect x="981" y="178" width="38" height="34" rx="5"/><rect x="1054" y="178" width="38" height="34" rx="5"/><rect x="908" y="230" width="38" height="34" rx="5"/><rect x="1054" y="230" width="38" height="34" rx="5"/></g><path d="M914 200l20-18M987 200l20-18M1060 200l20-18M914 252l20-18M1060 252l20-18" stroke="#9fd0e6" stroke-width="5" stroke-linecap="round"/><circle cx="1000" cy="128" r="14" fill="#0f2c3d"/><path d="M976 332v-66a24 24 0 0 1 48 0v66z" fill="#d81b60"/><circle cx="1014" cy="298" r="3.5" fill="#fff"/></g>
  <g fill="#4fa57a"><circle cx="848" cy="318" r="24"/><circle cx="872" cy="326" r="18"/><circle cx="1136" cy="316" r="26"/><circle cx="1112" cy="328" r="16"/></g>
</svg>`;

/** Dusk again, over the footer. */
const evening = `<div class="evening" aria-hidden="true"><svg viewBox="0 0 1440 460" preserveAspectRatio="xMidYMax slice"><path d="M0 300C260 220 470 250 700 288s470 20 740-50v222H0z" fill="#8b1a55"/><path d="M0 372c280-60 520-36 760-10s460 14 680-44v142H0z" fill="#4b1244"/><g><path d="M1042 190h16v44h-16z" fill="#33102f"/><path d="M934 260 1006 196l72 64v104H934z" fill="#33102f"/><path d="M922 262 1006 188l84 74" fill="none" stroke="#fff3ef" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/><g fill="#ffd8a0"><rect x="950" y="268" width="22" height="20" rx="3"/><rect x="995" y="268" width="22" height="20" rx="3"/><rect x="1040" y="268" width="22" height="20" rx="3"/><rect x="950" y="300" width="22" height="20" rx="3"/><rect x="1040" y="300" width="22" height="20" rx="3"/><path d="M992 366v-44a14 14 0 0 1 28 0v44z"/></g></g><g fill="#33102f"><path d="M330 330v-44l30-26 30 26v48z"/><path d="M404 340v-30l22-19 22 19v32z"/></g><g fill="#ffd8a0"><rect x="352" y="294" width="16" height="15" rx="2"/><rect x="419" y="316" width="12" height="11" rx="2"/></g><path d="M0 424c320-34 560-18 800-6s430 2 640-18v60H0z" fill="#260d30"/></svg></div>`;

const entry = (time, title, body, extra = '') => `<header class="entry ${extra}"><p class="time">${time}</p><div><h3>${title}</h3>${body}</div></header>`;

export function page({ shot, clip, logo }) {
  return `
<a class="skip" href="#main">Skip to content</a>
<header>
  <nav class="top" aria-label="Main">
    <a class="brand" href="${URL_BASE}" aria-label="Agent House, home">${mark}<span>Agent House</span></a>
    <div class="links"><a href="#night">Tour</a><a href="#all">Features</a><a href="#install">Install</a><a href="${doc('docs/README.md')}">Docs</a></div>
    <a class="ghlink" href="${REPO}">${github}<span>GitHub</span></a>
  </nav>
</header>

<main id="main">
<div class="dusk">
  <div class="hero">
    <div class="say">
      <h1>A home for your coding agents</h1>
      <p class="lead">Run Claude Code, Codex and 14 more on your own computer. See them all in one Inbox, and answer from your phone, tablet or desk.</p>
      <p class="go"><a class="btn" href="#install">Install it</a>${apple}</p>
      <p class="fine">Free and open source. Runs on Linux and Mac.</p>
    </div>
    ${house(logo)}
    <section class="ask" id="ask" aria-label="Try it: answer an agent">
      <p class="count"><b id="ask-count">Needs you</b> <span id="ask-n">1 of 3</span></p>
      <div id="ask-card" aria-live="polite">
        <p class="who">${logo('claude')}<b>Rotate API keys</b><span>Claude Code</span></p>
        <p class="what">Wants to run a command</p>
        <p class="cmd"><code>$ ./keys/rotate.sh</code></p>
        <p class="acts"><button type="button" class="yes">Yes</button><button type="button">No</button></p>
      </div>
    </section>
  </div>
  ${hills}
</div>

<section class="night" id="night">
  <div class="wrap">
    <div class="intro">
      <h2>One night at the house</h2>
      <p>Coding agents work for minutes or hours, then stop to ask you something. Here is what Agent House does with that, from dinner to breakfast.</p>
    </div>

    <article>
      ${entry('6:10 PM', 'Hand out the work', `<p>Tell one agent, your <a href="${features('chief-of-staff')}">Chief of Staff</a>, what you want. It starts the others, gives each its part and passes their results along. Here, Claude Code and Codex share a job on two computers.</p>`)}
      ${clip('chief', 'You ask the Chief of Staff to ship saved searches. It starts three sessions: Claude Code and Codex on one computer, and Claude Code on another. One reports that the API is ready, and the Chief tells the next one to start.')}
      <ul class="facts">
        <li><b>Spaces</b> keep a project’s sessions together, with shared instructions, memory and files.</li>
        <li><b>Sessions talk to each other</b>, whatever agent each one runs. You always see who said what.</li>
        <li><b>Nobody collides.</b> In a git project, each session gets its own branch and folder.</li>
      </ul>
    </article>

    <article class="bed">
      <div>
        ${entry('11:40 PM', 'Answer from bed', '<p>An agent needs you, so your phone tells you. You see the exact command or question, with buttons. Two taps and it carries on.</p><p>If the agent has already moved on, nothing is typed.</p>', 'stack')}
        ${more(features('inbox'), 'How the Inbox works')}
      </div>
      <div class="lamp">${clip('answer', 'On a phone: answering an agent’s two questions, then allowing another agent’s command. The count of sessions that need you drops from three to one.', 'phone')}</div>
    </article>

    <article class="side">
      <div>
        ${entry('2:30 AM', 'Jobs start without you', '<p>Run agents every night, after another job, or when a session finishes. A job can stop and wait for your go-ahead before the part that matters.</p>', 'stack')}
        ${more(features('jobs'), 'What jobs can do')}
      </div>
      ${shot('jobs', 'Jobs: one waits for a decision, Deploy orbit-web to staging, with the buttons Go ahead and Stop here. Below it are the scheduled jobs.', { sizes: '(max-width: 900px) 92vw, 760px' })}
    </article>

    <article>
      ${entry('4:05 AM', 'Hit a limit, keep going', `<p>Out of tokens? Agent House can <a href="${features('recovery')}">wait for the limit to reset</a> and continue by itself. Or you take the conversation elsewhere.</p>`)}
      <div class="pair">
        <figure>${shot('continue', 'Continue in Codex: what carries over from the Claude Code conversation, with a choice of model and effort.', { bare: true, sizes: '(max-width: 900px) 92vw, 560px' })}<figcaption><b>To another agent.</b> Go from Claude Code to Codex, or between most others. The original stays as it was. ${more(features('continue-in-another-agent'), 'Switch agents')}</figcaption></figure>
        <figure>${shot('machine', 'New session: a row of agents, a project, and a menu to pick which of two computers it runs on.', { bare: true, sizes: '(max-width: 900px) 92vw, 560px' })}<figcaption><b>To another computer.</b> Join your other machines and see them all in one Inbox. Pick where a session runs. Claude Code, Codex and Muse sessions can move later, too. ${more(features('several-computers'), 'Use several computers')}</figcaption></figure>
      </div>
    </article>
  </div>
</section>

<div class="dawn" aria-hidden="true"><svg viewBox="0 0 1440 520" preserveAspectRatio="xMidYMax slice"><circle cx="1010" cy="400" r="104" fill="#fff1dc"/><path d="M0 372c210-70 400-52 610-10s480 40 830-46v204H0z" fill="#ef9fa0"/><path d="M0 430c260-54 480-30 720-4s470 16 720-40v134H0z" fill="#f8c4b9"/><path d="M0 486c320-34 560-20 800-6s430 4 640-18v58H0z" fill="#fff6f2"/><g fill="#c9727f"><path d="M250 366v-44l26-24 26 24v44z"/><path d="M1190 340v-36l22-20 22 20v32z"/><path d="M322 368v-30l18-17 18 17v31z"/></g></svg></div>

<section class="day">
  <div class="wrap">
    <article>
      ${entry('7:00 AM', 'Wake up to finished work', `<p>Review pull requests that build on each other, one layer at a time, with an AI reviewer if you want one. Send your notes to the agent that wrote the code, then look at only what it changed.</p>`)}
      ${shot('review', 'Review: a stack of three pull requests beside the diff of the first one, with a button to mark it reviewed.')}
      <p class="under">Merging goes through only if the code is still what you reviewed. ${more(features('review'), 'How review works')}</p>
    </article>

    <article id="desk">
      ${entry('9:30 AM', 'Then sit down at your desk', '<p>The same sessions are waiting, with more room.</p>')}
      <div class="tabs" role="tablist" aria-label="What the window can show">${DESK.map(([id, tab], i) => `<button type="button" role="tab" id="tab-${id}" aria-controls="pane-${id}" aria-selected="${i === 0}"${i ? ' tabindex="-1"' : ''}>${tab}</button>`).join('')}</div>
      ${DESK.map(([id, , title, text, link, about], i) => `<div class="pane" role="tabpanel" id="pane-${id}" aria-labelledby="tab-${id}"${i ? ' data-off' : ''}>
        ${id === 'chat' ? clip('chat', DESK_ALT.chat) : shot(id, DESK_ALT[id])}
        <p class="under"><b>${title}.</b> ${text} ${more(features(link), about)}</p></div>`).join('')}
    </article>
  </div>
</section>

<section class="screens">
  <div class="wrap">
    <div class="intro"><h2>On every screen you own</h2><p>Open a session on another device and carry on where you were, down to the half-written message.</p></div>
    <div class="family">
      ${shot('mac', 'The Mac app: a review of a payments change, with two findings and a button to fix them.', { sizes: '(max-width: 900px) 92vw, 840px', cls: 'mac' })}
      ${shot('ipad', 'The iPad app, with the same review open.', { sizes: '(max-width: 900px) 50vw, 440px', cls: 'ipad' })}
      ${shot('iphone', 'The iPhone app’s Inbox, with a decision to make: Deploy orbit-web to staging?', { sizes: '(max-width: 900px) 30vw, 230px', cls: 'iphone' })}
    </div>
    <ul class="get">
      <li><b>iPhone and iPad</b><span>A native app, behind Face ID or Touch ID. iOS 26 or later.</span>${apple}</li>
      <li><b>Mac</b><span>A native app with panes and shortcuts. It can run the host too. You build it with Xcode, for now.</span>${more(doc('docs/install.md#the-mac-app'), 'Build the Mac app')}</li>
      <li><b>Any browser</b><span>The whole of Agent House. Add it to your Home Screen for alerts.</span>${more(doc('docs/install.md#any-browser'), 'Use it in a browser')}</li>
      <li><b>Terminal</b><span>Everything has a command, for you and for your agents.</span>${more(doc('docs/cli.md'), 'See the CLI')}</li>
    </ul>
  </div>
</section>

<section class="own">
  <div class="wrap">
    <div class="intro"><h2>It’s your house</h2><p>There is no Agent House account, no cloud and no tracking. Your sessions, code and files stay on your own computers.</p></div>
    ${lane}
    <div class="ground"><ol class="path">
      <li><b>Your devices</b><span>Phone, tablet, laptop. Each one signs in with a passkey or a key of its own.</span></li>
      <li><b>Your private network</b><span>They connect over your own <a href="https://tailscale.com">Tailscale</a> network. Nothing is open to the internet.</span></li>
      <li><b>Your computer</b><span>Agent House listens only there. Your agents run in <a href="https://github.com/tmux/tmux">tmux</a>, so they keep going if the connection drops, the laptop closes or Agent House restarts.</span></li>
    </ol>
    <p class="under">Signing in is as powerful as having a shell on that computer, so it takes both your Tailscale identity and your key. Your agents still talk to their own providers. ${more(doc('SECURITY.md'), 'Security')} ${more(doc('PRIVACY.md'), 'Privacy')}</p></div>
  </div>
</section>

<section class="all" id="all">
  <div class="wrap">
    <div class="intro"><h2>Everything in the house</h2></div>
    <div class="cols">${ALL.map(([h, items]) => `<div><h3>${h}</h3><ul>${items.map(([n, t, l]) => `<li><a href="${l ? features(l) : doc('docs/keyboard.md')}">${n}</a><span>${t}</span></li>`).join('')}</ul></div>`).join('')}</div>
  </div>
</section>

<section class="install" id="install">
  <div class="wrap">
    <div class="intro"><h2>Move in</h2><p>You need a Linux computer or a Mac that stays on, with git, tmux, curl, a C compiler, Node 23.6+ and pnpm 11+. <a href="${doc('docs/install.md#1-get-the-tools')}">How to get them</a></p></div>
    <h3>On your computer</h3>
    <div class="code"><button type="button" class="copy" data-copy="cmd">Copy</button><pre id="cmd" tabindex="0" role="group" aria-label="Install commands"><code>${esc(INSTALL)}</code></pre></div>
    <div class="steps">
      <div class="step">
        <p>Setup says what it will do and asks first. It builds Agent House, keeps it running, connects it to Claude Code and Codex, and sets up Tailscale for your other devices. It ends with a code. Open <code>localhost:7681</code> and enter it.</p>
      </div>
      <div class="step">
        <h3>On your phone</h3>
        <p>Install <a href="https://tailscale.com/download">Tailscale</a> and sign in with the same account. Then get the app, or open the address setup gave you in a browser. Run <code>ah auth code</code> for a new code.</p>
        ${apple}
      </div>
    </div>
    <details class="prompt">
      <summary>Or let your coding agent install it</summary>
      <p>Paste this into Claude Code, Codex or another agent. It checks with you before it changes anything.</p>
      <div class="code"><button type="button" class="copy" data-copy="ask-agent">Copy</button><pre id="ask-agent" tabindex="0" role="group" aria-label="Prompt for your coding agent"><code>${esc(PROMPT)}</code></pre></div>
    </details>
    <p class="under">Something missing? <code>ah doctor</code> says what, and how to fix it. ${more(doc('docs/install.md'), 'Read the install guide')}</p>
  </div>
</section>

<section class="faq">
  <div class="wrap">
    <h2>Good to know</h2>
    <div>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>
  </div>
</section>
</main>

${evening}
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

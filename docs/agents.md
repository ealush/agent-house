# Agents

Agent House runs the real command-line tools, with the accounts and settings you already have. Install an
agent and sign in to it as usual, and it appears in **New session**.

## Built in

| Agent | Command | Chat view | Checked whole |
|---|---|---|---|
| Claude Code | `claude` | yes | yes |
| Codex | `codex` | yes | yes |
| Gemini (Antigravity CLI) | `agy` | yes | yes |
| Cursor Agent | `cursor-agent` | yes | no |
| GitHub Copilot | `copilot` | yes | no |
| opencode | `opencode` | yes | no |
| Grok | `grok` | yes | yes |
| Muse | `muse` | yes | no |
| Hermes | `hermes` | yes | no |
| Kimi | `kimi` | yes | no |
| Goose | `goose session` | yes | no |
| Droid | `droid` | yes | no |
| Mistral Vibe | `vibe` | yes | no |
| pi | `pi` | yes | no |
| Crush | `crush` | terminal only | no |
| Qwen Code | `qwen` | terminal only | no |
| Shell | your shell | terminal only | – |

Every agent has its terminal. **Chat view** means Agent House can also read the agent's own transcript and
draw it as a conversation. All of them can resume an earlier conversation.

**Checked whole** means Agent House can tell that all of a request is on the screen: see
[Answering a request](#answering-a-request).

**Cursor and Grok.** On 30 November 2026 Cursor and the Grok command-line tool came under one name,
[Grok Build](https://grok.com/news/cursor-is-now-grok-build). The command is `grok`, from version 2 on;
`cursor-agent` is the older one, [which can be moved to it](https://docs.grok.com/build/whats-new). In
New session, **Grok** runs `grok` and **Cursor Agent** runs `cursor-agent`. Agent House was checked with
version 1 of `grok`, not yet with version 2. `grok --version` tells you which one you have.

An agent that isn't in the list is not on the `PATH` your shell has in a session. **Settings → Agents**
shows every agent, its version, and a switch for whether New session offers it.

## Answering a request

When an agent asks for a yes, its card has the answers the terminal shows, on every device you're signed in
on. That works for answers numbered from 1, for a list with a line such as "Enter to confirm" under it, and
for Grok's own dialogs. Most others, such as "Allow? (y/n)" or buttons side by side, have no answers on their
card: give them in the terminal.

Where the card has the answers, Agent House also checks that all of the request is on the screen. When it
can't tell, which is always so for an agent with a "no" under **Checked whole**, the card says "Part of this
may be missing. Read it in the terminal before you answer." The yes is still yours to give, but a Chief or
another session can't give it for you.

**Alerts with buttons.** In a browser, an alert for a request of Claude Code, Codex or Gemini has **Deny** and
**Approve**, unless part of the request may be missing; Approve opens the request. In the app, only an alert
that shows a whole one-line command of Claude Code has them. For any other, open the alert to answer.

## Hooks

```bash
ah hooks install      # Claude Code and Codex. Backs up both files first
ah hooks status
ah hooks uninstall
```

With hooks, Claude Code and Codex tell Agent House the moment they start, finish or need you, and what
they are asking. `ah setup` installs them. They are lines in `~/.claude/settings.json` and
`~/.codex/config.toml`.

Claude Code's hooks also tell a fingerprint of each command it asks permission for. With it, Agent House
can tell that all of a command is on the screen, and only then may another session or a script approve
it for you. Run `ah hooks install` again after an update that adds one (`ah hooks status` counts them);
until then those requests come to you.

Without hooks, Agent House works this out from the terminal and the transcript. That is good, but not
exact.

## Add your own

**Settings → Agents → Add an agent** takes any command.

For more control, list agents as `presets` in the [configuration](configuration.md#presets). Any program
can report its status:

```bash
~/code/ah/bin/ah-hook.js <preset> <working|waiting|done> [session-id]
```

To give an agent a chat view, someone has to write a transcript adapter. See
[Transcript adapters](gui-adapters.md).

## When an agent updates

A new version of an agent can change something Agent House relies on. When Claude Code, Codex, Gemini,
Grok or Muse updates, Agent House runs a short test with it in the background, which uses a little of your
quota. You're told only if something broke. To turn it off, set `"conformance": { "onUpdate": false }` in
the [configuration](configuration.md). Details: [Conformance](conformance.md).

## Rich replies

An agent can draw buttons, tables, checklists and small charts in the chat view. Tell it how in its
`AGENTS.md` or `CLAUDE.md`: [widgets](gui.md#widgets-generative-ui).

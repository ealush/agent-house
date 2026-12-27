# Agents

Agent House runs the real command-line tools, with the accounts and settings you already have. Install an
agent and sign in to it as usual, and it appears in **New session**.

## Built in

| Agent | Command | Chat view |
|---|---|---|
| Claude Code | `claude` | yes |
| Codex | `codex` | yes |
| Gemini (Antigravity CLI) | `agy` | yes |
| Cursor Agent | `cursor-agent` | yes |
| GitHub Copilot | `copilot` | yes |
| opencode | `opencode` | yes |
| Grok | `grok` | yes |
| Muse | `muse` | yes |
| Hermes | `hermes` | yes |
| Kimi | `kimi` | yes |
| Goose | `goose session` | yes |
| Droid | `droid` | yes |
| Mistral Vibe | `vibe` | yes |
| pi | `pi` | yes |
| Crush | `crush` | terminal only |
| Qwen Code | `qwen` | terminal only |
| Shell | your shell | terminal only |

Every agent has its terminal. **Chat view** means Agent House can also read the agent's own transcript and
draw it as a conversation. All of them can resume an earlier conversation.

An agent that isn't in the list is not on the `PATH` your shell has in a session. **Settings → Agents**
shows every agent, its version, and a switch for whether New session offers it.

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

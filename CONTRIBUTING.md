# Contributing

Bugs, ideas and pull requests are welcome.

- **Found a bug?** [Open an issue](https://github.com/ealush/agent-house/issues) with what you did, what
  happened, and the output of `ah doctor`.
- **Planning something big?** Open an issue first, so we can agree on it.
- **Found a security problem?** [Report it privately](SECURITY.md#reporting).

## Get it running

You need the [same tools as a host](docs/install.md#1-get-the-tools). [mise](https://mise.jdx.dev) installs
the right Node version and runs the tasks below.

```bash
git clone --single-branch https://github.com/ealush/agent-house.git
cd agent-house
mise trust && mise run setup      # or: pnpm install
```

`pnpm dev` starts the server on port 7681 and Vite for the page.

> [!IMPORTANT]
> If you already use Agent House on this computer, `pnpm dev` would share its sessions. Use the demo host
> instead. It has its own state, tmux and sample projects, and removes nothing of yours:

```bash
pnpm build
node apps/ios/scripts/demo/host.mjs --dir /tmp/ah-demo    # prints its port
node apps/ios/scripts/demo/code.mjs /tmp/ah-demo          # prints a code to sign in with
```

## What's where

| Folder | What it is |
|---|---|
| [`apps/server`](apps/server) | The server (`server/`), web app (`web/`), command line (`bin/`) and database (`prisma/`). TypeScript, run directly by Node |
| [`apps/ios`](apps/ios) | The iPhone, iPad and Mac app. Swift |
| [`packages/protocol`](packages/protocol) | The contract between the two, checked by both sides' tests |
| [`docs`](docs/README.md) | User guides, architecture and the product spec |

Read [Architecture](docs/architecture.md) before changing the server, and the app's
[ARCHITECTURE](apps/ios/docs/native/ARCHITECTURE.md) before changing the app.

## Check your change

| Command | What it checks |
|---|---|
| `mise run check` | everything this computer can run. It says what it skipped |
| `pnpm typecheck` · `pnpm test` | the server |
| `pnpm test:ui` | the web app, in Chromium |
| `mise run ios:test:core` | the app's shared code, on Linux or a Mac |
| `mise run ios:test` | the whole app, on a Mac |
| `mise run integration` | the app against a real server |

The tests use temporary folders and their own tmux. They don't touch your sessions.

## Send a pull request

1. Change one thing at a time. Split a big change into pull requests that build on each other.
2. Add a test that fails without your change.
3. Update the [spec](docs/spec/README.md) and the user guide if behavior changes.
4. Say what you ran and what it printed. Add a screenshot if it looks different.

[AGENTS.md](AGENTS.md) has the rules that don't bend, such as never listening on the network and never
breaking apps people already installed. They apply to people and to coding agents.

What you contribute is under the [MIT license](LICENSE), like the rest.

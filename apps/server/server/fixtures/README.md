# Terminal-screen fixtures

Every file here is listed in `../fixtures-manifest.json` with its agent, CLI
version, kind, size and the reader rows that consume it. No fixture carries
a credential, address or real home path; `../terminal-screens.test.ts`
checks both, by pattern only.

## Adding a screen

Capture only a disposable session driven with synthetic prompts, never a
real conversation. The script sanitizes paths, names and hosts to made-up
text of the same length, refuses anything credential-shaped instead of
rewriting it, and writes the fixture with its manifest entry:

```sh
node apps/server/scripts/capture-terminal-screen.mjs --synthetic \
  --tmux <disposable-pane> --tmux-socket <path-or-name> \
  --agent claude --cli-version 2.1.999 --kind question \
  --file question-dialog/claude-2.1.999-single-80x24.txt \
  --reader server/questionDialog.test.ts \
  --replace RealName=MadeUpNa
```

`--tmux-socket` names the disposable session's own tmux server (a path
for `-S`, a name for `-L`) and is required with `--tmux`, so a capture can
never come from the live server. The script also refuses this machine's
own hostname, username and git name, any real IPv4 address, and anything
credential-shaped broken over two rows.
`--from-file <raw-capture>` or `--stdin` take a screen captured elsewhere;
`--dry-run` prints the sanitized screen and entry and writes nothing. The
name carries the agent, the CLI version and the pane size. Then write the
reader row that consumes the screen, run that test file whole, and have a
second pair of eyes read the diff before it lands: the one real risk here
is a careless capture committing a name, path, host or token to a public
repo, however green the guard is.

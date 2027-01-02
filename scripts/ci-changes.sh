#!/usr/bin/env bash
# Which parts of the repository a pull request touches, for CI (.github/workflows/ci.yml):
# prints server, ios and relay, each =true|false (to $GITHUB_OUTPUT when set), and why.
#
#   scripts/ci-changes.sh <base>          # a pull request: what changed since its base (CI: HEAD^1, main as it's merged into)
#   scripts/ci-changes.sh                 # anything else (a push to main, a manual run): everything
#
# server: the server's own jobs (tests, browser, security). ios: the app's (Swift on Linux,
# the simulator and Mac Catalyst on macOS). relay: the relay's (apps/relay), a package of its
# own that neither of them needs. The app-against-server integration runs for
# either. A change to the contract (packages/protocol) or to anything both sides build with
# (the workspace, the CI itself) is all three. When unsure — no base, an unreadable diff — it's
# all of them: a missed check costs more than a long run.
set -euo pipefail
cd "$(dirname "$0")/.."
base=${1:-}
server=false ios=false relay=false
both() { server=true ios=true; }
out() {
  echo "server=$server ios=$ios relay=$relay"
  if [[ -n ${GITHUB_OUTPUT:-} ]]; then
    { echo "server=$server"; echo "ios=$ios"; echo "relay=$relay"; } >> "$GITHUB_OUTPUT"
  fi
}

if [[ -z $base ]] || ! files=$(git diff --name-only "$base"...HEAD 2>/dev/null); then
  echo "no base to compare with: checking everything"
  both
  relay=true
  out
  exit 0
fi
while IFS= read -r f; do
  [[ -z $f ]] && continue
  case $f in
    # The host's half of what the relay's own tests send through it.
    apps/server/server/pushRelay.ts|apps/server/server/pushBox.ts|apps/server/server/apns.ts) server=true; relay=true; why="server, read by the relay's tests: both" ;;
    apps/server/*) server=true; why="server" ;;
    apps/relay/*) relay=true; why="relay" ;;
    # What the server's own tests read of the app: the colors, the keys and the demo's GitHub both clients share.
    apps/ios/Sources/Domain/Theme.swift|apps/ios/Sources/Domain/BuiltinPalettes.swift|apps/ios/Sources/Platform/Style.swift|apps/ios/Sources/Keyboard/Commands.swift|apps/ios/scripts/demo/gh.mjs)
      both; why="app, read by the server's tests: both" ;;
    apps/ios/*) ios=true; why="app" ;;
    packages/protocol/*) both; relay=true; why="contract: everything" ;;
    bin/*) server=true; why="server (its root entry points)" ;;
    installer/*) why="installer (the contract job tests and packs it)" ;;
    .github/*|mise.toml|scripts/*|package.json|pnpm-lock.yaml|pnpm-workspace.yaml) both; relay=true; why="workspace: everything" ;;
    *) why="neither (docs)" ;;
  esac
  echo "  $f → $why"
done <<< "$files"
out

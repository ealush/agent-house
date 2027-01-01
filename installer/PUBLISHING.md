# Publishing the installer

One package, the one we tell people to run with `npx <name>`; the command it installs
is always `agenthouse`. The owner's name preference, in order:

1. `agenthouse`
2. `ahouse`
3. `ai-house`
4. `@ealush/agenthouse`, only if all three unscoped names fail

`agenthouse` is tried first despite the risk: npm refuses a new unscoped name that
differs from an existing one in punctuation only
(<https://blog.npmjs.org/post/168978377570/new-package-moniker-rules>), and
`agent-house` is taken, so npm may reject it as too similar. Only a publish attempt
settles whether it does. `ahouse` and `ai-house` (and their punctuation variants) are
unregistered, so they pass that rule, but npm's wider similarity check is undisclosed
and only an attempt settles those too. The scoped name cannot be refused that way,
which is why it is the last resort rather than the plan. There are no defensive
aliases: one name wins, the others are never published. Never publish with a stored
token.

A release is a tag. Installer version `X.Y.Z` installs the checkout at tag
`installer/vX.Y.Z`, so the tag is pushed before that version reaches npm.
`.github/workflows/publish-installer.yml` runs only on that tag, refuses a tag that
disagrees with `installer/package.json`, a name outside the preference list above, or
a tagged commit off `main`, and publishes through npm trusted publishing with
provenance.

## GitHub environment, once

Repository **Settings → Environments → New environment**: name it `npm`, then:

- **Required reviewers:** `ealush` (the owner). Every publish waits for that
  approval. Leave **Prevent self-review** off: the owner both pushes the tag and
  approves, and with it on a sole owner can never publish.
- **Deployment branches and tags:** selected tags only, pattern `installer/v*`.
- No secrets or variables in the environment. Trusted publishing needs none.

## First publish, by hand, trying names in order

npm only attaches a trusted publisher to a package that already exists, so the first
version is published by hand from a signed-in machine. Do this before merging the
change that puts the winning `npx <name>` in the install guide, so the guide never
points at a name that failed. From the installer branch checkout:

```bash
git tag installer/v0.1.0 && git push origin installer/v0.1.0
cd installer
npm login
npm whoami            # must say ealush
npm test
npm pack --dry-run
npm publish --access public --provenance=false
```

`--provenance=false` is required by hand: `publishConfig.provenance` is on for the
workflow, and provenance can only be generated from CI, so a local publish without
the override fails. The tag push also starts the publish workflow; it cannot succeed
yet (no trusted publisher, and the version is about to exist), so reject it at the
environment approval instead of approving it.

If npm refuses the name (for example `403 ... Package name too similar to existing
package agent-house`), nothing was published and no version was consumed. Rename
only `name` in `installer/package.json` to the next name in the preference order,
`ahouse`, then `ai-house`, then `@ealush/agenthouse`, and retry the same publish
command. Do not change the `bin` key: it stays `agenthouse` under every name, and
`npx <name>` runs the package's single bin.

When a name succeeds, that is the package. Before merging, rename the repository to
match it if it is not `agenthouse`: `name` in `installer/package.json`, `PACKAGE` in
`installer/lib/plan.js` (move the winning name to the front of `NAME_PREFERENCE`),
`installer/README.md`, and the `npx <name>` command in `docs/install.md`. Then merge.

## Trusted publisher, right after the first publish

On npmjs.com, for the winning package: **Settings → Trusted Publisher → GitHub
Actions**, fill in exactly:

| Field | Value |
|---|---|
| Organization or user | `ealush` |
| Repository | `agent-house` |
| Workflow filename | `publish-installer.yml` |
| Environment | `npm` |
| Allowed actions | allow `npm publish` (not stage-only) |

Then in the same settings choose **Require two-factor authentication and disallow
tokens**.

A new trusted publisher expires if its first publish does not succeed within
48 hours, so configure it only when the next release is ready to go: bump `version`
in `installer/package.json` (the first trusted release is `0.1.1`), merge, tag and
push `installer/v0.1.1`, then approve the `npm` environment deployment in GitHub
Actions. That run publishes with provenance and validates the trusted publisher.

## Later versions

1. Bump `version` in `installer/package.json` (and `PNPM_VERSION` in
   `installer/lib/plan.js` if pnpm moved; CI must have run the workspace on it).
2. Merge to `main`.
3. Tag the merged commit `installer/v<version>` and push the tag.
4. Approve the `npm` environment deployment. The workflow checks tag = version,
   runs the installer tests, and publishes with provenance; no `NPM_TOKEN` secret
   exists or is needed.

If a publish fails after the tag is pushed, fix forward with a new version: a tag
and an npm version are both immutable once used. A refused bootstrap name is the one
exception above: nothing was published, so the same version retries under the next
name.

# Publishing the installer

One package: `@ealush/agenthouse`, the one we tell people (`npx @ealush/agenthouse`;
the command it installs is `agenthouse`). Scoped because npm refuses a new unscoped
name that differs from an existing one in punctuation only, and `agent-house` is
taken, so unscoped `agenthouse` can never be published
(<https://blog.npmjs.org/post/168978377570/new-package-moniker-rules>). The unscoped
alternatives (`ai-house`, `ahouse`) name the product wrongly and would still face
npm's similarity check; there are no defensive aliases, so there is one publish
surface to protect. Never publish with a stored token.

A release is a tag. Installer version `X.Y.Z` installs the checkout at tag
`installer/vX.Y.Z`, so the tag is pushed before that version reaches npm, from the
merged commit it names. `.github/workflows/publish-installer.yml` runs only on that
tag, refuses a tag that disagrees with `installer/package.json` or points off
`main`, and publishes through npm trusted publishing with provenance.

## GitHub environment, once

Repository **Settings → Environments → New environment**: name it `npm`, then:

- **Required reviewers:** `ealush` (the owner). Every publish waits for that
  approval. Leave **Prevent self-review** off: the owner both pushes the tag and
  approves, and with it on a sole owner can never publish.
- **Deployment branches and tags:** selected tags only, pattern `installer/v*`.
- No secrets or variables in the environment. Trusted publishing needs none.

## First publish, by hand, then trusted

npm only attaches a trusted publisher to a package that already exists, so the first
version is published by hand from a signed-in machine, in one sitting with the merge
that puts `npx @ealush/agenthouse` in the install guide:

```bash
git checkout main && git pull --ff-only
git tag installer/v0.1.0 && git push origin installer/v0.1.0
cd installer
npm login
npm whoami            # must say ealush: the scope is that username
npm test
npm pack --dry-run
npm publish --access public --provenance=false
```

`--provenance=false` is required by hand: `publishConfig.provenance` is on for the
workflow, and provenance can only be generated from CI, so a local publish without
the override fails. The tag push also starts the publish workflow; it cannot succeed
yet (no trusted publisher, and the version is about to exist), so reject it at the
environment approval instead of approving it.

Right after, on npmjs.com for `@ealush/agenthouse`: **Settings → Trusted Publisher →
GitHub Actions**, fill in exactly:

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
and an npm version are both immutable once used.

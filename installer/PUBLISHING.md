# Publishing the installer

Packages: `agenthouse` (the one we tell people), plus defensive aliases
`ai-house` and `ahouse`. Same installer, renamed at publish time by
`.github/workflows/publish-installer.yml`. Never publish with a stored token.

## First publish, once per package name

npm only attaches a trusted publisher to a package that already exists, so the
first version of each name is published by hand from a signed-in machine:

```bash
cd installer
npm login
npm whoami
npm test
npm pack --dry-run
npm publish --access public
```

For `ai-house` and `ahouse`, first set `name` and the `bin` key in
`package.json` to that name, publish, then restore `agenthouse`. Do not commit
the alias rename.

## Trusted publisher, right after the first publish

On npmjs.com, for each package: **Settings → Trusted Publisher → GitHub
Actions**, fill in exactly:

| Field | Value |
|---|---|
| Organization or user | `ealush` |
| Repository | `agent-house` |
| Workflow filename | `publish-installer.yml` |
| Environment | `npm` |
| Allowed actions | allow `npm publish` (not stage-only) |

Then in the same settings choose **Require two-factor authentication and
disallow tokens**.

A new trusted publisher expires if its first publish does not succeed within
48 hours, so configure it only when ready to run the workflow: bump
`version` in `installer/package.json`, merge, then GitHub → Actions →
**Publish installer to npm** → Run workflow → pick the package. The `npm`
environment can require reviewer approval in GitHub repository settings.

## Later versions

Bump `version`, merge, run the workflow once per package name. Provenance is
attached by the workflow; no `NPM_TOKEN` secret exists or is needed.

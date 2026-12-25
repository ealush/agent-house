# App Store auto-release, every three days

`.github/workflows/app-store-release.yml` runs every six hours and calls
`apps/ios/scripts/app-store-release.mjs`. Nobody signs in and no
two-factor code is involved: the script talks to the App Store Connect
API with an API key.

The workflow runs from `main` only. It starts disarmed. Every six hours it
checks the iOS version in `apps/ios/project.yml` against App Store Connect.

1. A submitted or live repository version needs a patch bump. The workflow
   commits just that bump, including when the previous push failed.
2. Another version in review means wait. A rejection, compliance issue or
   ambiguous state stops the run for investigation.
3. New submissions and retries wait three days from the latest iOS
   app-version submission. Missing relationship data or unresolvable
   history stops the run.
4. A new release uses the latest eligible, processed, unexpired iOS build
   from a successful non-PR Xcode Cloud run on `refs/heads/main`. The
   workflow sets automatic release on approval, cancels any planned phased
   rollout, checks processed iPhone and iPad screenshots, and writes
   What's New from `apps/ios` commit subjects. Availability stays unchanged.
5. The workflow verifies the attached build and single review item, submits
   the version and checks Apple's submission date before writing the bump.

## Recovery

The workflow records fingerprints of the version, build and review submission
IDs in Git notes at `refs/notes/ah-app-store` on `origin`. The note key is the
Git blob ID of the marketing version string. This uses the checkout's existing
write permission and leaves the branch history unchanged. Leave this ref in
place between runs. A real local run also writes notes to `origin`.

A retry with a staged review item keeps the selected build and listing, even
if Xcode Cloud has finished a newer build. If Apple already accepted the
request, the next run only repairs the bump. A matching version number alone
doesn't authorize taking over a draft.

If a run stops between Apple creating a version and Git saving its receipt,
or the draft changes outside the workflow, inspect App Store Connect before
continuing. A manual draft, grouped submission, or missing receipt needs
human review. Finish the intended submission manually if appropriate, then
rerun to pick up the bump. Resolve rejections with Apple before resuming.
`force` only bypasses the time interval.

## One-time setup (Evyatar)

1. Generate a new API key: App Store Connect, Users and Access,
   Integrations, App Store Connect API, generate a key with the
   **App Manager** role. Download the `.p8` file; Apple shows it once.
2. Add three repository secrets in GitHub (Settings, Secrets and
   variables, Actions), or from a Mac with the `gh` CLI:

   ```sh
   gh secret set ASC_KEY_ID --repo ealush/agent-house
   gh secret set ASC_ISSUER_ID --repo ealush/agent-house
   base64 -i AuthKey_XXXXXXXXXX.p8 | gh secret set ASC_KEY_P8 --repo ealush/agent-house
   ```

   The key ID is in the `.p8` file name, the issuer ID is shown above
   the key list in App Store Connect. The key never goes in git.
   `ASC_KEY_P8` is base64-encoded because `mac-release.yml` already
   stores it that way; the release script accepts either form.
3. Run the workflow once by hand (Actions, app-store-release, Run
   workflow) from main with dry run on. Check the repository version,
   Apple state, last app-version submission date and decision. For a
   repository version already in review, expect a bump preview only.
4. Enable it: set the repository variable `AH_AUTO_RELEASE` to `1`
   (Settings, Secrets and variables, Actions, Variables). Until then
   scheduled runs skip, so merging arms nothing.

Until the secrets exist, scheduled runs skip with a notice.

## Controls

- Dry run: workflow input, or `node apps/ios/scripts/app-store-release.mjs
  --dry-run` locally with the three environment variables set. Read only.
- Submit now: workflow input `force`, or `--force`. Skips the three day
  interval, never an in-review version.
- Pause: set the repository variable `AH_AUTO_RELEASE` to anything
  other than `1`, or disable the workflow in the Actions tab.
- Cadence: `AH_RELEASE_INTERVAL_DAYS` in the workflow environment.

If direct push fails, the workflow opens a bump PR and requests
auto-merge. GitHub may require approval for checks on a PR opened with
`GITHUB_TOKEN`. A pending or failed merge makes the run red. Check the
existing PR and approve the checks or merge it after review. An unchanged
pending PR keeps its head commit on retries. Fully unattended operation
assumes direct pushes to main are allowed.

Run the local tests with `node --test apps/ios/scripts/app-store-release.test.mjs`.
They use temporary Git repositories and a simulated App Store Connect service.

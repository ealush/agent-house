# App Store auto-release, every three days

`.github/workflows/app-store-release.yml` runs every six hours and calls
`apps/ios/scripts/app-store-release.mjs`. Nobody signs in and no
two-factor code is involved: the script talks to the App Store Connect
API with an API key.

The version in `apps/ios/project.yml` is always the next release. Each run
decides from App Store Connect's own state:

1. If the repo version is already in review or already live, the bump is
   owed: the script raises the patch version in `project.yml` and the
   workflow commits it. TestFlight builds then carry the next patch, so
   they never bounce off a closed train.
2. If another version is in review, the run skips. Apple reviews one
   version at a time. A rejected version stops the automation with a
   failing run: rejection recovery is a human decision.
3. If the last submission was under three days ago, the run skips.
4. Otherwise it submits the latest processed, App-Store-eligible iOS
   build carrying the repo version from a successful Xcode Cloud run
   on `refs/heads/main` (branch, tag, PR, macOS and internal-only
   builds never ship), with automatic release on approval and no
   phased release, then bumps the patch version in the repo in the
   same run. A run killed mid-submission leaves an unsubmitted draft;
   the next run resumes that exact draft instead of bumping past it,
   and the bump only happens after Apple confirms the submission.

What's New comes from commit titles since the last submission, stripped
of PR numbers and forced to plain ASCII (Apple rejects anything else).
Screenshots and the rest of the listing carry over from the previous
version; the script counts them and refuses to submit a blank listing.
Availability is untouched, so China mainland stays excluded.

Review usually takes a day or two, so the store gets a new version about
every three to five days. A rejection stops the chain until the interval
passes, then the current patch version, with whatever fixes landed, is
submitted. Apple's rejection mail is the signal.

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
   workflow) with dry run on and read the decision it prints.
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

If the bump commit cannot push to main directly (branch protection), the
workflow opens a bump pull request and enables auto-merge; if that is
unavailable too, the run fails loudly with the PR link in the log. A red
run always means something needs a human; skips are green.

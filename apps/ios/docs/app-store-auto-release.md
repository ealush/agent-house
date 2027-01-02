# App Store release, every three days

`.github/workflows/app-store-release.yml` runs every six hours and calls
`apps/ios/scripts/app-store-release.mjs`, which talks to the App Store
Connect API with an API key: no sign-in, no two-factor code. It submits by
itself; raising the version afterwards is a person's merge.

**It's off, and one variable keeps it off.** The three App Store Connect
keys are already stored in this repository (`mac-release.yml` uses them), so
the repository variable `AH_AUTO_RELEASE` is the one thing between this
workflow on `main` and Apple. The workflow's job checks it, and the script
checks it again. Only a dry run by hand works without it: it reads from
Apple with the real key and changes nothing.

**What the first run does once it's switched on.** Within six hours, if the
last submission is over three days old and nothing is in review, it sends the
version in `apps/ios/project.yml` (1.1.6 as this is written) to review. Once
Apple approves it, it goes live by itself. Nobody is asked in between. Do a
dry run first (below): it says what would be sent, and with which text.

## What a run does

1. **The version is submitted or live already:** its bump is owed. The run
   pushes the next version to a branch of its own, `bump-store-version-<next>`,
   and submits nothing, `force` or not.
2. **Another version is in review:** it waits. A rejection, a compliance
   question or a state it doesn't know stops the run.
3. **The last submission is under three days old:** it waits. History it can't
   read stops the run.
4. **Otherwise it submits** the latest processed, unexpired iOS build of this
   version that came from a successful Xcode Cloud run on `main` (never a pull
   request's). It sets release on approval, cancels a planned phased rollout,
   checks that iPhone and iPad screenshots are there, and fills in What's New.
   Availability stays as it is. It checks the build and the single review
   item, submits, waits for Apple's submission date, tags `ios/v<version>` on
   the exact commit that build came from (Settings → System lists those tags
   as the host's app releases), and then does step 1.

## What's New

Write it for people, before the version is submitted, on `main`:

    apps/ios/store/whats-new/<version>.txt

The store gets it as written, in every language the listing has, at most 4000
characters. With no such file, or an empty one, it says "Bug fixes and
improvements." Commit titles are never used.

## After a submission: the bump, and the Mac first

Nothing here pushes to `main`, opens a pull request or merges one. The run's
summary has the link, and the run is red every six hours until it's done,
because GitHub, unless you set it otherwise, writes to you only about runs that fail.

1. **The Mac first.** A Mac release carries the version of the commit it's
   built from. If the Mac is to have this version, release it now
   ([MAC-RELEASE.md](native/MAC-RELEASE.md)): after the bump `main` is the next
   version, and `mac-release` refuses this one from there. If you're late, tag
   the last commit whose `project.yml` says it.
2. Open the pull request from `bump-store-version-<next>` into `main`, and
   merge it. TestFlight builds then carry the next version.

A branch of that name that doesn't hold the bump is left alone, and the run
says so.

## Setting it up

1. The stored key needs the **App Manager** role to submit. A dry run shows
   that it can read, not that it may submit. If it has a smaller role, make a
   new one in App Store Connect (Users and Access, Integrations) and replace
   all three secrets: `ASC_KEY_ID`, `ASC_ISSUER_ID`, and `ASC_KEY_P8`, the
   `.p8` file base64-encoded. `mac-release.yml` uses the same three.
2. Actions, app-store-release, Run workflow, from `main`, dry run on. Read the
   decision, the build and the text.
3. Set the repository variable `AH_AUTO_RELEASE` to `1` (Settings, Secrets and
   variables, Actions, Variables).

### Recommended: keep the keys where only `main` can use them

A repository secret can be read by a workflow on any branch, so whoever can
push a branch can use the key, with this workflow or without it. An environment
closes that. It's a setting on GitHub, and not made yet:

1. Settings, Environments, New environment: `app-store`. Under Deployment
   branches and tags choose Selected, and add the branch `main` and the tag
   `mac/v*`.
2. Add the three `ASC_` secrets to that environment.
3. In a pull request, add `environment: app-store` to the job in
   `app-store-release.yml` and to the one in `mac-release.yml`. Make the
   environment first: GitHub creates one that's missing by itself, open to
   every branch.
4. Once both have run with it, delete the three repository secrets.

## Controls

- **Dry run:** the workflow's input, or `node apps/ios/scripts/app-store-release.mjs
  --dry-run` on your computer with the three variables set. Read only.
- **Submit now:** the input `force`, or `--force`. It skips the three days and
  nothing else, and needs the switch on.
- **Pause:** set `AH_AUTO_RELEASE` to anything but `1`, or disable the workflow
  in the Actions tab. What Apple already has goes on: withdraw it there.
- **How often:** `AH_RELEASE_INTERVAL_DAYS` in the workflow's environment.

## When it stops

The run keeps fingerprints of the version, build and submission IDs in Git
notes at `refs/notes/ah-app-store` on `origin`, keyed by the version's blob
ID. Leave that ref in place. A real run on your computer writes them too.

A retry with a staged review item keeps the chosen build and text, even if
Xcode Cloud has finished a newer build. If Apple already took the submission,
the next run only does the bump. A matching version number alone doesn't let
it take over a draft.

If a run stops between Apple creating a version and Git saving its receipt, or
the draft changes outside the workflow, look at App Store Connect before going
on. A draft made by hand, a grouped submission or a missing receipt needs a
person: finish the submission by hand if it's right, and the next run does the
bump. Settle a rejection with Apple first.

Tests: `node --test apps/ios/scripts/app-store-release.test.mjs`. They use
temporary Git repositories and a simulated App Store Connect, never Apple's.

# Releasing Agent House for macOS (GitHub Releases DMG)

Agent House for macOS ships directly via GitHub Releases as a Developer ID–signed, Apple-notarized `.dmg` (`Agent-House-<version>.dmg` + `.sha256`). Distributing outside the Mac App Store lets the Mac app run non-sandboxed so it can install and manage a local `ah` host, `launchd` LaunchAgents, `tmux`, and your coding harnesses on the same Mac.

## 1. Local install on your own Mac

For day-to-day builds installed straight into `/Applications/Agent House.app`:

```bash
cd apps/ios
./scripts/mac-install.sh --dmg   # or: mise run mac:install
```

Run this directly in Terminal on your Mac (with your Apple Account signed in to Xcode so automatic signing enables Keychain and Touch ID Secure Enclave).

## 2. One-time Developer ID + notarization setup

1. **Developer ID Application certificate** (your team):
   - In Xcode → Settings → Accounts → Manage Certificates → **+** → **Developer ID Application** (or create one on [developer.apple.com](https://developer.apple.com/account/resources/certificates/list)).
2. **Mac Catalyst Developer ID provisioning profile** (needed for `keychain-access-groups` / Secure Enclave):
   - On developer.apple.com → Profiles → **+** → **Distribution → Developer ID** → select **Mac Catalyst** and App ID `dev.ealush.ah.native`, download the `.provisionprofile`.
3. **Notarization credentials**:
   - Reuses the same App Store Connect API key configured for `scripts/testflight.mjs` at `~/.config/ah-native/app-store-connect.json` (`{ "keyId": "…", "issuerId": "…", "keyPath": "~/.config/ah-native/AuthKey_….p8" }`), or env vars `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_PATH`.

### Push notifications (optional)

A Mac build signed without the Push Notifications capability gets no device token: it alerts
on its own while it runs, and Settings ▸ Notifications says so. To get your hosts' push on the
Mac as on iPhone and iPad (the same bundle ID, so the hosts' APNs key and topic already cover it):

1. On developer.apple.com → Identifiers → `dev.ealush.ah.native` → turn on **Push Notifications**
   (it may already be on for iPhone and iPad) and save.
2. Profiles → the Mac Catalyst **Developer ID** profile from step 2 above → **Edit** → **Save**
   (or make a new one), so it carries Push Notifications; download the new `.provisionprofile`.
3. For a release from your Mac: double-click the profile, then
   `MAC_PUSH=1 ./scripts/mac-release.sh --publish`. For CI: replace the `MAC_PROVISIONING_PROFILE`
   secret with the new profile (base64), and add a repository **variable** `MAC_PUSH` = `1`
   (Settings → Secrets and variables → Actions → Variables).
4. Install the new DMG, open Settings ▸ Notifications and turn on **Notify this device**: the
   host lists the Mac among its devices with push.

`MAC_PUSH=1` signs with `Config/AgentHubNative-macOS-push.entitlements`
(`com.apple.developer.aps-environment` = `production`, as a Developer ID build talks to
production APNs). Without it every build signs as before.

## 3. Releasing from your Mac

```bash
cd apps/ios
./scripts/mac-release.sh --publish   # or: mise run mac:release
```

This archives `Release` for Mac Catalyst, exports with Developer ID + Hardened Runtime, packages `Agent-House-<version>.dmg` and signs it with the same Developer ID, submits it to `xcrun notarytool` and staples the ticket, writes `.sha256`, and uploads both to GitHub Release `mac/v<version>`, with the DMG a second time as `Agent-House.dmg`: <https://github.com/ealush/agent-house/releases/latest/download/Agent-House.dmg> is the link the README and the site give, and it always leads to the newest release (not to a prerelease).

`--publish` refuses a build that isn't notarized (`--unsigned`, `--skip-notarize`), a tag that doesn't name `MARKETING_VERSION`, and a tag that already exists on another commit: a release's tag is the commit its DMG was built from (a new release is created on `HEAD`). The version is the iPhone and iPad app's (`project.yml`), so a Mac release goes with the App Store version of the same number.

A release that already has its DMG keeps it: `--publish` then builds and sends nothing, so the tag of a release made by hand doesn't replace its files. `--replace` (a box in the workflow) puts another there; correct the SHA-256 in the notes afterwards.

**Nothing else may become the repository's "latest" release.** That link follows whichever release is marked latest: give one of the installer, the iPhone app or anything else `--latest=false`, or the download breaks.

**Release the Mac before the version moves on.** Once a version is submitted to the App Store, a pull request raises `project.yml` to the next one ([app-store-auto-release.md](../app-store-auto-release.md)). Release the Mac's before you merge it: afterwards `main` is the next version, and publishing the old one from there is refused before anything is built. If you're late, tag the last commit whose `project.yml` still says it.

## 4. Automated GitHub Actions release

`.github/workflows/mac-release.yml` runs only when you ask for it: never on a pull request or a push to `main`, so `ci.yml` stays green without any of these secrets. Push a tag matching `mac/v*` on the commit to release (or run the **mac-release** workflow manually via `workflow_dispatch`):

```bash
git tag mac/v<version>          # the app's version in project.yml, or publishing is refused
git push origin mac/v<version>
```

Configure these six repository secrets in GitHub Settings → Secrets and variables → Actions:

| Secret | Value |
|---|---|
| `MAC_DEVELOPER_ID_P12` | Base64-encoded `.p12` export of your **Developer ID Application** certificate + private key (`base64 -i dev-id.p12 \| pbcopy`) |
| `MAC_DEVELOPER_ID_PASSWORD` | Password used when exporting `dev-id.p12` |
| `MAC_PROVISIONING_PROFILE` | Base64-encoded Mac Catalyst Developer ID `.provisionprofile` |
| `ASC_KEY_ID` | App Store Connect API Key ID |
| `ASC_ISSUER_ID` | App Store Connect Issuer ID |
| `ASC_KEY_P8` | Base64-encoded `AuthKey_<keyId>.p8` private key |

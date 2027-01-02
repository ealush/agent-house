#!/usr/bin/env bash
# Archives, Developer ID-signs, notarizes, staples, and packages Agent House for macOS as a
# GitHub Releases .dmg (+ .sha256). Works locally on a Mac and in GitHub Actions (macos-26).
#
#   ./scripts/mac-release.sh                       # archive, Developer ID export, DMG, notarize + staple
#   ./scripts/mac-release.sh --publish             # also create/update GitHub Release mac/v<version>
#   ./scripts/mac-release.sh --tag mac/v1.1.3 --publish
#   ./scripts/mac-release.sh --publish --replace   # put this DMG in place of the one its release has
#   ./scripts/mac-release.sh --skip-notarize       # Developer ID sign + DMG, skip Apple notarization
#   ./scripts/mac-release.sh --unsigned            # dry-run Release archive + ad-hoc DMG (no Developer ID)
#   ./scripts/mac-release.sh --out path/to/out.dmg
#
# Notarization credentials (first available wins):
#   1. Env vars ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH (same as scripts/testflight.mjs)
#   2. ~/.config/ah-native/app-store-connect.json ({keyId, issuerId, keyPath})
#   3. Env var NOTARY_PROFILE (xcrun notarytool keychain profile)
#
# CI manual signing (optional; automatic signing is used when unset):
#   MAC_SIGN_IDENTITY="Developer ID Application: ..."
#   MAC_PROVISIONING_PROFILE_SPECIFIER="<profile name or UUID>"
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo 'Releasing the Mac app requires macOS with Xcode 26+ and XcodeGen 2.44+.' >&2
  exit 1
fi

unsigned=0
notarize=1
publish=0
prerelease=0
replace=0
tag=""
dmg_out=""
team_id="${AH_TEAM_ID:-$(awk -F= '/^DEVELOPMENT_TEAM/{gsub(/[[:space:]]/, "", $2); print $2; exit}' Config/Base.xcconfig)}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --unsigned)
      unsigned=1
      notarize=0
      shift
      ;;
    --skip-notarize)
      notarize=0
      shift
      ;;
    --publish)
      publish=1
      shift
      ;;
    --prerelease)
      prerelease=1
      shift
      ;;
    --replace)
      replace=1
      shift
      ;;
    --tag)
      [[ $# -ge 2 ]] || { echo '--tag requires a value (e.g. mac/v1.1.3)' >&2; exit 2; }
      tag="$2"
      shift 2
      ;;
    --out)
      [[ $# -ge 2 ]] || { echo '--out requires a path' >&2; exit 2; }
      dmg_out="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ "$publish" -eq 1 && "$notarize" -eq 0 ]]; then
  # A DMG people download must open without a Gatekeeper warning: only a notarized one goes up.
  echo "Refusing to publish a build that isn't notarized (--unsigned or --skip-notarize)." >&2
  exit 2
fi

# A Mac release carries the version of the commit it's built from, and main is raised to the next one
# once the iPhone's is submitted (docs/app-store-auto-release.md). Said now, not after the build.
app_version="$(awk '/MARKETING_VERSION:/{print $2; exit}' project.yml)"
if [[ "$publish" -eq 1 && -n "$tag" && "$tag" != *"v${app_version}" ]]; then
  echo "Can't release $tag from this commit: the app here is $app_version. A version's Mac release comes before main is raised to the next one. For $tag, tag the last commit whose project.yml says ${tag##*v}; or release $app_version." >&2
  exit 2
fi

# A release keeps the DMG it has: people have it, and its notes name its SHA-256. Creating a release
# by hand pushes its tag, which starts the workflow for that same release.
stop_if_released() {
  [[ "$publish" -eq 1 && "$replace" -eq 0 ]] || return 0
  local release="${tag:-mac/v${app_version}}" dmg="Agent-House-${app_version}.dmg" files
  if ! files="$(gh release view "$release" --json assets --jq '.assets[].name' 2>&1)"; then
    [[ "$files" == *'release not found'* ]] && return 0
    echo "Can't tell whether $release already has its DMG: $files" >&2
    exit 1
  fi
  if grep -qxF "$dmg" <<<"$files"; then
    echo "$release already has its $dmg: nothing is sent. To put another in its place, add --replace, then correct the SHA-256 in its notes."
    exit 0
  fi
}
stop_if_released

if [[ ! -d AgentHubNative.xcodeproj || project.yml -nt AgentHubNative.xcodeproj/project.pbxproj ]]; then
  ./scripts/bootstrap.sh
fi

derived="DerivedData-mac-release"
archive_path="$derived/AgentHubNative.xcarchive"
export_dir="$derived/export"
rm -rf "$archive_path" "$export_dir"
mkdir -p "$derived"

archive_args=(
  archive
  -project AgentHubNative.xcodeproj
  -scheme AgentHubNative
  -configuration Release
  -destination 'generic/platform=macOS,variant=Mac Catalyst'
  -archivePath "$archive_path"
  -derivedDataPath "$derived"
  -skipPackagePluginValidation
)

if [[ "$unsigned" -eq 1 ]]; then
  archive_args+=(CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO)
elif [[ -n "${MAC_SIGN_IDENTITY:-}" && -n "${MAC_PROVISIONING_PROFILE_SPECIFIER:-}" ]]; then
  # Signed by hand from the start: automatic signing needs an Apple Account in Xcode, which a
  # GitHub runner hasn't got. The profile goes to the app alone, through AH_MAC_PROFILE
  # (project.yml): PROVISIONING_PROFILE_SPECIFIER here would reach AgentHubMacBridge and the
  # packages' resource bundles too, which can't have one and fail the archive.
  archive_args+=(
    CODE_SIGN_STYLE=Manual
    "CODE_SIGN_IDENTITY=$MAC_SIGN_IDENTITY"
    "AH_MAC_PROFILE=$MAC_PROVISIONING_PROFILE_SPECIFIER"
    "DEVELOPMENT_TEAM=$team_id"
    ENABLE_HARDENED_RUNTIME=YES
  )
else
  archive_args+=(
    -allowProvisioningUpdates
    "DEVELOPMENT_TEAM=$team_id"
    ENABLE_HARDENED_RUNTIME=YES
  )
fi

# Your hosts' push on the Mac (MAC-RELEASE.md, "Push notifications"): only once the Developer ID
# profile has the Push Notifications capability; signing with it fails otherwise.
if [[ "${MAC_PUSH:-}" == 1 ]]; then
  if [[ "$unsigned" -eq 1 ]]; then
    echo "MAC_PUSH=1 needs a signed build: push can't be had unsigned." >&2
    exit 1
  fi
  archive_args+=("AH_MAC_ENTITLEMENTS=Config/AgentHubNative-macOS-push.entitlements")
  echo "With push (Config/AgentHubNative-macOS-push.entitlements)."
fi

echo "Archiving Agent House (Release, Mac Catalyst)..."
xcodebuild "${archive_args[@]}"

stage="$(mktemp -d "${TMPDIR:-/tmp}/ah-mac-release.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

staged_app="$stage/Agent House.app"

if [[ "$unsigned" -eq 1 ]]; then
  built_app="$archive_path/Products/Applications/AgentHubNative.app"
  [[ -d "$built_app" ]] || { echo "Expected archived app not found: $built_app" >&2; exit 1; }
  ditto "$built_app" "$staged_app"
  echo "Ad-hoc signing Agent House.app (--unsigned dry-run)..."
  codesign --force --deep --sign - "$staged_app"
else
  export_plist="$stage/ExportOptions.plist"
  if [[ -n "${MAC_SIGN_IDENTITY:-}" && -n "${MAC_PROVISIONING_PROFILE_SPECIFIER:-}" ]]; then
    cat > "$export_plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key>
    <string>developer-id</string>
    <key>signingStyle</key>
    <string>manual</string>
    <key>teamID</key>
    <string>${team_id}</string>
    <key>signingCertificate</key>
    <string>${MAC_SIGN_IDENTITY}</string>
    <key>provisioningProfiles</key>
    <dict>
        <key>dev.ealush.ah.native</key>
        <string>${MAC_PROVISIONING_PROFILE_SPECIFIER}</string>
    </dict>
    <key>stripSwiftSymbols</key>
    <true/>
</dict>
</plist>
EOF
  else
    cat > "$export_plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key>
    <string>developer-id</string>
    <key>signingStyle</key>
    <string>automatic</string>
    <key>teamID</key>
    <string>${team_id}</string>
    <key>stripSwiftSymbols</key>
    <true/>
</dict>
</plist>
EOF
  fi

  echo "Exporting Developer ID app..."
  export_args=(
    -exportArchive
    -archivePath "$archive_path"
    -exportPath "$export_dir"
    -exportOptionsPlist "$export_plist"
  )
  # Manual export needs no account: identity and profile are already installed. Asking Xcode
  # to update provisioning here drags in the Xcode account/keychain and can hang headless.
  if [[ -z "${MAC_SIGN_IDENTITY:-}" || -z "${MAC_PROVISIONING_PROFILE_SPECIFIER:-}" ]]; then
    export_args+=(-allowProvisioningUpdates)
  fi
  xcodebuild "${export_args[@]}"

  exported_app="$export_dir/AgentHubNative.app"
  [[ -d "$exported_app" ]] || { echo "Expected exported app not found: $exported_app" >&2; exit 1; }
  ditto "$exported_app" "$staged_app"
fi

echo "Verifying code signature..."
codesign --verify --deep --strict --verbose=2 "$staged_app"

version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$staged_app/Contents/Info.plist" 2>/dev/null || echo '0.0.0')"
if [[ -z "$tag" ]]; then
  tag="mac/v${version}"
fi
if [[ "$publish" -eq 1 ]]; then
  # The release's tag names this build: its version, and the commit it was built from.
  if [[ "$tag" != *"v${version}" ]]; then
    echo "Tag $tag doesn't name the app's version ($version, MARKETING_VERSION in project.yml)." >&2
    exit 2
  fi
  head="$(git rev-parse HEAD)"
  tagged="$(git ls-remote origin "refs/tags/${tag}^{}" "refs/tags/${tag}" | awk '{print $1}' | head -n 1)"
  if [[ -n "$tagged" && "$tagged" != "$head" ]]; then
    echo "Tag $tag is on $tagged, not on this build's commit $head." >&2
    exit 2
  fi
fi
if [[ -z "$dmg_out" ]]; then
  dmg_out="$derived/Agent-House-${version}.dmg"
fi
mkdir -p "$(dirname "$dmg_out")"

echo "Packaging $dmg_out..."
dmg_stage="$stage/dmg"
mkdir -p "$dmg_stage"
ditto "$staged_app" "$dmg_stage/Agent House.app"
ln -s /Applications "$dmg_stage/Applications"
rm -f "$dmg_out"
hdiutil create \
  -volname "Agent House" \
  -srcfolder "$dmg_stage" \
  -ov \
  -format UDZO \
  "$dmg_out" >/dev/null

if [[ "$unsigned" -eq 0 ]]; then
  # The DMG is signed by the same Developer ID as the app inside it.
  identity="${MAC_SIGN_IDENTITY:-$(codesign -dvv "$staged_app" 2>&1 | sed -n 's/^Authority=\(Developer ID Application: .*\)$/\1/p' | head -n 1)}"
  if [[ -z "$identity" ]]; then
    echo "The exported app isn't signed with a Developer ID Application certificate." >&2
    exit 1
  fi
  codesign --force --sign "$identity" --timestamp "$dmg_out"
fi

if [[ "$notarize" -eq 1 ]]; then
  notary_args=()
  if [[ -n "${NOTARY_PROFILE:-}" ]]; then
    notary_args=(--keychain-profile "$NOTARY_PROFILE")
  else
    asc_key_id="${ASC_KEY_ID:-}"
    asc_issuer_id="${ASC_ISSUER_ID:-}"
    asc_key_path="${ASC_KEY_PATH:-}"
    cfg="$HOME/.config/ah-native/app-store-connect.json"
    if [[ ( -z "$asc_key_id" || -z "$asc_issuer_id" || -z "$asc_key_path" ) && -f "$cfg" ]]; then
      read -r cfg_key_id cfg_issuer_id cfg_key_path < <(python3 -c '
import json, os, sys
d = json.load(open(sys.argv[1]))
print(d.get("keyId", ""), d.get("issuerId", ""), os.path.expanduser(d.get("keyPath", "")))
' "$cfg")
      asc_key_id="${asc_key_id:-$cfg_key_id}"
      asc_issuer_id="${asc_issuer_id:-$cfg_issuer_id}"
      asc_key_path="${asc_key_path:-$cfg_key_path}"
    fi
    if [[ -z "$asc_key_id" || -z "$asc_issuer_id" || -z "$asc_key_path" ]]; then
      echo "Notarization credentials not found. Set ASC_KEY_ID/ASC_ISSUER_ID/ASC_KEY_PATH, configure ~/.config/ah-native/app-store-connect.json, set NOTARY_PROFILE, or pass --skip-notarize." >&2
      exit 1
    fi
    notary_args=(--key "$asc_key_path" --key-id "$asc_key_id" --issuer "$asc_issuer_id")
  fi

  echo "Submitting $dmg_out to Apple notarization..."
  xcrun notarytool submit "$dmg_out" "${notary_args[@]}" --wait
  echo "Stapling notarization ticket..."
  xcrun stapler staple "$dmg_out"
  xcrun stapler validate "$dmg_out"
fi

sha_file="${dmg_out}.sha256"
(cd "$(dirname "$dmg_out")" && shasum -a 256 "$(basename "$dmg_out")") > "$sha_file"
echo "Ready: $dmg_out"
cat "$sha_file"

# Again, as the build and the notary take their time.
stop_if_released
if [[ "$publish" -eq 1 ]]; then
  checksum="$(awk '{print $1}' "$sha_file")"
  # The same DMG under a name without the version: releases/latest/download/Agent-House.dmg is the
  # link the README and the site give, and it stays right from one version to the next.
  latest_dmg="$stage/Agent-House.dmg"
  cp "$dmg_out" "$latest_dmg"
  notes="Agent House for macOS (v${version})

### Install
1. Download **$(basename "$dmg_out")** and open it.
2. Drag **Agent House.app** into **Applications**.
3. Open **Agent House** — set up this Mac as a local host directly inside the app, or connect to an existing host on your tailnet.

**SHA-256:** \`${checksum}\`"

  if gh release view "$tag" >/dev/null 2>&1; then
    echo "Uploading assets to existing GitHub Release $tag..."
    gh release upload "$tag" "$dmg_out" "$sha_file" "$latest_dmg" --clobber
  else
    echo "Creating GitHub Release $tag..."
    rel_args=(release create "$tag" "$dmg_out" "$sha_file" "$latest_dmg" --target "$head" --title "Agent House for macOS v${version}" --notes "$notes")
    if [[ "$prerelease" -eq 1 ]]; then
      rel_args+=(--prerelease)
    fi
    gh "${rel_args[@]}"
  fi
fi

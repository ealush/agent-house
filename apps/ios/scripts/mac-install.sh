#!/usr/bin/env bash
# Builds Agent House for macOS (Mac Catalyst, Optimize Interface for Mac), installs
# "Agent House.app" into /Applications, and/or packages a drag-to-Applications .dmg.
#
#   ./scripts/mac-install.sh                    # signed Release build -> /Applications/Agent House.app
#   ./scripts/mac-install.sh --dmg              # also create DerivedData-mac/Agent-House-<ver>.dmg
#   ./scripts/mac-install.sh --dmg-only [path]  # package .dmg without touching /Applications
#   ./scripts/mac-install.sh --debug            # Debug configuration (allows loopback hosts)
#   ./scripts/mac-install.sh --unsigned         # ad-hoc signed (no Keychain/Secure Enclave; for local/SSH testing)
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo 'Building the Mac app requires macOS with Xcode 26+ and XcodeGen 2.44+.' >&2
  exit 1
fi

install_app=1
make_dmg=0
dmg_out=""
configuration="Release"
unsigned=0
install_dir="/Applications"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --install)
      install_app=1
      shift
      ;;
    --dmg)
      make_dmg=1
      if [[ $# -ge 2 && "$2" != --* ]]; then
        dmg_out="$2"
        shift 2
      else
        shift
      fi
      ;;
    --dmg-only)
      install_app=0
      make_dmg=1
      if [[ $# -ge 2 && "$2" != --* ]]; then
        dmg_out="$2"
        shift 2
      else
        shift
      fi
      ;;
    --debug)
      configuration="Debug"
      shift
      ;;
    --release)
      configuration="Release"
      shift
      ;;
    --unsigned)
      unsigned=1
      shift
      ;;
    --install-dir)
      [[ $# -ge 2 ]] || { echo '--install-dir requires a path' >&2; exit 2; }
      install_dir="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ ! -d AgentHubNative.xcodeproj || project.yml -nt AgentHubNative.xcodeproj/project.pbxproj ]]; then
  ./scripts/bootstrap.sh
fi

derived="DerivedData-mac"
build_args=(
  build
  -project AgentHubNative.xcodeproj
  -scheme AgentHubNative
  -configuration "$configuration"
  -destination 'platform=macOS,variant=Mac Catalyst'
  -derivedDataPath "$derived"
  -skipPackagePluginValidation
)

if [[ "$unsigned" -eq 1 ]]; then
  build_args+=(CODE_SIGNING_ALLOWED=NO)
else
  build_args+=(-allowProvisioningUpdates)
fi

echo "Building Agent House ($configuration, Mac Catalyst)..."
xcodebuild "${build_args[@]}"

built_app="$derived/Build/Products/${configuration}-maccatalyst/AgentHubNative.app"
if [[ ! -d "$built_app" ]]; then
  echo "Expected app bundle not found: $built_app" >&2
  exit 1
fi

stage="$(mktemp -d "${TMPDIR:-/tmp}/ah-mac-stage.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

staged_app="$stage/Agent House.app"
ditto "$built_app" "$staged_app"

if [[ "$unsigned" -eq 1 ]]; then
  echo "Ad-hoc signing Agent House.app (--unsigned: Keychain & Secure Enclave require a signed build)..."
  codesign --force --deep --sign - "$staged_app"
fi

codesign --verify --deep --strict "$staged_app"

version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$staged_app/Contents/Info.plist" 2>/dev/null || echo '0.0.0')"

if [[ "$install_app" -eq 1 ]]; then
  target="$install_dir/Agent House.app"
  osascript -e 'tell application id "dev.ealush.ah.native" to quit' >/dev/null 2>&1 || true
  mkdir -p "$install_dir"
  rm -rf "$target"
  ditto "$staged_app" "$target"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$target" >/dev/null 2>&1 || true
  echo "Installed: $target (v$version)"
fi

if [[ "$make_dmg" -eq 1 ]]; then
  if [[ -z "$dmg_out" ]]; then
    dmg_out="$derived/Agent-House-${version}.dmg"
  fi
  mkdir -p "$(dirname "$dmg_out")"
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
  echo "Packaged DMG: $dmg_out"
fi

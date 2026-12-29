#!/usr/bin/env python3
"""Portable scaffold/provenance checks. This never compiles or evaluates Swift.

Provenance: SOURCE.json records the ah snapshot the port was audited against (2026-10-23),
from when the app was a sibling repository. The app now lives in ah's own repository
(apps/ios), so the snapshot is part of this repository's history: the check is that the
audited commit is an ancestor of HEAD and that every audited file still hashes as recorded
at that commit. Changing the server since is development, not drift. The original port kit
(the owner's local port/ folder, never committed) is compared only when --port-kit names it.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import plistlib
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote, urlsplit
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
# The repository the app lives in (apps/ios inside it).
REPO = ROOT.parent.parent
IGNORED = {".git", ".build", ".swiftpm", "DerivedData", "node_modules", "__pycache__"}


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ignored(path: Path) -> bool:
    return any(
        part in IGNORED or part.startswith("DerivedData-") or part.endswith((".xcodeproj", ".xcresult", ".xcworkspace"))
        for part in path.relative_to(ROOT).parts
    )


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=REPO, stderr=subprocess.DEVNULL)


def linux_lines(text: str):
    """The numbered lines of a Swift file that Linux compiles too, without comments and strings.

    A condition is Apple's when it asks for one of Apple's modules, systems or the Xcode build
    (`!SWIFT_PACKAGE`). Anything else (`DEBUG`) may hold on Linux.
    """
    apple = re.compile(r"(?<!!)canImport\((?!FoundationNetworking|Glibc|Musl)|!canImport\((?:FoundationNetworking|Glibc|Musl)|!\s*SWIFT_PACKAGE|(?<!!)os\((?!Linux)|(?<!!)targetEnvironment")
    linux = re.compile(r"^(SWIFT_PACKAGE|os\(Linux\)|canImport\((?:FoundationNetworking|Glibc|Musl)\)|!canImport\((?!FoundationNetworking|Glibc|Musl).*\))$")
    stack: list[tuple[bool, bool]] = []  # this branch is Apple's; the #else is
    for n, line in enumerate(text.splitlines(), 1):
        word = line.strip()
        if word.startswith("#if"):
            condition = word[3:].split("//")[0].strip()
            stack.append((bool(apple.search(condition)) and "||" not in condition, bool(linux.match(condition))))
        elif word.startswith("#elseif") and stack:
            stack[-1] = (bool(apple.search(word)) and "||" not in word, False)
        elif word.startswith("#else") and stack:
            stack[-1] = (stack[-1][1], False)
        elif word.startswith("#endif") and stack:
            stack.pop()
        elif not any(is_apple for is_apple, _ in stack):
            yield n, re.sub(r'"(?:\\.|[^"\\])*"', '""', line).split("//")[0]


def check(port_kit: Path | None) -> list[str]:
    problems: list[str] = []
    skipped: list[str] = []
    provenance: dict = {"sourceFiles": {}, "sourceCommit": ""}
    required = [
        "AUDIT.md", "SPEC.md", "SOURCE.json", "README.md", "AGENTS.md", "project.yml",
        "Config/Info.plist", "App/AppDelegate.swift", "App/SceneDelegate.swift",
        "Config/AgentHubNative.entitlements", "Sources/Persistence/AppDatabase.swift",
        "Sources/Features/Shell/SceneRootController.swift", "Sources/Features/Setup/SetupView.swift",
        "Sources/Models/SceneModel.swift", "Sources/Models/AppModel.swift",
        "scripts/integration.sh", "docs/native/TRANSPORT.md",
        "Tests/Core/HostEndpointTests.swift", "Tests/Unit/SceneStoreTests.swift",
        "Tests/Core/TerminalInputTests.swift", "Tests/UI/HostSetupUITests.swift",
        "Package.swift", "Sources/Networking/HubStateDTO.swift",
        "Sources/Networking/HubStateReducer.swift", "Sources/Networking/ServerSentEvents.swift",
        "Tests/Core/HubStateReducerTests.swift", "Tests/Core/ServerSentEventParserTests.swift",
        "docs/native/ARCHITECTURE.md", "docs/native/PARITY.md",
        "docs/native/DECISIONS.md", "docs/native/RISKS.md", "docs/native/TEST-MATRIX.md",
        "scripts/bootstrap.sh", "scripts/verify.sh",
    ]
    for name in required:
        if not (ROOT / name).is_file():
            problems.append(f"Missing scaffold file: {name}")

    files = sorted(p for p in ROOT.rglob("*") if p.is_file() and not ignored(p))
    hashes: dict[str, list[str]] = defaultdict(list)
    paths: dict[str, list[str]] = defaultdict(list)
    for path in files:
        relative = path.relative_to(ROOT).as_posix()
        paths[relative.casefold()].append(relative)
        if path.stat().st_size:
            hashes[digest(path)].append(relative)
        if path.suffix == ".swift" and "Tests" not in path.parts:
            text = path.read_text()
            if re.search(r"^import (Combine|SwiftData|CoreData|SQLiteData)\b|@(Published|StateObject|ObservedObject)\b|\bObservableObject\b", text, re.M):
                problems.append(f"Conflicting state/persistence stack: {relative}")
        if path.suffix == ".md":
            for match in re.finditer(r"\[[^\]]*\]\(([^)]+)\)", path.read_text()):
                target = match[1].strip().strip("<>")
                parsed = urlsplit(target)
                if parsed.scheme or not parsed.path or parsed.path.startswith("/"):
                    continue
                linked = (path.parent / unquote(parsed.path)).resolve()
                # Anywhere in the repository, the server's files included, must exist.
                if linked.is_relative_to(REPO) and not linked.exists():
                    problems.append(f"Broken native document link in {relative}: {target}")
    for group in hashes.values():
        if len(group) > 1:
            problems.append("Exact duplicate files: " + ", ".join(group))
    for group in paths.values():
        if len(group) > 1:
            problems.append("Case-colliding paths (unsafe on macOS): " + ", ".join(group))

    try:
        with (ROOT / "Config/Info.plist").open("rb") as handle:
            info = plistlib.load(handle)
        scenes = info["UIApplicationSceneManifest"]
        if scenes["UIApplicationSupportsMultipleScenes"] is not True:
            problems.append("Multi-scene support is disabled")
        if "NSAppTransportSecurity" in info:
            problems.append("Unexpected App Transport Security override")
    except (OSError, KeyError, ValueError, plistlib.InvalidFileException) as error:
        problems.append(f"Invalid scene Info.plist: {error}")

    # iOS puts a sign-in, which names no group, in the first of these: the app's own, which the share extension
    # reads and the notification extension can't (docs/native/ARCHITECTURE.md).
    own = "$(AppIdentifierPrefix)$(AH_BUNDLE_IDENTIFIER)"
    for name, groups in {
        "Config/AgentHubNative.entitlements": [own, f"{own}.push"],
        "Share/AgentHubNativeShare.entitlements": [own],
        "Notify/AgentHubNativeNotify.entitlements": [f"{own}.push"],
    }.items():
        try:
            with (ROOT / name).open("rb") as handle:
                found = plistlib.load(handle).get("keychain-access-groups")
        except (OSError, ValueError, plistlib.InvalidFileException) as error:
            found = error
        if found != groups:
            problems.append(f"Keychain groups in {name}: {found}, not {groups} in this order")

    try:
        provenance = json.loads((ROOT / "SOURCE.json").read_text())
        if provenance["schemaVersion"] != 1:
            problems.append("Unsupported source manifest version")
        for item in provenance["imports"]:
            if not (ROOT / item["destination"]).is_file():
                problems.append(f"Missing imported document: {item['destination']}")
        parity = (ROOT / "docs/native/PARITY.md").read_text()
        command_ids = re.findall(r"^\| `([^`]+)` \|", parity, re.M)
        if len(command_ids) != 89 or len(set(command_ids)) != 89:
            problems.append("Expected 89 distinct keyboard command rows")
        audited = provenance["sourceCommit"]
        try:
            git("cat-file", "-e", f"{audited}^{{commit}}")
            in_history = True
        except (OSError, subprocess.CalledProcessError):
            in_history = False
            skipped.append(f"audited commit {audited[:12]} is not in this clone (shallow?): audited hashes not compared")
        if in_history:
            try:
                git("merge-base", "--is-ancestor", audited, "HEAD")
            except subprocess.CalledProcessError:
                problems.append(f"Audited source commit {audited[:12]} is not an ancestor of HEAD")
            for name, expected in provenance["sourceFiles"].items():
                try:
                    blob = git("show", f"{audited}:{name}")
                except subprocess.CalledProcessError:
                    problems.append(f"Audited source file missing at {audited[:12]}: {name}")
                    continue
                if hashlib.sha256(blob).hexdigest() != expected:
                    problems.append(f"Audited source file hash differs at {audited[:12]}: {name}")
        if port_kit:
            for item in provenance["imports"]:
                path = port_kit / Path(item["source"]).name
                if not path.is_file() or digest(path) != item["sha256"]:
                    problems.append(f"Original port document changed or missing: {path}")
            archive = port_kit / Path(provenance["archive"]["source"]).name
            if not archive.is_file() or digest(archive) != provenance["archive"]["sha256"]:
                problems.append("Original port archive changed or missing")
            else:
                with ZipFile(archive) as zipped:
                    for item in provenance["imports"]:
                        member_hash = hashlib.sha256(zipped.read(item["archive_member"])).hexdigest()
                        if member_hash != item["sha256"]:
                            problems.append(f"Archive member differs: {item['archive_member']}")
    except (OSError, KeyError, ValueError) as error:
        problems.append(f"Invalid provenance or parity metadata: {error}")

    # SwiftUI formats an Int in a string literal for the locale: Text("#\\(pr)") reads "#1,356".
    # Pull request and line numbers go in as String(n).
    numbered = re.compile(r'"[^"\n]*(?:#|\bL)\\\((?!String\()[\w.]*(?:pr|number|Number)\)')
    for swift in sorted((ROOT / "Sources" / "Features").rglob("*.swift")):
        for n, line in enumerate(swift.read_text(encoding="utf-8").splitlines(), 1):
            if numbered.search(line):
                problems.append(f"{swift.relative_to(ROOT)}:{n}: interpolate the number as String(…) so it isn't grouped (\"#1,356\")")

    # A menu whose button stands in a GlassEffectContainer opens again on a choice that lies over the
    # container, and the choice is lost ("Approve & Merge" on a pull request). The menu is often in
    # another function or file than the container, so none is allowed: glass stands on its own.
    for swift in sorted((ROOT / "Sources").rglob("*.swift")):
        for n, line in enumerate(swift.read_text(encoding="utf-8").splitlines(), 1):
            if "GlassEffectContainer" in line.split("//")[0]:
                problems.append(f"{swift.relative_to(ROOT)}:{n}: a menu in a GlassEffectContainer loses choices; give each piece its own ahGlass")

    # Glass is all the system draws of a control in it: gone, the control has no shape and the text
    # scrolled under it reads through. The helpers in Floating.swift put a ground there.
    bare = re.compile(r"\.glassEffect\(|buttonStyle\(\.glass\)")
    for swift in sorted((ROOT / "Sources").rglob("*.swift")):
        if swift.name == "Floating.swift":
            continue
        for n, line in enumerate(swift.read_text(encoding="utf-8").splitlines(), 1):
            if bare.search(line.split("//")[0]):
                problems.append(f"{swift.relative_to(ROOT)}:{n}: bare glass has no edge when it isn't drawn; use ahGlass or ahGlassButton (Shared/Floating.swift)")

    # The system's filled button writes in white whatever its fill: 1.55:1 on Monokai's accent.
    for swift in sorted((ROOT / "Sources").rglob("*.swift")):
        # ahFilled itself wraps the system's.
        if swift.name == "AhComponents.swift":
            continue
        for n, line in enumerate(swift.read_text(encoding="utf-8").splitlines(), 1):
            if ".borderedProminent" in line.split("//")[0]:
                problems.append(f"{swift.relative_to(ROOT)}:{n}: the system's filled button can't be read in most palettes; use ahFilled, before disabled (Shared/AhComponents.swift)")

    # An answer acts at once: one drawn by its style alone takes a tap while it's on the move.
    for swift in sorted((ROOT / "Sources").rglob("*.swift")):
        # `.answer(…)` itself wraps the style.
        if swift.name == "AnswerViews.swift":
            continue
        for n, line in enumerate(swift.read_text(encoding="utf-8").splitlines(), 1):
            if "AnswerStyle(" in line.split("//")[0]:
                problems.append(f"{swift.relative_to(ROOT)}:{n}: this answer could be pressed as it moves under the finger; use .answer(…) (Shared/AnswerViews.swift)")

    # Reduce Motion: what springs, slides, grows or scrolls asks for it, on the line that says so.
    asks = re.compile(r"\.moves\(|\.comes\(|\.fades\(|reduceMotion|isReduceMotionEnabled|ReducedMotion\.isOn|MacCheck\.on \?|motion\(")
    moves = (
        re.compile(r"\.transition\(.*\.(?:move\(|scale\b|push\(|offset\(|slide\b|blurReplace)"),
        re.compile(r"(?:withAnimation|\.animation)\(.*(?:snappy|bouncy|\.spring|interactiveSpring)"),
        re.compile(r"withAnimation\(.*scrollTo\("),
    )
    for swift in sorted((ROOT / "Sources/Features").rglob("*.swift")):
        for n, line in enumerate(swift.read_text(encoding="utf-8").splitlines(), 1):
            code = re.split(r"(?:^|\s)//", line)[0]
            if re.search(r"\.transition\(reduceMotion \?", code):
                problems.append(f"{swift.relative_to(ROOT)}:{n}: a bare .opacity has nothing to fade it once the spring beside it is nil; say .moves(…), or .comes(…) (Shared/Moves.swift)")
            if any(move.search(code) for move in moves) and not asks.search(code):
                problems.append(f"{swift.relative_to(ROOT)}:{n}: moves under Reduce Motion too; say .moves(…), or .fades(…) where only a color changes (Shared/Moves.swift)")

    # The system's own heading and note over and under a section are too pale on a light theme's page.
    plain = re.compile(r"(?<![\w.])Section(?: \{|\()")
    for swift in sorted((ROOT / "Sources/Features").rglob("*.swift")):
        # AhSection itself wraps the system's.
        if swift.name == "AhComponents.swift":
            continue
        lines = [line.split("//")[0].rstrip() for line in swift.read_text(encoding="utf-8").splitlines()]
        for n, line in enumerate(lines, 1):
            opener = line
            if re.search(r"\b(?:header|footer): \{", line) and line.lstrip().startswith("}"):
                # What this brace closes opened on the nearest line above as far in.
                indent = line[: len(line) - len(line.lstrip())]
                opener = next((up for up in reversed(lines[: n - 1]) if up.startswith(indent) and up[len(indent):][:1] not in ("", " ", "}", "#")), "")
            elif not re.search(r"(?<![\w.])Section\(|\b(?:header|footer): \{", line):
                continue
            if plain.search(opener):
                problems.append(f"{swift.relative_to(ROOT)}:{n}: a plain Section's heading and note have the system's grey; use AhSection, or MenuSection in a menu (Shared/AhComponents.swift)")

    # Package.swift compiles these on Linux too, where Apple's frameworks aren't. A Mac builds a
    # stray one without a word, so it's named here. What only an Apple platform has goes under #if.
    portable = {"Foundation", "Testing", "Observation", "GRDB", "SwiftTerm"}
    imported = re.compile(r"^\s*(?:@\w+\s+)*import\s+(?:(?:struct|class|enum|protocol|typealias|func|let|var)\s+)?(\w+)")
    apart = {"Sources": {"Features", "Platform"}, "Tests": {"UI"}}
    for folder, left_out in apart.items():
        for swift in sorted((ROOT / folder).rglob("*.swift")):
            if swift.relative_to(ROOT / folder).parts[0] in left_out:
                continue
            depth = 0
            for n, line in enumerate(swift.read_text(encoding="utf-8").splitlines(), 1):
                word = line.strip()
                if word.startswith("#if"):
                    depth += 1
                elif word.startswith("#endif"):
                    depth -= 1
                elif depth == 0 and (found := imported.match(line)) and found[1] not in portable:
                    problems.append(f"{swift.relative_to(ROOT)}:{n}: imports {found[1]}, but this file is also built on Linux; Foundation has CGFloat, CGSize and CGRect, anything else goes under #if canImport({found[1]})")

    # Foundation's networking is a module of its own on Linux, and a Mac doesn't miss the import.
    networking = re.compile(r"\b(?:URLRequest|(?:HTTP)?URLResponse|URLSession(?:Configuration|\w*Task|\w*Delegate|\w*Metrics)?|URLProtocol|URLCache|HTTPCookie\w*)\b")
    for folder, left_out in apart.items():
        for swift in sorted((ROOT / folder).rglob("*.swift")):
            if swift.relative_to(ROOT / folder).parts[0] in left_out:
                continue
            text = swift.read_text(encoding="utf-8")
            if re.search(r"^#if canImport\(FoundationNetworking\)\s*\n\s*import FoundationNetworking\b", text, re.M):
                continue
            for n, line in linux_lines(text):
                if found := networking.search(line):
                    problems.append(f"{swift.relative_to(ROOT)}:{n}: names {found[0]}, but this file is also built on Linux, where that needs #if canImport(FoundationNetworking) / import FoundationNetworking / #endif")
                    break

    # A folder a test leaves in the system's stays there; on Linux that's memory. TestFolder.swift has one for the run.
    for part in ("Core", "Unit", "Integration"):
        for swift in sorted((ROOT / "Tests" / part).rglob("*.swift")):
            if swift.name != "TestFolder.swift" and re.search(r"\btemporaryDirectory\b|NSTemporaryDirectory", swift.read_text(encoding="utf-8")):
                problems.append(f"{swift.relative_to(ROOT)}: writes to the system's temporary folder; `testFolder` is removed as the run ends")

    print(f"Scanned {len(files)} native workspace files; checked scaffold, links, plist, provenance and 89 command rows.")
    if not skipped:
        print(f"Compared {len(provenance['sourceFiles'])} audited source hashes at {provenance['sourceCommit'][:12]} in this repository's history.")
    for note in skipped:
        print("SKIPPED: " + note)
    if port_kit:
        print("Compared the original port documents and archive in " + str(port_kit))
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port-kit", type=Path, help="The owner's original port/ folder, to compare its documents and archive")
    args = parser.parse_args()
    problems = check(args.port_kit.resolve() if args.port_kit else None)
    if problems:
        for problem in problems:
            print("FAIL: " + problem, file=sys.stderr)
        return 1
    print("PASS: no exact duplicates, case collisions or scaffold/provenance errors. Swift/Xcode validation is separate.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

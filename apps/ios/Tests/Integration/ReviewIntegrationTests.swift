import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// Review flows end to end through the app's `ReviewModel`, against a disposable stack: the
/// demo host's orbit-api #101 → #102 → #103 behind its stand-in `gh` and a bare repository
/// playing GitHub (`scripts/review-it.sh`). Nothing reaches GitHub.
@MainActor
@Suite(.serialized, .enabled(if: LiveHost.available && ProcessInfo.processInfo.environment["AH_REVIEW_DIR"] != nil))
struct ReviewIntegrationTests {
    static let dir = URL(fileURLWithPath: ProcessInfo.processInfo.environment["AH_REVIEW_DIR"] ?? "/nonexistent")
    static var github: URL { dir.appendingPathComponent("github") }

    /// Git, in `dir` (or anywhere, with `-C` in `args`).
    @discardableResult
    static func git(_ args: String...) throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["git"] + args
        var env = ProcessInfo.processInfo.environment
        env["GIT_AUTHOR_NAME"] = "Someone else"; env["GIT_AUTHOR_EMAIL"] = "else@example.invalid"
        env["GIT_COMMITTER_NAME"] = "Someone else"; env["GIT_COMMITTER_EMAIL"] = "else@example.invalid"
        process.environment = env
        let out = Pipe()
        process.standardOutput = out
        process.standardError = Pipe()
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw Timeout(what: "git \(args.joined(separator: " "))") }
        return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Someone else pushes to #`pr`'s branch, from a clone of their own: a new commit, its pull
    /// ref, and GitHub's idea of its head.
    static func push(_ pr: Int, branch: String, file: String, line: String) throws -> String {
        let clone = dir.appendingPathComponent("else-\(pr)")
        try? FileManager.default.removeItem(at: clone)
        try git("clone", "-q", "--branch", branch, github.appendingPathComponent("orbit-api.git").path, clone.path)
        let path = clone.appendingPathComponent(file)
        let text = (try? String(contentsOf: path, encoding: .utf8)) ?? ""
        try (text + line + "\n").write(to: path, atomically: true, encoding: .utf8)
        try git("-C", clone.path, "commit", "-qam", "A push during review")
        let head = try git("-C", clone.path, "rev-parse", "HEAD")
        try git("-C", clone.path, "push", "-q", "-f", "origin", "HEAD:\(branch)", "HEAD:refs/pull/\(pr)/head")
        let stateURL = github.appendingPathComponent("state.json")
        var state = try JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as! [String: Any]
        var prs = state["prs"] as! [[String: Any]]
        for i in prs.indices where prs[i]["number"] as? Int == pr { prs[i]["headRefOid"] = head }
        state["prs"] = prs
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL)
        return head
    }

    /// Someone else opens #`pr` on #`after` and puts #`before` on it, in the same GitHub stack.
    static func slipIn(_ pr: Int, branch: String, after: Int, before: Int) throws -> String {
        let stateURL = github.appendingPathComponent("state.json")
        var state = try JSONSerialization.jsonObject(with: Data(contentsOf: stateURL)) as! [String: Any]
        var prs = state["prs"] as! [[String: Any]]
        let under = try #require(prs.first { $0["number"] as? Int == after }?["headRefName"] as? String)
        let clone = dir.appendingPathComponent("else-\(pr)")
        try git("clone", "-q", "--branch", under, github.appendingPathComponent("orbit-api.git").path, clone.path)
        try "export const TTL_MS = 30_000;\n".write(to: clone.appendingPathComponent("src/ttl.ts"), atomically: true, encoding: .utf8)
        try git("-C", clone.path, "add", "-A")
        try git("-C", clone.path, "commit", "-qm", "Keep the time to live in one place")
        let head = try git("-C", clone.path, "rev-parse", "HEAD")
        try git("-C", clone.path, "push", "-q", "origin", "HEAD:\(branch)", "HEAD:refs/pull/\(pr)/head")
        let at = try #require(prs.firstIndex { $0["number"] as? Int == before })
        var new = prs[at]
        new["number"] = pr
        new["title"] = "Keep the time to live in one place"
        new["url"] = "https://github.com/orbit/orbit-api/pull/\(pr)"
        new["headRefName"] = branch
        new["headRefOid"] = head
        prs[at]["baseRefName"] = branch
        prs.append(new)
        state["prs"] = prs
        var stacks = state["stacks"] as! [[String: Any]]
        var order = stacks[0]["prs"] as! [Int]
        order.insert(pr, at: try #require(order.firstIndex(of: before)))
        stacks[0]["prs"] = order
        state["stacks"] = stacks
        try JSONSerialization.data(withJSONObject: state).write(to: stateURL)
        return head
    }

    static func ghState(_ pr: Int) throws -> [String: Any]? {
        let state = try JSONSerialization.jsonObject(with: Data(contentsOf: github.appendingPathComponent("state.json"))) as! [String: Any]
        return (state["prs"] as? [[String: Any]])?.first { $0["number"] as? Int == pr }
    }

    @Test func aStackIsReviewedChangedUnderTheReviewerAndMergedInOrder() async throws {
        let device = try await LiveHost.enrolled(label: "Review IT")
        let review = ReviewAPI(api: device.api)
        let summary = try await poll("the orbit-api stack", timeout: 60) { try await review.stacks().first { $0.repo == "orbit/orbit-api" } }
        _ = try await poll("its layers fetched", timeout: 60) { () -> ReviewStack? in
            let stack = try await review.sync(summary.id)
            return stack.layers.allSatisfy { $0.current != nil } && stack.layers.count == 3 ? stack : nil
        }
        let model = ReviewModel(api: device.api, hostTakesShown: { true })
        await model.open(ReviewRoute(stack: summary.id, pr: 101))
        #expect(model.layer?.pr == 101)
        let head101 = try #require(model.layer?.current?.headSha)

        // Approving names the head shown: #101 is reviewed at it.
        await model.markReviewed()
        #expect(model.error == nil)
        #expect(model.stack?.layers.first { $0.pr == 101 }?.approved == true)
        #expect(model.confidence?.review == .current)

        // #102 is pushed to while its page is open, and the host syncs the push: an approval for
        // the head the page still shows is refused and marks nothing. The page stays on the code it
        // showed, says there's a push, and goes to it when asked.
        await model.select(102)
        let shown102 = try #require(model.layer?.current?.headSha)
        let pushed = try Self.push(102, branch: "cache/invalidate", file: "src/routes/teams.ts", line: "// a push during review")
        _ = try await poll("the host at #102's new head", timeout: 30) { () -> ReviewStack? in
            let synced = try await review.sync(summary.id)
            return synced.layers.first { $0.pr == 102 }?.current?.headSha == pushed ? synced : nil
        }
        do {
            _ = try await review.approve(summary.id, pr: 102, approved: true, shown: ShownCommit(head: shown102, base: nil))
            Issue.record("an approval for the head before the push went through")
        } catch let error as APIError {
            guard case .layerMovedOn(let message) = error else { Issue.record("expected layer_moved_on, got \(error)"); return }
            #expect(message.contains("moved on"))
        }
        await model.refresh()
        #expect(model.shown?.head == shown102 && model.diff?.to == shown102, "still the code that was on screen")
        #expect(model.pushed?.current?.headSha == pushed && !model.canDecide, "the push is known, and nothing can be decided before it's shown")
        await model.showPush()
        let now102 = try #require(model.shown?.head)
        #expect(now102 == pushed && model.diff?.to == pushed && model.canDecide, "the page shows the new head")
        #expect(model.stack?.layers.first { $0.pr == 102 }?.approved == false, "the stale approval marked nothing")

        // A finding raised on the new head, at a line.
        await model.addFinding(title: "Say why the cache is dropped here", body: "", severity: .nit, path: "src/routes/teams.ts", lines: 6...6)
        #expect(model.findings(for: 102).contains { $0.title == "Say why the cache is dropped here" && $0.state == .open })

        // #103's failing lint holds it back; nothing marks it reviewed for you.
        let layer103 = try #require(model.stack?.layers.first { $0.pr == 103 })
        #expect(layer103.gates.contains { !$0.ok }, "a failing check is a closed gate")
        #expect(!layer103.approved)

        // The stack's dialog lists #101 and #102, both reviewed. While it's open someone puts a new
        // #104 between them, reviewed too: the merge is refused whole, and the dialog shows the new list.
        _ = try await review.approve(summary.id, pr: 102, shown: ShownCommit(head: now102, base: nil))
        await model.refresh()
        let dialog = MergeDialog(.stack, stack: try #require(model.stack), door: .open)
        #expect(dialog.lands.map(\.pr) == [101, 102])
        let github = try Data(contentsOf: Self.github.appendingPathComponent("state.json"))
        let head104 = try Self.slipIn(104, branch: "cache/ttl", after: 101, before: 102)
        _ = try await review.sync(summary.id)
        _ = try await review.addLayers(summary.id, prs: [104])
        _ = try await poll("#104 in the review", timeout: 30) { () -> ReviewStack? in
            let synced = try await review.sync(summary.id)
            return synced.layers.first { $0.pr == 104 }?.current?.headSha == head104 ? synced : nil
        }
        _ = try await review.update(summary.id, StackPatch(order: [101, 104, 102, 103]))
        _ = try await review.approve(summary.id, pr: 104, shown: ShownCommit(head: head104, base: nil))
        await dialog.merge(with: model, hostHoldsPlan: true)
        #expect(dialog.changed == "#104 would land too.", "got \(dialog.changed ?? dialog.failure ?? "neither")")
        #expect(dialog.stack.layers.map(\.pr) == [101, 104, 102, 103] && dialog.result == nil)
        for pr in 101...104 { #expect(try Self.ghState(pr)?["state"] as? String == "OPEN", "nothing merged: #\(pr)") }
        // One layer the same way: #102's list, from before #104 came under it.
        let alone = await model.merge(summary.id, plan: [MergeLanding(pr: 101, head: head101), MergeLanding(pr: 102, head: now102)], hostHoldsPlan: true)
        guard case .changed("#104 would land too.", _) = alone else { Issue.record("expected a changed stack, got \(alone)"); return }
        #expect(try Self.ghState(102)?["state"] as? String == "OPEN")
        // As it was, for what follows.
        try github.write(to: Self.github.appendingPathComponent("state.json"))
        _ = try await review.removeLayer(summary.id, pr: 104)
        _ = try await review.approve(summary.id, pr: 102, approved: false)
        _ = try await review.sync(summary.id)
        await model.refresh()
        #expect(model.stack?.layers.map(\.pr) == [101, 102, 103])

        // Merge and next: a stale merge intent for #101 (a head it never had) changes nothing;
        // the head it was reviewed at merges, and the next layer comes up.
        await model.select(101)
        let stale = await model.merge(summary.id, plan: [MergeLanding(pr: 101, head: String(repeating: "0", count: 40))], hostHoldsPlan: true)
        guard case .changed = stale else { Issue.record("a stale merge intent should stop at the client, got \(stale)"); return }
        #expect(try Self.ghState(101)?["state"] as? String == "OPEN", "nothing merged")
        let merged = await model.merge(summary.id, plan: [MergeLanding(pr: 101, head: head101)], hostHoldsPlan: true)
        guard case .merged(let next, _, _, _) = merged else { Issue.record("expected a merge, got \(merged)"); return }
        #expect(next == 102)
        #expect(try Self.ghState(101)?["state"] as? String == "MERGED")
        #expect(model.layer?.pr == 102, "the next layer is up")
        // The rest of the stack now targets the trunk.
        let retargeted = try await poll("#102 retargeted", timeout: 20) { try await review.stack(summary.id).layers.first { $0.pr == 102 && $0.baseRef == "main" } }
        #expect(retargeted.baseRef == "main")
        // #102 isn't reviewed at its new head: it can't land.
        let refusedMerge = await model.merge(summary.id, plan: [MergeLanding(pr: 102, head: now102)], hostHoldsPlan: true)
        guard case .refused = refusedMerge else { Issue.record("an unreviewed layer should be refused, got \(refusedMerge)"); return }
        #expect(try Self.ghState(102)?["state"] as? String == "OPEN")
    }

    /// The review's owner as the host names it: a uid, and beside it its conversation's key, which is no
    /// session's. An agent with no conversation of its own has the same for both, and hid the difference.
    @Test func theAgentAReviewNamesIsTheOneThatRuns() async throws {
        let services = AppServices(
            database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
            vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: LinuxTestTransport(),
            device: DeviceDescriptor(name: "iPad", client: DeviceDescriptor.newClientID()), allowLoopback: true)
        let app = AppModel(services: services)
        let account = try await app.enroll(address: LiveHost.origin.absoluteString, code: try await LiveHost.setupCode(), label: "Owner IT")
        defer { account.deactivate() }
        let agent = try await poll("an agent with a conversation", timeout: 30) { account.hub.rows.first { $0.title == "Payments review" && $0.dto.harnessId != nil } }
        let review = ReviewAPI(api: account.api)
        let stack = try await poll("the orbit-api stack", timeout: 60) { try await review.stacks().first { $0.repo == "orbit/orbit-api" } }
        _ = try await review.dispatch(stack.id, pr: 103, findings: [], text: "Name the limit", targetUid: agent.uid, newSessionPreset: nil)
        let owner = try await poll("its owner", timeout: 20) { try await review.stack(stack.id).owner }
        try #require(owner.uid == agent.uid && owner.key != owner.uid, "the stand-in has a conversation of its own: \(owner.key)")

        let scene = SceneModel(sceneID: "owner", app: app)
        scene.restore()
        scene.sheet = nil
        scene.open(owner)
        #expect(scene.route == .session(agent.key))
        let page = try #require(scene.session(agent.key))
        #expect(page.isLive && !page.hasEnded && page.shownTitle == "Payments review")
    }
}

/// `until`, on the main actor (the review model lives there).
@MainActor
private func poll<T>(_ what: String, timeout: Double = 10, _ check: @MainActor () async throws -> T?) async throws -> T {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if let value = try? await check() { return value }
        try await Task.sleep(for: .milliseconds(250))
    }
    if let value = try await check() { return value }
    throw Timeout(what: what)
}


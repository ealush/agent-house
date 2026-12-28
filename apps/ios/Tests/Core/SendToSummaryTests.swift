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

/// box, with two sessions and a shell, and mac behind it with one: box's models write summaries, some of them can't.
private final class Models: HTTPTransport, @unchecked Sendable {
    struct Now {
        var used: [String] = []
        /// What a model answers instead of a summary.
        var broken: [String: String] = [:]
        var asked: [String] = [], put: [String] = []
    }
    private let lock = NSLock()
    private var kept = Now()
    var now: Now { get { lock.withLock { kept } } set { lock.withLock { kept = newValue } } }

    private static func list(_ name: String, _ windows: [(uid: String, title: String, agent: String)]) -> Data {
        let rows = windows.map { #"{"id":"@\#($0.uid)","uid":"\#($0.uid)","name":"\#($0.uid)","title":"\#($0.title)","statusSource":"hook","project":"app","projectPath":"~/code/app","status":"idle","activity":1,"agent":\#($0.agent)}"# }
        let hosts = #"[{"name":"box","self":\#(name == "box"),"online":true},{"name":"mac","self":\#(name == "mac"),"online":true}]"#
        return Data(#"{"api":28,"hostname":"\#(name)","windows":[\#(rows.joined(separator: ","))],"history":[],"hosts":\#(hosts)}"#.utf8)
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        func answer(_ status: Int, _ body: String) -> (Data, HTTPURLResponse) { (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!) }
        let path = request.url!.path, body = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
        switch path {
        case "/api/state": return (Self.list("box", [("aaaa1111", "Fix the login", #""claude""#), ("bbbb2222", "Plan", #""codex""#), ("cccc3333", "dev", "null")]), answer(200, "").1)
        case "/h/mac/api/state": return (Self.list("mac", [("dddd4444", "Far", #""claude""#)]), answer(200, "").1)
        case "/api/sessions/aaaa1111/feed":
            return answer(200, #"{"entries":[{"id":"1","seq":1,"role":"user","step":"message","at":1,"parts":[{"type":"text","text":"fix it"}]},{"id":"2","seq":2,"role":"assistant","step":"message","at":2,"parts":[{"type":"text","text":"Fixed."}]}],"hasOlder":false}"#)
        case "/api/subscriptions":
            return answer(200, "[" + [("a", "Claude", false), ("b", "Gemini", false), ("m", "muse", true)].map { #"{"id":"\#($0.0)","name":"\#($0.1)","baseUrl":"","model":"m","hasKey":true,"keyHint":"","isDefault":\#($0.2),"envName":null}"# }.joined(separator: ",") + "]")
        case "/api/summarize/used":
            if request.httpMethod == "PUT" { lock.withLock { kept.put.append(body?["id"] as? String ?? "") } }
            return answer(200, #"{"used":[\#(now.used.map { "\"\($0)\"" }.joined(separator: ","))]}"#)
        case "/api/summarize":
            let id = body?["subscriptionId"] as? String ?? ""
            lock.withLock { kept.asked.append(id) }
            if let why = now.broken[id] { return answer(502, #"{"error":"\#(why)"}"#) }
            return answer(200, #"{"summary":"By \#(id)."}"#)
        default: return answer(404, "{}")
        }
    }
    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) { try await data(for: request) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.cannotConnectToHost) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func opened(_ models: Models, hostKeeps: Bool = true, kept: [String] = [], to target: SendToModel.Target = .session("bbbb2222"), keep: @escaping ([String]) -> Void = { _ in }) async -> (SendToModel, HubStore) {
    let hub = HubStore(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: models, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c")))
    hub.start()
    await eventually("both have said what runs there") { hub.row("aaaa1111") != nil && hub.row("mac/dddd4444") != nil }
    let model = SendToModel(hub: hub)
    model.target = target
    await model.open(SendToModel.Source(title: "Fix the login", uid: "aaaa1111", host: nil, api: hub.api, hostKeeps: hostKeeps, kept: kept, keep: keep))
    return (model, hub)
}

private let line = "From #aaaa1111"
private func words(_ summary: String) -> String { "\(line)\n\nSession summary:\n\(summary)\n\nLatest reply:\nFixed." }

// It starts with what you used last, "No summary" too; with nothing used, with the one that's active in Settings.
@MainActor
@Test(arguments: [([String](), "m", words("By m.")), (["a", "m"], "a", words("By a.")), (["none", "a"], "none", "\(line)\n\nFixed.")])
func sendToOpensWithTheModelUsedLast(used: [String], pick: String, text: String) async {
    let models = Models()
    models.now.used = used
    let (model, hub) = await opened(models)
    defer { hub.stop() }
    #expect(model.pick == pick)
    #expect(model.text == text)
    #expect(models.now.asked == (pick == "none" ? [] : [pick]), "asked once")
    #expect(models.now.put.isEmpty, "opening it is no choice")
    #expect(model.canSend && model.doing == nil && model.note == nil && model.summaryError == nil)
}

// The one it opened with fails: the next you've used is asked, once, and it says so.
@MainActor
@Test func aModelThatFailsIsFollowedByTheNextYouUsed() async {
    let models = Models()
    models.now.used = ["m", "none", "b", "a"]
    models.now.broken = ["m": "chat provider: 402 no credits"]
    let (model, hub) = await opened(models)
    defer { hub.stop() }
    #expect(models.now.asked == ["m", "b"])
    #expect(model.pick == "b" && model.text == words("By b."))
    #expect(model.note == "muse couldn’t: no credits. Summary by Gemini.")
    #expect(model.summaryError == nil)

    // Both fail: why, for each, and the reply stands there. No third one gets the conversation.
    models.now.broken["b"] = "chat provider timed out"
    models.now.asked = []
    let (second, again) = await opened(models)
    defer { again.stop() }
    #expect(models.now.asked == ["m", "b"])
    #expect(second.pick == "m" && second.text == "\(line)\n\nFixed." && second.canSend)
    #expect(second.summaryError == "muse couldn’t: no credits. Gemini couldn’t: timed out.")
}

// One never used isn't asked by itself: it would get the conversation without your having picked it. One you pick that fails says why.
@MainActor
@Test func aModelYouPickYourselfSaysWhyItFailed() async {
    let models = Models()
    models.now.broken = ["m": "chat provider: 404 The requested model was not found"]
    let (model, hub) = await opened(models)
    defer { hub.stop() }
    #expect(models.now.asked == ["m"])
    #expect(model.summaryError == "muse couldn’t: The requested model was not found.")
    #expect(model.text == "\(line)\n\nFixed.")

    await model.choose("a")
    #expect(model.pick == "a" && model.text == words("By a.") && model.summaryError == nil)
    models.now.broken["b"] = "chat provider unreachable"
    models.now.used = ["a"]
    await model.choose("b")
    #expect(models.now.asked == ["m", "a", "b"], "no other in its place")
    #expect(model.pick == "b" && model.summaryError == "Gemini couldn’t: unreachable.")
    #expect(model.text == "\(line)\n\nFixed.", "the other model's isn't left there under its name")
    await model.choose("none")
    #expect(models.now.put == ["none"] && model.summaryError == nil)
}

// A host too old to keep it: this device does, one that failed never.
@MainActor
@Test func onAnOlderHostTheDeviceKeepsWhatWasUsed() async {
    let models = Models()
    models.now.broken = ["m": "gone"]
    var kept: [String] = ["gone-since", "a"]
    let (model, hub) = await opened(models, hostKeeps: false, kept: kept) { kept = $0 }
    defer { hub.stop() }
    #expect(model.pick == "a" && kept == ["a", "gone-since"])
    await model.choose("m")
    #expect(kept == ["a", "gone-since"], "it failed")
    await model.choose("none")
    #expect(kept == ["none", "a", "gone-since"] && models.now.put.isEmpty)
    let (next, again) = await opened(models, hostKeeps: false, kept: kept)
    defer { again.stop() }
    #expect(next.pick == "none")
}

// The first line is one its reader can use; taken out, it stays out; and your words stay whatever you pick.
@MainActor
@Test func theLineFollowsTheTargetAndYourWordsStay() async {
    let models = Models()
    models.now.used = ["a"]
    let (model, hub) = await opened(models)
    defer { hub.stop() }
    let rest = words("By a.").dropFirst(line.count)
    model.target = .session("mac/dddd4444")
    #expect(model.text == "From \"Fix the login\"" + rest, "mac's ah doesn't know the session: no link")
    model.target = .session("cccc3333")
    #expect(model.text == rest.drop { $0 == "\n" }, "a shell would run it")
    model.target = .new
    #expect(model.text == words("By a."))

    model.text = "\(line)\n\nTests first, please.\n\nSession summary:\nBy a.\n\nLatest reply:\nFixed."
    await model.choose("b")
    #expect(model.text == "\(line)\n\nTests first, please.\n\nSession summary:\nBy b.\n\nLatest reply:\nFixed.")

    model.text = "Session summary:\nBy b. And more.\n\nLatest reply:\nFixed."
    await model.choose("a")
    #expect(model.text == "Session summary:\nBy b. And more.\n\nLatest reply:\nFixed.")
    #expect(model.pick == "b" && model.note == "You changed the summary in the message, so it stays.")
    #expect(models.now.asked == ["a", "b"], "nothing is asked for that couldn't go in")
    model.target = .session("bbbb2222")
    model.target = .session("mac/dddd4444")
    #expect(model.text.hasPrefix("Session summary:"), "the line was taken out")
}

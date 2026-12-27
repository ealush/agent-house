import Foundation
import Testing
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// While the host brings its index up to date its answer may miss something. The app asks the same again until it
// doesn't, and nobody sees it do so.

/// Answers a search with the next of `answers`, the last again and again; each names its conversations.
private final class IndexingHost: HTTPTransport, @unchecked Sendable {
    typealias Answer = (building: Bool, found: [String], total: Int)
    private let lock = NSLock()
    private var answers: [Answer]
    private(set) var limits: [String] = []
    private var open = 0
    private(set) var atOnce = 0
    var slow: Duration = .zero

    init(_ answers: [Answer]) { self.answers = answers }

    var asked: Int { lock.withLock { limits.count } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let (answer, wait): (Answer, Duration) = lock.withLock {
            open += 1
            atOnce = max(atOnce, open)
            limits.append(query.first { $0.name == "limit" }?.value ?? "")
            return (answers.count > 1 ? answers.removeFirst() : answers[0], slow)
        }
        defer { lock.withLock { open -= 1 } }
        if wait > .zero { try await Task.sleep(for: wait) }
        let body = SearchResponse(enabled: true, building: answer.building, results: answer.found.map(hit), total: answer.total, tookMs: Double(asked), notes: [])
        return (try JSONEncoder().encode(body), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

private func hit(_ name: String) -> SearchHit {
    SearchHit(kind: "transcript", host: "desk", ref: nil, uid: name, harness: "claude", harnessId: nil, title: name, cwd: "", at: 0, matches: 1, excerpts: [])
}

@MainActor
private func search(_ host: IndexingHost, for words: String = "refund") async throws -> SearchModel {
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "phone", client: "c"))
    let model = SearchModel(api: api)
    model.query.q = words
    model.search(debounce: .zero)
    try await until { model.response != nil }
    return model
}

@MainActor
private func until(_ done: () -> Bool) async throws {
    for _ in 0..<400 where !done() { try await Task.sleep(for: .milliseconds(5)) }
}

@MainActor
@Test func aSearchIsAskedAgainUntilTheIndexIsUpToDate() async throws {
    let host = IndexingHost([(true, ["a", "b"], 2), (true, ["a", "b"], 2), (false, ["new", "b", "a"], 3)])
    let model = try await search(host)
    #expect(model.response?.building == true)
    await model.askAgain(every: .milliseconds(5))
    #expect(model.response?.building == false, "the note goes")
    #expect(model.response?.results.map(\.title) == ["a", "b", "new"], "the rows shown stay where they are, what's new comes after")
    #expect(host.asked == 3 && host.atOnce == 1)
    await model.askAgain(every: .milliseconds(5))
    #expect(host.asked == 3, "up to date: nothing more to ask")
}

@MainActor
@Test func askingAgainKeepsThePagesLoaded() async throws {
    let names = (1...45).map { "s\($0)" }
    let host = IndexingHost([(true, Array(names.prefix(20)), 45), (false, Array(names[20..<40]), 45), (false, Array(names.prefix(40)), 45)])
    let model = try await search(host)
    await model.more()
    #expect(model.response?.results.count == 40)
    #expect(model.response?.building == true, "the first page may still miss something")
    await model.askAgain(every: .milliseconds(5))
    #expect(model.response?.results.map(\.title) == Array(names.prefix(40)) && model.response?.building == false)
    #expect(host.limits == ["20", "20", "40"])
}

@MainActor
@Test func aNewSearchAndLeavingEndTheAsking() async throws {
    let host = IndexingHost([(true, ["old"], 1), (true, ["late"], 1), (false, ["new"], 1)])
    let model = try await search(host)
    host.slow = .milliseconds(60)
    let asking = Task { await model.askAgain(every: .milliseconds(5)) }
    try await until { host.asked == 2 }
    model.query.q = "invoice"
    model.search(debounce: .zero)
    try await until { model.response?.results.first?.title == "new" }
    await asking.value
    #expect(model.response?.results.map(\.title) == ["new"], "the old question's late answer isn't shown")

    let left = IndexingHost([(true, ["a"], 1)])
    let other = try await search(left)
    let leaving = Task { await other.askAgain(every: .milliseconds(5)) }
    try await until { left.asked >= 3 }
    leaving.cancel()
    await leaving.value
    let asked = left.asked
    try await Task.sleep(for: .milliseconds(60))
    #expect(left.asked == asked, "out of view, it asks no more")
}

@MainActor
@Test func theSwitcherAsksAgainToo() async throws {
    let host = IndexingHost([(true, [], 0), (true, ["a"], 1), (false, ["b", "a"], 2)])
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "phone", client: "c"))
    let content = SwitcherContent { try await api.search($0, allHosts: true) }
    content.update("refund", debounce: .zero)
    await content.settle()
    #expect(content.building && content.note == "Indexing conversations…")
    await content.askAgain(every: .milliseconds(5))
    #expect(!content.building && content.note == nil && content.hits.map(\.title) == ["a", "b"])
    #expect(host.asked == 3)
}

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

/// A host's end of a terminal: attached at once, it keeps what arrives in the order it does. `send` runs off the
/// connection's actor, as the real socket's does.
private final class RecordingSocket: WebSocketConnection, @unchecked Sendable {
    private let lock = NSLock()
    private var frames: [String] = []
    private var greeted = false
    private var closed = false
    private var held: [CheckedContinuation<Void, Never>] = []
    private var holding = false

    /// The input that arrived, piece by piece.
    var input: [String] {
        lock.withLock { frames }.compactMap { frame in
            (try? JSONSerialization.jsonObject(with: Data(frame.utf8)) as? [String: Any]).flatMap { $0["t"] as? String == "i" ? $0["d"] as? String : nil }
        }
    }
    var isClosed: Bool { lock.withLock { closed } }
    var waiting: Int { lock.withLock { held.count } }

    /// What's sent waits, as on a slow road, until `release`.
    func hold() { lock.withLock { holding = true } }
    func release() {
        lock.withLock { () -> [CheckedContinuation<Void, Never>] in
            defer { held = []; holding = false }
            return held
        }.forEach { $0.resume() }
    }

    func open() {}
    func send(_ message: WebSocketMessage) async throws {
        guard case .text(let text) = message else { return }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let now = lock.withLock { () -> Bool in
                if holding { held.append(continuation) }
                return !holding
            }
            if now { continuation.resume() }
        }
        lock.withLock { frames.append(text) }
    }
    func receive() async throws -> WebSocketMessage {
        if lock.withLock({ defer { greeted = true }; return !greeted }) { return .text("") }
        while !lock.withLock({ closed }) { try await Task.sleep(for: .milliseconds(5)) }
        throw URLError(.networkConnectionLost)
    }
    func close(code: Int) { lock.withLock { closed = true } }
    var closeCode: Int? { nil }
    var upgradeStatus: Int? { nil }
}

private final class SocketHost: HTTPTransport, @unchecked Sendable {
    let socket = RecordingSocket()
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.unsupportedURL) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.unsupportedURL) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { socket }
}

@MainActor private func attached(undelivered: @escaping @MainActor () -> Void = {}) async throws -> (TerminalOutbox, RecordingSocket) {
    let host = SocketHost()
    let api = APIClient(origin: URL(string: "https://box.tail.ts.net")!, transport: host, credentials: AccountCredentials(token: "device", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "test"))
    let connection = TerminalConnection(api: api) { "@1" }
    await connection.start()
    try await until { await connection.isConnected }
    return (TerminalOutbox(connection, undelivered: undelivered), host.socket)
}

/// On a slow road, closed while pieces wait: what was typed still goes out, the emulator's answers don't, and the
/// connection ends after them.
@MainActor @Test func aClosingTerminalSendsWhatWasTypedAndAnswersNoMore() async throws {
    let (outbox, socket) = try await attached()
    socket.hold()
    outbox.put(.typed("a"))
    try await until { socket.waiting == 1 }
    outbox.put(.answer("\u{1b}[8;15;49t"))
    outbox.put(.typed("b"))
    outbox.put(.answer("\u{1b}[4;300;500t"))
    outbox.close()
    outbox.put(.answer("\u{1b}[?1;2c"))
    socket.release()
    try await until { socket.isClosed }
    #expect(socket.input == ["a", "b"])
}

/// A key that finds no connection is said not to be sent; an answer nobody typed isn't.
@MainActor @Test func onlyWhatWasTypedIsReportedAsNotSent() async throws {
    let api = APIClient(origin: URL(string: "https://box.tail.ts.net")!, transport: SocketHost(), credentials: AccountCredentials(token: "device", onRejected: {}), device: DeviceDescriptor(name: "iPad", client: "test"))
    var reported = 0
    let outbox = TerminalOutbox(TerminalConnection(api: api) { "@1" }) { reported += 1 }
    outbox.put(.answer("\u{1b}[8;15;49t"))
    outbox.put(.typed("a"))
    outbox.put(.answer("\u{1b}[4;300;500t"))
    outbox.put(.typed("b"))
    try await until { reported >= 2 }
    #expect(reported == 2)
    outbox.close()
}

@MainActor private func until(_ met: () async -> Bool) async throws {
    for _ in 0..<2000 {
        if await met() { return }
        try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("it never came")
}

/// tmux asks for its window's size in cells and in pixels, and takes the second answer as the end: a first one that
/// arrives after it is typed into the agent's input, as "[8;15;49t".
@MainActor @Test func whatATerminalSendsArrivesInItsOrder() async throws {
    let (outbox, socket) = try await attached()
    let sent = (0..<2000).map { $0 % 3 == 0 ? "key \($0)" : "answer \($0)" }
    for piece in sent { outbox.put(piece.hasPrefix("key") ? .typed(piece) : .answer(piece)) }
    try await until { socket.input.count == sent.count }
    let arrived = socket.input
    let astray = zip(sent, arrived).filter { $0 != $1 }.count
    #expect(astray == 0, "\(astray) of \(sent.count) pieces out of their place, the first after \(zip(sent, arrived).prefix { $0 == $1 }.count)")
    outbox.close()
}

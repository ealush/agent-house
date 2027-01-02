#if !SWIFT_PACKAGE && canImport(UIKit)
import Network
import Observation
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A picture in a reply over a connection that breaks, is slow, is given up on, or is gone and
/// back (a phone with a weak signal). Over a real server on this device, which does each.
@MainActor
struct PictureRetryTests {
    /// Whatever breaks the first askings, it comes by itself.
    @Test(arguments: [HalfBroken.How.cutOffHalfway, .hungUp, .serverError])
    func aTransferThatBrokeIsAskedForAgain(how: HalfBroken.How) async throws {
        let host = try await HalfBroken(how: how, broken: 2)
        defer { host.stop() }
        try await Screen(host.files).until("the picture") { $0.pink }
        #expect(host.asked == 3)
    }

    /// Slow isn't broken: it's waited for, and asked for once.
    @Test func aSlowTransferArrives() async throws {
        let host = try await HalfBroken(how: .slow, broken: 99)
        defer { host.stop() }
        try await Screen(host.files).until("the picture") { $0.pink }
        #expect(host.asked == 1)
    }

    /// Scrolled away while it was on its way, then back.
    @Test func aLoadGivenUpOnIsNotRememberedAsMissing() async throws {
        let host = try await HalfBroken(how: .stalls, broken: 1)
        defer { host.stop() }
        let path = "/tmp/\(UUID().uuidString).png"
        let first = try Screen(host.files, path: path)
        try await first.until("the asking") { _ in host.asked == 1 }
        first.close()
        try await Task.sleep(for: .milliseconds(200))
        try await Screen(host.files, path: path).until("the picture, asked for again") { $0.pink }
    }

    /// Out of reach longer than it goes on asking: it stays a box that can be asked again,
    /// and asks by itself when the host is back, or the app in front.
    @Test(arguments: ["the host back", "the app in front"])
    func aPictureThatCouldNotComeIsAskedForWhen(_ what: String) async throws {
        // Not a hang-up: the system asks again by itself after one, and the count is its own.
        let host = try await HalfBroken(how: .serverError, broken: 99)
        defer { host.stop() }
        let reach = Reach()
        var files = host.files
        files.returns = { reach.returns }
        let screen = try Screen(files)
        try await screen.until("the last asking", for: .seconds(30)) { _ in host.asked == PictureAsk.pauses.count + 1 }
        try await Task.sleep(for: .seconds(1))
        #expect(!screen.pink)
        host.heal()
        if what == "the host back" { reach.returns += 1 }
        else { NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil) }
        try await screen.until("the picture") { $0.pink }
    }

    @Test func aFileThatIsNotThereIsNotAskedForAgain() async throws {
        let host = try await HalfBroken(how: .notThere, broken: 99)
        defer { host.stop() }
        let reach = Reach()
        var files = host.files
        files.returns = { reach.returns }
        let path = "/tmp/\(UUID().uuidString).png"
        let screen = try Screen(files, path: path)
        try await screen.until("the asking") { _ in host.asked == 1 }
        try await Task.sleep(for: .seconds(2))
        reach.returns += 1
        NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        screen.close()
        let again = try Screen(files, path: path)
        try await Task.sleep(for: .seconds(2))
        #expect(host.asked == 1)
        again.close()
    }

    /// The composer's kept picture: one on its way isn't started over when the app comes to the front.
    @Test func aKeptPictureOnItsWayIsLeftToCome() async throws {
        let asked = Asked()
        let folder = testFolder.appendingPathComponent(UUID().uuidString)
        var files = HostFiles(load: { _ in nil })
        files.kept = HostFileStore(fetch: { _, _, _, _, _ in
            await asked.one()
            try await Task.sleep(for: .seconds(2))
            throw APIError.notFound("no such file")
        }, folder: folder)
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let path = "/tmp/\(UUID().uuidString).png"
        let view = KeptPicture(attachment: .picture(path), side: 60, place: "kept").environment(\.hostFiles, files)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: view)
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(500))
        NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        try await Task.sleep(for: .seconds(3))
        #expect(asked.count == 1)
    }

    @MainActor final class Asked {
        private(set) var count = 0
        func one() { count += 1 }
    }

    @Observable @MainActor final class Reach { var returns = 0 }

    /// A picture in a window of its own.
    @MainActor private final class Screen {
        private let window: UIWindow

        init(_ files: HostFiles, path: String = "/tmp/\(UUID().uuidString).png") throws {
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            let view = HostImage(source: path).frame(width: 360).environment(\.hostFiles, files)
            window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 393, height: 600)
            window.rootViewController = UIHostingController(rootView: view)
            window.isHidden = false
        }

        func close() {
            window.isHidden = true
            window.rootViewController = nil
        }

        /// Whether the picture (all pink) is on it.
        var pink: Bool {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let image = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            guard let cg = image.cgImage else { return false }
            var pixels = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
            pixels.withUnsafeMutableBytes { buffer in
                let context = CGContext(data: buffer.baseAddress, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
                context?.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            }
            return stride(from: 0, to: pixels.count, by: 4).count { pixels[$0] > 200 && pixels[$0 + 1] < 40 && pixels[$0 + 2] > 200 } > 10_000
        }

        func until(_ what: String, for limit: Duration = .seconds(20), _ met: (Screen) -> Bool, sourceLocation: SourceLocation = #_sourceLocation) async throws {
            let end = ContinuousClock.now + limit
            while ContinuousClock.now < end {
                if met(self) { return }
                try await Task.sleep(for: .milliseconds(100))
            }
            Issue.record("never came: \(what)", sourceLocation: sourceLocation)
        }
    }
}

/// A host on this device that answers `GET /api/fs/file` with a picture, badly for its first
/// `broken` askings.
final class HalfBroken: @unchecked Sendable {
    enum How: Sendable { case cutOffHalfway, hungUp, serverError, slow, stalls, notThere }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "half-broken")
    private let lock = NSLock()
    private var count = 0
    private var broken: Int
    private var open: [NWConnection] = []
    private let how: How
    private let picture: Data
    private(set) var origin = URL(string: "http://127.0.0.1")!

    var asked: Int { lock.withLock { count } }
    func heal() { lock.withLock { broken = 0 } }

    @MainActor init(how: How, broken: Int) async throws {
        self.how = how
        self.broken = broken
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        picture = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200), format: format).pngData { context in
            UIColor(red: 1, green: 0, blue: 1, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
        }
        listener = try NWListener(using: .tcp, on: .any)
        listener.newConnectionHandler = { [weak self] connection in self?.take(connection) }
        let states = AsyncStream<Bool> { made in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready: made.yield(true)
                case .failed, .cancelled: made.yield(false)
                default: break
                }
            }
        }
        listener.start(queue: queue)
        var ready = false
        for await state in states {
            ready = state
            break
        }
        try #require(ready)
        origin = URL(string: "http://127.0.0.1:\(try #require(listener.port).rawValue)")!
    }

    /// Read through the app's own client and transport.
    var files: HostFiles {
        let api = APIClient(origin: origin, transport: URLSessionTransport(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "test"))
        return HostFiles(place: api.place, load: { path in try await api.file(path) })
    }

    func stop() {
        listener.cancel()
        lock.withLock { open }.forEach { $0.cancel() }
    }

    private func take(_ connection: NWConnection) {
        lock.withLock { open.append(connection) }
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
            guard let self, data != nil else { return connection.cancel() }
            let bad = self.lock.withLock {
                self.count += 1
                return self.count <= self.broken
            }
            self.answer(connection, how: bad ? self.how : nil)
        }
    }

    private func answer(_ connection: NWConnection, how: How?) {
        func head(_ status: String, _ length: Int) -> Data {
            Data("HTTP/1.1 \(status)\r\nContent-Type: image/png\r\nContent-Length: \(length)\r\nConnection: close\r\n\r\n".utf8)
        }
        func send(_ data: Data, then: @escaping @Sendable () -> Void = {}) {
            connection.send(content: data, completion: .contentProcessed { _ in then() })
        }
        let whole = head("200 OK", picture.count) + picture
        let half = head("200 OK", picture.count) + picture.prefix(picture.count / 2)
        switch how {
        case nil: send(whole) { connection.cancel() }
        case .cutOffHalfway: send(half) { connection.cancel() }
        case .hungUp: connection.cancel()
        case .serverError: send(head("503 Service Unavailable", 0)) { connection.cancel() }
        case .notThere:
            let body = Data(#"{"error":"no such file or directory: /x.png"}"#.utf8)
            send(head("404 Not Found", body.count) + body) { connection.cancel() }
        case .slow:
            send(half)
            queue.asyncAfter(deadline: .now() + 4) { send(self.picture.suffix(from: self.picture.count / 2)) { connection.cancel() } }
        case .stalls: send(half)
        }
    }
}
#endif

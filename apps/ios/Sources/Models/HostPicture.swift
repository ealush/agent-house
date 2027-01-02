import Foundation

/// Why a picture didn't come.
enum PictureFault: Error, Equatable, Sendable {
    /// The connection broke, or the host couldn't answer just now: worth asking again.
    case unreached
    /// Nothing there. With the host's own words when it has more to say (an upload it removed).
    case absent(String?)
    /// Not to be shown (outside the folders the host serves, not a picture): asking again won't help.
    case refused

    static func of(_ error: any Error) -> PictureFault {
        if let fault = error as? PictureFault { return fault }
        switch APIError.wrap(error) {
        case .notFound(let message): return .absent(message.hasPrefix("no such file") ? nil : message)
        case .forbidden, .unauthorized, .decoding: return .refused
        case .server(let status, _) where (400..<500).contains(status) && status != 408: return .refused
        default: return .unreached
        }
    }
}

enum PictureAsk {
    /// The pauses before it's asked for again, by itself.
    static let pauses: [Duration] = [.seconds(1), .seconds(3), .seconds(8)]

    /// Asks, and again after each pause while the host can't be reached. Nil: whoever asked
    /// gave up (scrolled away, the page left), which says nothing about the picture.
    @MainActor static func run<Value>(
        pauses: [Duration] = pauses,
        sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        asking: () -> Void = {},
        pausing: () -> Void = {},
        _ fetch: () async throws -> Value
    ) async -> Result<Value, PictureFault>? {
        var left = pauses[...]
        while !Task.isCancelled {
            asking()
            do {
                return .success(try await fetch())
            } catch {
                if Task.isCancelled { return nil }
                let fault = PictureFault.of(error)
                guard fault == .unreached, let pause = left.popFirst() else { return .failure(fault) }
                pausing()
                do { try await sleep(pause) } catch { return nil }
            }
        }
        return nil
    }
}

/// Pictures the host said it hasn't got, or won't show: not asked for again for a while, by a
/// row laid out anew. A broken connection is never kept here, nor a load given up on.
@MainActor
final class PictureMisses {
    static let shared = PictureMisses()
    static let keep: TimeInterval = 60
    private var misses: [String: (fault: PictureFault, at: Date)] = [:]
    private let now: () -> Date

    init(now: @escaping () -> Date = Date.init) { self.now = now }

    func note(_ fault: PictureFault, for key: String) {
        guard fault != .unreached else { return }
        misses[key] = (fault, now())
    }

    func recent(_ key: String) -> PictureFault? {
        guard let miss = misses[key], now().timeIntervalSince(miss.at) < Self.keep else { return nil }
        return miss.fault
    }
}

import Foundation

/// A clock that stands still till the test moves it: what a timer does at a moment is then the same on a busy machine.
final class HeldClock: Clock, @unchecked Sendable {
    struct Instant: InstantProtocol {
        var offset: Duration = .zero
        func advanced(by duration: Duration) -> Instant { Instant(offset: offset + duration) }
        func duration(to other: Instant) -> Duration { other.offset - offset }
        static func < (a: Instant, b: Instant) -> Bool { a.offset < b.offset }
    }

    private let lock = NSLock()
    private var time = Instant()
    private var nextID = 0
    private var sleepers: [Int: (until: Instant, wake: CheckedContinuation<Void, any Error>)] = [:]

    var now: Instant { lock.withLock { time } }
    let minimumResolution: Duration = .zero
    /// How many wait for a time to come.
    var waiting: Int { lock.withLock { sleepers.count } }

    /// Someone has begun to wait: what they do before that has been done.
    func someoneWaits() async {
        while waiting == 0 { await Task.yield() }
    }

    /// `waking` false: the time passes, but no one is told yet, as on a machine that's behind.
    func advance(by duration: Duration, waking: Bool = true) {
        let due = lock.withLock {
            time = time.advanced(by: duration)
            let due = waking ? sleepers.filter { $0.value.until <= time } : [:]
            for id in due.keys { sleepers[id] = nil }
            return due.values.map(\.wake)
        }
        for wake in due { wake.resume() }
    }

    func sleep(until deadline: Instant, tolerance: Duration?) async throws {
        let id = lock.withLock {
            nextID += 1
            return nextID
        }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (wake: CheckedContinuation<Void, any Error>) in
                enum Now { case wait, over, cancelled }
                let now: Now = lock.withLock {
                    if Task.isCancelled { return .cancelled }
                    if deadline <= time { return .over }
                    sleepers[id] = (deadline, wake)
                    return .wait
                }
                switch now {
                case .wait: break
                case .over: wake.resume()
                case .cancelled: wake.resume(throwing: CancellationError())
                }
            }
        } onCancel: {
            lock.withLock { sleepers.removeValue(forKey: id)?.wake }?.resume(throwing: CancellationError())
        }
    }
}

import Foundation

/// How long a notice stays: its time, or until the finger that's on it by then lets go. Its time ran out under the
/// finger, and it slid away from it.
@MainActor
final class Stay {
    var leave: () -> Void = {}
    var isHeld = false { didSet { if isOver, !isHeld { leave() } } }
    private var isOver = false

    /// Its time, from the start again each time it's said.
    func run(for time: Duration) async {
        isOver = false
        guard (try? await Task.sleep(for: time)) != nil else { return }
        isOver = true
        if !isHeld { leave() }
    }
}

/// A time that stands still while it's held, and goes on where it was. The finished notices leave together by it.
@MainActor
final class Countdown {
    private let clock: any Clock<Duration>
    private var said: Int?
    private(set) var left: Duration = .zero

    init(clock: any Clock<Duration> = ContinuousClock()) { self.clock = clock }

    /// True once the time is up. `said` anew, it starts from the whole of it.
    func run(for time: Duration, said: Int, held: Bool) async -> Bool {
        if self.said != said {
            self.said = said
            left = time
        }
        guard !held else { return false }
        var isUp = false
        let gone = await clock.measure { isUp = (try? await clock.sleep(for: left)) != nil }
        if !isUp, self.said == said { left = max(.zero, left - gone) }
        return isUp
    }
}

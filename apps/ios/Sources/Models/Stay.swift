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

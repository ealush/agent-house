import Foundation
import Observation

/// Says that a copy worked, for a moment after each one: a second tap starts the moment again. Left to the
/// first tap's clock, its check was gone almost as it came.
@MainActor
@Observable
final class Copied {
    private(set) var isShown = false
    @ObservationIgnored private var ending: Task<Void, Never>?
    @ObservationIgnored private let moment: Duration

    /// How a moment is waited out: really, but for a test, which ends each by hand.
    @ObservationIgnored private let wait: @MainActor (Duration) async -> Void

    init(for moment: Duration = .seconds(1.5), wait: @escaping @MainActor (Duration) async -> Void = { try? await Task.sleep(for: $0) }) {
        self.moment = moment
        self.wait = wait
    }

    @discardableResult
    func say() -> Task<Void, Never> {
        ending?.cancel()
        isShown = true
        let ending = Task { [moment, wait] in
            await wait(moment)
            if !Task.isCancelled { isShown = false }
        }
        self.ending = ending
        return ending
    }
}

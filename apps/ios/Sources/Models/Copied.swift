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
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void

    init(for moment: Duration = .seconds(1.5), sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.moment = moment
        self.sleep = sleep
    }

    @discardableResult
    func say() -> Task<Void, Never> {
        ending?.cancel()
        isShown = true
        let ending = Task { [moment, sleep] in
            try? await sleep(moment)
            if !Task.isCancelled { isShown = false }
        }
        self.ending = ending
        return ending
    }
}

import Foundation

/// What a host is asked while somebody waits for it: no answer by then is none for now, and holds nothing up.
@MainActor
enum InTime {
    private final class Once { var over = false }

    /// The answer, or by `limit` that there's none. The question isn't called off: `late` gets an answer that comes after all.
    static func ask<T: Sendable>(_ limit: Duration, _ question: @escaping @MainActor () async throws -> T, late: @escaping @MainActor (T) -> Void = { _ in }) async -> Result<T, any Error> {
        let once = Once()
        return await withCheckedContinuation { said in
            Task {
                let answer: Result<T, any Error>
                do { answer = .success(try await question()) } catch { answer = .failure(error) }
                if !once.over {
                    once.over = true
                    said.resume(returning: answer)
                } else if case .success(let after) = answer { late(after) }
            }
            Task {
                try? await Task.sleep(for: limit)
                guard !once.over else { return }
                once.over = true
                said.resume(returning: .failure(APIError.transport("No answer yet.")))
            }
        }
    }
}

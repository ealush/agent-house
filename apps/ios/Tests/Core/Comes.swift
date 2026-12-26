import Testing

/// Waits for what something else brings about, then goes on at once. It looks some four thousand times, counted and
/// not timed, so a machine that is slow to get round to it is given longer. Then it fails with what never came, and
/// ends the test there: a test that waits for ever says nothing at all.
func comes(
    _ what: String, looks: Int = 4000, isolation: isolated (any Actor)? = #isolation,
    sourceLocation: SourceLocation = #_sourceLocation, _ met: () async -> Bool
) async throws {
    for _ in 0..<looks {
        if await met() { return }
        try await Task.sleep(for: .milliseconds(5))
    }
    Issue.record("never came: \(what)", sourceLocation: sourceLocation)
    throw NeverCame()
}

private struct NeverCame: Error {}

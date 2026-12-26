import Foundation
import Testing

/// How long the processor worked on this, on the thread that runs it. For a limit on how much work
/// something is: a clock on the wall also counts the time in which a busy machine ran something else.
func processorTime(_ work: () -> Void) -> Duration {
    let start = threadTime()
    work()
    return threadTime() - start
}

private func threadTime() -> Duration {
    var time = timespec()
    // A clock that can't be read would let every limit pass.
    guard clock_gettime(CLOCK_THREAD_CPUTIME_ID, &time) == 0 else { fatalError("no processor time: errno \(errno)") }
    return .seconds(Int64(time.tv_sec)) + .nanoseconds(Int64(time.tv_nsec))
}

@Test func processorTimeCountsTheWorkAndNotTheWait() {
    let waited = processorTime { Thread.sleep(forTimeInterval: 0.3) }
    #expect(waited < .milliseconds(100), "\(waited)")
    var letters = 0
    let worked = processorTime { for i in 0..<20_000 { letters += String(i).count } }
    #expect(letters == 88_890)
    #expect(worked > .zero)
}

import Foundation

/// How the work on something grows with its size, for what must take one pass: about 1 when `times` as much of it
/// takes `times` the work, and well past `onePass` when its square does. Compared with itself, and in this thread's
/// own processor time, so a slow or busy machine reads the same as a quick one.
func growth(_ times: Int, small: () -> Void, large: () -> Void) -> Double {
    // The least of a few: what else the machine does only ever adds.
    let little = work(5, small), much = work(3, large)
    return Double(much) / Double(little) / Double(times)
}

/// One pass measured 0.4 to 1.8 on a crowded machine; the slowest-growing fault these tests were written for 11.
let onePass = 4.0

/// Nanoseconds this thread itself spent on it, the least of `tries`.
private func work(_ tries: Int, _ body: () -> Void) -> Int {
    func now() -> Int {
        var time = timespec()
        clock_gettime(CLOCK_THREAD_CPUTIME_ID, &time)
        return Int(time.tv_sec) * 1_000_000_000 + Int(time.tv_nsec)
    }
    return (0..<tries).map { _ in let from = now(); body(); return now() - from }.min() ?? 0
}

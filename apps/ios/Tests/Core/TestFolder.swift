import Foundation

/// Where a test puts what it writes: one folder for the whole run, removed as the run ends. Each test
/// used to leave a folder of its own in the system's, 250 a run, and on Linux that's memory.
/// `scripts/check-workspace.py` keeps the tests to it.
let testFolder: URL = {
    let files = FileManager.default
    let mark = "ah-app-tests-"
    // Those of runs that were cut off: named for a process that's gone.
    for left in (try? files.contentsOfDirectory(at: files.temporaryDirectory, includingPropertiesForKeys: nil)) ?? [] where left.lastPathComponent.hasPrefix(mark) {
        guard let run = Int32(left.lastPathComponent.dropFirst(mark.count).prefix { $0 != "-" }), kill(run, 0) == -1, errno == ESRCH else { continue }
        try? files.removeItem(at: left)
    }
    let folder = files.temporaryDirectory.appendingPathComponent("\(mark)\(ProcessInfo.processInfo.processIdentifier)-\(UUID().uuidString)", isDirectory: true)
    do { try files.createDirectory(at: folder, withIntermediateDirectories: true) } catch { fatalError("no folder for the tests: \(error)") }
    atexit { try? FileManager.default.removeItem(at: testFolder) }
    return folder
}()

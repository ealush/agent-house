import Foundation

/// Where things sit in a layer's diff, worked out apart from drawing it.
enum ReviewDiffPlaces {
    /// Each open finding with a line, and the lines of `lines` it's about: every line of its
    /// range on the new side (a removed line keeps its old number, so it's never one of them).
    static func findings(_ findings: [Finding], in lines: [DiffLine]) -> [(finding: Finding, lines: [Int])] {
        findings.compactMap { f in
            guard let start = f.lineStart else { return nil }
            let end = max(start, f.lineEnd ?? start)
            let at = lines.indices.filter { i in lines[i].kind != .del && lines[i].number.map { (start...end).contains($0) } == true }
            return at.isEmpty ? nil : (f, at)
        }
    }

    /// Each file by its name, with as much of its folder as tells it from another of the same
    /// name: two `relationships.ts` read the same in a list of names.
    static func names(_ paths: [String]) -> [String: String] {
        var out: [String: String] = [:]
        for path in paths {
            let parts = path.split(separator: "/").map(String.init)
            var depth = 1
            while depth < parts.count {
                let tail = parts.suffix(depth).joined(separator: "/")
                if !paths.contains(where: { $0 != path && ($0 == tail || $0.hasSuffix("/" + tail)) }) { break }
                depth += 1
            }
            out[path] = parts.suffix(depth).joined(separator: "/")
        }
        return out
    }
}

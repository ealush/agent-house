import Foundation

/// A model's briefing on a layer: headed parts, the first saying what the layer does.
struct ReviewBriefing: Equatable, Sendable {
    /// What it does, without its heading.
    let lead: String
    /// The parts after it, whole; empty when there's only one.
    let rest: String
    /// The other parts' names, for the control that shows them.
    let parts: [String]

    init(_ text: String) {
        let lines = text.components(separatedBy: "\n")
        var fenced = false
        var heads: [Int] = []
        for (i, line) in lines.enumerated() {
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") { fenced.toggle() }
            if !fenced, Self.heading(line) != nil { heads.append(i) }
        }
        // Words before the first heading are the lead; else it's the first part.
        let opens = heads.first.map { first in lines[..<first].contains { !$0.trimmingCharacters(in: .whitespaces).isEmpty } } ?? true
        let cut = (opens ? heads.first : heads.dropFirst().first) ?? lines.count
        let start = opens ? 0 : heads[0] + 1
        lead = lines[start..<cut].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        rest = lines[cut...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        parts = heads.filter { $0 >= cut }.compactMap { Self.heading(lines[$0]) }
    }

    /// "How it fits, look closely at, tests".
    var restWords: String {
        parts.enumerated().map { $0.offset == 0 ? $0.element : $0.element.prefix(1).lowercased() + $0.element.dropFirst() }.joined(separator: ", ")
    }

    /// The words of a markdown heading, or of a line that is one bold run.
    private static func heading(_ line: String) -> String? {
        let line = line.trimmingCharacters(in: .whitespaces)
        if line.hasPrefix("#") {
            let words = line.drop { $0 == "#" }
            guard line.count - words.count <= 6, words.first == " " else { return nil }
            return words.trimmingCharacters(in: .whitespaces)
        }
        guard line.count > 4, line.hasPrefix("**"), line.hasSuffix("**") else { return nil }
        let words = line.dropFirst(2).dropLast(2)
        return words.contains("**") ? nil : String(words).trimmingCharacters(in: CharacterSet(charactersIn: " :"))
    }
}

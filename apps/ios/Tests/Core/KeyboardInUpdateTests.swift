import Foundation
import Testing

/// A view asked to take or give up the keyboard while SwiftUI updates it can freeze the app for good: UIKit
/// answers at once, asks the hosting view who's in the way, and SwiftUI goes round in the update it's in.
/// On an iPad, New Note with the message box focused did. So it's asked a turn later, everywhere.
@Test func noViewAsksForTheKeyboardWhileItIsUpdated() throws {
    let sources = (0..<3).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }.appendingPathComponent("Sources")
    let files = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)).compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    var updates = 0
    for file in files {
        let text = try String(contentsOf: file, encoding: .utf8)
        for name in ["func updateUIView(", "func updateUIViewController("] {
            var rest = text[...]
            while let start = rest.range(of: name) {
                rest = rest[start.upperBound...]
                guard let body = block(rest) else { continue }
                updates += 1
                let now = withoutLater(body)
                #expect(!now.contains("becomeFirstResponder()") && !now.contains("resignFirstResponder()"), "\(file.lastPathComponent): \(name) asks for the keyboard inside the update")
            }
        }
    }
    #expect(updates > 10, "found the updates to read")
}

/// From the first `{` to the `}` that ends it.
private func block(_ text: Substring) -> Substring? {
    guard let open = text.firstIndex(of: "{") else { return nil }
    var depth = 0
    for i in text[open...].indices {
        if text[i] == "{" { depth += 1 }
        if text[i] == "}" { depth -= 1; if depth == 0 { return text[open...i] } }
    }
    return nil
}

/// Without what's put off to a later turn.
private func withoutLater(_ body: Substring) -> String {
    var out = String(body)
    while let put = out.range(of: "DispatchQueue.main.async {"), let later = block(out[put.lowerBound...]) {
        out.removeSubrange(put.lowerBound..<later.endIndex)
    }
    return out
}

import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func stateLabelsAndTonesMatchTheWeb() throws {
    let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    let data = try Data(contentsOf: root.appendingPathComponent("packages/design/status.json"))
    let shared = try JSONDecoder().decode([String: String].self, from: data)
    #expect(Dictionary(uniqueKeysWithValues: DisplayState.all.map { ($0.label, $0.tone.rawValue) }) == shared)
    #expect(DisplayState.all.filter { $0.tone == .request } == [.session(.needsYou)])
}

@Test func statusLabelsAreLegibleAcrossPalettes() {
    for palette in [ThemePalette.dark, .light] + BuiltinPalette.all.map(\.palette) {
        for tone in StatusTone.allCases {
            let pair = palette.statusColors(tone)
            #expect(pair.contrast >= 4.5, "\(tone.rawValue) \(pair.ink) on \(pair.base)")
        }
    }
}

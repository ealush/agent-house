import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// A project's color, for its small name in lists: the same as the web's, in ah's two palettes and in every theme.

private let palettes: [(id: String, palette: ThemePalette)] = [("ah-dark", .dark), ("ah-light", .light)] + BuiltinPalette.all.map { ($0.id, $0.palette) }

/// `packages/protocol/room-cases.json`: what both clients are held to.
private struct ProjectCases: Decodable {
    struct Theme: Decodable { let colors: [String] }
    /// None for the home folder, which is no project.
    let projects: [String: Int?]
    let themes: [String: Theme]

    static func read() throws -> ProjectCases {
        let root = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        return try JSONDecoder().decode(ProjectCases.self, from: Data(contentsOf: root.appendingPathComponent("packages/protocol/room-cases.json")))
    }
}

@Test func aProjectHasTheSameColorInBothClients() throws {
    let cases = try ProjectCases.read()
    #expect(cases.projects.count >= 16 && cases.projects["Home"] == .some(nil))
    for (name, hue) in cases.projects { #expect(ProjectColor.hue(of: name) == hue, "\(name)") }
    #expect(Set(cases.themes.keys) == Set(palettes.map(\.id)))
    for (id, palette) in palettes {
        let theme = try #require(cases.themes[id])
        #expect(ProjectColor.hues.indices.map { ProjectColor.color($0, in: palette) } == theme.colors, "\(id)")
    }
}

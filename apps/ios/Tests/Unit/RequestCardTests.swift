#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A request's card as it's drawn: a list's ground, no accent under it, and the command on a band that goes from the
/// card's edge to its other edge, on however many lines and however far in its words start (an iPad's and a Mac's do).
@MainActor
@Test(arguments: [0, 52], ["./keys/rotate.sh", (1...12).map { "./keys/rotate.sh --host \($0)" }.joined(separator: "\n")])
func theCommandsBandGoesFromEdgeToEdgeOfItsCard(inset: Int, command: String) async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    for (name, palette) in [("light", ThemePalette.light), ("dark", .dark)] {
        let theme = Theme(palette: palette, followsSystem: false), card = CGRect(x: 10, y: 120, width: 370, height: 0)
        var place = CGRect.zero
        let asked = AskParts(AskDTO(kind: .command, text: "Bash command\n\(command)\nDo you want to proceed?", questions: nil, options: nil, dialog: nil), detail: "$ \(command)")
        #expect(asked.command == command)
        let view = VStack(spacing: 0) {
            AskSummaryView(parts: asked, showTerminalText: false)
                .padding(.leading, CGFloat(inset))
                .environment(\.theme, theme.inRequest)
                .padding(16)
                .decisionGround()
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { place = $0 }
                .padding(.horizontal, card.minX)
                .padding(.top, card.minY)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.background)
        .ignoresSafeArea()
        .environment(\.theme, theme)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 800)
        window.rootViewController = UIHostingController(rootView: view)
        window.isHidden = false
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(400))
        #expect(place.width == card.width && place.height > 100, "\(name): the card is drawn, \(place)")
        let tones = RequestTones(palette, reading: false)
        // Just inside the line round it and clear of its corners, on either side: the card, the band, the card.
        let sides = try [place.minX + 3, place.maxX - 4].map { try column(of: window, x: $0, from: place.minY + 12, to: place.maxY - 12) }
        let runs = sides.map { side in side.reduce(into: [(color: [Int], rows: Int)]()) { runs, color in
            if let last = runs.last, apart(last.color, color) <= 3 { runs[runs.count - 1].rows += 1 } else { runs.append((color, 1)) }
        }.filter { $0.rows > 2 } }
        for side in runs {
            #expect(side.first.map { apart($0.color, rgb(tones.card)) <= 3 } == true, "\(name): the card's ground")
            let band = try #require(side.first { apart($0.color, rgb(tones.box)) <= 3 }, "\(name), \(inset) in: no band at the edge")
            // One line and its air, or eight and the button that shows the rest.
            #expect(band.rows >= (command.contains("\n") ? 160 : 40), "\(name): \(band.rows) tall")
        }
        #expect(runs[0].map(\.rows) == runs[1].map(\.rows), "\(name): as tall on both sides")
    }
}

/// What it wants and why are read whole at the largest text, also where the card is offered less height than it needs.
@MainActor
@Test func whatARequestWantsIsReadWholeAtTheLargestText() {
    let parts = AskParts(AskDTO(kind: .command, text: "Bash command\n./keys/rotate.sh\nRotate the API signing keys\nDo you want to proceed?", questions: nil, options: nil, dialog: nil), detail: "$ ./keys/rotate.sh")
    #expect(parts.command == "./keys/rotate.sh" && parts.description == "Rotate the API signing keys")
    let host = UIHostingController(rootView: AskSummaryView(parts: parts, showTerminalText: false).environment(\.dynamicTypeSize, .accessibility5))
    let whole = host.sizeThatFits(in: CGSize(width: 340, height: 10_000)).height, offered = host.sizeThatFits(in: CGSize(width: 340, height: 200)).height
    #expect(whole > 200 && offered == whole, "\(offered) of \(whole)")
}

/// The way to the terminal, on a request that isn't whole, is read whole at the largest text too.
@MainActor
@Test func theWayToTheTerminalIsReadWholeAtTheLargestText() {
    var ask = AskDTO(kind: .command, text: "; done && ./keys/rotate.sh\nDo you want to proceed?", questions: nil, options: nil, dialog: nil)
    ask.cut = true
    func height(_ terminal: (() -> Void)?) -> CGFloat {
        UIHostingController(rootView: AskSummaryView(parts: AskParts(ask), showTerminalText: false, terminal: terminal).environment(\.dynamicTypeSize, .accessibility5))
            .sizeThatFits(in: CGSize(width: 338, height: 10_000)).height
    }
    let line = UIFont.preferredFont(forTextStyle: .callout, compatibleWith: UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)).lineHeight
    #expect(height({}) - height(nil) > line * 1.8, "two lines of \(line): \(height({}) - height(nil))")
}

/// While an answer is on its way, it looks as it did and the others step back: which one it was is seen at a glance.
@MainActor
@Test func theAnswerBeingSentStandsOut() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let ask = AskDTO(
        kind: .screen, text: "Adding a new directory: /srv/spaces/Shop · This session hasn't worked here before. Is this a directory you created or one you trust?\nClaude Code'll be able to read, edit, and execute files here. Your answer holds for this session.",
        questions: nil, options: [.init(key: "nav:0", label: "No, start without it"), .init(key: "nav:1", label: "Yes, add it")], dialog: nil
    )
    let object: [String: Any] = ["id": "%1", "uid": "u1", "name": "u1", "title": "u1", "statusSource": "screen", "project": "app", "projectPath": "/app", "status": "waiting", "command": "node", "agent": "claude", "answerable": false, "askId": "a1"]
    var dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    dto.ask = ask
    let row = SessionRow(key: "u1", host: "box", isLocal: true, dto: dto)
    for (name, palette) in [("light", ThemePalette.light), ("dark", .dark)] {
        let hub = HubStore(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "phone", client: "c")))
        let theme = Theme(palette: palette, followsSystem: false)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 520)
        window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) {
            AskPanelView(target: AskTarget(row: row, hub: hub) { _, _ in }).decisionGround().padding(10).padding(.top, 60)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(theme.background).ignoresSafeArea().environment(\.theme, theme))
        window.isHidden = false
        defer { window.isHidden = true }
        /// Down beside the words, how far each outline is from the card's ground: a line that's dimmed can lie
        /// a pixel over, so each is taken as a whole. The last five: two for each answer, and the card's foot.
        func outlines() throws -> [Int] {
            // The card's own ground, as it's drawn over its first words.
            let card = try #require(column(of: window, x: 300, from: 74, to: 76).first)
            return try Array(column(of: window, x: 300, from: 80, to: 510).map { apart($0, card) }.split { $0 <= 6 }.map { $0.max() ?? 0 }.suffix(5))
        }
        try await Task.sleep(for: .milliseconds(500))
        let before = try outlines()
        let sending = Task { await hub.answer("u1", "nav:1", prompt: "a1", last: true) { try await Task.sleep(for: .seconds(5)) } }
        try await Task.sleep(for: .milliseconds(600))
        #expect(hub.answering(row) == "nav:1", "\(name): it's on its way")
        let during = try outlines()
        try #require(before.count == 5 && during.count == 5, "\(name): \(before) then \(during)")
        #expect(zip(before, during).prefix(2).allSatisfy { $1 < $0 * 3 / 5 }, "\(name): the other answer steps back, \(before) then \(during)")
        #expect(zip(before, during).dropFirst(2).prefix(2).allSatisfy { abs($0 - $1) <= 12 }, "\(name): the one being sent looks as it did, \(before) then \(during)")
        let picture = UIGraphicsImageRenderer(bounds: window.bounds).pngData { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        Attachment.record(picture, named: "sending-\(name).png")
        sending.cancel()
        _ = await sending.value
    }
}

private func apart(_ a: [Int], _ b: [Int]) -> Int { zip(a, b).map { abs($0 - $1) }.reduce(0, +) }

private func rgb(_ hex: String) -> [Int] {
    let value = Int(hex.dropFirst(), radix: 16) ?? -1
    return [value >> 16, value >> 8 & 0xff, value & 0xff]
}

/// The colors down one point-wide column of what the window shows.
@MainActor private func column(of window: UIWindow, x: CGFloat, from top: CGFloat, to foot: CGFloat) throws -> [[Int]] {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.preferredRange = .standard
    let size = CGSize(width: 1, height: (foot - top).rounded(.down)), x = x.rounded(.down), top = top.rounded(.up)
    let image = try #require(UIGraphicsImageRenderer(size: size, format: format).image { _ in
        window.drawHierarchy(in: window.bounds.offsetBy(dx: -x, dy: -top), afterScreenUpdates: true)
    }.cgImage)
    var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return stride(from: 0, to: pixels.count, by: 4).map { i in (0..<3).map { Int(pixels[i + $0]) } }
}
#endif

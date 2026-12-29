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

/// Over the terminal on a phone on its side there's room for a command's first line and one answer: neither fades. What
/// a yes runs stood there half gone. Measured on what's drawn, against the same card with room for all of it.
@MainActor
@Test(arguments: [255.0, 243])
func withLittleRoomTheCommandsLineAndTheYesAreDrawnWhole(terminal: Double) async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let object: [String: Any] = ["id": "%1", "uid": "u1", "name": "u1", "title": "u1", "statusSource": "screen", "project": "app", "projectPath": "/app", "status": "waiting", "command": "node", "agent": "claude", "answerable": true, "askId": "a1"]
    var dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    dto.detail = "$ ./keys/rotate.sh"
    dto.ask = AskDTO(kind: .command, text: "Bash command\n./keys/rotate.sh\nRotate the API signing keys\nDo you want to proceed?", questions: nil, options: [.init(key: "1", label: "Yes"), .init(key: "2", label: "Yes, and don't ask again"), .init(key: "3", label: "No")], dialog: nil)
    let row = SessionRow(key: "u1", host: "box", isLocal: true, dto: dto)
    let theme = Theme(palette: .light, followsSystem: false), scale = 3, left = 20, top = 90
    func card(_ room: CGFloat) async throws -> (color: (Int, Int) -> [Int], height: Int) {
        let hub = HubStore(api: APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "phone", client: "c")))
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .light
        window.frame = CGRect(x: 0, y: 0, width: 780, height: 640)
        window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) {
            AskPanelView(target: AskTarget(row: row, hub: hub) { _, _ in }, room: room, onUseTerminal: {}).frame(maxHeight: room).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, CGFloat(left)).padding(.top, CGFloat(top))
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(theme.background).ignoresSafeArea().environment(\.theme, theme))
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(600))
        Attachment.record(UIGraphicsImageRenderer(bounds: window.bounds).pngData { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }, named: "room-\(Int(room)).png")
        let drawn = try pixels(of: window, scale: scale)
        return ({ drawn.color($0, $1) }, drawn.height)
    }
    let whole = try await card(1000), low = try await card(CGFloat(TerminalRoom(height: terminal).cardMost) - 20)
    // The command's band reaches the card's edge; its line is the ink on it.
    let edge = (left + 3) * scale, ground = whole.color(edge, (top + 30) * scale)
    let band = ((top + 40) * scale..<(top + 200) * scale).filter { apart(whole.color(edge, $0), ground) > 6 }
    let first = try #require(band.first, "no band"), paper = whole.color(edge, first + 6)
    func ink(_ card: (color: (Int, Int) -> [Int], height: Int), _ y: Int) -> Int { stride(from: (left + 16) * scale, to: (left + 180) * scale, by: 1).map { apart(card.color($0, y), paper) }.max() ?? 0 }
    let line = band.filter { ink(whole, $0) > 60 }
    try #require(line.count > 8 * scale, "no line on the band: \(line.count)")
    let faded = line.filter { ink(low, $0) < ink(whole, $0) * 9 / 10 }
    #expect(faded.isEmpty, "\(faded.count) of the line's \(line.count) rows are faded, from \(faded.first.map { ($0 - first) / scale } ?? 0) points into its band")
    // The yes under it, right of its word: one color, as tall as a finger needs.
    let column = (line.last! ..< low.height).map { low.color((left + 200) * scale, $0) }
    let yes = column.reduce(into: [(color: [Int], rows: Int)]()) { runs, color in
        if let last = runs.last, apart(last.color, color) <= 3 { runs[runs.count - 1].rows += 1 } else { runs.append((color, 1)) }
    }.first { apart($0.color, ground) > 100 && $0.rows > 10 * scale }
    #expect((yes?.rows ?? 0) >= 44 * scale, "the yes is \((yes?.rows ?? 0) / scale) points tall")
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
        /// a pixel over, so each is taken as a whole, in the screen's own pixels: a point's row can miss half of one. The last five: two for each answer, and the card's foot.
        func outlines() throws -> [Int] {
            // The card's own ground, as it's drawn over its first words.
            let card = try #require(column(of: window, x: 300, from: 74, to: 76).first)
            return try Array(column(of: window, x: 300, from: 80, to: 510, scale: window.traitCollection.displayScale).map { apart($0, card) }.split { $0 <= 6 }.map { $0.max() ?? 0 }.suffix(5))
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

/// A request's answers are equally wide wherever there's room for more than a phone's: the filled one was as wide as
/// its word, over two of a whole column. Measured on what's drawn.
@MainActor
@Test(arguments: ["choices", "approve", "go-ahead"])
func aRequestsAnswersAreEquallyWide(_ kind: String) async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "phone", client: "test"))
    let answers: AnyView
    if kind == "go-ahead" {
        answers = AnyView(JobDecisionCard(decision: JobsStateDTO.Waiting(id: "jb-1", name: "Deploy", runId: "jr-1", title: "Deploy to staging?", body: ""), model: JobsModel(api: api)))
    } else {
        let object: [String: Any] = ["id": "%1", "uid": "u1", "name": "u1", "title": "u1", "statusSource": "screen", "project": "app", "projectPath": "/app", "status": "waiting", "command": "node", "agent": "claude", "answerable": kind == "approve", "activity": 1]
        var dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
        dto.ask = AskDTO(kind: .screen, text: "Do you want to proceed?", questions: nil, options: kind == "approve" ? nil : [.init(key: "1", label: "Yes"), .init(key: "2", label: "Yes, and don't ask again"), .init(key: "3", label: "No")], dialog: nil)
        answers = AnyView(AskPanelView(target: AskTarget(row: SessionRow(key: "u1", host: "box", isLocal: true, dto: dto), hub: HubStore(api: api)) { _, _ in }))
    }
    let theme = Theme(palette: .light, followsSystem: false), window = UIWindow(windowScene: scene)
    window.overrideUserInterfaceStyle = .light
    window.frame = CGRect(x: 0, y: 0, width: 700, height: 420)
    window.rootViewController = UIHostingController(rootView: VStack(spacing: 0) {
        answers.padding(.horizontal, 20).padding(.top, 80)
        Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity).background(theme.surface).ignoresSafeArea().environment(\.theme, theme))
    window.isHidden = false
    defer { window.isHidden = true }
    try await Task.sleep(for: .milliseconds(500))
    // At the screen's own three pixels a point: an outline on half a point is whole there.
    let scale = 3, drawn = try pixels(of: window, scale: scale), ground = drawn.color(2, 300 * scale)
    func isGround(_ x: Int, _ y: Int) -> Bool { apart(drawn.color(x, y), ground) <= 12 }
    // Every stretch of one color that isn't the ground, right under the ground: an outline's own top, or its foot.
    var outlines: [(x: Int, y: Int, width: Int)] = []
    for y in (81 * scale)..<drawn.height {
        var x = 0
        while x < drawn.width {
            if isGround(x, y) { x += 1; continue }
            let color = drawn.color(x, y); var end = x + 1
            while end < drawn.width, apart(drawn.color(end, y), color) <= 6 { end += 1 }
            if end - x > 30 * scale, isGround((x + end) / 2, y - 1) { outlines.append((x / scale, y / scale, (end - x) / scale)) }
            x = end
        }
    }
    Attachment.record(UIGraphicsImageRenderer(bounds: window.bounds).pngData { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }, named: "equal-\(kind).png")
    // Each answer by its top: without the card's own foot, the lowest, and the answers' own, under their tops.
    let foot = outlines.map(\.y).max() ?? 0
    let tops = outlines.reduce(into: [(x: Int, y: Int, width: Int)]()) { tops, line in
        if line.y < foot - 1, !tops.contains(where: { abs($0.x - line.x) < 25 && line.y - $0.y < 52 }) { tops.append(line) }
    }
    // From edge to edge, 8 points under its top: over its words, and the same on any screen.
    let widths = tops.map { top -> Int in
        let y = (top.y + 8) * scale, middle = (top.x + top.width / 2) * scale, inside = isGround(middle, y)
        var left = middle, right = middle
        while left > 0, isGround(left, y) == inside { left -= 1 }
        while right < drawn.width - 1, isGround(right, y) == inside { right += 1 }
        // A plain one is the card's ground inside: through its outline too, to where a filled one ends.
        if inside {
            while left > 0, !isGround(left, y) { left -= 1 }
            while right < drawn.width - 1, !isGround(right, y) { right += 1 }
        }
        return (right - left) / scale
    }
    let told = Comment(rawValue: "\(kind): \(widths) wide, \(tops) of \(outlines)")
    try #require(tops.count == (kind == "choices" ? 3 : 2), told)
    #expect(widths.max()! - widths.min()! <= 3, told)
    #expect(widths.min()! > (kind == "choices" ? 450 : 200), told)
}

private func apart(_ a: [Int], _ b: [Int]) -> Int { zip(a, b).map { abs($0 - $1) }.reduce(0, +) }

private func rgb(_ hex: String) -> [Int] {
    let value = Int(hex.dropFirst(), radix: 16) ?? -1
    return [value >> 16, value >> 8 & 0xff, value & 0xff]
}

/// What the window shows, pixel by pixel.
private struct Pixels {
    let width: Int, height: Int
    var bytes: [UInt8]
    func color(_ x: Int, _ y: Int) -> [Int] { (0..<3).map { Int(bytes[(y * width + x) * 4 + $0]) } }
}

@MainActor private func pixels(of window: UIWindow, scale: Int) throws -> Pixels {
    let format = UIGraphicsImageRendererFormat()
    format.scale = CGFloat(scale)
    format.preferredRange = .standard
    let image = try #require(UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.cgImage)
    var pixels = Pixels(width: image.width, height: image.height, bytes: [UInt8](repeating: 0, count: image.width * image.height * 4))
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixels.bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return pixels
}

/// The colors down one point-wide column of what the window shows: a row for each point, or for each of `scale` pixels in it.
@MainActor private func column(of window: UIWindow, x: CGFloat, from top: CGFloat, to foot: CGFloat, scale: CGFloat = 1) throws -> [[Int]] {
    let format = UIGraphicsImageRendererFormat()
    format.scale = scale
    format.preferredRange = .standard
    let size = CGSize(width: 1, height: (foot - top).rounded(.down)), x = x.rounded(.down), top = top.rounded(.up)
    let image = try #require(UIGraphicsImageRenderer(size: size, format: format).image { _ in
        window.drawHierarchy(in: window.bounds.offsetBy(dx: -x, dy: -top), afterScreenUpdates: true)
    }.cgImage)
    var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return stride(from: 0, to: pixels.count, by: image.width * 4).map { i in (0..<3).map { Int(pixels[i + $0]) } }
}
#endif

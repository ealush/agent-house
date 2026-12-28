#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw URLError(.notConnectedToInternet) }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

/// A screen's left edge, drawn in a window over a loud color: each row's red, green and blue.
private struct Edge {
    let rows: [[Int]]
    /// The rows the message box and what's drawn round it can reach, 40 points out from the box.
    let box: Range<Int>
    /// The rows where the ground under a phone's title ends (`UnderTitle`): it goes from whole to nothing over the same
    /// color, which comes out a level off here and there.
    let fade: Range<Int>

    /// The rows that aren't exactly the ground, as runs of neighbours.
    func off(_ ground: [Int], outside skipped: Range<Int> = 0..<0) -> [Range<Int>] {
        let isGround = { (row: Int) in fade.contains(row) ? zip(rows[row], ground).allSatisfy { abs($0 - $1) <= 1 } : rows[row] == ground }
        return rows.indices.filter { !isGround($0) && !skipped.contains($0) }.reduce(into: []) { runs, row in
            if let last = runs.last, last.upperBound == row { runs[runs.count - 1] = last.lowerBound..<row + 1 } else { runs.append(row..<row + 1) }
        }
    }

    /// Whether what lies round the box can only be its shadow: a little darker than the ground, and
    /// fading. A band has an edge, where one row is another color than the next.
    func fades(from ground: [Int]) -> Bool {
        let near = max(0, box.lowerBound - 1)..<min(rows.count, box.upperBound + 1)
        return near.allSatisfy { row in
            zip(rows[row], ground).allSatisfy { $0 <= $1 && $1 - $0 <= 6 }
                && (row + 1 >= near.upperBound || zip(rows[row], rows[row + 1]).allSatisfy { abs($0 - $1) <= 2 })
        }
    }
}

private func levels(_ hex: String) -> [Int] {
    let value = Int(hex.dropFirst(), radix: 16) ?? -1
    return [value >> 16, value >> 8 & 0xff, value & 0xff]
}

/// A screen drawn in a window. `under`: beneath a navigation bar, as a phone shows it: the system
/// draws its edges from there.
@MainActor
private func shown(_ screen: some View, _ palette: ThemePalette, under bar: Bool = false) async throws -> UIWindow {
    let host = UIHostingController(rootView: ZStack { Color(red: 0, green: 1, blue: 0).ignoresSafeArea(); screen }
        .environment(\.theme, Theme(palette: palette, followsSystem: false)))
    host.navigationItem.title = "Payments review"
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 780)
    window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
    window.rootViewController = bar ? UINavigationController(rootViewController: host) : host
    window.makeKeyAndVisible()
    for _ in 0..<6 {
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
    }
    return window
}

/// The colors down a screen's left edge: what it stands on.
@MainActor
private func edge(of screen: some View, _ palette: ThemePalette, under bar: Bool = false) async throws -> Edge {
    let window = try await shown(screen, palette, under: bar)
    defer { window.isHidden = true }
    let format = UIGraphicsImageRendererFormat()
    // The screen's own pixels: a hairline is one row.
    let scale = window.traitCollection.displayScale
    format.scale = scale
    format.preferredRange = .standard
    let image = try #require(UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.cgImage)
    var column = [UInt8](repeating: 0, count: 4 * image.height)
    let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try #require(CGContext(data: &column, width: 1, height: image.height, bitsPerComponent: 8, bytesPerRow: 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: -2 * scale, y: 0, width: CGFloat(image.width), height: CGFloat(image.height)))
    func first<Kind: UIView>(_ kind: Kind.Type, in view: UIView) -> Kind? {
        if let view = view as? Kind { return view }
        for inner in view.subviews { if let found = first(kind, in: inner) { return found } }
        return nil
    }
    // One line of words stands in the middle of its box.
    let middle = first(ComposerTextView.self, in: window).map { $0.convert($0.bounds, to: window).midY } ?? .infinity
    let reach = ComposerSize.box / 2 + 40
    let foot = first(UINavigationBar.self, in: window).map { $0.convert($0.bounds, to: window).maxY }
    return Edge(rows: (0..<image.height).map { row in (0..<3).map { Int(column[4 * row + $0]) } },
                box: middle.isFinite ? max(0, Int((scale * (middle - reach)).rounded(.down)))..<min(image.height, Int((scale * (middle + reach)).rounded(.up))) : 0..<0,
                fade: foot.map { Int((scale * ($0 - UnderTitle.fade)).rounded(.down))..<Int((scale * $0).rounded(.up)) } ?? 0..<0)
}

/// What you read or write stands on one ground from edge to edge, no band under a bar or a box: the
/// surface, and on a phone the lighter of the two in a light theme; a session's too, whatever its project.
///
/// Every row is that very color, but round a conversation's message box: iOS 26 draws the shadow of the
/// box's glass out to the screen's edge there, 1 to 4 levels at its darkest. That's allowed and no more:
/// darker only, and fading, so a band behind the box still fails.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light] + BuiltinPalette.all.filter { $0.id == "catppuccin-latte" }.map(\.palette))
func whatYouReadOrWriteStandsOnOneGround(_ palette: ThemePalette) async throws {
    let phone = UIDevice.current.userInterfaceIdiom == .phone
    let ground = levels(phone ? palette.reading : palette.surface)
    // The sessions' project has a color of its own, for its name in a list: none of it is here.
    _ = try #require(ProjectColor.hue(of: "app"))
    let device = DeviceDescriptor(name: "phone", client: "c")
    let scene = SceneModel(sceneID: "ground", app: AppModel(services: AppServices(
        database: try AppDatabase(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
        vault: CredentialVault(store: MemorySecretStore()), keys: MemoryDeviceKeyStore(), transport: NoHost(), device: device, allowLoopback: true
    )))
    let api = APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: device)
    let hub = HubStore(api: api)
    let windows = [("s", #""role":"chief""#), ("w", #""role":"worker","managedBy":"s""#)].map { uid, role in
        #"{"id":"@\#(uid)","uid":"\#(uid)","name":"\#(uid)","title":"\#(uid)","statusSource":"hook","project":"app","projectPath":"~/app","status":"idle","activity":1,"agent":"claude","feed":"claude","supervision":{\#(role)}}"#
    }
    let state = try JSONDecoder().decode(HubStateDTO.self, from: Data(#"{"api":28,"hostname":"box","windows":[\#(windows.joined(separator: ","))],"history":[],"presets":[],"features":{}}"#.utf8))
    hub.useCache(HubStore.StateCache(load: { state }, store: { _ in }))
    for (key, name) in [("w", "a conversation"), ("s", "a conversation with sub-sessions")] {
        let session = SessionModel(key: key, hub: hub, outbox: Outbox(), surface: .gui)
        let conversation = try await edge(of: SessionScreen(session: session, scene: scene, compactHeader: true, inNavigationBar: true), palette, under: true)
        #expect(!conversation.box.isEmpty && conversation.box.lowerBound > conversation.rows.count / 2, "\(name): the box is at the foot")
        // The strip of sub-sessions ends in a hairline of its own.
        let off = conversation.off(ground, outside: conversation.box)
        #expect(key == "s" ? off.count == 1 && off[0].count == 1 : off.isEmpty, "\(name): \(off.map { "\($0) \(conversation.rows[$0.lowerBound])" })")
        #expect(conversation.fades(from: ground), "\(name), round its box: \(Set(conversation.rows[conversation.box]))")
    }
    let new = try await edge(of: NewSessionScreen(draft: NewSessionDraft(scene: scene, context: SceneModel.NewSessionContext()), scene: scene, inNavigationBar: true), palette)
    #expect(new.off(ground).isEmpty, "New Session: \(new.off(ground))")
    let note = try await edge(of: NoteScreen(scene: scene, key: "note:none", inNavigationBar: true), palette)
    #expect(note.off(ground).isEmpty, "a note: \(note.off(ground))")
}

/// Lists of cards stand on a phone's ground; what stands in a conversation takes the tones measured
/// for it (`ReadingTones`) on a phone, and the palette's own beside a sidebar.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light])
func whatStandsInAConversationTakesItsMeasuredTones(_ palette: ThemePalette) {
    let phone = UIDevice.current.userInterfaceIdiom == .phone, tones = ReadingTones(palette)
    let theme = Theme(palette: palette, followsSystem: false), reading = theme.forReading
    #expect(UIColor(theme.page) == UIColor(phone ? theme.background : theme.surface))
    #expect(UIColor(theme.raised) == .cached(hex: palette.raised) && UIColor(theme.sunken) == .cached(hex: palette.sunken))
    #expect(UIColor(reading.bubble) == .cached(hex: phone ? tones.bubble : tones.wide.bubble))
    #expect(UIColor(reading.raised) == .cached(hex: phone ? tones.raised : palette.raised))
    #expect(UIColor(reading.inBubble.text2) == .cached(hex: phone ? tones.words : tones.wide.words))
    #expect(UIColor(reading.inBubble.sunken) == .cached(hex: phone ? tones.bubbleCode : tones.wide.sunken))
    #expect(UIColor(reading.inBubble.raised) == .cached(hex: phone ? tones.bubbleCode : tones.wide.code))
    // A request's card is a list's own; in a phone's conversation, that conversation's.
    for (theme, tones) in [(theme, RequestTones(palette, reading: false)), (reading, RequestTones(palette, reading: phone))] {
        #expect(UIColor(theme.request(\.card)) == .cached(hex: tones.card))
        #expect(UIColor(theme.inRequest.sunken) == .cached(hex: tones.box) && UIColor(theme.inRequest.faint) == .cached(hex: tones.faint))
    }
}

/// The ink each of these words is drawn in.
@MainActor
private func inks(of said: [String], in window: UIWindow) -> [String: UIColor] {
    func texts(_ view: UIView) -> [UITextView] { (view as? UITextView).map { [$0] } ?? view.subviews.flatMap(texts) }
    var inks: [String: UIColor] = [:]
    for view in texts(window) {
        let words = view.attributedText ?? NSAttributedString()
        for said in said {
            let range = (words.string as NSString).range(of: said)
            if range.location != NSNotFound { inks[said] = words.attribute(.foregroundColor, at: range.location, effectiveRange: nil) as? UIColor }
        }
    }
    return inks
}

/// What an agent, another session or you said is in the text's full ink; a quote in it, and prose
/// anywhere else, in the quieter one.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light])
func whatWasSaidIsInFullInk(_ palette: ThemePalette) async throws {
    let window = try await shown(VStack {
        MarkdownView("A reply\n\n- an item\n\n> a quote").said()
        MarkdownView("A note")
        UserBubble(text: "Your own")
    }.environment(\.textMenu, TextMenu { _ in [] }), palette)
    defer { window.isHidden = true }
    let inks = inks(of: ["A reply", "an item", "a quote", "A note", "Your own"], in: window)
    let theme = Theme(palette: palette, followsSystem: false), full = UIColor(theme.text), quiet = UIColor(theme.text2)
    #expect(inks == ["A reply": full, "an item": full, "Your own": full, "a quote": quiet, "A note": quiet])
}

/// What ah types itself is quieter than what anyone said, a quote in it no louder than the words round
/// it; your answer, which ah passed on, is yours.
@MainActor
@Test(arguments: [ThemePalette.dark, ThemePalette.light])
func whatAhTypesIsQuieterThanWhatWasSaid(_ palette: ThemePalette) async throws {
    let theme = Theme(palette: palette, followsSystem: false)
    let window = try await shown(VStack {
        AhSays(from: MessageFrom(kind: "answer", session: "x", by: "ah"), text: "Your answer")
        // As `AhSays` draws a line of its own, unfolded.
        MarkdownView("Go on\n\n> its quote", compact: true).environment(\.proseInk, theme.muted)
        MarkdownView("A reply\n\n> a quote").said()
    }.environment(\.textMenu, TextMenu { _ in [] }), palette)
    defer { window.isHidden = true }
    let full = UIColor(theme.text), quiet = UIColor(theme.text2), muted = UIColor(theme.muted)
    #expect(inks(of: ["Your answer", "Go on", "its quote", "A reply", "a quote"], in: window) == ["Your answer": full, "Go on": muted, "its quote": muted, "A reply": full, "a quote": quiet])
}
#endif

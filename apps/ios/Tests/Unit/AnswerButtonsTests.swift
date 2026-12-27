#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// An answer is a button of its own wherever a request is answered: a finger's height, 8 from the
// next, a capsule until it wraps.
// AH_CARD_SHOTS=<folder> (TEST_RUNNER_AH_CARD_SHOTS from xcodebuild) keeps the pictures.

private struct NoHost: HTTPTransport {
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) { throw URLError(.notConnectedToInternet) }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func height(_ view: some View, _ name: String? = nil, width: CGFloat = 370, palette: ThemePalette = .light, contrast: Bool = false) -> CGFloat {
    let host = UIHostingController(rootView: view.frame(width: width).environment(\.theme, Theme(palette: palette, followsSystem: false)))
    host.safeAreaRegions = []
    let size = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
    if let name, let folder = ProcessInfo.processInfo.environment["AH_CARD_SHOTS"], let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
        window.traitOverrides.accessibilityContrast = contrast ? .high : .normal
        window.frame = CGRect(origin: .zero, size: size)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.3))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
        window.isHidden = true
    }
    return size.height
}

@MainActor
private func question(_ options: [String], title: String = "Which database?", body: String = "", freeText: Bool = false) throws -> JobDecisionCard {
    let model = JobsModel(api: APIClient(origin: try #require(URL(string: "https://hub.example.ts.net")), transport: NoHost(), credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "Test", client: "test")))
    var waiting = JobsStateDTO.Waiting(id: "jb-1", name: "Storage", runId: "jr-1", title: title, body: body)
    waiting.options = options
    waiting.freeText = freeText
    return JobDecisionCard(decision: waiting, model: model)
}

@MainActor
private func form(_ questions: [AskDTO.Question], picked: [[Int]]? = nil, typed: String? = nil) -> some View {
    var form = QuestionForm(questions: questions, initial: picked)
    if let typed { form.setOther(0, text: typed) }
    let store = AskFormStore()
    let model = store.model("form") { QuestionFormModel(form: form) { _ in true } }
    if typed != nil { model.otherOpen.insert(0) }
    return QuestionFormView(form: form, progress: nil, keys: AskKeyInput(), takesPress: { true }, kept: (store, "form")) { _ in true }
        .padding(16)
        .background { DecisionGround(corner: Corner.card) }
}

private func options(_ labels: [String], described: Bool = false) -> [AskDTO.Option] {
    labels.map { AskDTO.Option(label: $0, description: described ? "What choosing it means" : nil, checked: nil, preview: nil) }
}

@Test @MainActor
func eachAnswerIsAFingersButtonEightFromTheNext() throws {
    // A card's height is a whole number of pixels, a third of a point each.
    let isOne = { (more: CGFloat) in abs(more - (AnswerLayout.height + AnswerLayout.apart)) < 0.5 }
    let two = height(try question(["Postgres", "SQLite"])), three = height(try question(["Postgres", "SQLite", "Redis"]))
    #expect(isOne(three - two), "one more answer is \(three - two)")
    let words = height(try question(["Postgres", "SQLite"], freeText: true))
    #expect(isOne(words - two), "your own words are as high: \(words - two)")

    let pick = { AskDTO.Question(question: "Which?", header: nil, multiSelect: $0, options: options($1)) }
    for multi in [false, true] {
        let less = height(form([pick(multi, ["One", "Two"])])), more = height(form([pick(multi, ["One", "Two", "Three"])]))
        #expect(isOne(more - less), "a form's, multi \(multi): \(more - less)")
    }
}

@Test @MainActor
func aQuestionsBodyIsReadWhole() throws {
    let short = height(try question(["Postgres", "SQLite"], body: "Both pass."))
    let long = height(try question(["Postgres", "SQLite"], body: "Both pass the tests. I would take SQLite: one file, and nothing else to run. Postgres needs a server beside the app."))
    #expect(long > short + 30, "three lines, not one")
}

@Test @MainActor
func anAnswerIsACapsuleUntilItWraps() {
    let line: CGFloat = 60
    func corner(_ height: CGFloat) -> Bool {
        // Whether a point near the corner is outside a capsule's end but inside a corner of 14.
        AnswerShape(line: line).path(in: CGRect(x: 0, y: 0, width: 200, height: height)).contains(CGPoint(x: 6, y: 6))
    }
    #expect(!corner(48))
    #expect(corner(66))
}

/// An answer as it lies and pressed, and the filled one the same.
@MainActor
private func held() -> some View {
    VStack(spacing: AnswerLayout.apart) {
        ForEach([false, true], id: \.self) { pressed in
            HeldAnswer(filled: false).modifier(AnswerGround(pressed: pressed))
            HeldAnswer(filled: true).modifier(AnswerGround(look: .filled, pressed: pressed))
        }
    }
}

private struct HeldAnswer: View {
    let filled: Bool
    @Environment(\.theme) private var theme

    var body: some View {
        ScreenChoiceRow(label: "Merge `main` now", description: "Then start the release", key: nil, primary: filled, sending: false)
            .foregroundStyle(filled ? theme.accentInk : theme.text)
            .padding(.horizontal, AnswerLayout.side).padding(.vertical, AnswerLayout.air)
    }
}

/// The states a demo can't hold still, in the looks they're drawn in.
@Test @MainActor
func answersInTheirStatesAreDrawn() throws {
    guard ProcessInfo.processInfo.environment["AH_CARD_SHOTS"] != nil else { return }
    let one = AskDTO.Question(question: "Where should `SessionStore` keep them?", header: nil, multiSelect: false, options: options(["Postgres", "Redis"], described: true))
    let any = AskDTO.Question(question: "Which events should the audit log keep?", header: nil, multiSelect: true, options: options(["Sign-ins", "Role changes", "Exports"]))
    var looks: [(String, ThemePalette)] = [("dark", .dark), ("light", .light)]
    for id in ["nord", "solarized-light", "gruvbox-dark", "gruvbox-light", "github-dark", "everforest", "one-dark"] { looks.append((id, try #require(BuiltinPalette.named(id)).palette)) }
    for (name, palette) in looks {
        _ = height(form([one, any], picked: [[0], [0, 2]]), "picked-\(name)", palette: palette)
        _ = height(held().padding(16).background { DecisionGround(corner: Corner.card) }, "pressed-\(name)", palette: palette)
        _ = height(form([one], typed: "Redis, with a nightly dump"), "typed-\(name)", palette: palette)
        _ = height(try question(["Postgres", "SQLite"], title: "Merge `orbit-web` first?", freeText: true).padding(1), "contrast-\(name)", palette: palette, contrast: true)
    }
}

/// In Jobs a request stood 16 points further in than the jobs' card under it.
@MainActor @Test(.enabled(if: !MacCheck.on), arguments: [true, false]) func aRequestInJobsIsAsWideAsTheJobsCard(_ cards: Bool) async throws {
    let request = try question(["Postgres"]).inJobs(cards: cards)
    let page = List {
        Section { request }
        Section { Text("Nightly tests").frame(height: 60).ahRow() }
    }
    .ahFormGround().environment(\.theme, Theme(palette: .light, followsSystem: false))
    let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
    window.frame = CGRect(x: 0, y: 0, width: 402, height: 874)
    window.overrideUserInterfaceStyle = .light
    window.rootViewController = UIHostingController(rootView: page)
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    try await Task.sleep(for: .milliseconds(400))
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let shot = try #require(UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }.cgImage)
    func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
    let list = try #require(find(window)), cells = list.visibleCells.sorted { $0.frame.minY < $1.frame.minY }
    try #require(cells.count == 2)
    var bytes = [UInt8](repeating: 0, count: 402 * 874 * 4)
    let space = CGColorSpaceCreateDeviceRGB(), info = CGImageAlphaInfo.premultipliedLast.rawValue
    try #require(CGContext(data: &bytes, width: 402, height: 874, bitsPerComponent: 8, bytesPerRow: 402 * 4, space: space, bitmapInfo: info))
        .draw(shot, in: CGRect(x: 0, y: 0, width: 402, height: 874))
    // Where the page's ground ends, halfway down each card.
    let edges: [Int?] = cells.map { cell in
        let y = Int(list.convert(cell.frame, to: window).midY), red = { (x: Int) in Int(bytes[(y * 402 + x) * 4]) }
        return (1..<200).first { x in abs(red(x) - red(0)) > 4 }
    }
    let first = try #require(edges[0]), second = try #require(edges[1])
    #expect(abs(first - second) <= 1, "\(first), \(second)")
}
#endif

#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

private func session(_ uid: String, worker: Bool = true) throws -> SessionRow {
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
        "id": "%\(uid)", "uid": uid, "name": uid, "title": uid, "agent": "claude", "statusSource": "hook", "detail": "Said something",
        "project": "orbit", "projectPath": "/p/orbit", "status": "idle", "command": "node",
        "supervision": worker ? ["role": "worker", "managedBy": "chief"] : ["role": "chief"],
    ] as [String: Any]))
    return SessionRow(key: uid, host: "studio", isLocal: true, dto: dto)
}

/// The heights a list really gives its rows, top to bottom: a row's own height is not what's drawn
/// when the list's insets come on top of it (64 was 80 for a week).
@MainActor private func heights<Rows: View>(cards: Bool, size: DynamicTypeSize = .large, @ViewBuilder _ rows: () -> Rows) async throws -> [CGFloat] {
    let list = List { Section { rows() }.cardSection() }.modifier(FlatListStyle()).modifier(InboxCards(on: cards)).environment(\.dynamicTypeSize, size)
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 402, height: 1600)
    window.rootViewController = UIHostingController(rootView: list)
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    try await Task.sleep(for: .milliseconds(200))
    func find(_ view: UIView) -> UICollectionView? { view as? UICollectionView ?? view.subviews.lazy.compactMap(find).first }
    let drawn = try #require(find(window))
    return drawn.visibleCells.sorted { $0.frame.minY < $1.frame.minY }.map { $0.frame.height.rounded() }
}

@MainActor private func row(_ session: SessionRow, leads: Bool = false, under: SessionRow? = nil) -> SessionRowView {
    SessionRowView(row: session, multiHost: false, leads: leads, under: under) {}
}

@MainActor @Test(.enabled(if: !MacCheck.on)) func anInboxRowIsAsTallAsItSays() async throws {
    let chief = try session("chief", worker: false), worker = try session("worker"), other = try session("other", worker: false)
    for cards in [true, false] {
        let drawn = try await heights(cards: cards) {
            row(chief, leads: true).inboxRow(CardPlace(0, of: 3, on: CardName(group: "a"), joins: true))
            row(worker, under: chief).inboxRow(CardPlace(1, of: 3, on: CardName(group: "a"), line: .worker))
            row(other).inboxRow(CardPlace(2, of: 3, on: "a"))
        }
        #expect(drawn == [InboxView.chiefRow, InboxView.workerRow, InboxView.sessionRow], "cards: \(cards)")
    }
    // Search's and Review's rows, which bring their height the same way.
    #expect(try await heights(cards: false) { row(other).inboxRow() } == [64])
    // A row that doesn't still has the list's air.
    #expect(try await heights(cards: false) { Color.clear.frame(height: 40).ahRow() } == [56])
}

@MainActor @Test(.enabled(if: !MacCheck.on)) func anInboxRowGrowsWithTheText() async throws {
    let other = try session("other", worker: false)
    let drawn = try await heights(cards: true, size: .accessibility3) { row(other).inboxRow(CardPlace(0, of: 1, on: "a")) }
    #expect(try #require(drawn.first) > 100, "the words aren't cut at the largest sizes")
}

/// Its box is under it: whatever a Chief does or says, at any text size and in the narrowest window, that stays where it is.
@MainActor @Test(.enabled(if: !MacCheck.on), arguments: [DynamicTypeSize.large, .xxxLarge, .accessibility1, .accessibility5], [CGFloat(288), 338])
func nothingAChiefDoesMovesTheBoxUnderIt(size: DynamicTypeSize, width: CGFloat) throws {
    func height(_ more: [String: Any], openOn: String? = nil) throws -> CGFloat {
        var object: [String: Any] = [
            "id": "%c", "uid": "c", "name": "c", "title": "Release chief", "agent": "claude", "statusSource": "hook", "project": "orbit", "projectPath": "/p/orbit",
            "status": "idle", "command": "node", "activity": Date.now.timeIntervalSince1970 - 200, "supervision": ["role": "chief"],
        ]
        object.merge(more) { $1 }
        let row = SessionRow(key: "c", host: "studio", isLocal: true, dto: try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object)))
        let view = SessionRowView(row: row, multiHost: false, isOpen: true, openOn: openOn, leads: true, crown: true) {}
        return UIHostingController(rootView: view.environment(\.dynamicTypeSize, size)).sizeThatFits(in: CGSize(width: width, height: 4000)).height
    }
    let long = "Everything the workers did is in, but for the one that waits for the review of the migration, which I look at next."
    let rest = try height([:])
    let states: [(String, [String: Any], String?)] = [
        ("says much", ["detail": long], nil), ("works", ["status": "busy", "detail": long, "workingSince": Date.now.timeIntervalSince1970 - 4000], nil),
        ("asks", ["status": "waiting"], nil), ("done", ["status": "attention", "detail": "Done."], nil), ("limit", ["limit": "Session limit · resets at 14:00"], nil),
        ("queued", ["queued": 3, "status": "busy"], nil), ("pinned", ["pinned": true], nil), ("not confirmed", ["unsent": 2], nil), ("open elsewhere", [:], "iPad"),
        ("a draft", ["draft": ["text": long, "at": 1_000]], nil),
    ]
    for (name, more, openOn) in states {
        let now = try height(more, openOn: openOn)
        #expect(now == rest, "\(name), \(size), \(width)")
    }
    if size == .large { #expect(rest == InboxView.chiefRow, "as tall as a Chief's row in any list") }
}

/// At the largest sizes the time stands under the words: an idle row's began 7 points further in, after a mark that isn't drawn.
@MainActor @Test(.enabled(if: !MacCheck.on)) func anIdleRowsTimeStartsWhereItsWordsDo() throws {
    // The same two letters on both lines, so their edges can be compared.
    let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
        "id": "%s", "uid": "s", "name": "s", "title": "3m", "agent": "claude", "statusSource": "hook", "project": "3m", "projectPath": "/p/3m",
        "status": "idle", "command": "node", "activity": Date.now.timeIntervalSince1970 - 200,
    ] as [String: Any]))
    let view = SessionRowView(row: SessionRow(key: "s", host: "studio", isLocal: true, dto: dto), multiHost: false) {}
        .frame(width: 338, alignment: .leading).background(.white)
        .environment(\.theme, Theme(palette: .light, followsSystem: false)).environment(\.dynamicTypeSize, .accessibility5)
    let image = try #require(ImageRenderer(content: view).cgImage), width = image.width, height = image.height
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    let space = CGColorSpaceCreateDeviceRGB(), info = CGImageAlphaInfo.premultipliedLast.rawValue
    try #require(CGContext(data: &bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: space, bitmapInfo: info))
        .draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    // Right of the agent's mark: where each line of words begins.
    let from = Int(InboxView.rowMark) + 16
    let starts: [Int?] = (0..<height).map { y in (from..<width).first { x in bytes[(y * width + x) * 4 + 1] < 160 } }
    var lines: [Int] = []
    var line: Int?
    for start in starts + [nil] {
        if let start { line = min(line ?? start, start) } else if let begun = line { lines.append(begun); line = nil }
    }
    try #require(lines.count == 3, "the name, where it is, and when: \(lines)")
    #expect(abs(lines[2] - lines[1]) <= 2, "\(lines)")
}
/// The switch tells of a press only after the screen's next update. A page drawn in between, as it is while sessions write,
/// doesn't set it back; what the page itself changes, it follows.
@MainActor @Test func aPressOnTheSwitchOutlivesThePageBeingDrawn() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    var notes = false
    let shown = Binding { notes } set: { notes = $0 }
    func page(_ line: Int) -> some View { VStack { Text("\(line)"); InboxListSwitch(showsNotes: shown) }.environment(\.lineLimit, line) }
    let host = UIHostingController(rootView: page(1)), window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 320, height: 500)
    window.rootViewController = host
    window.isHidden = false
    defer { window.isHidden = true }
    func control(_ view: UIView) -> UISegmentedControl? { view as? UISegmentedControl ?? view.subviews.lazy.compactMap { control($0) }.first }
    func drawn(_ line: Int) async throws {
        host.rootView = page(line)
        try await Task.sleep(for: .milliseconds(200))
    }
    try await drawn(2)
    let theSwitch = try #require(control(host.view))
    #expect(theSwitch.selectedSegmentIndex == 0)
    // As a finger does: first there, then told.
    theSwitch.selectedSegmentIndex = 1
    try await drawn(3)
    #expect(theSwitch.selectedSegmentIndex == 1 && !notes)
    theSwitch.sendActions(for: .valueChanged)
    #expect(notes)
    try await drawn(4)
    #expect(theSwitch.selectedSegmentIndex == 1)
    notes = false
    try await drawn(5)
    #expect(theSwitch.selectedSegmentIndex == 0)
}
/// A request that comes in over the list moves "Show All" to where a row was: the finger that was going for the row doesn't
/// take the filter off.
@MainActor @Test func showAllTakesNoPressThatWasMeantForARow() {
    var pressed = 0
    let heading = FilterHeading(standing: .working, shown: []) { pressed += 1 }, moves = RowMoves()
    func press() {
        let now = ProcessInfo.processInfo.systemUptime
        moves.down(came: now, now: now)
        moves.up(now: now)
        heading.press(moves)
    }
    moves.stands([])
    press()
    #expect(pressed == 1, "nothing came")
    moves.stands(["a"])
    press()
    #expect(pressed == 1, "it has only just come here")
    moves.stands(["b", "a"], now: ProcessInfo.processInfo.systemUptime - RowMoves.rest)
    press()
    #expect(pressed == 2, "it has stood here")
    heading.press(nil)
    #expect(pressed == 3, "on no list that moves")
}
/// The filter's menu may be open as a session starts or ends: it isn't made anew under the finger, and the next time it
/// opens it has the new counts.
@MainActor @Test(.enabled(if: !MacCheck.on)) func theFiltersMenuStaysAsItIsWhileTheCountsChange() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    func filter(_ working: Int) -> FilterButton {
        FilterButton(counts: [StandingCount(standing: .working, count: working), StandingCount(standing: .finished, count: 0)], picked: nil) { _ in }
    }
    let host = UIHostingController(rootView: filter(1)), window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 320, height: 500)
    window.rootViewController = host
    window.isHidden = false
    defer { window.isHidden = true }
    func button(_ view: UIView) -> UIButton? { view as? UIButton ?? view.subviews.lazy.compactMap { button($0) }.first }
    try await Task.sleep(for: .milliseconds(300))
    let before = try #require(button(host.view)), menu = try #require(before.menu)
    host.rootView = filter(2)
    try await Task.sleep(for: .milliseconds(300))
    #expect(button(host.view) === before)
    #expect(before.menu === menu)
    let next = FilterMenuButton(counts: filter(2).counts, picked: nil, color: .label) { _ in }.choices().compactMap { $0 as? UIAction }
    #expect(next.map(\.title) == ["All", "Working 2", "Finished 0"])
    #expect(next.map { $0.attributes.contains(.disabled) } == [false, false, true])
    #expect(next.map(\.state) == [.on, .off, .off])
}
/// A long name gives way to the switch and the filter on the narrowest phone, at the largest text too; and on Notes, which
/// have nothing to filter, the switch stands where it stood.
@MainActor @Test(.enabled(if: !MacCheck.on)) func theSwitchAndTheFilterKeepTheirPlaceOnTheTitlesLine() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    func theSwitch(notes: Bool, _ text: DynamicTypeSize) async throws -> CGRect {
        let filter = FilterButton(counts: Standing.allCases.map { StandingCount(standing: $0, count: 1) }, picked: nil) { _ in }
        let line = InboxTitleLine(showsNotes: .constant(notes), filter: notes ? nil : filter) {
            Text("Harbor lights and paper boats").font(.system(size: 34, weight: .bold)).lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity, alignment: .leading)
        }
        let list = List { line.listRowInsets(EdgeInsets(top: 14, leading: 16, bottom: 0, trailing: InboxView.titleTrailing)) }.listStyle(.plain).environment(\.dynamicTypeSize, text)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 320, height: 500)
        window.rootViewController = UIHostingController(rootView: list)
        window.isHidden = false
        defer { window.isHidden = true }
        try await Task.sleep(for: .milliseconds(400))
        func found(_ view: UIView) -> UISegmentedControl? { view as? UISegmentedControl ?? view.subviews.lazy.compactMap(found).first }
        let control = try #require(found(window))
        #expect(control.bounds.width >= control.intrinsicContentSize.width - 1, "\(text): both words whole")
        return control.convert(control.bounds, to: window)
    }
    for text in [DynamicTypeSize.large, .accessibility5] {
        let sessions = try await theSwitch(notes: false, text), notes = try await theSwitch(notes: true, text)
        #expect(sessions == notes, "\(text): \(sessions), on Notes \(notes)")
        // The filter and the page's margin are still beside it.
        #expect(sessions.minX >= 16 && sessions.maxX + 8 + FilterButton.size + 16 <= 320.5, "\(text): \(sessions)")
        #expect(abs(sessions.height - FilterButton.size) <= 2, "one height to the eye: \(sessions.height)")
    }
}

/// In the bar's room beside a phone's buttons, a long name gives way and the filter's word stands there whole.
@MainActor @Test(.enabled(if: !MacCheck.on)) func theFiltersWordStaysWholeInTheBar() throws {
    func size(_ name: String, _ filter: Standing, in width: CGFloat?, _ text: DynamicTypeSize) -> CGFloat {
        UIHostingController(rootView: FilteredTitle(name: name, filter: filter).environment(\.dynamicTypeSize, text)).sizeThatFits(in: CGSize(width: width ?? 2000, height: 44)).width
    }
    for text in [DynamicTypeSize.large, .accessibility5] {
        for filter in Standing.allCases {
            let word = size("", filter, in: nil, text), whole = size("Harbor lights and paper boats", filter, in: nil, text)
            #expect(whole > 200 && word < 110, "\(filter), \(text): \(word) of \(whole)")
            let given = size("Harbor lights and paper boats", filter, in: 140, text)
            #expect(given <= 140.5 && given > word, "\(filter), \(text): \(given)")
            // An iPad's narrowest window has room for the word alone, and no more than this.
            let least = size("Orbit", filter, in: 46, text), alone = UIHostingController(rootView: Text(filter.title).font(.ah(.subheadline).weight(.semibold)).dynamicTypeSize(...DynamicTypeSize.large).environment(\.dynamicTypeSize, text)).sizeThatFits(in: CGSize(width: 2000, height: 44)).width
            #expect(least <= 46.5 && least > 30 && alone * 0.7 <= 46, "\(filter), \(text): \(least), \(alone)")
        }
    }
}

/// At the end of its second line, after what else stands there: nothing of the first line, its name's, moves for it.
@MainActor @Test(.enabled(if: !MacCheck.on)) func aPinnedRowHasItsPinUnderTheTime() throws {
    func drawn(pinned: Bool, unsent: Int) throws -> (bytes: [UInt8], width: Int, height: Int) {
        let dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: [
            "id": "%s", "uid": "s", "name": "s", "title": "A name that takes the whole of its line and more", "agent": "claude", "statusSource": "hook", "project": "orbit",
            "projectPath": "/p/orbit", "status": "idle", "command": "node", "activity": Date.now.timeIntervalSince1970 - 200, "pinned": pinned, "unsent": unsent,
        ] as [String: Any]))
        let row = SessionRow(key: "s", host: "studio", isLocal: true, dto: dto)
        #expect(SessionRowView(row: row, multiHost: false) {}.spoken.contains("Pinned") == pinned)
        let view = SessionRowView(row: row, multiHost: false) {}.frame(width: 338).background(.white).environment(\.theme, Theme(palette: .light, followsSystem: false))
        let image = try #require(ImageRenderer(content: view).cgImage)
        var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
        try #require(CGContext(data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            .draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return (bytes, image.width, image.height)
    }
    for unsent in [0, 2] {
        let with = try drawn(pinned: true, unsent: unsent), without = try drawn(pinned: false, unsent: unsent)
        #expect(with.width == without.width && with.height == without.height)
        // The green of a point is enough to tell ink. Each step has its type: an older Xcode takes too long to find them.
        func green(_ bytes: [UInt8], _ x: Int, _ y: Int) -> UInt8 {
            let point: Int = y * with.width + x
            return bytes[point * 4 + 1]
        }
        let middle: Int = with.height / 2
        let above = (0..<middle).contains { (y: Int) -> Bool in
            (0..<with.width).contains { (x: Int) -> Bool in green(with.bytes, x, y) != green(without.bytes, x, y) }
        }
        #expect(with.bytes != without.bytes)
        #expect(!above, "\(unsent) unsent: the name's line is as it was")
        // The row's last 6 points, on its second line: the pin's.
        let ink = (middle..<with.height).contains { (y: Int) -> Bool in
            (with.width - 6..<with.width).contains { (x: Int) -> Bool in green(with.bytes, x, y) < 200 }
        }
        #expect(ink, "\(unsent) unsent: the pin is last")
    }
}
#endif

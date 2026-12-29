#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// Points in a reply as the app draws them: a mark where the bullet was, what follows beside its opening
// where it fits there whole, and the agent's own words to copy. Which lists are points: Core's PointsTests.

@MainActor
@Suite struct PointMarksTests {
    private static let theme = Theme(palette: .dark, followsSystem: false)
    private static let reply = """
    - **#1 Gift cards** (at checkout). Paid in part or in full.
    - **#3 Smaller pictures:** half the size and the same look, on the front page, in the search and in every list of orders, with the old ones kept for a week.
    - **#4 Address search**
    """

    private func blocks(_ text: String) -> [MarkdownBlock] { Markdown.linkingPulls(Markdown.parse(text), repos: ["orbit/web"], home: "orbit/web") }

    /// A store that was told how those stand; `nil`: a host that can't say.
    private func stands(_ said: [PullStand]?, _ pulls: [PullRef]) async -> PullStands {
        let stands = PullStands()
        if let said { stands.serve { repo, numbers in PullStandsDTO(repo: repo, pulls: said.filter { numbers.contains($0.number) }, none: numbers.filter { $0 == 9 }) } }
        pulls.forEach(stands.show)
        await stands.ask()
        return stands
    }

    private func stand(_ number: Int, _ state: PullStand.State = .open, _ checks: PullStand.Checks? = .pass) -> PullStand {
        PullStand(number: number, title: "Pull request \(number)", url: "", state: state, checks: checks, at: 0, current: true)
    }

    private func drawn(_ text: String, _ said: [PullStand]?) async -> NSAttributedString {
        let blocks = blocks(text), pulls = Markdown.pulls(in: blocks)
        let points = ProsePoints(lists: true, pulls: pulls, stands: await stands(said, pulls))
        return ProseText(theme: Self.theme, ink: Self.theme.text, compact: false, points: points).text(blocks)
    }

    private func height(_ text: NSAttributedString, _ width: CGFloat) -> CGFloat {
        let view = ProseTextView.make()
        view.attributedText = text
        view.foldPoints(width)
        return view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
    }

    private func chips(_ text: NSAttributedString) -> Int {
        var count = 0
        text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { value, at, _ in
            if let url = value as? URL, MentionChip.isChip(url.absoluteString), text.attribute(.pullName, at: at.location, effectiveRange: nil) == nil { count += 1 }
        }
        return count
    }

    @Test(arguments: [300, 340, 720] as [CGFloat])
    func aMarkThatComesLaterMovesNothing(width: CGFloat) async {
        let before = await drawn(Self.reply, []), after = await drawn(Self.reply, [stand(1), stand(3, .open, .fail), stand(4, .merged, nil)])
        #expect(before.string == after.string)
        #expect(height(before, width) == height(after, width))
    }

    /// A point's line has its whole set height, 27 pt (two are 64 with the 10 between them), where a line of nothing but
    /// raised letters comes out at 24: a mark isn't raised, and one thing that isn't gives its line the full height.
    /// Every point has a mark or a dot, so they all stand evenly, 3 pt airier.
    @Test func everyPointsLineIsEquallyTall() async {
        let line = ceil(AhType.uiFont(.body).lineHeight + MentionChip.leading(AhType.uiFont(.body)))
        #expect(height(await drawn("- **One** a\n- **Two** b", nil), 400) == 2 * line + 10, "dots")
        #expect(height(await drawn("- **#1 One** a\n- **#3 Two** b", [stand(1), stand(3, .open, .fail)]), 400) == 2 * line + 10, "marks")
    }

    /// "1." is narrower than "2.", and "9." than "10.": the words after them begin at one edge all the same.
    @Test(arguments: ["1. **One** a\n2. **Two** b", "9. **Nine** a\n10. **Ten** b", "1. **#1 One** a\n2. **Two** b"])
    func numberedPointsBeginTheirWordsAtOneEdge(text: String) async {
        let text = await drawn(text, [stand(1)])
        var edges: [[CGFloat]] = []
        text.enumerateAttribute(.paragraphStyle, in: NSRange(location: 0, length: text.length)) { value, _, _ in
            guard let style = value as? NSParagraphStyle else { return }
            edges.append([style.headIndent, style.tabStops.first?.location ?? 0])
        }
        #expect(edges.count == 2 && Set(edges).count == 1, "\(edges)")
    }

    /// From the smallest text to the largest a device can be set to.
    @Test(arguments: [12, 14, 15, 16, 17, 19, 21, 23, 28, 33, 40, 47, 53] as [CGFloat])
    func aMarkReachesNoFurtherThanItsLetters(size: CGFloat) {
        let font = AhType.uiFont(.body).withSize(size), side = PointMark.side(font), bottom = PointMark.bottom(font)
        #expect(bottom >= font.descender && bottom + side <= font.ascender)
        #expect(side >= size, "and is no smaller than they are")
        #expect(abs(bottom + side / 2 - font.capHeight / 2) <= 0.75, "its middle on the capitals' middle")
    }

    @Test func whatFollowsStandsBesideItsOpeningWhereItFitsThereWhole() async {
        let text = await drawn(Self.reply, [stand(1), stand(3), stand(4)])
        func breaks(_ width: CGFloat) -> [Bool] {
            let folded = text.foldingPoints(width) ?? text
            #expect(folded.length == text.length, "every place in the words stays")
            var under: [Bool] = []
            folded.enumerateAttribute(.pointBreak, in: NSRange(location: 0, length: folded.length)) { value, at, _ in
                if value != nil { under.append((folded.string as NSString).substring(with: at) == "\u{2028}") }
            }
            return under
        }
        #expect(breaks(4_000) == [false, false])
        #expect(breaks(620) == [false, true], "the long one goes under its opening, whole")
        #expect(breaks(200) == [true, true])
    }

    @Test(arguments: [200, 4_000] as [CGFloat])
    func whatsCopiedIsWhatTheAgentWrote(width: CGFloat) async {
        let text = await drawn(Self.reply + "\n\n1. **#1 First:** one.\n2. **Second:** two.", [stand(1), stand(3), stand(4)])
        let folded = text.foldingPoints(width) ?? text
        let copied = Markdown.source(ofSelected: folded.said(in: NSRange(location: 0, length: folded.length)))
        #expect(copied == """
        - #1 Gift cards (at checkout). Paid in part or in full.
        - #3 Smaller pictures: half the size and the same look, on the front page, in the search and in every list of orders, with the old ones kept for a week.
        - #4 Address search
        1. #1 First: one.
        2. Second: two.
        """)
    }

    @Test func aPointsOwnPullRequestIsAWordAndAnotherIsAChipWithItsMark() async {
        let text = await drawn("- **#1 Gift cards:** after #3.\n- **#4 Address search**", [stand(1), stand(3, .open, .fail), stand(4)])
        #expect(chips(text) == 1)
    }

    @Test func anOlderHostsNamesAreChipsAsTheyWereAndTheirPointsHaveADot() async {
        let text = await drawn(Self.reply, nil)
        #expect(chips(text) == 3)
        var said: [String] = []
        text.enumerateAttribute(.attachment, in: NSRange(location: 0, length: text.length)) { value, _, _ in
            if let words = (value as? NSTextAttachment)?.accessibilityLabel { said.append(words) }
        }
        #expect(said.isEmpty, "nothing is said of how they stand")
    }

    @Test func aNumberedPointHasRoomForAMarkOnlyWhereOneCanCome() async {
        func room(_ text: String, _ said: [PullStand]?) async -> Bool {
            let blocks = blocks(text), pulls = Markdown.pulls(in: blocks)
            guard case .list(_, _, let items)? = blocks.first, let all = Markdown.points(items) else { Issue.record("no points"); return false }
            return ProseText.marked(all, ordered: true, ProsePoints(lists: true, pulls: pulls, stands: await stands(said, pulls)))
        }
        #expect(await room("1. **#1 First:** one.\n2. **Second:** two.", []))
        #expect(await !room("1. **First:** one.\n2. **Second:** two.", []))
        #expect(await !room("1. **[#7](https://github.com/orbit/docs/pull/7):** not reviewed here.\n2. **Second:** after #1.", []), "nothing is known of that one")
        #expect(await !room("1. **#1 First:** one.\n2. **Second:** two.", nil), "an older host")
    }

    // MARK: as a message draws them

    /// Every path the host was asked for, and a picture for each.
    private final class Pictures: @unchecked Sendable {
        private let lock = NSLock()
        private var paths: Set<String> = []
        var asked: Set<String> { lock.withLock { paths } }
        func load(_ path: String) -> Data? {
            lock.withLock { _ = paths.insert(path) }
            return UIGraphicsImageRenderer(size: CGSize(width: 40, height: 20)).pngData { context in
                UIColor.systemPink.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 40, height: 20))
            }
        }
    }

    /// An agent's reply on a screen of its own, and what `look` sees of it.
    private func onScreen<T>(_ text: String, _ said: [PullStand]? = [], stands known: PullStands? = nil, pictures: Pictures = Pictures(), look: (UIView) async throws -> T) async throws -> T {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        var files = HostFiles(load: { pictures.load($0) })
        files.pulls = { ["orbit/web"] }
        files.pullHome = { "orbit/web" }
        files.openPull = { _ in }
        if let known { files.stands = known } else { files.stands = await stands(said, Markdown.pulls(in: blocks(text))) }
        let view = MarkdownView(text).said().environment(\.drawsPoints, true).environment(\.textMenu, TextMenu { _ in [] }).environment(\.selectsAcross, true)
        let host = UIHostingController(rootView: view.frame(width: 361).environment(\.theme, Self.theme).environment(\.hostFiles, files).font(.ah(.body)))
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .dark
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 920)
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(300))
        return try await look(host.view)
    }

    private func segments(_ view: UIView) -> [any SelectionSegment] {
        ((view as? any SelectionSegment).map { [$0] } ?? []) + view.subviews.flatMap(segments)
    }

    /// All of it selected and copied, as `WideSelection` does.
    private func copied(_ view: UIView) -> String {
        let all = segments(view).sorted { a, b in
            let a = a.convert(a.bounds, to: view), b = b.convert(b.bounds, to: view)
            return a.minY != b.minY ? a.minY < b.minY : a.minX < b.minX
        }
        return SelectionText.joined(all.map { $0.selectionPiece(NSRange(location: 0, length: $0.selectionLength)) })
    }

    private func texts(_ view: UIView) -> [NSAttributedString] {
        ((view as? ProseTextView).map { [$0.attributedText] } ?? []) + view.subviews.flatMap(texts)
    }

    private func marks(_ view: UIView) -> Int {
        texts(view).reduce(0) { sum, text in
            var count = 0
            text.enumerateAttribute(.pointMark, in: NSRange(location: 0, length: text.length)) { value, _, _ in if value != nil { count += 1 } }
            return sum + count
        }
    }

    @Test(arguments: [("-", "-", "![a](NAME)"), ("-", "-", "`NAME`"), ("1.", "2.", "![a](NAME)")])
    func aPictureInAPointIsDrawn(first: String, second: String, picture: String) async throws {
        // Each its own: a picture seen before isn't asked for.
        let pictures = Pictures(), name = "/tmp/before-\(UUID().uuidString).png"
        try await onScreen("\(first) **Before:** \(picture.replacingOccurrences(of: "NAME", with: name))\n\(second) **After:** the same.", pictures: pictures) { view in
            #expect(pictures.asked == [name])
            #expect(texts(view).contains { $0.string.contains("Before:") })
        }
    }

    /// `points-cases.json`: a point's list stands by itself in the reply. One in an item, or in a quote, is as written.
    @Test(arguments: [
        ("- **One** a\n  - **In** x\n  - **Side** y\n- **Two** b", 2),
        ("- **One** a\n\n  ```\n  code\n  ```\n\n  - **In** x\n  - **Side** y\n- **Two** b", 2),
        ("- an item\n  - **In** x\n  - **Side** y\n- another", 0),
        ("> - **In** a\n> - **Side** b", 0),
        ("- an item\n\n  ```\n  code\n  ```\n\n  - **In** x\n  - **Side** y", 0),
    ])
    func onlyAListByItselfInTheReplyIsPoints(text: String, points: Int) async throws {
        try await onScreen(text) { view in
            #expect(marks(view) == points)
            let said = texts(view).map(\.string).joined(separator: "\n")
            #expect(said.contains("•\tIn") && said.contains("•\tSide"), "\(said)")
        }
    }

    @Test func aPointThatHoldsCodeIsCopiedWithItsNumberBesideItsWords() async throws {
        let copy = try await onScreen("1. **One:** a\n\n   ```\n   code\n   ```\n2. **#1 Two:** b", [stand(1)]) { copied($0) }
        #expect(copy.contains("1. One: a"), "\(copy)")
        #expect(copy.contains("2. #1 Two: b"), "\(copy)")
        #expect(!copy.split(separator: "\n").contains { ["1.", "2."].contains($0.trimmingCharacters(in: .whitespaces)) }, "\(copy)")
    }

    /// A drawn screen as plain pixels, and where a table's cell with these words is on it.
    private struct Drawn {
        var pixels: [UInt8]
        let width: Int, height: Int
        let scale: CGFloat
        let cell: CGRect

        /// Where the mark is: before the name, in the first two fifths of its words.
        var mark: CGRect { CGRect(x: cell.minX, y: cell.minY, width: cell.width * 0.4, height: cell.height) }

        /// How much of it clearly differs (more than 40 of 255 in a channel), in square points; `place`: only there.
        /// The same screen drawn twice isn't the same file everywhere, nor the same to the last bit.
        func differing(from other: Drawn, in place: CGRect? = nil) -> CGFloat {
            guard width == other.width, height == other.height else { return .infinity }
            var count = 0
            for y in 0..<height {
                for x in 0..<width where place?.contains(CGPoint(x: (CGFloat(x) + 0.5) / scale, y: (CGFloat(y) + 0.5) / scale)) ?? true {
                    let at = (y * width + x) * 4
                    if (at..<at + 4).contains(where: { abs(Int(pixels[$0]) - Int(other.pixels[$0])) > 40 }) { count += 1 }
                }
            }
            return CGFloat(count) / (scale * scale)
        }
    }

    /// A table that names #1, as it stands then.
    private func table(_ stand: PullStand? = nil, stands: PullStands? = nil) async throws -> Drawn {
        try await onScreen("| Name | What |\n|---|---|\n| #1 | Gift cards |", stand.map { [$0] }, stands: stands) { view in
            let cell = try #require(segments(view).compactMap { $0 as? CellMarkView }.first { $0.text == "#1" })
            let image = try #require(UIGraphicsImageRenderer(bounds: view.bounds).image { _ in view.drawHierarchy(in: view.bounds, afterScreenUpdates: true) }.cgImage)
            var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
            let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
            let context = try #require(CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            return Drawn(pixels: pixels, width: image.width, height: image.height, scale: CGFloat(image.width) / view.bounds.width, cell: cell.convert(cell.bounds, to: view))
        }
    }

    /// The mark of a pull request named in a table changes with how it stands. Measured on an iPhone simulator: the
    /// same table twice differs in nothing (40 times), passed against failed in 130 square points of the mark's 371.
    @Test func aNameInATableHasItsMark() async throws {
        let passed = try await table(stand(1)), again = try await table(stand(1)), failed = try await table(stand(1, .open, .fail))
        #expect(passed.differing(from: again) < 2, "the same twice")
        #expect(failed.differing(from: passed, in: passed.mark) > 60, "another mark before the name")
    }

    /// A mark that comes or changes moves no word and no row: before a table's name they're all one size.
    @Test func everyMarkInATableTakesTheSameRoom() async throws {
        let pull = PullRef(repo: "orbit/web", number: 1)
        var sizes: [String: CGSize] = [:]
        for mark in PullStand.Mark.allCases + [nil] {
            let stands = PullStands()
            stands.serve { repo, _ in
                let state: PullStand.State, checks: PullStand.Checks?
                switch mark {
                case .fail: (state, checks) = (.open, .fail)
                case .pending: (state, checks) = (.open, .pending)
                case .merged: (state, checks) = (.merged, nil)
                case .closed: (state, checks) = (.closed, nil)
                case .draft: (state, checks) = (.draft, nil)
                case .open: (state, checks) = (.open, nil)
                case .pass, .old, .missing: (state, checks) = (.open, .pass)
                // Nothing is known yet: the host takes its time.
                case nil:
                    try await Task.sleep(for: .seconds(5))
                    throw CancellationError()
                }
                let stand = PullStand(number: 1, title: "", url: "", state: state, checks: checks, at: 0, current: mark != .old)
                return PullStandsDTO(repo: repo, pulls: mark == .missing ? [] : [stand], none: mark == .missing ? [1] : [])
            }
            if mark != nil {
                stands.show(pull)
                await stands.ask()
            }
            let cell = try await table(stands: stands).cell
            #expect(stands[pull]?.mark == mark)
            sizes[mark?.rawValue ?? "not known yet"] = cell.size
        }
        #expect(sizes.count == 10 && Set(sizes.values.map { "\($0)" }).count == 1, "\(sizes)")
    }

    /// On a phone, from the usual text to the largest: the whole card in the width it's given, its words beside or over its button.
    @Test(arguments: [DynamicTypeSize.large, .xxxLarge, .accessibility1, .accessibility5], [3, 9])
    func theCardFitsItsWidth(size: DynamicTypeSize, number: Int) async {
        let pull = PullRef(repo: "orbit/web", number: number)
        let stands = await stands([PullStand(number: 3, title: "Smaller pictures on the front page and in the search", url: "", state: .open, checks: .fail, at: 0, current: true)], [pull])
        let host = UIHostingController(rootView: PullCard(pull: pull, stands: stands, theme: Self.theme) {}.environment(\.dynamicTypeSize, size))
        let fit = host.sizeThatFits(in: CGSize(width: 361, height: CGFloat.greatestFiniteMagnitude))
        #expect(fit.width <= 361)
        #expect(fit.height < (size.isAccessibilitySize ? 760 : 160), "\(fit)")
    }

    /// The view's own tap and the system's both come for one press.
    @Test func onePressOpensOneCardAndALinkOnce() async throws {
        let press = SelectableProse.Coordinator(), view = UIView(), name = CGRect(x: 0, y: 0, width: 20, height: 20)
        let pull = try #require(URL(string: "ah-pull:https://github.com/orbit/web/pull/1")), page = try #require(URL(string: "https://example.com"))
        var cards = 0, pages = 0
        press.pullCard = { _, _, _ in cards += 1 }
        press.openURL = OpenURLAction { _ in pages += 1; return .handled }
        for url in [pull, page] { for _ in 0..<2 { press.open(url, at: name, in: view) } }
        #expect(cards == 1 && pages == 1)
        try await Task.sleep(for: .milliseconds(400))
        press.open(pull, at: name, in: view)
        #expect(cards == 2, "pressed again")
    }

    @Test func eachMarkHasAShapeOfItsOwn() {
        #expect(Set(PullStand.Mark.allCases.map(PointMark.symbol)).count == PullStand.Mark.allCases.count)
        for mark in PullStand.Mark.allCases { if let symbol = PointMark.symbol(mark) { #expect(UIImage(systemName: symbol) != nil, "\(mark)") } }
    }

    @Test func aListThatIsntPointsIsAsItWas() async {
        let text = "- just a list\n- **of** two"
        let points = await drawn(text, [])
        let plain = ProseText(theme: Self.theme, ink: Self.theme.text, compact: false).text(blocks(text))
        #expect(points.isEqual(to: plain))
    }

    /// Every mark, for a look at them: `TEST_RUNNER_AH_TOUR_OUT=<folder>` keeps the pictures.
    @Test func theyAreDrawnInEveryTheme() async throws {
        let said = [stand(1), stand(2, .open, .pending), stand(3, .open, .fail), stand(4, .merged, nil), stand(5, .draft, nil), stand(6, .closed, nil), stand(7, .open, nil), PullStand(number: 8, title: "Search", url: "", state: .open, checks: .pass, at: 32_400, current: false)]
        let text = """
        Four pull requests since yesterday.

        - **#1 Gift cards** (at checkout). Paid in part or in full.
        - **#2 Emails:** they link to the new checkout.
        - **#3 Smaller pictures:** half the size and the same look, on the front page, in the search and in every list of orders.
        - **#4 Address search**
        - **#5 A draft**
        - **#6 Closed**
        - **#7 No checks**
        - **#8 Old news**
        - **#9 No pull request**

        1. **Refunds can pay out twice.** Two presses within a second both reach the bank.
        2. **Failed refunds say “Done”:** fixed in #1, the other waits for #3.

        - just a list
        - of two
        """
        let pulls = Markdown.pulls(in: blocks(text)), stands = await stands(said, pulls)
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        for palette in [ThemePalette.dark, .light] {
            for width in [361, 700] as [CGFloat] {
                let theme = Theme(palette: palette, followsSystem: false).forReading
                var files = HostFiles(load: { _ in nil })
                files.pulls = { ["orbit/web"] }
                files.pullHome = { "orbit/web" }
                files.openPull = { _ in }
                files.stands = stands
                let view = VStack(alignment: .leading, spacing: 24) {
                    MarkdownView(text).said().environment(\.drawsPoints, true).environment(\.textMenu, TextMenu { _ in [] }).environment(\.selectsAcross, true)
                    ForEach([3, 9], id: \.self) { number in
                        PullCard(pull: PullRef(repo: "orbit/web", number: number), stands: stands, theme: theme) {}.background(Color(uiColor: theme.float(\.ground)), in: RoundedRectangle(cornerRadius: 20))
                    }
                }
                let host = UIHostingController(rootView: view.frame(width: width).padding(16).environment(\.theme, theme).environment(\.hostFiles, files).font(.ah(.body)).background(theme.readingPage))
                host.safeAreaRegions = []
                let window = UIWindow(windowScene: scene)
                window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
                window.frame = CGRect(x: 0, y: 0, width: width + 32, height: 920)
                window.rootViewController = host
                window.isHidden = false
                defer { window.isHidden = true }
                host.view.layoutIfNeeded()
                try await Task.sleep(for: .milliseconds(300))
                let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
                #expect(image.size.width == width + 32)
                if let out = ProcessInfo.processInfo.environment["AH_TOUR_OUT"] {
                    try image.pngData()?.write(to: URL(fileURLWithPath: out).appendingPathComponent("points-\(palette.isDark ? "dark" : "light")-\(Int(width)).png"))
                }
            }
        }
    }
}
#endif

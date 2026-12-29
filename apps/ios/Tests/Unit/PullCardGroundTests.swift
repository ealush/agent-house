#if !SWIFT_PACKAGE && canImport(UIKit) && !targetEnvironment(macCatalyst)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

// A pull request's card stands apart from the page as it's drawn: its own tone, one line round it and its arrow, a shadow.
// Its numbers in every theme: Core's FloatTonesTests.

@MainActor
@Suite struct PullCardGroundTests {
    /// What a window shows, in its own pixels.
    private struct Shot {
        let image: UIImage
        let width: Int, scale: CGFloat
        let bytes: [UInt8]

        init(_ window: UIWindow) throws {
            let format = UIGraphicsImageRendererFormat()
            format.scale = window.traitCollection.displayScale
            format.preferredRange = .standard
            image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            let drawn = try #require(image.cgImage), space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
            var bytes = [UInt8](repeating: 0, count: drawn.width * drawn.height * 4)
            let context = try #require(CGContext(data: &bytes, width: drawn.width, height: drawn.height, bitsPerComponent: 8, bytesPerRow: drawn.width * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(drawn, in: CGRect(x: 0, y: 0, width: drawn.width, height: drawn.height))
            (width, scale, self.bytes) = (drawn.width, format.scale, bytes)
        }

        func color(_ x: CGFloat, _ y: CGFloat) -> [Int] {
            let at = (Int(y * scale) * width + Int(x * scale)) * 4
            return (0..<3).map { Int(bytes[at + $0]) }
        }
        /// How far the most different pixel in a place is from its ground.
        func strongest(in place: CGRect, on ground: [Int]) -> Int {
            stride(from: place.minY, to: place.maxY, by: 0.5).flatMap { y in stride(from: place.minX, to: place.maxX, by: 0.5).map { x in apart(color(x, y), ground) } }.max() ?? 0
        }
        /// The nearest there is to a color round a place: a slanted line lies across pixels.
        func nearest(_ color: [Int], round x: CGFloat, _ y: CGFloat) -> Int {
            [-1, -0.5, 0, 0.5, 1].flatMap { dx in [-1, -0.5, 0, 0.5, 1].map { dy in apart(self.color(x + dx, y + dy), color) } }.min() ?? .max
        }
    }

    private static func parts(_ hex: String) -> [Int] {
        let value = Int(hex.dropFirst(), radix: 16) ?? -1
        return [value >> 16, value >> 8 & 0xff, value & 0xff]
    }

    private var scene: UIWindowScene { get throws { try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first) } }

    /// One line round the card and its arrow, none between them, and a shadow on the page: in every theme, opening down
    /// and up, with the arrow in the middle and at an edge, and with Increase Contrast.
    @Test func itsLineGoesRoundItAndItsArrow() async throws {
        for palette in [ThemePalette.dark, .light] + BuiltinPalette.all.map(\.palette) {
            let theme = Theme(palette: palette, followsSystem: false), tones = FloatTones(palette), page = Self.parts(palette.reading)
            let window = UIWindow(windowScene: try scene), root = UIViewController()
            window.frame = CGRect(x: 0, y: 0, width: 360, height: 300)
            window.overrideUserInterfaceStyle = palette.isDark ? .dark : .light
            window.rootViewController = root
            root.view.backgroundColor = UIColor(hex: palette.reading)
            window.isHidden = false
            defer { window.isHidden = true }
            FloatBackground.theme = theme
            let card = FloatBackground(frame: CGRect(x: 60, y: 80, width: 240, height: 100))
            root.view.addSubview(card)
            for (direction, offset, contrast) in [(UIPopoverArrowDirection.up, 0, UIAccessibilityContrast.normal), (.down, 0, .normal), (.up, -200, .normal), (.down, 200, .high)] as [(UIPopoverArrowDirection, CGFloat, UIAccessibilityContrast)] {
                card.arrowDirection = direction
                card.arrowOffset = offset
                card.traitOverrides.accessibilityContrast = contrast
                window.layoutIfNeeded()
                try await Task.sleep(for: .milliseconds(60))
                let shot = try Shot(window), up = direction == .up, high = FloatBackground.arrowHeight(), base = FloatBackground.arrowBase()
                let name = "\(palette.accent) \(palette.isDark ? "dark" : "light"), \(up ? "up" : "down") \(offset), \(contrast == .high ? "strong" : "usual")"
                let ground = Self.parts(tones.ground), line = Self.parts(contrast == .high ? tones.strongLine : tones.line)
                let body = CGRect(x: 60, y: up ? 80 + high : 80, width: 240, height: 100 - high)
                let tip = offset == 0 ? 180 : offset < 0 ? body.minX + Corner.card + base / 2 : body.maxX - Corner.card - base / 2
                #expect(apart(shot.color(body.midX + 40, body.midY), ground) <= 3, "\(name): its tone")
                // Its four sides: the one with the arrow beside it.
                let beside = offset == 0 ? body.midX + 60 : body.midX
                for (x, y) in [(body.minX + 0.25, body.midY), (body.maxX - 0.25, body.midY), (beside, body.minY + 0.25), (beside, body.maxY - 0.25)] {
                    #expect(apart(shot.color(x, y), line) <= 6, "\(name): its line at \(x), \(y): \(shot.color(x, y)), not \(line)")
                }
                // Both sides of the arrow, half way; and no line where it stands on the card.
                let foot = up ? body.minY : body.maxY, half = up ? foot - high * 0.45 : foot + high * 0.45
                for x in [tip - base * 0.27, tip + base * 0.27] { #expect(shot.nearest(line, round: x, half) <= 40, "\(name): the arrow's line at \(x), \(half)") }
                #expect(apart(shot.color(tip, up ? foot + 0.25 : foot - 0.75), ground) <= 3, "\(name): a line across the arrow")
                // The shadow: darker than the page under the card, wide, and gone further off.
                let under = shot.color(body.midX, 186 + (up ? 0 : 6)), far = shot.color(20, 12)
                #expect(under.reduce(0, +) < page.reduce(0, +), "\(name): no shadow, \(under)")
                #expect(apart(far, page) <= 3, "\(name): the page, far from it")
            }
        }
    }

    /// The real card, opened from a pull request's name in a reply: whole on the screen with its arrow at the name, near the
    /// top and near the foot, at the largest text, over the keyboard, and when the look changes while it's open: in the new
    /// one from iOS 27; on iOS 26, which keeps an open popover in its old one, all of it in that. The next is in the new one.
    @Test(arguments: ["top", "foot", "largest", "keyboard", "switch"])
    func itOpensWholeAtItsName(_ how: String) async throws {
        for dark in [true, false] {
            let theme = how == "switch" ? Theme.system : Theme(palette: dark ? .dark : .light, followsSystem: false)
            let window = UIWindow(windowScene: try scene)
            window.overrideUserInterfaceStyle = dark ? .dark : .light
            if how == "largest" { window.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraExtraLarge }
            let field = UITextField(frame: CGRect(x: -50, y: 100, width: 20, height: 20)), host = await PullCardPage.host(theme, how == "foot" ? .foot : how == "top" ? .top : how == "keyboard" ? .low : .middle)
            window.rootViewController = host
            window.isHidden = false
            defer { window.isHidden = true }
            var keyboard: CGRect?
            let shown = NotificationCenter.default.addObserver(forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main) { note in
                let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
                MainActor.assumeIsolated { keyboard = frame }
            }
            defer { NotificationCenter.default.removeObserver(shown) }
            if how == "keyboard" {
                host.view.addSubview(field)
                window.makeKey()
                field.becomeFirstResponder()
                try await Task.sleep(for: .milliseconds(900))
            }
            let name = try await PullCardPage.press(in: window)
            try #require(window.bounds.intersects(name), "\(how): the name is off the page, at \(name)")
            let ground = try #require(all(FloatBackground.self, in: window).first, "\(how): the card's own ground")
            let place = ground.convert(ground.bounds, to: window)
            #expect(window.bounds.insetBy(dx: 4, dy: 4).contains(place) && place.width > 150 && place.height > 60, "\(how): \(place) in \(window.bounds)")
            if how == "keyboard" {
                print("pull card, keyboard \(keyboard.map { "\($0)" } ?? "didn't come") in \(window.bounds.size), card \(place)")
                if let keyboard { #expect(!place.intersects(keyboard), "under the keyboard: \(place), \(keyboard)") }
            }
            if how == "top" { #expect(ground.arrowDirection == .up, "under the name") }
            if how == "foot" { #expect(ground.arrowDirection == .down, "over the name") }
            // All of it is there, nothing left to scroll to, or it takes all the room there is over or under the name.
            let safe = window.bounds.inset(by: window.safeAreaInsets), full = ground.arrowDirection == .down ? place.minY <= safe.minY + 20 : place.maxY >= safe.maxY - 20
            for list in all(UIScrollView.self, in: ground.superview ?? ground) where !(list is UITextView) {
                #expect(list.contentSize.height <= list.bounds.height + 1 || full, "\(how): cut off, \(list.contentSize) in \(list.bounds.size), \(place) in \(safe)")
            }
            let palette = dark ? ThemePalette.dark : .light
            var shot = try Shot(window)
            #expect(apart(shot.color(place.minX + 5, place.midY), Self.parts(FloatTones(palette).ground)) <= 3, "\(how): its tone")
            #expect(apart(shot.color(place.minX + 0.25, place.midY), Self.parts(FloatTones(palette).line)) <= 6, "\(how): its line")
            Attachment.record(try #require(shot.image.pngData()), named: "card-\(how)-\(dark ? "dark" : "light").png")
            guard how == "switch" else { continue }
            let page = shot.color(3, window.bounds.maxY - 60)
            window.overrideUserInterfaceStyle = dark ? .light : .dark
            let other = FloatTones(dark ? .light : .dark), from = Date()
            if Self.staysInItsLook {
                let own = FloatTones(palette)
                for _ in 0..<4 {
                    try await Task.sleep(for: .milliseconds(400))
                    shot = try Shot(window)
                    let tone = shot.color(place.minX + 5, place.midY), line = shot.color(place.minX + 0.25, place.midY), words = shot.strongest(in: place.insetBy(dx: 14, dy: 14), on: Self.parts(own.ground))
                    #expect(ground.window != nil && ground.convert(ground.bounds, to: window) == place, "it's still there")
                    #expect(apart(tone, Self.parts(own.ground)) <= 3 && apart(line, Self.parts(own.line)) <= 6, "neither look: \(tone), \(line)")
                    #expect(words > 450, "its words don't stand out from it: \(words)")
                }
                #expect(apart(shot.color(3, window.bounds.maxY - 60), page) > 300, "the page under it never changed: this says nothing")
                try await openAgain()
                continue
            }
            var switched = false, said: [String] = []
            // What it showed on the way is said if it never comes.
            while !switched, Date().timeIntervalSince(from) < 5 {
                try await Task.sleep(for: .milliseconds(400))
                shot = try Shot(window)
                let tone = shot.color(place.minX + 5, place.midY), line = shot.color(place.minX + 0.25, place.midY), now = ground.convert(ground.bounds, to: window)
                switched = apart(tone, Self.parts(other.ground)) <= 3 && apart(line, Self.parts(other.line)) <= 6
                let styles = [window.traitCollection, host.traitCollection, ground.traitCollection].map { $0.userInterfaceStyle == .dark ? "dark" : "light" }.joined(separator: ", ")
                said.append("\(Int(Date().timeIntervalSince(from) * 1000)) ms: tone \(tone), line \(line); window, page, card \(styles); \(ground.window == nil ? "gone" : "at \(now)")")
            }
            #expect(switched, "switched while it's open: not \(Self.parts(other.ground)) and \(Self.parts(other.line)) at \(place)\n\(said.joined(separator: "\n"))")
            try await openAgain()

            /// Closed and opened once more, it has the look the page has now.
            func openAgain() async throws {
                Attachment.record(try #require(shot.image.pngData()), named: "card-open-as-it-turned-\(dark ? "light" : "dark").png")
                host.dismiss(animated: false)
                for _ in 0..<100 where host.presentedViewController != nil { try await Task.sleep(for: .milliseconds(50)) }
                try #require(host.presentedViewController == nil, "it never closed")
                _ = try await PullCardPage.press(in: window)
                let next = try #require(all(FloatBackground.self, in: window).first, "the next card"), place = next.convert(next.bounds, to: window)
                shot = try Shot(window)
                let tone = shot.color(place.minX + 5, place.midY), line = shot.color(place.minX + 0.25, place.midY)
                #expect(next !== ground && apart(tone, Self.parts(other.ground)) <= 3 && apart(line, Self.parts(other.line)) <= 6, "the next card: \(tone), \(line)")
            }
        }
    }

    private static var staysInItsLook: Bool { if #available(iOS 27, *) { false } else { true } }
}

private func apart(_ a: [Int], _ b: [Int]) -> Int { zip(a, b).map { abs($0 - $1) }.reduce(0, +) }

@MainActor private func all<Kind: UIView>(_ kind: Kind.Type, in view: UIView) -> [Kind] { ((view as? Kind).map { [$0] } ?? []) + view.subviews.flatMap { all(kind, in: $0) } }

/// A made-up conversation that names pull requests.
@MainActor enum PullCardPage {
    /// Low: as far down as a name still is with the keyboard up.
    enum Place { case top, middle, low, foot }

    static func host(_ theme: Theme, _ place: Place) async -> UIViewController {
        let stands = PullStands()
        stands.serve { repo, _ in
            PullStandsDTO(repo: repo, pulls: [
                PullStand(number: 1, title: "Gift cards at checkout", url: "", state: .open, checks: .pass, at: 0, current: true),
                PullStand(number: 3, title: "Smaller pictures on the front page and in the search", url: "", state: .open, checks: .fail, at: 0, current: true),
            ], none: [])
        }
        for number in [1, 3] { stands.show(PullRef(repo: "orbit/web", number: number)) }
        await stands.ask()
        var files = HostFiles(load: { _ in nil })
        files.pulls = { ["orbit/web"] }
        files.pullHome = { "orbit/web" }
        files.openPull = { _ in }
        files.stands = stands
        let reading = theme.forReading, said = (place == .top ? "" : "Two are ready to look at:\n\n") + "- **#3 Smaller pictures:** half the size and the same look, on the front page and in the search.\n- **#1 Gift cards** at checkout, paid in part or in full."
        let page = VStack(alignment: .leading, spacing: 20) {
            if place != .top { UserBubble(text: "Which of these can go out today?").frame(maxWidth: .infinity, alignment: .trailing) }
            MarkdownView(said).said().environment(\.drawsPoints, true).environment(\.textMenu, TextMenu { _ in [] }).environment(\.selectsAcross, true)
            UserBubble(text: "And the emails, do they link to the new checkout?").frame(maxWidth: .infinity, alignment: .trailing)
            MarkdownView("Yes, since this morning. The old address still works for a week.").said()
        }
        // Longer than the screen (a phone, at the largest text), it hangs from the top, as an answer you've scrolled to does.
        let hung = Color.clear.overlay(alignment: place == .foot || place == .low ? .bottom : .top) {
            page.frame(maxWidth: 720).padding(20).padding(.top, place == .top ? 0 : 40).padding(.bottom, place == .top ? 0 : place == .low ? 340 : 40).frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
        }
        // The page itself keeps its place when the keyboard comes: `low` is over it already.
        return UIHostingController(rootView: hung.ignoresSafeArea(.keyboard).background(reading.readingPage).environment(\.theme, reading).environment(\.hostFiles, files).font(.ah(.body)))
    }

    /// Opens the first one's card, as a tap on its name does.
    static func press(in window: UIWindow) async throws -> CGRect {
        window.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(500))
        for view in all(ProseTextView.self, in: window) {
            var name: (URL, NSRange)?
            view.attributedText.enumerateAttribute(.link, in: NSRange(location: 0, length: view.attributedText.length)) { value, at, stop in
                if let url = value as? URL, url.scheme == "ah-pull" { (name, stop.pointee) = ((url, at), true) }
            }
            guard let (url, at) = name, let from = view.position(from: view.beginningOfDocument, offset: at.location), let to = view.position(from: from, offset: at.length),
                  let words = view.textRange(from: from, to: to) else { continue }
            let press = try #require(view.delegate as? SelectableProse.Coordinator)
            let place = view.firstRect(for: words)
            press.open(url, at: place, in: view)
            try await Task.sleep(for: .milliseconds(900))
            return view.convert(place, to: window)
        }
        Issue.record("no pull request's name on the page")
        return .null
    }
}
#endif

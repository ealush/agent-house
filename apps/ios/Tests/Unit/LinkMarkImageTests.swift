#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
@testable import AgentHubNative

// Where a link's mark sits on its line (`LinkMarkImage.bounds`): in a chip, in the middle of the
// chip's box, which reaches down to the descenders; beside a plain link's letters, on their
// capitals; and never under the descenders, so a line with a mark is no taller than the next.

@Suite struct LinkMarkImageTests {
    static let fonts: [UIFont] = [.preferredFont(forTextStyle: .body), .preferredFont(forTextStyle: .callout), .preferredFont(forTextStyle: .title2)]

    @Test(arguments: fonts)
    func aChipsMarkIsInTheMiddleOfItsBox(font: UIFont) {
        let box = MentionChip.box(baseline: 0, left: 0, right: 40, font: font)
        // A symbol's size, and a logo's (the tallest a mark is).
        for height in [font.capHeight * 1.1, font.capHeight * 1.45] {
            let frame = LinkMarkImage.bounds(CGSize(width: height, height: height), font: font, chip: true)
            // The frame runs up from the baseline, the box down (a view's way): the room between.
            let over = -frame.maxY - box.minY
            let under = box.maxY + frame.minY
            #expect(frame.minY >= font.descender)
            #expect(over > 0 && under > 0, "inside its box")
            if frame.minY > font.descender {
                #expect(abs(over - under) <= 1.01, "as much room over it as under it: \(over) and \(under)")
            }
        }
    }

    @Test(arguments: fonts)
    func aPlainLinksMarkIsOnItsCapitals(font: UIFont) {
        let height = font.capHeight * 1.2
        let frame = LinkMarkImage.bounds(CGSize(width: height, height: height), font: font, chip: false)
        #expect(abs(frame.midY - font.capHeight / 2) <= 0.51)
        #expect(frame.minY >= font.descender)
    }

    @Test(arguments: fonts)
    func aChipsMarkSitsLowerThanAPlainLinks(font: UIFont) {
        let size = CGSize(width: font.capHeight, height: font.capHeight)
        #expect(LinkMarkImage.bounds(size, font: font, chip: true).minY < LinkMarkImage.bounds(size, font: font, chip: false).minY)
    }
}
#endif

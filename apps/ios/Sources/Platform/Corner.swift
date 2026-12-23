import CoreGraphics

/// How round things are: one family, by what a thing is (DS-11, "Roundness"). A finger's sizes on
/// a phone and iPad, a pointer's on the Mac. Inside another, a thing's corner is the outer one less
/// the gap between them (`inside`).
enum Corner {
    /// What sits in a line of text: a key, inline code, a tick box.
    static let inline: CGFloat = 4
    /// The request that's open.
    static let card: CGFloat = touch ? 20 : 16
    /// A row that's selected, pressed or under the pointer.
    static let row: CGFloat = touch ? 14 : 10
    /// A text button on the Mac; on touch it's a capsule.
    static let button: CGFloat = 10
    static let field: CGFloat = 12
    /// An answer of more than one line; a capsule while it's one.
    static let answer: CGFloat = 14
    static let code: CGFloat = 12
    static let menu: CGFloat = 14
    /// The message box; a capsule while it's one line.
    static let composer: CGFloat = 24
    static let sheet: CGFloat = 20

    static func inside(_ outer: CGFloat, gap: CGFloat) -> CGFloat { max(0, outer - gap) }

    private static let touch: Bool = {
        #if targetEnvironment(macCatalyst)
        false
        #else
        true
        #endif
    }()
}

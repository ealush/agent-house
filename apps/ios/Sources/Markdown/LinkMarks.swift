import Foundation

/// The mark drawn before a link's words, for where it goes (`apps/server/web/linkMarks.ts`): a
/// pull request's arrows and a review's stack (both open here, in Review), a session's agent, a
/// file's page or a picture's frame, GitHub's mark for any page on github.com, a globe for the
/// rest of the web, and an envelope for a mail address.
enum LinkMark: Equatable, Sendable {
    case pull, review, file, picture, github, globe, mail
    /// That session's agent, whose logo it shows; nil for a shell, or one not known here.
    case session(agent: String?)

    /// What a link in rendered markdown (a chip's, or the address as written) is marked with;
    /// nil for one with no mark (a page's own anchor, anything refused).
    static func of(_ url: String) -> LinkMark? {
        if url.hasPrefix(PullLinks.scheme) { return .pull }
        if url.hasPrefix(ReviewLinks.scheme) { return .review }
        if url.hasPrefix(SessionMentions.scheme) { return .session(agent: SessionMentions.agent(fromLink: url)) }
        if let path = Mentions.path(fromLink: url) {
            return Attachment.place(fromMark: path) != nil || MediaKind(path: path) == .picture ? .picture : .file
        }
        if url.lowercased().hasPrefix("mailto:") { return .mail }
        guard let parts = URLComponents(string: url), let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
        let github = host == "github.com" || host.hasSuffix(".github.com") || host.hasSuffix(".githubusercontent.com")
        return github ? .github : .globe
    }

    /// What a drawn mark is in the words: the attachment's character, and a narrow space that
    /// never breaks (`LinkMarkImage.gap`).
    static let drawn = "\u{FFFC}\u{202F}"

    /// The SF Symbol it's drawn with, where it is one: GitHub's mark and an agent's logo are
    /// pictures of their own (`LinkMarkImage`).
    var symbol: String? {
        switch self {
        case .pull: "arrow.triangle.pull"
        case .review: "square.3.layers.3d"
        case .file: "doc"
        case .picture: "photo"
        case .globe: "globe"
        case .mail: "envelope"
        case .github, .session: nil
        }
    }
}

extension String {
    /// The words without the marks drawn before links (`LinkMark.drawn`): copied or quoted,
    /// a link is its words.
    var withoutLinkMarks: String { replacingOccurrences(of: LinkMark.drawn, with: "") }
}

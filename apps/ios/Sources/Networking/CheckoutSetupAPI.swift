import Foundation

// How a project's new checkouts are set up (`features.checkoutSetup` 2, docs/spec/18-checkouts.md CHK-7): the
// line that runs in each before its agent starts, and the ignored files copied in. A project may propose the
// line, and set variables for it, which can have the same line run another program; nothing runs until a person has
// said yes to those very words and variables. A person signed in only: these routes answer the app, never an agent.

/// `GET /api/checkouts/setup`: what's set, what the project proposes, and what could be copied.
struct CheckoutSetupDTO: Codable, Equatable, Sendable {
    /// A line and how it's drawn: what can be read as it is, and in its place what can't be seen, by name.
    struct Line: Codable, Equatable, Sendable {
        struct Part: Codable, Equatable, Sendable {
            var text: String? = nil
            var mark: String? = nil
        }
        /// Which proposal it is, to say which one is answered. Only the proposal's.
        var id: String? = nil
        let line: String
        let drawn: [Part]
        /// It looks like it holds a key, which an agent there can read.
        let secret: Bool
        /// The lockfiles that suggest it. Only the suggestion's.
        var from: [String]? = nil

        /// Nothing in it is out of sight.
        var seen: Bool { drawn.allSatisfy { $0.mark == nil } }
    }

    struct Project: Codable, Equatable, Sendable {
        let name: String
        let path: String
    }

    /// A file that's copied.
    struct Copied: Codable, Equatable, Sendable {
        let path: String
        let secret: Bool
    }

    /// An ignored file at the project's top.
    struct Offered: Codable, Equatable, Sendable {
        let path: String
        let bytes: Double
        /// It looks like it holds a secret: never ticked for you.
        let secret: Bool
        /// Too large to copy.
        let large: Bool
    }

    /// What the project's file sets for the line. `lines`: each as `NAME=value`, which only a person is told. `id`: to say
    /// which ones are agreed to with it. `shown`, of those agreed to before they changed: false when the answer is from an
    /// ah that didn't show them, so that nobody knows which there were.
    struct Variables: Codable, Equatable, Sendable {
        var id: String? = nil
        let names: [String]
        let lines: [Line]?
        var shown: Bool? = nil

        /// What's shown of them: their names alone, where the host doesn't take you for a person.
        var rows: [Line] { lines ?? names.map { Line(line: $0, drawn: [.init(text: $0)], secret: false) } }
    }

    enum Stand: String, Codable, Sendable {
        /// Nobody has answered; it proposes something else than what was answered; it's set; nobody wants one.
        case ask, changed, set, none
        /// One this app is too old to know: what's known of the rest is shown all the same.
        case other

        init(from decoder: any Decoder) throws { self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other }
    }

    /// Nil where there's nothing to set up: no repository, or one with no checkout.
    let project: Project?
    let trusted: Bool
    /// It isn't trusted, though a project at this path was: this is another one.
    let another: Bool
    let state: Stand
    let command: Line?
    let files: [Copied]
    let proposal: Line?
    /// What it proposed when you answered, once that has changed.
    var was: Line?
    /// The line it proposes is another than the one answered to, or its first since. An older host doesn't say.
    var newLine: Bool? = nil
    var env: Variables? = nil
    /// The variables agreed to with the line, once they've changed.
    var wasEnv: Variables? = nil
    /// When it was answered; nil when nobody has.
    var at: Int? = nil
    let suggestion: Line?
    let offered: [Offered]

    /// It's asked again for the variables' sake: the line it proposes isn't another one, as far as that's known.
    var onlyVariables: Bool { state == .changed && wasEnv != nil && !(newLine ?? (was != nil)) }
    /// The line was agreed to by a person who wasn't shown its variables.
    var unshown: Bool { wasEnv?.shown == false }
}

/// `PUT /api/checkouts/setup`: a person's answer.
struct CheckoutSetupAnswer: Encodable, Equatable, Sendable {
    let cwd: String
    let command: String?
    let files: [String]
    /// Those of `files` that look like a secret, each ticked by you.
    let secrets: [String]
    /// The proposal that was on screen: one that has changed since has to be seen first.
    let proposal: String?
    /// The variables that were on screen with the line, and when the answer was given that was: the same.
    let env: String?
    let at: Int?

    private enum CodingKeys: String, CodingKey { case cwd, command, files, secrets, proposal, env, at }

    // Each is said when there's none, too.
    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(cwd, forKey: .cwd)
        try c.encode(command, forKey: .command)
        try c.encode(files, forKey: .files)
        try c.encode(secrets, forKey: .secrets)
        try c.encode(proposal, forKey: .proposal)
        try c.encode(env, forKey: .env)
        try c.encode(at, forKey: .at)
    }
}

extension APIClient {
    /// The setup of the project `cwd` is in, on the machine this client asks (`on`).
    func checkoutSetup(_ cwd: String) async throws -> CheckoutSetupDTO {
        try await call("GET", "/api/checkouts/setup", query: there([URLQueryItem(name: "cwd", value: cwd)]))
    }
    func answerSetup(_ answer: CheckoutSetupAnswer) async throws -> CheckoutSetupDTO {
        try await call("PUT", "/api/checkouts/setup", query: there([]), json: answer)
    }
}

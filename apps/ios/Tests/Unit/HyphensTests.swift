#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// A long word may break where its language breaks it, and reads as it was written.
@Test func aLongWordBreaksWhereItsLanguageDoes() {
    let german = "Wie sollen die Benachrichtigungseinstellungen bestehender Enterprise-Mandanten beim Zusammenführen behandelt werden?"
    let soft = Hyphens.soft(german, large: true)
    #expect(soft.replacingOccurrences(of: "\u{AD}", with: "") == german)
    let word = soft.split(separator: " ")[3]
    #expect(word.filter { $0 == "\u{AD}" }.count >= 4, "\(word.replacingOccurrences(of: "\u{AD}", with: "|"))")
    #expect(word.split(separator: "\u{AD}").allSatisfy { $0.count <= 12 }, "no piece is wider than a phone at the largest text")
    // At the usual sizes only what no answer on a phone holds in a line.
    #expect(Hyphens.soft(german, large: false) == german)
    #expect(Hyphens.soft("Datenschutzgrundverordnungskonforme Standardeinstellungen erzwingen", large: false).contains("\u{AD}"))
}

/// Short words and names in code are left alone.
@Test(arguments: ["Which color should the button have?", "Yes, and don't ask again for internationalization-verification-checker commands",  "Should fetchUsersFromTheCache stay in src/components/users_table.tsx?", "איזה צבע?", ""])
func theseWordsStayAsTheyAre(words: String) {
    #expect(Hyphens.soft(words, large: true) == words)
}

/// Only a question's own words take a hyphen that isn't in them. A request's title, what it's for and its answers are
/// drawn letter for letter as they went in, at the usual text and the largest, and so is a job's go-ahead, whose words can
/// be selected and copied. What's read out has none anywhere.
@MainActor
@Test(arguments: [UIContentSizeCategory.large, .accessibilityExtraExtraExtraLarge])
func onlyAQuestionsWordsTakeAHyphen(size: UIContentSizeCategory) throws {
    let word = "Rechtsschutzversicherungsgesellschaften"
    let words = "Darf ich die Benachrichtigungen für \(word) speichern und danach fortfahren?"
    try #require(Hyphens.soft(words, large: false) != words, "a word that would take one")
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: URLSessionTransport(), credentials: AccountCredentials(token: nil, onRejected: {}), device: DeviceDescriptor(name: "phone", client: "test"))
    let object: [String: Any] = ["id": "%1", "uid": "u1", "name": "u1", "title": "u1", "statusSource": "screen", "project": "app", "projectPath": "/app", "status": "waiting", "command": "node", "agent": "claude", "answerable": false, "activity": 1]
    var dto = try JSONDecoder().decode(SessionDTO.self, from: JSONSerialization.data(withJSONObject: object))
    dto.ask = AskDTO(kind: .screen, text: words, questions: nil, options: [.init(key: "1", label: "Ja"), .init(key: "2", label: "Ja, und für \(word) nicht mehr fragen"), .init(key: "3", label: "Yes, and don't ask again for podman-compose and containerization \(word)")], dialog: nil)
    let request = AskPanelView(target: AskTarget(row: SessionRow(key: "u1", host: "box", isLocal: true, dto: dto), hub: HubStore(api: api)) { _, _ in })
    let run = AskDTO(kind: .command, text: "Bash command\n./pruefen \(word)\n\(words)\nDo you want to proceed?", questions: nil, options: nil, dialog: nil)
    let command = AskSummaryView(parts: AskParts(run, detail: "$ ./pruefen \(word)"), showTerminalText: true)
    // Without the host's word where the command ends, its second row is the command too, not what it's for.
    #expect(AskParts(run).command == "./pruefen \(word)\n\(words)" && AskParts(run).description == nil)
    let job = JobDecisionCard(decision: JobsStateDTO.Waiting(id: "jb-1", name: "Regeln", runId: "jr-1", title: words, body: words), model: JobsModel(api: api))
    let question = QuestionFormView(form: QuestionForm(questions: [AskDTO.Question(question: words, header: nil, multiSelect: false, options: [AskDTO.Option(label: words, description: words, checked: nil)])]), progress: nil, keys: AskKeyInput(), takesPress: { true }) { _ in true }
    let linked = QuestionFormView(form: QuestionForm(questions: [AskDTO.Question(question: words + " https://example.com/regeln", header: nil, multiSelect: false, options: [AskDTO.Option(label: words, description: words, checked: nil)])]), progress: nil, keys: AskKeyInput(), takesPress: { true }) { _ in true }
    /// Every stretch with the word in it while `view` was drawn on a phone.
    func drawn(_ view: some View) -> [(written: String, shown: String)] {
        AskWords.drawn = []
        defer { AskWords.drawn = nil }
        let host = UIHostingController(rootView: view.environment(\.theme, Theme(palette: .light, followsSystem: false)))
        host.traitOverrides.preferredContentSizeCategory = size
        // As the app is at that size: how wide a word may be is asked of the traits it's drawn under.
        UITraitCollection(preferredContentSizeCategory: size).performAsCurrent { _ = host.sizeThatFits(in: CGSize(width: 360, height: 10_000)) }
        return (AskWords.drawn ?? []).filter { $0.written.contains(word) }
    }
    for (name, words) in [("a request and its answers", drawn(request)), ("a command and what it's for", drawn(command)), ("a job's go-ahead", drawn(job))] {
        #expect(!words.isEmpty, "\(name) was drawn")
        #expect(words.allSatisfy { $0.shown.unicodeScalars.elementsEqual($0.written.unicodeScalars) }, "\(name): \(words)")
    }
    let asked = drawn(question)
    #expect(asked.count >= 3 && asked.allSatisfy { $0.shown.contains("\u{AD}") }, "the question, its answer and what that means: \(asked)")
    #expect(asked.allSatisfy { $0.shown.contains("Benachrichtigungen") == (size == .large) }, "it was drawn at that size: \(asked)")
    #expect(!AskWords.spoken(words).contains("\u{AD}"))
    // With an address in it the question takes none: what's read out would be a label over the whole, and hide the link.
    let addressed = drawn(linked).filter { $0.written.contains("https://") }
    #expect(!addressed.isEmpty && addressed.allSatisfy { !$0.shown.contains("\u{AD}") }, "\(addressed)")
}
#endif

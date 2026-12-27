import SwiftUI

/// A question a session asks you itself (`SessionModel.questions`), at the foot of its conversation: the Inbox's
/// card, answered by the same call. It takes no key of its own, and what's written in the box doesn't answer it.
struct QuestionRow: View {
    let session: SessionModel
    let run: String

    var body: some View {
        if let asked = session.questionCards.first(where: { $0.runId == run }) {
            JobDecisionCard(decision: asked, model: session.hub.decisions, inItsChat: true)
                // Another one came or went, or the terminal asks: this one may have moved under a finger.
                .settles(as: standing)
                .accessibilityIdentifier("question-in-chat")
        }
    }

    private var standing: String {
        (session.questionCards.map(\.runId) + (AskRow.shows(session) ? ["ask"] : [])).joined(separator: " ")
    }
}

/// Over the terminal, where the question itself doesn't stand: that there's one, and the way to it.
struct QuestionInTerminal: View {
    let session: SessionModel
    let scene: SceneModel
    @Environment(\.theme) private var theme

    var body: some View {
        Button {
            if session.hasGUI {
                session.goesToQuestion = true
                scene.setSurface(.gui, for: session.key)
            } else {
                // No conversation to stand in (an agent ah has no reader for).
                scene.showInbox(at: session.questions.first?.runId)
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "flag").foregroundStyle(MacCheck.on ? theme.text2 : theme.accent).accessibilityHidden(true)
                Text("It asks you something").foregroundStyle(theme.text)
                Image(systemName: "chevron.right").font(.ah(.caption2).weight(.semibold)).foregroundStyle(theme.muted).accessibilityHidden(true)
            }
            .font(.ah(MacCheck.on ? .callout : .subheadline))
            .padding(.horizontal, 14)
            .frame(minHeight: MacCheck.on ? 28 : 44)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .floats(in: Capsule())
        .padding(.vertical, 6)
        .accessibilityHint(session.hasGUI ? "Shows it in the conversation" : "Shows it in the Inbox")
        .accessibilityIdentifier("question-in-terminal")
    }
}

import SwiftUI

/// Find in this conversation (⌘F on the Mac): what to look for, how many messages hold it,
/// and the one in sight; Return or ⌘G goes to the next, ⇧⌘G the one before, Esc closes it.
struct FindBar: View {
    let session: SessionModel
    let scene: SceneModel
    @State private var text = ""
    @FocusState private var focused: Bool
    @Environment(\.theme) private var theme

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(theme.muted)
            TextField("Find in conversation", text: $text)
                .textFieldStyle(.plain)
                .focused($focused)
                .onSubmit { step(-1) }
                .onKeyPress(.escape) {
                    close()
                    return .handled
                }
                .accessibilityIdentifier("find-field")
            Text(session.find?.summary ?? "")
                .font(.ah(.footnote).monospacedDigit())
                .foregroundStyle(session.find?.summary == "No matches" ? theme.danger : theme.muted)
            Button { step(-1) } label: { Image(systemName: "chevron.up") }
                .help("Previous (⇧⌘G)")
                .accessibilityLabel("Previous match")
            Button { step(1) } label: { Image(systemName: "chevron.down") }
                .help("Next (⌘G)")
                .accessibilityLabel("Next match")
            Button("Done", action: close)
        }
        .buttonStyle(.borderless)
        .font(.ah(.callout))
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(theme.raised)
        .overlay(alignment: .bottom) { Divider() }
        .onChange(of: text) { _, query in search(query) }
        // The conversation grew: what's found counts the new messages too.
        .onChange(of: session.blocks.count) { _, _ in search(text) }
        .onAppear { focused = true }
        .onChange(of: scene.focusRequest) { _, request in
            if request?.target == .find(session.key) { focused = true }
        }
    }

    private func search(_ query: String) {
        var find = session.find ?? ConversationFind()
        find.search(query, in: session.blocks)
        session.find = find
        if let seq = find.current { session.pendingMessage = seq }
    }

    /// Return reads back through the conversation, newest first, as ⇧⌘G does.
    private func step(_ by: Int) {
        guard var find = session.find, let seq = find.step(by) else { return }
        session.find = find
        session.pendingMessage = seq
    }

    private func close() {
        session.find = nil
        scene.requestFocus(.composer(session.key))
    }
}

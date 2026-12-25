import SwiftUI
import UIKit

/// What was written here for a host and never got to it, wherever its session is now: read with the host away, or with the
/// session long gone. Each to copy or delete; it's sent from its session's box.
struct UnsentWordsView: View {
    let scene: SceneModel
    @State private var words: [UnsentWords] = []
    @State private var loaded = false
    @Environment(\.theme.inRow) private var theme

    private var unsent: UnsentStore { scene.app.outbox.unsent }

    var body: some View {
        NavigationStack {
            AhForm {
                if words.isEmpty {
                    if loaded { EmptyState(symbol: "checkmark", title: "Nothing Unsent", message: "Your host has everything you wrote here.").listRowBackground(Color.clear) }
                } else {
                    AhSection {
                        ForEach(words) { row($0) }
                    } footer: {
                        Text("Only on this device. Open the session to send one.")
                    }
                }
            }
            .sheetTitle("Unsent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .ahClose) { Button(role: .close) { scene.sheet = nil }.keyboardShortcut(.cancelAction).tint(.primary) }.macFlat() }
        }
        .onAppear { read() }
    }

    private func read() {
        words = scene.hub.map { unsent.everything(origin: $0.api.origin.absoluteString) } ?? []
        loaded = true
    }

    private func row(_ item: UnsentWords) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(item.text.isEmpty ? item.words : item.text).font(.ah(.callout)).foregroundStyle(theme.text)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 16) {
                Text("\(place(item)) · \(item.written)").font(.ah(.caption)).foregroundStyle(theme.muted)
                Spacer(minLength: 0)
                Button("Copy") {
                    UIPasteboard.general.string = item.text.isEmpty ? item.words : item.text
                    Haptics.tap()
                }
                .touchTarget()
                Button("Delete", role: .destructive) {
                    unsent.delete(item)
                    withAnimation { read() }
                }
                .touchTarget()
            }
            .font(.ah(.footnote))
            .buttonStyle(.borderless)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
    }

    /// The session as it's called now, while it's listed.
    private func place(_ item: UnsentWords) -> String {
        if item.key == SceneModel.newSessionKey || item.kind == .sheet { return "New session" }
        return scene.hub?.row(item.key)?.title ?? "A session"
    }
}

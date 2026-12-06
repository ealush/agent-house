import SwiftUI

/// Send Later… (a session's menu): a message to this session at a time you pick. Quick times first,
/// a date and time when none fits; the box's draft is the message. A job on the host (`features.jobs`).
struct SendLaterSheet: View {
    let scene: SceneModel
    let session: SessionModel
    @State private var text = ""
    @State private var choice = "tomorrow"
    @State private var custom = Date().addingTimeInterval(3 * 3600)
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool
    @Environment(\.theme) private var theme

    private var choices: [SendLater.Choice] { SendLater.choices(now: Date()) }
    private var at: Date { choice == "custom" ? custom : (choices.first { $0.id == choice } ?? choices[0]).at }
    private var missing: String? {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return "Say what to send." }
        if at <= Date() { return "Choose a time ahead." }
        return nil
    }

    var body: some View {
        NavigationStack {
            AhForm {
                if let error { Banner(text: error, tone: .error).formBanner() }
                Section {
                    TextField("Message", text: $text, prompt: Text("Pull main and rerun the checks."), axis: .vertical)
                        .lineLimit(3...10)
                        .focused($focused)
                } header: {
                    Text("To \(session.title)")
                } footer: {
                    Text("It goes when the time comes, with this app closed.")
                }
                Section {
                    Picker("When", selection: $choice) {
                        ForEach(choices) { Text($0.title).tag($0.id) }
                        Text("Pick a Time…").tag("custom")
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                    if choice == "custom" {
                        DatePicker("Date and Time", selection: $custom, in: Date()..., displayedComponents: [.date, .hourAndMinute])
                    }
                } header: {
                    Text("When")
                } footer: {
                    Text(at.formatted(.dateTime.weekday(.wide).month().day().hour().minute()))
                }
            }
            .navigationTitle("Send Later")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(role: .cancel) { scene.sheet = nil }.keyboardShortcut(.cancelAction).tint(.primary) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Schedule") { save() }.keyboardShortcut(.defaultAction).disabled(missing != nil || saving)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let missing {
                    Text(missing).font(.ah(.caption)).foregroundStyle(theme.muted).padding(.vertical, 8).frame(maxWidth: .infinity).background(.bar)
                }
            }
        }
        .task {
            if let uid = session.row?.dto.uid, let hub = scene.hub, let draft = try? await hub.api.draft(uid), text.isEmpty { text = draft.text }
            focused = true
        }
    }

    private func save() {
        guard let uid = session.row?.dto.uid, let hub = scene.hub else { return }
        saving = true
        error = nil
        let when = at
        let draft = SendLater.draft(uid: uid, title: session.title, text: text, at: when)
        Task {
            do {
                _ = try await hub.api.createJob(draft.request())
                scene.sheet = nil
                scene.toast("Will send \(when.formatted(.dateTime.weekday(.abbreviated).hour().minute()))")
            } catch {
                self.error = APIError.wrap(error).message
                saving = false
            }
        }
    }
}

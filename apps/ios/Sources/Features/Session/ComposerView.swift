import AVFoundation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The message bar under a GUI session (`apps/server/web/Composer.tsx`): text, attachments, recall,
/// attach, and Send — or Stop while the agent works. What opens out of it (suggestions, the
/// settings chips) is `ComposerFloat`, over the transcript.
/// The box's buttons and one-line height: a finger's on a phone and iPad, a pointer's on a Mac.
enum ComposerSize {
    #if targetEnvironment(macCatalyst)
    static let control: CGFloat = 44
    static let corner: CGFloat = 16
    static let box: CGFloat = 48
    /// Under the box, to the window's edge.
    static let foot: CGFloat = 12
    #else
    static let control: CGFloat = 44
    static let corner: CGFloat = 22
    static let box: CGFloat = 52
    static let foot: CGFloat = 8
    #endif
}

/// The one options control in a Mac's box: sliders, whose menu has every option with its value.
struct ComposerOptionsGlyph: View {
    @Environment(\.theme) private var theme
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        Image(systemName: "slider.horizontal.3").font(.system(size: 14, weight: .regular)).foregroundStyle(theme.text2)
            .frame(width: 32, height: 32)
            .contentShape(shape)
            .ahHover(mac: shape)
    }
}

struct ComposerView: View {
    @Bindable var session: SessionModel
    @Bindable var composer: ComposerModel
    @Bindable var scene: SceneModel
    /// The conversation's room (under the header, down to the keyboard), from the controller
    /// that places the dock: what's over the box has to fit in it with the transcript.
    let room: ConversationRoom
    /// The room, or no limit until it's been laid out once.
    private var roomHeight: CGFloat { room.available > 0 ? room.available : .infinity }
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The settings chips are out, floating over the box (a swipe up, or the grabber); the
    /// composer's, so going back to reading the transcript can fold them.
    private var trayOpen: Bool {
        get { composer.trayOpen }
        nonmutating set { composer.trayOpen = newValue }
    }
    /// The round controls and the box's corner grow with the text, as the system's own do: at
    /// the largest sizes a fixed + sat small beside a box twice its height.
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control
    /// How tall the box is, as laid out: the queue takes what's left of the room.
    @State private var boxHeight: CGFloat = 0
    /// Where the words in the box start, from its leading edge.
    @State private var wordsEdge: CGFloat = 0
    /// Where the glass field sits in global window coordinates, for the experimental send-flight arc.
    @State private var fieldGlobalFrame: CGRect = .zero
    /// Whether the active finger-drag on the settings tray has crossed its commit threshold.
    @State private var trayDragArmed = false
    /// Shakes the blocked Send/Queue control when tapped while an upload is still in flight.
    @State private var blockedSendShake = 0
    /// The suggestions had less than two rows' room as they came up. Settled then, with the box whole: asked again
    /// once it's a line of words, there'd be room.
    @State private var listNeedsRoom = false
    @ScaledMetric(relativeTo: .callout) private var suggestionRow: CGFloat = 40

    private var hasTray: Bool {
        #if targetEnvironment(macCatalyst)
        // The box's own options menu has the settings.
        false
        #else
        ComposerFloat.hasTray(session)
        #endif
    }
    /// The most the queue tray may take: under half the conversation's room, and never so much
    /// that the transcript keeps less than `transcriptKeeps` beside the box. Worked out from the
    /// room (the keyboard and the bars) and the box, never from the tray itself.
    private var queueRoom: CGFloat {
        guard roomHeight.isFinite else { return 320 }
        return max(0, min(roomHeight * 0.45, roomHeight - boxHeight - 16 - Self.transcriptKeeps))
    }
    /// What the transcript keeps above the dock, however long the queue or the draft.
    static let transcriptKeeps: CGFloat = 120
    /// Less room than this and the queue's line gives way to the box.
    static let roomForQueueLine: CGFloat = 170
    /// The most the text may take: its eight lines (`ComposerTextField`), and no more than the room
    /// leaves once the queue's line, the attachments and the transcript's share are counted, but
    /// always a line. Short of room, the box comes first: the transcript's share goes before it.
    private var textCap: CGFloat {
        guard roomHeight.isFinite else { return .infinity }
        let queueLine: CGFloat = session.queue.isEmpty || !showsQueue ? 0 : 60
        let tiles: CGFloat = composer.attachments.isEmpty ? 0 : 76
        // The chips share one row; a quote is in the text.
        let chips: CGFloat = composer.snippets.contains { $0.kind != .quote } ? 54 : 0
        let keeps = roomHeight > 300 ? Self.transcriptKeeps : 0
        return max(ComposerTextView.leastHeight, roomHeight - queueLine - tiles - chips - 36 - keeps)
    }
    /// Only one owner draws the queue: opening its panel gives the transcript the room back. With hardly any room (a
    /// phone on its side, the keyboard up), not even its line: the box comes first, and the queue is a tap away in its
    /// panel (and the menu's Send Queued Now). But what you just added is said, for a moment.
    private var showsQueue: Bool { session.panel != .queue && (roomHeight >= Self.roomForQueueLine || session.queue.added != nil) }
    private var showsTray: Bool { trayOpen && hasTray && composer.suggestions.isEmpty }

    /// Words over the box, one line for all there are of a kind: the oldest, and how many more.
    private static func unsent(_ words: UnsentWords, of count: Int) -> String {
        let up = words.files.filter { $0.path == nil }
        let shown = up.isEmpty ? Uploads.summary(words.text) : Uploads.summary(images: words.files.count { $0.image }, files: words.files.count { !$0.image }, words: words.words)
        return count > 1 ? "\(shown) · \(count - 1) more" : shown
    }

    private static var thisDevice: String {
        #if targetEnvironment(macCatalyst)
        "this Mac"
        #else
        UIDevice.current.userInterfaceIdiom == .pad ? "this iPad" : "this iPhone"
        #endif
    }

    var body: some View {
        VStack(spacing: 8) {
            if showsQueue {
                QueueTrayView(queue: session.queue, composer: composer, working: session.working, held: session.awaitingGate, hold: session.queueHeld, hardwareKeyboard: scene.hardwareKeyboard,
                              folded: scene.app.preferences.queueFolded || showsTray,
                              maxHeight: queueRoom,
                              // Too little room to open it here: the line opens the Queue panel (a
                              // sheet on a phone), where the whole list fits.
                              toggleFold: {
                                  if queueRoom < QueueTrayView.leastOpen, SceneSnapshot.Panel.queue.applies(to: session) {
                                      session.panel = .queue
                                  } else {
                                      withAnimation(reduceMotion ? nil : QueueTrayView.motion) { scene.app.preferences.queueFolded.toggle() }
                                  }
                              },
                              showInPanel: SceneSnapshot.Panel.queue.applies(to: session) ? { session.panel = .queue } : nil,
                              showTerminal: { session.surface = .terminal },
                              tell: { session.notify($0) })
            }
            if !composer.failures.isEmpty || !composer.aside.isEmpty {
                VStack(spacing: 8) {
                    if let failed = composer.failures.first {
                        HStack(spacing: 8) {
                            let inBox = composer.isInBox(failed)
                            Text("\(Text(failed.asked ? "May have been sent" : "Not sent").foregroundStyle(theme.danger))\(inBox ? (failed.asked ? ": check the conversation first" : "") : ": " + Self.unsent(failed, of: composer.failures.count))")
                                .font(.ah(.footnote)).foregroundStyle(theme.text2).lineLimit(2)
                            Spacer(minLength: 0)
                            // Nobody can say it isn't there already: the button says it's again.
                            Button(failed.asked ? "Send Again" : "Send") {
                                if inBox { send() } else {
                                    composer.retry(failed, working: session.working)
                                    Haptics.tap()
                                }
                            }
                            .accessibilityLabel(failed.asked ? "Send the message again" : "Send the unsent message")
                            .accessibilityHint(failed.asked ? "It may be in the conversation already" : "").touchTarget()
                            // In the box it's there to be changed already.
                            if !inBox { Button("Edit") { composer.edit(failed) }.accessibilityHint("Puts it in the box, and what’s there here").touchTarget() }
                            Button("Delete unsent message", systemImage: "xmark") {
                                // Still in the box, nothing's gone but the line.
                                if inBox { composer.letGo(failed) } else { delete(failed, "Unsent message deleted") }
                            }
                                .labelStyle(.iconOnly).touchTarget()
                        }
                    }
                    if let other = composer.aside.first {
                        HStack(spacing: 8) {
                            Text("From \(other.device ?? Self.thisDevice), \(other.written): \(Self.unsent(other, of: composer.aside.count))")
                                .font(.ah(.footnote)).foregroundStyle(theme.text2).lineLimit(2)
                            Spacer(minLength: 0)
                            Button("Use") { composer.swap(other) }
                                .accessibilityHint("Puts these words in the box, and what’s there here").touchTarget()
                            Button("Delete these words", systemImage: "xmark") { delete(other, "Words deleted") }
                                .labelStyle(.iconOnly).touchTarget()
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                // The queue's glass: the conversation scrolls under these, and read through them.
                .ahGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            }
            if let from = composer.drafts.line {
                Label(from, systemImage: "arrow.turn.down.right")
                    .font(.ah(.caption2)).foregroundStyle(theme.muted)
                    // Over the words it's about, wherever the box has them: past the +, or at its
                    // edge at the largest text, where the line needs the whole width.
                    .padding(.leading, wordsEdge)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            // One slim glass field the width of the bar, + in its leading corner and Send in
            // its trailing one (beside the box, + left it short, and what floated over it
            // read as loose); the settings chips wait folded away until a swipe up brings
            // them out, floating over the transcript above the box (`ComposerFloat`):
            // nothing here changes height for them, so the transcript doesn't move. A
            // dangerous permission mode is a red shield in the header: as a chip kept out
            // over the box, it took a row of the screen for as long as the mode lasted.
            box
                // Over the glass, not under it: laid on the box from within, a mark
                // showed only as a smear refracted through it. Centred, as a sheet's is.
                #if !targetEnvironment(macCatalyst)
                .overlay(alignment: .top) { grabber }
                #endif
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { fieldGlobalFrame = $0 }
                .gesture(ComposerSwipe(
                    onChanged: { dy in trayDragged(dy) },
                    onEnded: { dy, vy, cancelled in trayDragEnded(dy: dy, vy: vy, cancelled: cancelled) }
                ))
        }
        .padding(.horizontal, SessionScreen.gutter)
        .padding(.bottom, ComposerSize.foot)
        // For the layout tests (ConversationLayoutUITests): where the whole bar is.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer-dock")
        .onChange(of: composer.events.count) { _, count in if count > 0 { deliverEvents() } }
        // Come back to the session and the box is as it rests, settings folded. (Left while
        // listening, what was said goes into this session's box: `ComposerBox`.)
        .onDisappear { composer.trayOpen = false }
    }

    /// What a message held behind a screen in front of the agent's prompt waits for.
    static func heldText(_ held: String) -> String {
        switch held {
        case "signin": return "Your message goes in once you’ve signed in"
        case "trust": return "Your message goes in once the folder is trusted"
        case "picker": return "Your message goes in once its question is answered"
        default: return "Your message goes in once the setup screen is answered"
        }
    }

    private func delete(_ words: UnsentWords, _ said: String) {
        composer.delete(words)
        scene.toast(said, undo: { [composer] in composer.takeBack(words) })
    }

    private func deliverEvents() {
        for event in composer.takeEvents() {
            switch event {
            case .sent(let result):
                // Said and done: the settings fold back out of the way.
                if trayOpen { withAnimation(ComposerFloat.motion(opening: false, reduceMotion: reduceMotion)) { trayOpen = false } }
                // Held for a just-started agent: it's your message in the conversation already,
                // with the box's working light; a toast saying so was one thing too many.
                if result.resumed { scene.toast("Resumed the session") }
                // Held behind a screen in front of the prompt: say what it waits for.
                else if let held = result.held { scene.toast(Self.heldText(held)) }
                session.stateChanged()
            case .failed(let message):
                Haptics.failure()
                scene.toast(message, error: true)
            case .requeue(let id, let before):
                Task { await session.queue.place(id, before: before) }
            case .interrupted:
                scene.toast("Interrupted")
            case .notice(let text):
                scene.toast(text)
            }
        }
    }

    /// Continuous 1:1 finger tracking for the settings tray, with rubber-band over-drag resistance
    /// past open and a selection detent when crossing the commit point. Visual-only; dock height stays fixed.
    private func trayDragged(_ dy: CGFloat) {
        guard hasTray, composer.suggestions.isEmpty else { return }
        room.trayDragOffset = TrayDrag.offset(dy, open: trayOpen, folded: room.trayFolded)
        let armed = trayOpen ? dy > 24 : dy < -24
        if armed != trayDragArmed {
            trayDragArmed = armed
            Haptics.selection()
        }
    }

    private func trayDragEnded(dy: CGFloat, vy: CGFloat, cancelled: Bool) {
        trayDragArmed = false
        if cancelled {
            let motion = ComposerFloat.motion(opening: trayOpen, reduceMotion: reduceMotion)
            withAnimation(motion) { room.trayDragOffset = nil }
            return
        }
        let projected = dy + vy * 0.12
        if hasTray, composer.suggestions.isEmpty, room.trayDragOffset != nil {
            let shouldOpen = trayOpen ? !(projected > 28 || vy > 480) : (projected < -24 || vy < -480)
            let motion = ComposerFloat.motion(opening: shouldOpen, reduceMotion: reduceMotion)
            withAnimation(motion) {
                room.trayDragOffset = nil
                trayOpen = shouldOpen
            }
            if !shouldOpen, !trayOpen, (dy > 20 || vy > 500), !scene.hardwareKeyboard {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            return
        }
        room.trayDragOffset = nil
        if dy < -16 || vy < -500 {
            swiped(.up)
        } else if dy > 16 || vy > 500 {
            swiped(.down)
        }
    }

    /// A swipe up brings the settings out; a swipe down folds them, or puts the keyboard away.
    private func swiped(_ direction: ComposerSwipe.Direction) {
        switch direction {
        case .up:
            guard hasTray, !trayOpen, !session.dictation.isDictating else { return }
            Haptics.selection()
            withAnimation(ComposerFloat.motion(opening: true, reduceMotion: reduceMotion)) { trayOpen = true }
        case .down:
            if trayOpen {
                Haptics.selection()
                withAnimation(ComposerFloat.motion(opening: false, reduceMotion: reduceMotion)) { trayOpen = false }
            } else if !scene.hardwareKeyboard {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
        }
    }

    /// The box, the one every composer has (`ComposerBox`): a session's Send, Queue, Run or Stop
    /// in its corner, and its larger editor once a message outgrows it.
    private var box: some View {
        ComposerBox(composer: composer, role: .session(session), scene: scene, maxTextHeight: textCap, recall: true,
                    expand: { scene.sheet = .draft(session.key) },
                    options: optionsButton,
                    sendDictated: send,
                    willDictate: {
                        if trayOpen { withAnimation(ComposerFloat.motion(opening: false, reduceMotion: reduceMotion)) { trayOpen = false } }
                    },
                    givesWay: session.ask != nil && session.row?.dto.status == .waiting,
                    givesWayToList: listNeedsRoom,
                    wordsStart: { wordsEdge = $0 }) {
            ZStack { sendButton }
                // The box's corner's rule (`ComposerBox`), here too, under these easings: as
                // dictation moves on, or a message goes, the box changes height in one step,
                // and an eased Stop, Send or Queue slid from where it sat in the old box.
                .transaction(value: session.dictation.phase) { $0.animation = nil }
                .transaction(value: composer.justSent) { $0.animation = nil }
                .animation(nil, value: composer.showsStop(working: session.working))
                .animation(nil, value: session.isShell || (session.working && composer.canSend))
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { boxHeight = $0 }
        .onChange(of: composer.suggestions.isEmpty) { _, none in listNeedsRoom = !none && room.overDock - 16 < 2 * (suggestionRow + 1) + 12 }
        .accessibilityAction(named: trayOpen ? "Hide session settings" : "Show session settings") {
            withAnimation(ComposerFloat.motion(opening: !trayOpen, reduceMotion: reduceMotion)) { trayOpen.toggle() }
        }
    }

    /// The tell that settings wait above: a sheet's grabber along the box's top edge, which a
    /// tap opens too. Inside the box, not over it: past the bar's edge it drew but took no touch.
    @ViewBuilder
    private var grabber: some View {
        if hasTray && !showsTray && composer.suggestions.isEmpty {
            Button {
                swiped(.up)
            } label: {
                // A fine, solid line: wide and faint, it read as a smear on the glass.
                Capsule().fill(theme.muted).frame(width: 18, height: 2)
                    .padding(.top, 5)
                    .frame(width: 72, height: 12, alignment: .top)
                    .contentShape(Rectangle())
                    .ahHover(Capsule())
            }
            .buttonStyle(.plain)
            .transition(.opacity)
            .accessibilityLabel("Show session settings")
            .accessibilityHint("Model, effort, permissions and panels")
        }
    }

    /// The Mac's way to the settings the grabber opens elsewhere: one control in the box.
    private var optionsButton: AnyView? {
        #if targetEnvironment(macCatalyst)
        guard ComposerFloat.hasTray(session) else { return nil }
        return AnyView(SessionOptionsMenu(session: session, scene: scene))
        #else
        return nil
        #endif
    }

    /// Dictation is starting or listening: ✓ beside the microphone ends it, not Send.
    private var dictating: Bool { session.dictation.isDictating }

    /// Send (Queue, Run): a tap, or words said into an empty box once they're in. A short
    /// message flies up into the conversation as it goes, while the agent is free to take it.
    private func send() {
        guard !session.settles else { return }
        let trimmed = composer.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let shortText = !trimmed.isEmpty && trimmed.count <= 240 && trimmed.filter({ $0 == "\n" }).count <= 3
        let flies = !reduceMotion && !session.working && !session.isShell && composer.attachments.isEmpty && composer.snippets.isEmpty && shortText
        // Felt as the finger lifts, as the bubble shows: the host's answer can be seconds away
        // (an upload first), and the tap came with it.
        if composer.submit(working: session.working) {
            if flies { room.launchFlight?(trimmed, fieldGlobalFrame) }
            Haptics.tap()
        } else {
            blockedSendShake += 1
            Haptics.failure()
            // A number kept back has said why itself (`ComposerModel.submit`).
            if composer.isEmpty { session.notify("Nothing to send yet", tone: .error) }
        }
    }

    @ViewBuilder
    private var sendButton: some View {
        if dictating {
            // ✓ beside it is what ends dictation; sending waits until it's done.
            EmptyView()
        } else if session.dictation.isWriting {
            // What was said is being written down: Send, a ring turning around it, goes once it's in.
            WaitingSend(size: control - 12, dictation: session.dictation, send: send)
                .transition(.comes(.scale(scale: 0.6).combined(with: .opacity)))
        } else if composer.showsStop(working: session.working) {
            Button {
                Task { await composer.stop() }
            } label: {
                // Stop where Send was, in its accent: the one filled control in the box.
                Image(systemName: "stop.fill")
                    .font(.system(size: control * 0.25, weight: .bold))
                    .foregroundStyle(theme.surface)
                    .frame(width: control - 12, height: control - 12)
                    .background(theme.text, in: Circle())
                    .touchTarget()
            }
            .buttonStyle(.ahPress)
            .transition(.comes(.scale(scale: 0.6).combined(with: .opacity)))
            .accessibilityLabel("Stop the turn")
        } else if (session.isShell && !composer.isEmpty) || (session.working && composer.canSend) {
            // While it works a message waits its turn: the button says so, and holding it (or
            // ⌘Return) sends now instead.
            let queues = !session.isShell
            Button {
                send()
            } label: {
                // Send's height and placement, with the word for what it does.
                Text(queues ? "Queue" : "Run")
                    .font(.ah(.subheadline).weight(.semibold))
                    .foregroundStyle(theme.surface)
                    .padding(.horizontal, 13)
                    .frame(height: control - 12)
                    .background(theme.text, in: Capsule())
                    .opacity(composer.canSend ? 1 : 0.45)
                    .ahShake(trigger: blockedSendShake, cornerRadius: (control - 12) / 2)
                    .touchTarget()
            }
            .buttonStyle(.ahPress)
            .contextMenu {
                if queues {
                    Button("Send Now", systemImage: "bolt.fill") {
                        Haptics.threshold()
                        composer.submit(working: true, steer: true)
                    }
                    .accessibilityHint("Stops the turn and sends this now")
                }
            }
            .accessibilityLabel(queues ? "Queue" : "Run")
            .accessibilityHint(queues ? "Sends when this turn ends. Hold to send now." : "")
            .transition(.comes(.scale(scale: 0.6).combined(with: .opacity)))
        } else if !composer.isEmpty {
            // Folded away while there's nothing to send: it comes up with the first letter.
            Button {
                send()
            } label: {
                // ah's Send: the accent-filled circle, the one pink control.
                Image(systemName: "arrow.up")
                    .font(.system(size: control * 0.34, weight: .bold))
                    .foregroundStyle(theme.accentInk)
                    .frame(width: control - 12, height: control - 12)
                    .background(theme.accentStrong, in: Circle())
                    .opacity(composer.canSend ? 1 : 0.45)
                    .animation(.fades(.snappy(duration: 0.2)), value: composer.canSend)
                    .ahShake(trigger: blockedSendShake, cornerRadius: (control - 12) / 2)
                    .touchTarget()
            }
            .buttonStyle(.ahPress)
            .transition(.comes(.scale(scale: 0.6).combined(with: .opacity)))
            .accessibilityLabel("Send")
            .accessibilityHint(composer.isUploading ? "Goes once the attachment is up" : "")
        }
    }
}

/// ✕ in a box's + place while dictating: nothing goes into the box (what went in as you spoke
/// comes out again). The same size in the same place, so nothing moves.
struct DictationCancel: View {
    let dictation: DictationModel
    let composer: ComposerModel
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control

    var body: some View {
        Button {
            Haptics.selection()
            Task { await dictation.cancel(in: composer) }
        } label: {
            Image(systemName: "xmark")
                .font(.system(size: control * 0.3, weight: .semibold))
                .foregroundStyle(theme.muted)
                .frame(width: control - 12, height: control - 12)
                .contentShape(Circle())
                .ahHover(Circle())
                .touchTarget()
        }
        .buttonStyle(.ahPress)
        .transition(.opacity)
        .accessibilityIdentifier("dictation-cancel")
        .accessibilityLabel("Cancel Dictation")
        .accessibilityHint("Nothing goes into the box")
    }
}

/// The microphone in a box's corner, beside Send: a quick tap starts or finishes dictation
/// hands-free (the existing flow); holding past the press threshold starts live preview
/// dictation where releasing commits into the draft, sliding up locks hands-free, and sliding
/// left cancels.
struct DictationMic: View {
    let dictation: DictationModel
    let composer: ComposerModel
    /// While the words are written down, the ring is around the microphone (a box with no Send
    /// to put it on), not Send.
    var ringsWhileWriting = false
    /// Just before listening starts: the session's box folds its settings out of the way.
    var willStart: () -> Void = {}
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control

    private enum HoldMode: Equatable { case idle, holding, locked, cancelled }
    @State private var holdMode: HoldMode = .idle
    @State private var justLocked = false
    @State private var dragOffset: CGSize = .zero
    @State private var holdTask: Task<Void, Never>?
    @State private var pressStarted = false
    @GestureState private var isTouching = false

    private static let holdDelay: Duration = .milliseconds(220)
    private static let lockDistance: CGFloat = 52
    private static let cancelDistance: CGFloat = 76

    private var lockProgress: CGFloat {
        min(1, max(0, -dragOffset.height / Self.lockDistance))
    }

    private var cancelProgress: CGFloat {
        min(1, max(0, -dragOffset.width / Self.cancelDistance))
    }

    private var canStartHold: Bool {
        switch dictation.phase {
        case .idle, .failed, .denied: true
        default: false
        }
    }

    var body: some View {
        // Stable container so phase swaps (.idle -> .starting -> .listening) never tear down
        // the active hold/drag gesture mid-flight.
        ZStack {
            label
        }
        .frame(width: control - 12, height: control - 12)
        .contentShape(Circle())
        .touchTarget()
        .scaleEffect(holdMode == .holding && !reduceMotion ? 1.12 : 1)
        .animation(reduceMotion ? nil : .snappy(duration: 0.16), value: holdMode)
        .overlay(alignment: .top) {
            if holdMode == .holding || holdMode == .locked {
                DictationLockPill(progress: lockProgress, locked: holdMode == .locked)
                    .fixedSize()
                    .offset(y: -64)
                    .transition(.moves(.scale(scale: 0.85).combined(with: .opacity)))
            }
        }
        .overlay(alignment: .topTrailing) {
            if holdMode == .holding {
                DictationCancelPill(progress: cancelProgress)
                    .fixedSize()
                    .offset(x: -54, y: -58)
                    .transition(.moves(.move(edge: .trailing).combined(with: .opacity)))
            }
        }
        .highPriorityGesture(holdAndTapGesture)
        .disabled(dictation.phase == .writing)
        .onChange(of: isTouching) { was, now in
            // System or ancestor gesture interrupted the drag without calling onEnded.
            if was, !now, pressStarted {
                handleGestureEnded(translation: dragOffset)
            }
        }
        .onChange(of: dictation.phase) {
            if !dictation.isDictating && holdMode != .idle {
                resetHold()
            }
        }
        .onDisappear { resetHold() }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("dictate")
        .accessibilityLabel(dictation.isListening ? "Done Dictating" : "Dictate")
        .accessibilityHint(dictation.isListening ? "Puts what you said into the box" : "Tap to dictate, or hold and release to insert. While holding, slide up to lock or slide left to cancel.")
        .accessibilityAction {
            triggerTap()
        }
        .accessibilityAction(named: "Dictate and See Your Words") {
            willStart()
            Task { await dictation.toggle(into: composer, preview: true) }
        }
    }

    private var holdAndTapGesture: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .updating($isTouching) { _, state, _ in state = true }
            .onChanged { value in
                guard dictation.phase != .writing else { return }
                if !pressStarted {
                    pressStarted = true
                    if canStartHold {
                        holdTask?.cancel()
                        holdTask = Task {
                            try? await Task.sleep(for: Self.holdDelay)
                            guard !Task.isCancelled, pressStarted, canStartHold else { return }
                            holdMode = .holding
                            Haptics.threshold()
                            willStart()
                            await dictation.start(into: composer, preview: true)
                        }
                    }
                }
                guard holdMode == .holding else { return }
                dragOffset = value.translation
                if -value.translation.height >= Self.lockDistance {
                    holdMode = .locked
                    justLocked = true
                    dragOffset = .zero
                    Haptics.success()
                } else if -value.translation.width >= Self.cancelDistance {
                    holdMode = .cancelled
                    dragOffset = .zero
                    Haptics.failure()
                    Task { await dictation.cancel(in: composer) }
                }
            }
            .onEnded { value in
                handleGestureEnded(translation: value.translation)
            }
    }

    private func handleGestureEnded(translation: CGSize) {
        holdTask?.cancel()
        holdTask = nil
        let wasPress = pressStarted
        pressStarted = false
        let mode = holdMode
        dragOffset = .zero
        switch mode {
        case .idle:
            guard wasPress else { return }
            let distance = hypot(translation.width, translation.height)
            if distance < 24 {
                triggerTap()
            }
        case .holding:
            holdMode = .idle
            Haptics.tap()
            Task {
                if dictation.isListening {
                    await dictation.finish(into: composer, send: true)
                } else if dictation.phase == .starting {
                    // Released before capture finished starting: cancel cleanly so no mic is stranded.
                    await dictation.cancel(in: composer)
                }
            }
        case .locked:
            if justLocked {
                // Lift from the slide-up lock gesture itself: keep listening hands-free.
                justLocked = false
            } else if wasPress, hypot(translation.width, translation.height) < 24 {
                // Subsequent tap on the Done checkmark commits the locked recording.
                triggerTap()
            }
        case .cancelled:
            holdMode = .idle
        }
    }

    private func triggerTap() {
        resetHold()
        Haptics.tap()
        willStart()
        Task { await dictation.toggle(into: composer) }
    }

    private func resetHold() {
        holdTask?.cancel()
        holdTask = nil
        pressStarted = false
        justLocked = false
        holdMode = .idle
        dragOffset = .zero
    }

    /// The microphone, or while listening ✓ (Done) in the accent, a ring around it breathing
    /// with your voice: once the words are in the box, that's what says it's still listening.
    @ViewBuilder
    private var label: some View {
        switch dictation.phase {
        case .starting:
            ProgressView().controlSize(.small)
                .frame(width: control - 12, height: control - 12)
        case .writing:
            // Back as it was, waiting: the ring around Send says what's at work.
            Image(systemName: "mic")
                .font(.system(size: control * 0.36, weight: .medium))
                .foregroundStyle(theme.muted.opacity(0.5))
                .frame(width: control - 12, height: control - 12)
                .overlay { if ringsWhileWriting { WritingRing() } }
                .touchTarget()
        case .listening:
            Image(systemName: "checkmark")
                .font(.system(size: control * 0.3, weight: .bold))
                .foregroundStyle(theme.accentInk)
                .frame(width: control - 12, height: control - 12)
                .background(theme.accentStrong, in: Circle())
                .background {
                    VoiceBlobHalo(level: dictation.level, color: theme.accent)
                        .frame(width: control + 26, height: control + 26)
                }
                .contentShape(Circle())
                .touchTarget()
        default:
            Image(systemName: "mic")
                .font(.system(size: control * 0.36, weight: .medium))
                .foregroundStyle(theme.muted)
                .frame(width: control - 12, height: control - 12)
                .contentShape(Circle())
                .ahHover(Circle())
                .touchTarget()
        }
    }
}

/// What opens out of the composer, floating over the transcript just above it: the / and @
/// suggestions while you type one, or else the settings tray a swipe up brings out. Over the
/// transcript, not in the bar: in the bar each one made it taller as it came and went, the
/// transcript's room changed under it, and it moved.
struct ComposerFloat: View {
    @Bindable var session: SessionModel
    @Bindable var composer: ComposerModel
    @Bindable var scene: SceneModel
    let room: ConversationRoom
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control

    /// The session has settings to show: a live agent's model, effort and permissions.
    static func hasTray(_ session: SessionModel) -> Bool { !session.isShell && session.isLive && session.launch.preset != nil }

    var body: some View {
        let open = composer.trayOpen
        let liveOffset: CGFloat = {
            if let drag = room.trayDragOffset, !reduceMotion { return drag }
            return open || reduceMotion ? 0 : room.trayFolded
        }()
        VStack(alignment: .leading, spacing: 0) {
            if !composer.suggestions.isEmpty {
                // Up to the bars at most, with the gap it has to the box: it covered the session's name on an
                // iPad on its side, the keyboard up.
                SuggestionList(items: composer.suggestions, index: composer.suggestionIndex, pick: { composer.accept($0) }, room: room.overDock - 16)
                    .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
            } else if DictationCard.shows(session.dictation) {
                DictationCard(dictation: session.dictation, composer: composer)
                    .transition(.moves(.move(edge: .bottom).combined(with: .opacity)))
            } else if Self.hasTray(session) {
                // Out from behind the box and back under it: a slide alone, no fade. Slid, not
                // removed: a view on its way out is laid out no more, so chips folding while the
                // keyboard went down stood still in the air and were cut off, rather than follow
                // the box down. Folded, it waits below the mask's edge, out of reach.
                tray
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room.trayFolded = TrayDrag.folded(height: $0) }
                    .offset(y: liveOffset)
                    // With Reduce Motion they stand in their place, and fade.
                    .animation(reduceMotion ? .easeOut(duration: Opening.fade) : nil) { $0.opacity(reduceMotion && !open ? 0 : 1) }
                    .allowsHitTesting(open || room.trayDragOffset != nil)
                    .accessibilityHidden(!open)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        // Cut off at the box's top edge, so what slides in comes out from behind the box
        // rather than drop onto it from above; open past the other edges, for the glass.
        .mask(alignment: .bottom) { Rectangle().frame(width: 4000, height: 4000) }
        .animation(Self.motion(opening: !composer.suggestions.isEmpty, reduceMotion: reduceMotion), value: composer.suggestions.isEmpty)
        .animation(Self.motion(opening: dictating, reduceMotion: reduceMotion), value: dictating)
    }

    private var dictating: Bool { DictationCard.shows(session.dictation) }

    /// How what floats over the box moves, the settings chips and the / and @ suggestions
    /// alike, by whichever way they're brought out or put away: a spring (`Opening`). Coming out from
    /// behind the box they rise a touch past their place and settle; folding they sink
    /// straight back, as a bounce there would peek them up over the box's edge again.
    static func motion(opening: Bool, reduceMotion: Bool) -> Animation? {
        guard !reduceMotion else { return nil }
        #if targetEnvironment(macCatalyst)
        return opening ? .spring(duration: 0.42, bounce: 0.22) : .spring(duration: 0.3, bounce: 0)
        #else
        return Opening.animation(opens: opening)
        #endif
    }

    /// What waits folded above the box: the settings in force, and the session's panels.
    private var tray: some View {
        // In line with the box's text, past the + in its corner: the float's margin and this.
        LaunchChips(session: session, scene: scene, leading: 24) { panels }
            .padding(.leading, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
        // One piece in the slide: left to themselves the settings chips (a ViewThatFits)
        // faded in where they land while / and @ beside them rose.
        .geometryGroup()
        // Over the conversation's text, which fades out above the chips (as it does under
        // the bar) and is gone by their top edge: fading all the way down, it still read
        // through the glass and between the chips. No shadow of its own: a shadow drawn over
        // glass flattens it into a dark slab.
        .background {
            LinearGradient(stops: [.init(color: theme.readingPage.opacity(0), location: 0), .init(color: theme.readingPage.opacity(0.96), location: 0.4)], startPoint: .top, endPoint: .bottom)
                .padding(.top, -28)
                .padding(.horizontal, -12)
                .padding(.bottom, -8)
                .allowsHitTesting(false)
        }
        .gesture(ComposerSwipe(
            onChanged: { dy in
                room.trayDragOffset = TrayDrag.offset(dy, open: true, folded: room.trayFolded)
            },
            onEnded: { dy, vy, cancelled in
                if cancelled {
                    withAnimation(Self.motion(opening: composer.trayOpen, reduceMotion: reduceMotion)) {
                        room.trayDragOffset = nil
                    }
                    return
                }
                let close = (dy + vy * 0.12) > 24 || vy > 480
                if close { Haptics.selection() }
                withAnimation(Self.motion(opening: !close, reduceMotion: reduceMotion)) {
                    room.trayDragOffset = nil
                    if close { composer.trayOpen = false }
                }
            }
        ))
    }

    /// The session's panels (Diff, Files, Chat, Queue, Snapshots, Preview, Stack), one menu
    /// away, in a round of glass beside the chips. In the session menu they were a menu inside
    /// that menu, which opened over it askew. / and @ once had buttons here too; typing either
    /// still opens its suggestions.
    @ViewBuilder
    private var panels: some View {
        let available = SceneSnapshot.Panel.allCases.filter { $0.applies(to: session) }
        if !available.isEmpty {
            Menu {
                // The open one checked, its glyph kept, as the iPad header's menu has them.
                ForEach(available) { panel in
                    Toggle(isOn: Binding(get: { session.panel == panel }, set: { on in
                        withAnimation(Self.motion(opening: false, reduceMotion: reduceMotion)) { composer.trayOpen = false }
                        session.panel = on ? panel : nil
                    })) {
                        PanelLabel(panel: panel, session: session)
                    }
                }
            } label: {
                Image(systemName: "sidebar.right")
                    .font(.ah(.callout).weight(.semibold))
                    .foregroundStyle(theme.text2)
                    .frame(width: control * 0.82, height: control * 0.82)
                    .modifier(PanelsGlyphDot(session: session))
                    .ahHover(Circle())
                    .touchTarget()
            }
            // In the order written, wherever the menu opens.
            .menuOrder(.fixed)
            .tint(.primary)
            .ahGlass(interactive: true, in: Circle())
            .accessibilityLabel("Panels")
        }
    }
}

/// A vertical drag on the composer, the text box included. UIKit's, so it runs beside the text
/// view's own gestures (a tap still places the caret), yields when the text is long enough to
/// scroll or when touches start on the trailing dictation/send control, and streams live vertical
/// translation during `.changed` for 1:1 finger tracking.
struct ComposerSwipe: UIGestureRecognizerRepresentable {
    enum Direction { case up, down }
    let onChanged: (CGFloat) -> Void
    let onEnded: (CGFloat, CGFloat, Bool) -> Void

    init(onChanged: @escaping (CGFloat) -> Void, onEnded: @escaping (CGFloat, CGFloat, Bool) -> Void) {
        self.onChanged = onChanged
        self.onEnded = onEnded
    }

    init(_ swiped: @escaping (Direction) -> Void) {
        self.onChanged = { _ in }
        self.onEnded = { dy, vy, cancelled in
            guard !cancelled else { return }
            if dy < -16 || vy < -500 {
                swiped(.up)
            } else if dy > 16 || vy > 500 {
                swiped(.down)
            }
        }
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        pan.cancelsTouchesInView = false
        return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let moved = pan.translation(in: pan.view)
        let speed = pan.velocity(in: pan.view)
        switch pan.state {
        case .began:
            Haptics.prepare(.selection)
        case .changed:
            onChanged(moved.y)
        case .ended:
            onEnded(moved.y, speed.y, false)
        case .cancelled, .failed:
            onEnded(moved.y, speed.y, true)
        default:
            break
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let pan = gesture as? UIPanGestureRecognizer, let view = pan.view else { return true }
            let location = pan.location(in: view)
            // Exclusive mic ownership: never steal upward slide-to-lock drags that start on the
            // trailing microphone control.
            if location.x > view.bounds.width - 66 && location.y > view.bounds.height - 66 {
                return false
            }
            let speed = pan.velocity(in: view)
            guard abs(speed.y) > abs(speed.x) else { return false }
            var hit = view.hitTest(location, with: nil)
            while let current = hit {
                if current.accessibilityIdentifier == "dictate" { return false }
                if current is ComposerTextView { break }
                hit = current.superview
            }
            if let text = hit as? ComposerTextView, text.contentSize.height > text.bounds.height + 1 { return false }
            return true
        }
    }
}

/// The camera, for a photo to attach (devices that have one).
struct CameraPicker: UIViewControllerRepresentable {
    let took: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    static var isAvailable: Bool {
        #if targetEnvironment(macCatalyst)
        return false
        #else
        return UIImagePickerController.isSourceTypeAvailable(.camera)
        #endif
    }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.took(image) }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
    }
}

/// How much each setting chip says: its value (or that it's the default), its value or just
/// what it sets, or only symbols. The roomiest that fits the box wins.
enum LaunchChipsDensity { case full, compact, symbols }

/// The model/effort/permission chips: the value in force, and how a change applies, with what
/// stays beside them (`trailing`: / and @ and the panels).
struct LaunchChips<Trailing: View>: View {
    let session: SessionModel
    let scene: SceneModel
    /// How far in from the screen's edge the row starts: scrolled, the chips go out past it.
    var leading: CGFloat = 0
    @ViewBuilder var trailing: Trailing
    /// As tall as the / and @ beside them, at every text size.
    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 36
    @State private var trailingWidth: CGFloat = 0
    @Environment(\.theme) private var theme

    typealias Density = LaunchChipsDensity

    var body: some View {
        if session.launch.preset != nil {
            ViewThatFits(in: .horizontal) {
                row(.full)
                row(.compact)
                // Past that the row scrolls: three bare symbols said nothing anyone could read.
                scrolling
            }
        } else {
            trailing
        }
    }

    /// The chips, then what stays beside them a step apart: at the far end of a wide box, / and
    /// @ sat stranded half a screen away.
    private func row(_ density: Density) -> some View {
        HStack(spacing: 8) {
            chips(density)
            Spacer(minLength: 0).frame(maxWidth: 8)
            trailing
        }
    }

    /// Too many to fit: the chips scroll across the whole width, out past the screen's edge on
    /// one side and under what stays on the other, fading out within its glass. Cut off short
    /// of it, they ended in a smudge with a gap after it, and in a hard edge in the air.
    private var scrolling: some View {
        ZStack(alignment: .trailing) {
            ScrollView(.horizontal) {
                chips(.compact)
                    // Room inside the scroll for the glass's own shadow, which it clips.
                    .padding(.vertical, 4)
            }
            .scrollIndicators(.hidden)
            // At rest the first chip is where the row starts; at the end the last one clears
            // what stays beside it.
            .contentMargins(.leading, leading, for: .scrollContent)
            .contentMargins(.trailing, trailingWidth + 8, for: .scrollContent)
            // Gone by a little way in: met at full strength, a chip's edge showed through the
            // glass's rim as a second outline.
            .mask {
                HStack(spacing: 0) {
                    Rectangle()
                    LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: 28)
                    Color.clear.frame(width: max(0, trailingWidth - 12))
                }
            }
            .padding(.leading, -leading)
            .padding(.vertical, -4)
            trailing
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { trailingWidth = $0 }
        }
    }

    @ViewBuilder
    private func chips(_ density: Density) -> some View {
        let launch = session.launch
        if let preset = launch.preset {
            HStack(spacing: 8) {
                // One of the row: it fits, shortens and scrolls as the settings do.
                if session.hasSubagentsEntry { SubagentsChip(session: session, scene: scene, density: density) }
                if session.hasCommitsEntry { CommitsChip(session: session, scene: scene, density: density) }
                if !(preset.models ?? []).isEmpty || preset.modelArgs != nil || preset.settingsCommands?.model != nil {
                    let models = preset.models ?? []
                    if models.isEmpty {
                        chip("Model", "cpu", launch.modelLabel, fallback: "Default model", density) { scene.sheet = .modelPicker(session.key) }
                    } else {
                        // A menu out of the chip, as Permissions has: a half sheet over the box
                        // and the keyboard was a lot of screen for one tap.
                        let selected = launch.model?.id
                        choices("Model", "cpu", launch.modelLabel, fallback: "Default model", density, footer: launch.footer(.model)) {
                            ForEach(models, id: \.id) { model in
                                choice(model.name, detail: model.description, on: model.id == selected) { scene.applyPlan(session.plan(model: model.id)) }
                            }
                        }
                    }
                }
                if !launch.levels.isEmpty || preset.settingsCommands?.effort != nil {
                    if launch.levels.isEmpty {
                        chip("Effort", "gauge.with.dots.needle.50percent", launch.effort.map(LaunchState.effortName), fallback: "Default effort", density) { scene.sheet = .effortPicker(session.key) }
                    } else {
                        choices("Effort", "gauge.with.dots.needle.50percent", launch.effort.map(LaunchState.effortName), fallback: "Default effort", density, footer: launch.footer(.effort)) {
                            ForEach(launch.levels, id: \.self) { level in
                                choice(LaunchState.effortName(level), detail: LaunchState.effortHints[level], on: level == launch.effort) { scene.applyPlan(session.plan(effort: level)) }
                            }
                        }
                    }
                }
                // A dangerous mode is the red shield in the header (`PermissionShield`): its
                // chip here as well pushed the row past a phone's width.
                if let modes = preset.modes, modes.count > 1, launch.mode?.dangerous != true {
                    let current = launch.mode ?? modes.first { $0.id == "default" }
                    Menu {
                        Picker("Permissions", selection: Binding(get: { current?.id ?? "default" }, set: { scene.applyPlan(session.planMode($0)) })) {
                            ForEach(modes, id: \.id) { mode in
                                Label(mode.name, systemImage: mode.dangerous == true ? "exclamationmark.shield" : Self.symbol(mode.id)).tag(mode.id)
                            }
                        }
                        Section { Text(launch.footer(.mode)) }
                    } label: {
                        // The mode in force always says its name until there's room for nothing else.
                        chipLabel("Permissions", current?.dangerous == true ? "exclamationmark.shield.fill" : "lock.shield", density == .symbols ? nil : current?.name ?? "Default", spoken: current?.name ?? "Default", danger: current?.dangerous == true, labelled: density == .full)
                    }
                    .menuOrder(.fixed)
                    // A menu tints its label with the accent; this chip reads like its neighbors.
                    .tint(.primary)
                }
            }
            .fixedSize()
        }
    }

    /// Permission modes by what they let the agent do.
    private static func symbol(_ mode: String) -> String {
        switch mode {
        case "plan": return "list.bullet.clipboard"
        case "accept-edits": return "pencil.and.list.clipboard"
        case "auto": return "wand.and.stars"
        default: return "hand.raised"
        }
    }

    /// A setting's chip that opens its choices as a menu, each with its hint, and how a change
    /// applies under them.
    private func choices<Options: View>(_ name: String, _ symbol: String, _ value: String?, fallback: String, _ density: Density, footer: String, @ViewBuilder options: () -> Options) -> some View {
        let shown: String? = density == .symbols ? nil : value ?? (density == .full ? "Default" : name)
        return Menu {
            Section { options() }
            Section { Text(footer) }
        } label: {
            chipLabel(name, symbol, shown, spoken: value ?? fallback, danger: false, labelled: density == .full, unset: value == nil)
        }
        .menuOrder(.fixed)
        .tint(.primary)
    }

    /// A menu row: the choice, checked when it's the one in force, with its hint under it (a
    /// toggle, since a picker's option shows only its first line).
    private func choice(_ title: String, detail: String?, on: Bool, pick: @escaping () -> Void) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { _ in if !on { pick() } })) {
            Text(title)
            if let detail, !detail.isEmpty { Text(detail) }
        }
    }

    private func chip(_ name: String, _ symbol: String, _ value: String?, fallback: String, _ density: Density, action: @escaping () -> Void) -> some View {
        // At its default with no room for the label, a chip says what it sets ("Model").
        let shown: String? = density == .symbols ? nil : value ?? (density == .full ? "Default" : name)
        // A setting at its default reads as unset (muted), not as a value like the mode beside it.
        return Button(action: action) { chipLabel(name, symbol, shown, spoken: value ?? fallback, danger: false, labelled: density == .full, unset: value == nil) }.buttonStyle(.plain)
    }

    /// ah's setting chip (`SettingChipLabel`).
    private func chipLabel(_ name: String, _ symbol: String, _ value: String?, spoken: String, danger: Bool, labelled: Bool = true, unset: Bool = false) -> some View {
        SettingChipLabel(name: name, symbol: symbol, value: value, spoken: spoken, danger: danger, labelled: labelled, unset: unset)
    }
}

#if targetEnvironment(macCatalyst)
/// What a session runs with, on a Mac: one menu in the box, a line for each setting with its value
/// under it, then its subagents and commits. The same choices `LaunchChips` has as chips elsewhere.
struct SessionOptionsMenu: View {
    let session: SessionModel
    let scene: SceneModel

    var body: some View {
        Menu {
            if let preset = session.launch.preset { settings(preset) }
            Section {
                if session.hasSubagentsEntry {
                    Button { scene.chipAnchor = nil; scene.showSubagents(session.key) } label: {
                        line("Subagents", SubagentGlyph.symbol, SubagentChip.label(session.subagentSummary).value ?? "None")
                    }
                }
                if !session.commits.commits.isEmpty {
                    Button { scene.chipAnchor = nil; scene.sheet = .commits(session.key) } label: {
                        line("Commits", CommitGlyph.symbol, "\(session.commits.commits.count)")
                    }
                }
            }
        } label: { ComposerOptionsGlyph() }
            .menuOrder(.fixed)
            .menuStyle(.button)
            .buttonStyle(.plain)
            .fixedSize()
            .tint(.primary)
            .help(inForce)
            .accessibilityLabel("Session settings")
    }

    /// The tooltip: what it runs with now.
    private var inForce: String {
        let launch = session.launch
        let values = [launch.modelLabel, launch.effort.map { "\(LaunchState.effortName($0)) effort" }, launch.mode?.name].compactMap { $0 }
        return values.isEmpty ? "Model, Effort and Permissions" : values.joined(separator: " · ")
    }

    @ViewBuilder private func settings(_ preset: PresetDTO) -> some View {
        let launch = session.launch
        let models = preset.models ?? []
        if !models.isEmpty {
            Menu {
                Section {
                    ForEach(models, id: \.id) { model in
                        choice(model.name, detail: model.description, on: model.id == launch.model?.id) { scene.applyPlan(session.plan(model: model.id)) }
                    }
                }
                Section { Text(launch.footer(.model)) }
            } label: { line("Model", "cpu", launch.modelLabel) }
        } else if preset.modelArgs != nil || preset.settingsCommands?.model != nil {
            Button { scene.sheet = .modelPicker(session.key) } label: { line("Model…", "cpu", launch.modelLabel) }
        }
        if !launch.levels.isEmpty {
            Menu {
                Section {
                    ForEach(launch.levels, id: \.self) { level in
                        choice(LaunchState.effortName(level), detail: LaunchState.effortHints[level], on: level == launch.effort) { scene.applyPlan(session.plan(effort: level)) }
                    }
                }
                Section { Text(launch.footer(.effort)) }
            } label: { line("Effort", "gauge.with.dots.needle.50percent", launch.effort.map(LaunchState.effortName)) }
        } else if preset.settingsCommands?.effort != nil {
            Button { scene.sheet = .effortPicker(session.key) } label: { line("Effort…", "gauge.with.dots.needle.50percent", launch.effort.map(LaunchState.effortName)) }
        }
        if let modes = preset.modes, modes.count > 1 {
            let current = launch.mode ?? modes.first { $0.id == "default" }
            Menu {
                Section {
                    ForEach(modes, id: \.id) { mode in
                        choice(mode.name, detail: nil, on: mode.id == current?.id ?? "default") { scene.applyPlan(session.planMode(mode.id)) }
                    }
                }
                Section { Text(launch.footer(.mode)) }
            } label: { line("Permissions", current?.dangerous == true ? "exclamationmark.shield" : "lock.shield", current?.name) }
        }
    }

    @ViewBuilder private func line(_ name: String, _ symbol: String, _ value: String?) -> some View {
        Text(name)
        Text(value ?? "Default")
        Image(systemName: symbol)
    }

    private func choice(_ title: String, detail: String?, on: Bool, pick: @escaping () -> Void) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { _ in if !on { pick() } })) {
            Text(title)
            if let detail, !detail.isEmpty { Text(detail) }
        }
    }
}
#endif

/// ah's setting chip: a quiet label and the value in force ("Model Opus 5.5"); the label
/// drops first, then the value, leaving the symbol. Every chip over the box is one, so they
/// read as one row: the settings, and Subagents beside them.
struct SettingChipLabel<Badge: View>: View {
    let name: String
    let symbol: String
    let value: String?
    let spoken: String
    let danger: Bool
    let labelled: Bool
    let unset: Bool
    /// Drawn on the glyph's corner (Subagents' working dot).
    let badge: Badge
    /// After the value: where the checkout stands (the Commits chip's uncommitted changes and pull request).
    var mark: SourceControlMark? = nil
    /// As tall as the / and @ beside them, at every text size.
    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 36
    @Environment(\.theme) private var theme

    init(name: String, symbol: String, value: String?, spoken: String, danger: Bool = false, labelled: Bool = true, unset: Bool = false, mark: SourceControlMark? = nil, @ViewBuilder badge: () -> Badge) {
        self.mark = mark
        self.name = name
        self.symbol = symbol
        self.value = value
        self.spoken = spoken
        self.danger = danger
        self.labelled = labelled
        self.unset = unset
        self.badge = badge()
    }

    var body: some View {
        HStack(spacing: 4) {
            // Its glyph first, so a value alone ("High") still says what it's the value of.
            Image(systemName: symbol).imageScale(.small).foregroundStyle(value == nil || unset ? theme.muted : theme.text2)
                .overlay(alignment: .topTrailing) { badge }
            if labelled, value != nil { Text(name).foregroundStyle(theme.muted).lineLimit(1) }
            if let value {
                if danger { Image(systemName: "exclamationmark.triangle.fill").imageScale(.small).foregroundStyle(theme.danger) }
                Text(value).foregroundStyle(danger ? theme.danger : unset ? theme.muted : theme.text).lineLimit(1)
                    // A count that changes keeps the chip's width steady while its digits do.
                    .monospacedDigit()
            }
            if let mark { SourceControlGlyph(mark: mark) }
        }
        .font(.ah(.footnote).weight(.medium))
        .padding(.horizontal, value == nil ? 10 : 11)
        .frame(minWidth: height, minHeight: height)
        // Glass like the box they float over, so they read as part of it, out for a moment.
        .ahGlass(tint: danger ? theme.danger.opacity(0.22) : nil, interactive: true, quiet: true, in: Capsule())
        .contentShape(Capsule())
        // A pointer finds every chip, the menus' too.
        .ahHover(mac: Capsule())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(mark.map { "\(name), \(spoken), \($0.spoken)" } ?? "\(name), \(spoken)")
        .accessibilityAddTraits(.isButton)
    }
}

extension SettingChipLabel where Badge == EmptyView {
    init(name: String, symbol: String, value: String?, spoken: String, danger: Bool = false, labelled: Bool = true, unset: Bool = false, mark: SourceControlMark? = nil) {
        self.init(name: name, symbol: symbol, value: value, spoken: spoken, danger: danger, labelled: labelled, unset: unset, mark: mark, badge: { EmptyView() })
    }
}

struct SuggestionList: View {
    let items: [CompletionTrigger.Item]
    let index: Int
    let pick: (CompletionTrigger.Item) -> Void
    /// The most rows it shows before it scrolls.
    var rows = 7
    /// The height there is for it; never less than a row.
    var room: CGFloat = .infinity
    @Environment(\.theme) private var theme
    // A finger's worth on a phone (34 was a pointer's), still seven rows before it scrolls;
    // taller with the text in it.
    @ScaledMetric(relativeTo: .callout) private var rowHeight: CGFloat = 40

    var body: some View {
        let shown = Array(items.prefix(12))
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(shown.enumerated()), id: \.offset) { i, item in
                        Button { pick(item) } label: {
                            HStack(spacing: 9) {
                                Image(systemName: symbol(item))
                                    .font(.ah(.footnote))
                                    .foregroundStyle(i == index ? theme.accent : theme.faint)
                                    .frame(width: 18)
                                // The name gives way last: the description shortens first (a long
                                // path still shortens in its middle).
                                Text(item.label).font(.ahMono(.callout)).foregroundStyle(theme.text).lineLimit(1).truncationMode(.middle).layoutPriority(1)
                                if let detail = item.detail {
                                    Text(detail).font(.ah(.caption)).foregroundStyle(theme.muted).lineLimit(1)
                                }
                                Spacer(minLength: 0)
                                if i == index { Image(systemName: "return").font(.ah(.caption2)).foregroundStyle(theme.faint) }
                            }
                            .padding(.horizontal, 10)
                            .frame(height: rowHeight)
                            // Concentric with the list's corners: its radius less the inset.
                            .background(i == index ? theme.accent.opacity(0.16) : .clear, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .ahHover(mac: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .id(i)
                    }
                }
                .padding(6)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(CGFloat(min(shown.count, rows)) * (rowHeight + 1) + 12, max(room, rowHeight + 12)))
            .onChange(of: index) { _, i in proxy.scrollTo(i) }
        }
        // The composer's glass and its corners, so the list reads as the box opening upward.
        .ahGlass(quiet: true, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Suggestions")
        .accessibilityIdentifier("suggestions")
    }

    /// A slash command, a session mention, a review, or a file by its kind.
    private func symbol(_ item: CompletionTrigger.Item) -> String {
        if item.label.hasPrefix("/") { return "command" }
        if item.detail?.hasPrefix("Review ·") == true { return "square.stack.3d.up" }
        if item.value.hasPrefix("#") {
            return item.detail?.hasPrefix("Chief") == true ? "crown" : "number"
        }
        let name = (item.value as NSString).lastPathComponent
        return FilesModel.Kind(FsEntry(name: name, type: item.value.hasSuffix("/") ? .dir : .file, size: 0, mtime: 0)).symbol
    }
}

/// The text box itself: a UITextView, so Return, Escape, ↑/↓, Tab and every keyboard command
/// land exactly where they should, and dictation, autocorrect and selection keep working.
struct ComposerTextField: UIViewRepresentable {
    let composer: ComposerModel
    let role: ComposerRole
    let scene: SceneModel
    /// Room kept clear at the end of each line for the button in the box's corner.
    var leadingRoom: CGFloat = 0
    var trailingRoom: CGFloat = 0
    /// How tall that button is: a long message's scroll bar stops above it.
    var cornerHeight: CGFloat = 0
    /// The most the box may be (the room the conversation has); past it, the text scrolls inside.
    /// Nil: no taller than it's offered (New session's, whose stage gives way above it).
    var maxHeight: CGFloat? = .infinity
    /// Changed for each ask for the keyboard, for a box that's asked directly (New session's);
    /// nil: it answers the scene's focus requests for its target.
    var keyboardAsk: Int? = nil
    /// Whom the empty box says it messages; nil: its agent.
    var whom: String? = nil
    /// Told as it takes the keyboard and lets it go.
    var typing: (Bool) -> Void = { _ in }
    /// A quote in it was tapped: to edit.
    var openQuote: (ComposerModel.Snippet) -> Void = { _ in }
    @Environment(\.theme) private var theme
    @Environment(\.hostFiles) private var hostFiles

    func makeUIView(context: Context) -> ComposerTextView {
        let view = ComposerTextView()
        view.delegate = context.coordinator
        view.coordinator = context.coordinator
        view.pasteDelegate = context.coordinator
        // Media too, as the menu's Paste takes it: a keyboard's ⌘V can go through the
        // text system's paste, which drops whatever the box doesn't say it takes, and which
        // asks `pasteDelegate` what each pasted thing becomes.
        view.pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: ComposerTextView.pastedTypes)
        view.font = Self.font(context)
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textContainerInset = UIEdgeInsets(top: 6, left: 2, bottom: 6, right: 2)
        view.isScrollEnabled = true
        view.returnKeyType = Self.returnKey(hardwareKeyboard: scene.hardwareKeyboard)
        view.accessibilityIdentifier = role.identifier
        view.text = composer.text
        setTraits(view)
        return view
    }

    /// The words at the text size of the box they're in, as its buttons are.
    private static func font(_ context: Context) -> UIFont {
        let size = UIContentSizeCategory(context.environment.dynamicTypeSize)
        var font = UIFont.preferredFont(forTextStyle: .body)
        UITraitCollection.current.modifyingTraits { $0.preferredContentSizeCategory = size }.performAsCurrent { font = AhType.uiFont(.body) }
        return font
    }

    /// A touch keyboard's Return starts a new line, as in Messages (Send is the button); with a
    /// hardware keyboard, Return sends and Shift- or Option-Return starts the new line.
    private static func returnKey(hardwareKeyboard: Bool) -> UIReturnKeyType { hardwareKeyboard ? .send : .default }

    /// Commands aren't sentences: no capitals, corrections or curly quotes in a shell.
    private func setTraits(_ view: ComposerTextView) {
        let shell = role.isShell
        view.autocapitalizationType = shell ? .none : .sentences
        view.autocorrectionType = shell ? .no : .default
        view.spellCheckingType = shell ? .no : .default
        view.smartQuotesType = shell ? .no : .default
        view.accessibilityLabel = role.accessibilityLabel
    }

    /// The Mac's box says whom it messages and no more: its keys and what's in force are in the
    /// menus and tooltips beside it.
    private var bare: Bool {
        #if targetEnvironment(macCatalyst)
        return true
        #else
        return false
        #endif
    }

    /// What the box says while it's empty: what Send will do now.
    private var placeholder: String {
        switch role {
        case .session(let session):
            // On a Mac the question stands right above the box: no word about when this is sent.
            if MacCheck.on, let ask = session.ask, ask.holdsMessages, session.isLive { return "Message \(whom ?? session.launch.preset?.name ?? "the agent")" }
            let settings = ComposerFloat.hasTray(session) ? [session.launch.modelLabel, session.launch.effort.map(LaunchState.effortName)].compactMap { $0 } : []
            return composer.placeholder(working: session.working, queued: session.row?.dto.queued ?? 0, touchOnly: bare || !scene.hardwareKeyboard, agent: whom ?? session.launch.preset?.name, waiting: session.waiting, trusting: session.ask?.holdsMessages ?? false, ended: session.hasEnded, onItsWay: session.onItsWay, settings: bare ? [] : settings, commandSends: scene.app.preferences.sendKey == .commandReturn)
        case .newSession(let draft, _):
            if role.isShell { return "First command" }
            let agent = draft.preset?.name ?? "the agent"
            return scene.hardwareKeyboard && !bare ? "Message \(agent) · @ files · # sessions" : "Message \(agent)"
        case .message(let message):
            return message.placeholder
        }
    }

    func updateUIView(_ view: ComposerTextView, context: Context) {
        context.coordinator.parent = self
        // The app's text size changed (⌘+ ⌘− on the Mac): the box's words follow it.
        let font = Self.font(context)
        if view.font != font { view.setFont(font) }
        // Room for + and Send changes the width the text wraps in, so the box is measured again:
        // a long draft's first line was cut off when Send came in beside it.
        if view.textContainerInset.left != 2 + leadingRoom || view.textContainerInset.right != 2 + trailingRoom {
            view.textContainerInset.left = 2 + leadingRoom
            view.textContainerInset.right = 2 + trailingRoom
            view.setNeedsLayout()
            view.invalidateIntrinsicContentSize()
        }
        let indicator = UIEdgeInsets(top: 8, left: 0, bottom: cornerHeight > 0 ? cornerHeight + 4 : 8, right: 0)
        if view.verticalScrollIndicatorInsets != indicator { view.verticalScrollIndicatorInsets = indicator }
        if (view.autocapitalizationType == .none) != role.isShell || view.accessibilityLabel != role.accessibilityLabel {
            setTraits(view)
            if view.isFirstResponder { view.reloadInputViews() }
        }
        if view.returnKeyType != Self.returnKey(hardwareKeyboard: scene.hardwareKeyboard) {
            view.returnKeyType = Self.returnKey(hardwareKeyboard: scene.hardwareKeyboard)
            if view.isFirstResponder { view.reloadInputViews() }
        }
        view.takesMedia = role.takesFiles
        view.placeholderColor = theme.placeholder
        let quote = theme.quote
        view.quoteColors = QuoteCard.Colors(ground: quote.ground, bar: quote.cross, marked: UIColor(theme.accent), words: quote.words, cross: quote.cross)
        view.openQuote = openQuote
        view.removeQuote = { [composer] id in
            Haptics.selection()
            composer.removeSnippet(id)
        }
        let quotes = composer.snippets.filter { $0.kind == .quote }
        if view.text != composer.text {
            context.coordinator.filling = true
            // Something you did (a quote in or out) can be undone; a draft that opened, or a box
            // emptied by Send, can't.
            view.fill(composer.text, quotes: quotes, caret: composer.placeCaret)
            context.coordinator.filling = false
            view.invalidateIntrinsicContentSize()
            // Where the change left the caret (after a picked file, a snippet put in, dictation's
            // words mid-text), not always the end.
            let offset = composer.placeCaret.map { min(max(0, $0), view.text.utf16.count) }
            composer.placeCaret = nil
            let caret = offset.flatMap { view.position(from: view.beginningOfDocument, offset: $0) } ?? view.endOfDocument
            view.selectedTextRange = view.textRange(from: caret, to: caret)
        } else if let wanted = composer.placeCaret {
            // Quoted again, what was there already: only the caret goes to it.
            composer.placeCaret = nil
            if let caret = view.position(from: view.beginningOfDocument, offset: min(max(0, wanted), view.text.utf16.count)) {
                view.selectedTextRange = view.textRange(from: caret, to: caret)
            }
        }
        if view.quotes != quotes {
            view.quotes = quotes
            view.invalidateIntrinsicContentSize()
        }
        // "@path" naming a file that's there: a chip in the text, opened or taken out from it.
        view.mention = theme.inField.mention
        view.plainColor = UIColor(theme.text)
        view.openMention = { [composer, hostFiles, role, scene] mention in
            // What's attached opens once it's up; a file the text names, in the session's folder.
            if let attached = composer.attachment(for: mention) {
                if let path = attached.path { Task { await hostFiles?.open?(path) } } else { role.notify("\(attached.name) is still uploading", in: scene) }
                return
            }
            guard let path = composer.mentionLookup?.resolve(mention.path) else { return }
            Task { await hostFiles?.open?(path) }
        }
        view.removeMention = { [composer] mention in composer.removeChip(mention) }
        view.moveMention = { [composer] mention, to in composer.moveChip(mention, to: to) }
        view.mentions = role.isShell ? [] : composer.chips
        // A link to a pull request the host reviews: a chip that opens its review.
        let reviewed = role.isShell || hostFiles?.openPull == nil ? [] : hostFiles?.pulls?() ?? []
        view.pulls = reviewed.isEmpty ? [] : PullLinks.find(composer.text).filter { link in
            PullLinks.reviewable(link.pull, in: reviewed) && !view.mentions.contains { NSIntersectionRange($0.range, link.range).length > 0 }
        }
        view.openPull = { [hostFiles] link in hostFiles?.openPull?(link.pull) }
        // New text (sent, recalled, a chip taken out) comes in plain; and a theme's new colour.
        view.styleMentions()
        view.placeholder = placeholder
        // Only when the theme changes: setting it restyles all the text, every keystroke, under
        // autocorrect and the keyboard's predictions.
        if context.coordinator.theme != theme {
            context.coordinator.theme = theme
            view.textColor = UIColor(theme.text)
        }
        let editable = role.editable
        if view.isEditable != editable { view.isEditable = editable }
        if !editable, view.isFirstResponder { DispatchQueue.main.async { if !view.isEditable { view.resignFirstResponder() } } }
        if let keyboardAsk {
            if keyboardAsk != context.coordinator.handledAsk {
                context.coordinator.handledAsk = keyboardAsk
                // Once it's in its window, and never inside the update: taken from another box there, the app can freeze.
                if editable { DispatchQueue.main.async { if role.editable { view.becomeFirstResponder() } } }
            }
        } else if let request = scene.focusRequest, request.nonce != context.coordinator.handledFocus {
            context.coordinator.handledFocus = request.nonce
            if request.target == role.focusTarget, request.isFresh(forBoxMadeAt: context.coordinator.made) {
                DispatchQueue.main.async { view.becomeFirstResponder() }
            }
        }
    }

    /// Its eight lines at most, and no more than the room it's given. Without a cap of its own
    /// (New session's), never taller than it's offered: short of room (a phone on its side, the
    /// keyboard up) the stage above gives way, then the text scrolls inside the box. The offer,
    /// not a height measured afterwards: the keyboard's frame passes through several sizes while
    /// the phone turns, and a box sized for one held text measured for another.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ComposerTextView, context: Context) -> CGSize? {
        uiView.fitting(proposal, maxHeight: maxHeight ?? proposal.height ?? .infinity, kept: &context.coordinator.measured)
    }

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate, UITextPasteDelegate, ComposerTextViewOwner {
        /// Keeps the second press of a key that did something from stopping the agent.
        var spent = SpentKey.shared
        var parent: ComposerTextField
        var handledFocus = 0
        var handledAsk = 0
        /// When this box was made: a focus request from long before isn't for it.
        let made = Date()
        /// The theme the text was last colored for.
        var theme: Theme?
        /// The box's height for a text at a width, as last measured.
        var measured: [ComposerTextView.Measure: CGFloat] = [:]
        /// The box is being given the model's text: nothing to tell it back.
        var filling = false

        init(parent: ComposerTextField) { self.parent = parent }

        private var composer: ComposerModel { parent.composer }
        private var scene: SceneModel { parent.scene }

        func textViewDidChange(_ textView: UITextView) {
            guard !filling else { return }
            filling = true
            (textView as? ComposerTextView)?.partQuotes()
            filling = false
            // SwiftUI measures the box again only when told: a line more or less is a new size.
            textView.invalidateIntrinsicContentSize()
            scene.fieldState = fieldState(textView)
            // With its quotes: one deleted with the words round it, or back by Undo.
            if let (text, quotes) = (textView as? ComposerTextView)?.written, !quotes.isEmpty || composer.snippets.contains(where: { $0.kind == .quote }) {
                composer.update(text, snippets: composer.snippets.filter { $0.kind != .quote } + quotes)
            } else {
                composer.text = textView.text
            }
            composer.caret = textView.offset(from: textView.beginningOfDocument, to: textView.selectedTextRange?.start ?? textView.endOfDocument)
            composer.edited()
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !filling else { return }
            (textView as? ComposerTextView)?.selectionMoved()
            scene.fieldState = fieldState(textView)
            // Mid-keystroke the caret moves before the text arrives: suggestions worked out from
            // the old text emptied the list (and a quick Return sent the half-typed @mention).
            // The text's own change brings them up to date.
            guard textView.text == composer.text else { return }
            let caret = textView.offset(from: textView.beginningOfDocument, to: textView.selectedTextRange?.start ?? textView.endOfDocument)
            if caret != composer.caret {
                composer.caret = caret
                composer.updateSuggestions()
            }
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            scene.keyScope = .field
            scene.fieldState = fieldState(textView)
            scene.didFocus(parent.role.focusTarget)
            parent.typing(true)
            parent.composer.hasCaret = true
            // A session's box focused is part of where the window was: it's back focused.
            if let session = parent.role.session {
                scene.composerFocused = session.key
                scene.scheduleSave()
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            scene.keyScope = .app
            if let session = parent.role.session, scene.composerFocused == session.key { scene.composerFocused = nil }
            scene.didBlur(parent.role.focusTarget)
            parent.typing(false)
            parent.composer.hasCaret = false
        }

        /// The software keyboard's Return: a new line, unless it's taking a suggestion (or, with
        /// a hardware keyboard about, it's the Send key it says it is).
        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            guard text == "\n", (textView as? ComposerTextView)?.isHardwareReturn != true else { return true }
            if !composer.suggestions.isEmpty {
                composer.accept(composer.suggestions[min(composer.suggestionIndex, composer.suggestions.count - 1)])
                return false
            }
            guard scene.hardwareKeyboard else { return true }
            // No press told the window of this one.
            spent.down(UIKeyboardHIDUsage.keyboardReturnOrEnter.rawValue)
            send()
            spent.up(UIKeyboardHIDUsage.keyboardReturnOrEnter.rawValue)
            return false
        }

        func fieldState(_ textView: UITextView) -> FieldState {
            let selection = textView.selectedTextRange.map {
                textView.offset(from: textView.beginningOfDocument, to: $0.start)..<textView.offset(from: textView.beginningOfDocument, to: $0.end)
            }
            return FieldState(text: textView.text, selection: selection)
        }

        /// Return: the suggestion it's on, else what Send does here.
        func send() {
            if !composer.suggestions.isEmpty {
                composer.accept(composer.suggestions[min(composer.suggestionIndex, composer.suggestions.count - 1)])
                return
            }
            // What was said is still being written down: Return, as Send, sends once it's in
            // (pressed again, it waits after all).
            if let dictation = parent.role.dictation, dictation.isWriting {
                let role = parent.role
                dictation.sendWhenWritten { [composer] in role.send(composer) }
                return
            }
            // An empty box steers the next queued message, like its Steer button.
            if let session = parent.role.session, composer.isEmpty {
                if spent.mayStop() { _ = session.queue.steerFirst() }
                return
            }
            parent.role.send(composer)
        }

        /// Keys the composer answers itself, after the app's commands had their chance.
        func handle(_ press: KeyPress, in textView: ComposerTextView) -> Bool {
            let mods = press.modifiers
            let session = parent.role.session
            // A prompt waiting on this session answers to plain keys while the box is empty:
            // Return approves, Esc denies, a digit picks its choice. With words in it, Return sends.
            if let session, let row = session.row, row.dto.status == .waiting, composer.suggestions.isEmpty,
               let answer = PlainAnswer(key: press.key ?? "", modifiers: mods, ask: row.dto.ask, answerable: row.dto.answerable, boxEmpty: composer.isEmpty) {
                // Nor is one typed where only the pointer brought the caret: a digit is a character there.
                guard scene.boxAnswers(session) else {
                    if case .choose = answer { return false }
                    return true
                }
                // A key from before the prompt was up isn't an answer to it, nor anything else. Nor is one while the
                // prompt is out of sight: that comes first.
                let yes = switch answer {
                case .approve: true
                case .deny: false
                case .choose(let option): AskParts.permits(option.label)
                }
                switch session.answersFromHere(yes: yes) {
                case .answers: break
                case .waits: return true
                case .calls:
                    session.sight.call()
                    return true
                }
                Haptics.selection()
                spent.acted()
                let prompt = row.dto.askId
                Task {
                    switch answer {
                    case .approve: await session.answer(approve: true, prompt: prompt)
                    case .deny: await session.answer(approve: false, prompt: prompt)
                    case .choose(let option): await session.choose(option, prompt: prompt)
                    }
                }
                return true
            }
            if scene.handle(press, scope: .field, field: fieldState(textView)) { return true }
            let commandSends = scene.app.preferences.sendKey == .commandReturn
            switch press.key {
            case "Enter" where mods.isEmpty && commandSends && composer.suggestions.isEmpty:
                // ⌘Return sends (Settings ▸ Shortcuts): Return is a new line, as in a document.
                return false
            case "Enter" where mods.isEmpty:
                send()
                return true
            case "Enter" where mods == [.command] && commandSends:
                send()
                return true
            case "Enter" where mods == [.command, .shift] && commandSends && session?.working == true && !composer.isEmpty && !composer.isShell && session?.dictation.isWriting != true:
                // ⇧⌘Return while it works, when ⌘Return sends: send now (the turn stops).
                Haptics.threshold()
                composer.submit(working: true, steer: true)
                return true
            case "Enter" where mods == [.shift]:
                return false
            case "Enter" where mods == [.option]:
                // A new line, as Shift-Return gives (and as a Mac's text fields have it).
                textView.insertText("\n")
                return true
            case "Enter" where mods == [.command] && session?.working == true && !composer.isEmpty && !composer.isShell && session?.dictation.isWriting != true:
                // ⌘Return while it works: don't queue, send now (the turn stops).
                Haptics.threshold()
                composer.submit(working: true, steer: true)
                return true
            case "Escape":
                if !composer.suggestions.isEmpty {
                    composer.dismissSuggestions()
                    return true
                }
                if composer.isEmpty && session?.working == true && !composer.isShell {
                    if spent.mayStop() { Task { await composer.stop() } }
                    return true
                }
                return false
            case "Tab" where !composer.suggestions.isEmpty:
                send()
                return true
            case "ArrowUp" where mods.isEmpty:
                if !composer.suggestions.isEmpty {
                    composer.suggestionIndex = (composer.suggestionIndex - 1 + composer.suggestions.count) % composer.suggestions.count
                    return true
                }
                if composer.text.isEmpty || composer.isRecalling {
                    composer.recall(1)
                    return true
                }
                return false
            case "ArrowDown" where mods.isEmpty:
                if !composer.suggestions.isEmpty {
                    composer.suggestionIndex = (composer.suggestionIndex + 1) % composer.suggestions.count
                    return true
                }
                if composer.isRecalling {
                    composer.recall(-1)
                    return true
                }
                return false
            default:
                return false
            }
        }

        /// Pasted media with no text beside it (a screenshot, a video, a file, by ⌘V or the
        /// menu): attached, rather than typed as nothing. Text pastes as text.
        func textPasteConfigurationSupporting(_ textPasteConfigurationSupporting: any UITextPasteConfigurationSupporting, transform item: any UITextPasteItem) {
            ComposerTextView.paste(item, to: self, takesMedia: parent.role.takesFiles)
        }

        func pasteMedia(_ providers: [NSItemProvider]) {
            guard parent.role.takesFiles else { return }
            AttachPaste.attach(providers, to: composer)
        }

        /// A long paste is a chip over the text, opened to edit (not a shell's command).
        func pasteLargeText(_ text: String) -> Bool {
            guard !parent.role.isShell, ComposerModel.shouldChipPaste(text) else { return false }
            composer.addSnippet(kind: .paste, body: text)
            Haptics.selection()
            return true
        }
    }
}

/// Who a `ComposerTextView` hands its hardware keys and pasted media to: a session's box
/// (`ComposerTextField`), or New session's (`NewSessionTextField`).
@MainActor
protocol ComposerTextViewOwner: AnyObject {
    /// A key the box answers itself before it's typed (Return sends); true when it took it.
    func handle(_ press: KeyPress, in textView: ComposerTextView) -> Bool
    /// The pasteboard's media, pasted: attached.
    func pasteMedia(_ providers: [NSItemProvider])
    /// A large body of text pasted from the pasteboard: turned into a pillbox chip if handled.
    func pasteLargeText(_ text: String) -> Bool
}

extension ComposerTextViewOwner {
    func pasteLargeText(_ text: String) -> Bool { false }
}

/// A UITextView that hands hardware keys to the composer before typing them, and turns
/// pasted media (a screenshot, a video, a file) into an attachment instead of nothing. A
/// note's text is one too (`NoteTextView`), for its chips and pasted media.
class ComposerTextView: UITextView {
    /// Sized as a box is (a line or a few, centred when short, fading where it scrolls); a
    /// note's text fills its page instead.
    var sizesAsBox: Bool { true }
    weak var coordinator: (any ComposerTextViewOwner)?
    var placeholder = "" { didSet { if placeholder != oldValue { setNeedsLayout() } } }
    /// The current Return came from a hardware key (handled in pressesBegan).
    fileprivate(set) var isHardwareReturn = false
    private let placeholderLabel = UILabel()
    /// Its theme's, on the box it stands in (`Theme.placeholder`).
    var placeholderColor: UIColor {
        get { placeholderLabel.textColor }
        set { if placeholderLabel.textColor != newValue { placeholderLabel.textColor = newValue } }
    }
    private let fade = CAGradientLayer()
    private struct PlaceholderFit: Equatable {
        let placeholder: String
        let width: CGFloat
        let size: CGFloat
    }
    private var placeholderFit: PlaceholderFit?

    // MARK: @mentions as chips
    //
    // The text stays the box's own (dictation, autocorrect, selection): a mention's letters are
    // tinted where they are, its @ made clear with a × drawn in its place, and a rounded border
    // laid behind it from the text system's own rects, so it wraps and scrolls with the line.
    // Over each, a tap target: the name opens the file, the × takes the mention out. A chip has
    // only the room its letters take; nothing in the line moves for it.

    /// The mentions to draw as chips (`ComposerModel.fileMentions`).
    var mentions: [Mention] = [] {
        didSet { if mentions != oldValue { styleMentions(); chipsFor = nil; setNeedsLayout() } }
    }
    var mention = ChipColors(words: .tintColor, fill: .clear, edge: .clear)
    /// The text's own colour (the theme's), the one a mention's tint goes back to. Not read back
    /// from `textColor`: new text set beside a chip comes in with the chip's tint, and that's
    /// what `textColor` then says.
    var plainColor: UIColor = .label
    var openMention: ((Mention) -> Void)?
    var removeMention: ((Mention) -> Void)?
    /// Links to pull requests the host reviews (`PullLinks`): chips with no ×, every letter of
    /// them the address the agent gets; a tap opens the review.
    var pulls: [PullLink] = [] {
        didSet { if pulls != oldValue { styleMentions(); chipsFor = nil; setNeedsLayout() } }
    }
    var openPull: ((PullLink) -> Void)?
    /// A chip dragged to another place: the mention and where it goes (a UTF-16 offset).
    var moveMention: ((Mention, Int) -> Void)?
    /// The chip being dragged: its copy under the finger, the caret where it would land.
    private var chipDrag: (mention: Mention, ghost: UIView, caret: UIView, to: Int?)?
    private var chips: [UIView] = []
    /// What the chips were laid out for: done again when the text, its width, its insets, its
    /// laid-out height or the mentions change, or any chip's letters are somewhere else.
    private var chipsFor: ChipsKey?
    private struct ChipsKey: Equatable {
        let text: String
        let width: CGFloat
        let size: CGFloat
        let inset: UIEdgeInsets
        let height: CGFloat
        /// Where each chip's first and last letters are now, read on every layout pass.
        let ends: [CGPoint]
    }
    /// The kerning on the space between two chips side by side, at the font size it was measured
    /// at: what stands their boxes `MentionChip.gap` apart (`layoutChips`).
    private var between: (size: CGFloat, kern: CGFloat)?

    // MARK: Quotes
    //
    // A quote is one character of the text (`QuotedMessage.mark`), as tall as its card, which lies
    // over it. So the caret, a selection, Undo, dictation and the input methods work through the
    // whole message, over the quotes.

    /// The quotes in the text, one for each mark, in order.
    var quotes: [ComposerModel.Snippet] = [] {
        didSet { if quotes != oldValue { styleQuotes(); setNeedsLayout() } }
    }
    var quoteColors = QuoteCard.Colors() { didSet { if quoteColors != oldValue { setNeedsLayout() } } }
    var openQuote: ((ComposerModel.Snippet) -> Void)?
    var removeQuote: ((Int) -> Void)?
    private var quoteCards: [Int: QuoteCard] = [:]
    /// The quote a first Backspace marked: the second takes it out.
    private var markedQuote: Int?

    private var marks: [Int] {
        guard !quotes.isEmpty else { return [] }
        return (textStorage.string as NSString).utf16Offsets(of: 0xFFFC)
    }

    /// The text as it stands and the quote of each of its marks. A mark that's no quote of ours (a
    /// picture's, pasted in) isn't in it.
    var written: (text: String, quotes: [ComposerModel.Snippet]) {
        let storage = textStorage, string = storage.string as NSString
        var units = Array(storage.string.utf16)
        var found: [ComposerModel.Snippet] = []
        for at in string.utf16Offsets(of: 0xFFFC).reversed() {
            if let quote = (storage.attribute(.attachment, at: at, effectiveRange: nil) as? QuoteAttachment)?.quote {
                found.insert(quote, at: 0)
            } else {
                units.remove(at: at)
            }
        }
        return (String(decoding: units, as: UTF16.self), found)
    }

    /// The model's text in the box. With a `caret` it's something you did: around a quote only what
    /// differs is put in, as typing would, a step for Undo with those before it still there, and
    /// Undo and Redo put the caret back too (by themselves they leave the quote selected, and the
    /// next letter took its place).
    func fill(_ words: String, quotes next: [ComposerModel.Snippet], caret: Int?) {
        defer { quotes = next; styleQuotes() }
        guard let caret, !next.isEmpty || !quotes.isEmpty, markedTextRange == nil else {
            text = words
            return
        }
        let old = Array(textStorage.string.utf16), new = Array(words.utf16)
        var start = zip(old, new).prefix { $0 == $1 }.count
        var end = zip(old.dropFirst(start).reversed(), new.dropFirst(start).reversed()).prefix { $0 == $1 }.count
        // Never through the two halves of one letter.
        if start > 0, UTF16.isLeadSurrogate(new[start - 1]) { start -= 1 }
        if end > 0, UTF16.isTrailSurrogate(new[new.count - end]) { end -= 1 }
        let piece = NSMutableAttributedString(string: String(decoding: new[start..<(new.count - end)], as: UTF16.self), attributes: [.font: font ?? AhType.uiFont(.body), .foregroundColor: plainColor])
        let before = new[..<start].count { $0 == 0xFFFC }
        for (i, at) in (piece.string as NSString).utf16Offsets(of: 0xFFFC).enumerated() where before + i < next.count {
            piece.addAttribute(.attachment, value: attachment(next[before + i]), range: NSRange(location: at, length: 1))
        }
        if carets.count > 40 { carets.removeAll() }
        carets[textStorage.string] = selectedRange.location
        carets[words] = caret
        guard let from = position(from: beginningOfDocument, offset: start), let to = position(from: beginningOfDocument, offset: old.count - end), let range = textRange(from: from, to: to),
              (self as any UITextInput).replace?(range, withAttributedText: piece) != nil, text == words else {
            text = words
            return
        }
    }

    /// Where the caret was with each text a quote went in or out of, to have it back with the text.
    private var carets: [String: Int] = [:]
    /// Undo or Redo just ran: the selection the system makes of what came back isn't kept.
    private var cameBack = false

    @objc private func undone(_ note: Notification) {
        guard let manager = undoManager, note.object as? UndoManager === manager, !carets.isEmpty else { return }
        cameBack = true
        placeAfterUndo()
        // The system selects what came back after this too, before the next turn.
        DispatchQueue.main.async { [weak self] in
            self?.placeAfterUndo()
            self?.cameBack = false
        }
    }

    private func placeAfterUndo() {
        guard cameBack, let caret = carets[textStorage.string], selectedRange != NSRange(location: caret, length: 0) else { return }
        selectedRange = NSRange(location: caret, length: 0)
    }

    /// A quote has its line to itself: what's typed or pasted right beside one goes on the line over
    /// or under it. Not while an input method's word is unfinished, nor on the way back by Undo.
    func partQuotes() {
        guard !quotes.isEmpty, markedTextRange == nil, undoManager?.isUndoing != true, undoManager?.isRedoing != true else { return }
        let string = textStorage.string as NSString
        var caret = selectedRange.location
        var breaks: [Int] = []
        for at in string.utf16Offsets(of: 0xFFFC) {
            if at > 0, string.character(at: at - 1) != 10 { breaks.append(at) }
            if at + 1 < string.length, string.character(at: at + 1) != 10 { breaks.append(at + 1) }
        }
        guard !breaks.isEmpty else { return }
        for at in breaks.reversed() {
            guard let place = position(from: beginningOfDocument, offset: at), let range = textRange(from: place, to: place) else { continue }
            replace(range, withText: "\n")
            if at < caret { caret += 1 }
        }
        selectedRange = NSRange(location: caret, length: 0)
    }

    private func attachment(_ quote: ComposerModel.Snippet) -> QuoteAttachment {
        QuoteAttachment(quote, font: QuoteAttachment.font(in: font ?? AhType.uiFont(.body)))
    }

    /// Each mark its own quote, at the size of the words round it; set only where it isn't already.
    private func styleQuotes() {
        guard markedTextRange == nil else { return }
        let storage = textStorage
        let size = QuoteAttachment.font(in: font ?? AhType.uiFont(.body))
        let wrong = zip(marks, quotes).filter { at, quote in
            let have = storage.attribute(.attachment, at: at, effectiveRange: nil) as? QuoteAttachment
            return have?.quote != quote || have?.font != size
        }
        guard !wrong.isEmpty else { return }
        storage.beginEditing()
        for (at, quote) in wrong { storage.addAttribute(.attachment, value: attachment(quote), range: NSRange(location: at, length: 1)) }
        storage.endEditing()
    }

    /// The caret or the selection is elsewhere: a quote marked by Backspace is let go.
    func selectionMoved() {
        placeAfterUndo()
        guard !quotes.isEmpty else { return }
        markedQuote = nil
        setNeedsLayout()
    }

    /// Each card over its character, wherever the text has it now.
    private func layoutQuotes() {
        let places = Array(zip(marks, quotes))
        for (id, card) in quoteCards where !places.contains(where: { $0.1.id == id }) {
            card.removeFromSuperview()
            quoteCards[id] = nil
        }
        guard !places.isEmpty else { return }
        let size = QuoteAttachment.font(in: font ?? AhType.uiFont(.body))
        let selected = selectedRange
        for (at, quote) in places {
            guard let start = position(from: beginningOfDocument, offset: at), let end = position(from: start, offset: 1), let range = textRange(from: start, to: end) else { continue }
            let rect = firstRect(for: range)
            guard !rect.isNull, !rect.isInfinite, rect.height > 0 else { continue }
            let id = quote.id
            let card = quoteCards[id] ?? QuoteCard(onOpen: { [weak self] in
                guard let self, let quote = quotes.first(where: { $0.id == id }) else { return }
                Haptics.tap()
                openQuote?(quote)
            }, onRemove: { [weak self] in self?.removeQuote?(id) })
            if quoteCards[id] == nil {
                quoteCards[id] = card
                addSubview(card)
            }
            let width = max(80, bounds.width - textContainerInset.left - textContainerInset.right - textContainer.lineFragmentPadding * 2)
            let height = QuoteCard.height(quote.quoted, width: width, font: size)
            let frame = CGRect(x: textContainerInset.left + textContainer.lineFragmentPadding, y: rect.minY + QuoteCard.apart, width: width, height: height)
            if card.frame != frame { card.frame = frame }
            card.show(quote, font: size, colors: quoteColors, marked: markedQuote == id || NSLocationInRange(at, selected))
        }
    }

    /// Backspace right under a quote marks it, and again takes it out.
    override func deleteBackward() {
        if markedTextRange == nil, selectedRange.length == 0, !quotes.isEmpty,
           let index = QuotedMessage(text: text, quotes: quotes.map(\.body)).quote(endingAt: selectedRange.location), quotes.indices.contains(index) {
            let quote = quotes[index]
            if markedQuote == quote.id {
                markedQuote = nil
                removeQuote?(quote.id)
            } else {
                markedQuote = quote.id
                setNeedsLayout()
                UIAccessibility.post(notification: .announcement, argument: "\(quote.kind.title) selected. Delete again to remove it.")
            }
            return
        }
        markedQuote = nil
        super.deleteBackward()
    }

    /// What's selected as it would be sent, when a quote is in it: other apps know nothing of its character.
    private var selectedMessage: String? {
        let range = selectedRange
        guard range.length > 0, marks.contains(where: { NSLocationInRange($0, range) }) else { return nil }
        return QuotedMessage(text: text, quotes: quotes.map(\.body)).part(range.location..<NSMaxRange(range)).message
    }

    override func copy(_ sender: Any?) {
        guard let message = selectedMessage else { return super.copy(sender) }
        UIPasteboard.general.string = message
    }

    override func cut(_ sender: Any?) {
        guard let message = selectedMessage, let range = selectedTextRange else { return super.cut(sender) }
        UIPasteboard.general.string = message
        replace(range, withText: "")
    }

    /// The tint on each mention's letters and none elsewhere, set only where it isn't already:
    /// restyling all the text on each keystroke disturbs autocorrect and the predictions.
    func styleMentions() {
        guard markedTextRange == nil else { return }
        let storage = textStorage
        let base = plainColor
        var wanted: [(NSRange, UIColor)] = []
        for m in mentions where NSMaxRange(m.range) <= storage.length {
            wanted.append((NSRange(location: m.range.location, length: 1), .clear))
            wanted.append((NSRange(location: m.range.location + 1, length: m.range.length - 1), mention.words))
        }
        for p in pulls where NSMaxRange(p.range) <= storage.length { wanted.append((p.range, mention.words)) }
        let full = NSRange(location: 0, length: storage.length)
        var stray = false
        storage.enumerateAttribute(.foregroundColor, in: full) { value, range, stop in
            let color = value as? UIColor
            if color != base, !wanted.contains(where: { NSIntersectionRange($0.0, range).length > 0 && $0.1 == color }) {
                stray = true
                stop.pointee = true
            }
        }
        let missing = wanted.contains { range, color in
            (storage.attribute(.foregroundColor, at: range.location, longestEffectiveRange: nil, in: range) as? UIColor) != color
        }
        if stray || missing {
            storage.beginEditing()
            storage.addAttribute(.foregroundColor, value: base, range: full)
            for (range, color) in wanted { storage.addAttribute(.foregroundColor, value: color, range: range) }
            storage.endEditing()
        }
        // The chip's wider sides (`MentionChip.extra`): kerning on its @ and its last letter.
        let extra = MentionChip.extra(font?.pointSize ?? 17)
        var kerns: [Int: CGFloat] = [:]
        for m in mentions where NSMaxRange(m.range) <= storage.length && m.range.length > 1 {
            kerns[m.range.location] = 2 * extra
            kerns[NSMaxRange(m.range) - 1] = extra
        }
        // A pull request's chip has no × to make room before it: the letter before it does.
        for p in pulls where NSMaxRange(p.range) <= storage.length && p.range.length > 1 {
            if p.range.location > 0 { kerns[p.range.location - 1] = max(kerns[p.range.location - 1] ?? 0, extra) }
            kerns[NSMaxRange(p.range) - 1] = extra
        }
        // Two chips with only a space between: it's kerned so they stand apart.
        if let between, between.size == font?.pointSize, between.kern != 0 {
            for space in spacesBetweenChips(in: storage.string as NSString) { kerns[space] = between.kern }
        }
        func kern(at i: Int) -> CGFloat { CGFloat((storage.attribute(.kern, at: i, effectiveRange: nil) as? NSNumber)?.doubleValue ?? 0) }
        var strayKern = false
        storage.enumerateAttribute(.kern, in: full) { value, range, stop in
            guard let k = (value as? NSNumber).map({ CGFloat($0.doubleValue) }), k != 0 else { return }
            if (range.location..<NSMaxRange(range)).contains(where: { kerns[$0] != k }) {
                strayKern = true
                stop.pointee = true
            }
        }
        if strayKern || kerns.contains(where: { kern(at: $0.key) != $0.value }) {
            storage.beginEditing()
            storage.removeAttribute(.kern, range: full)
            for (at, k) in kerns { storage.addAttribute(.kern, value: k, range: NSRange(location: at, length: 1)) }
            storage.endEditing()
        }
        // Room between its lines for the chips on them (`MentionChip.leading`), so a chip doesn't
        // meet the one under it or the caret on the next line. Each paragraph reads the way its
        // first strong letter does (`Bidi`, chips aside): one typed in Hebrew or Arabic is
        // right-aligned as it's written, an English one under it left-aligned.
        let spacing = font.map(MentionChip.leading) ?? 0
        let ns = storage.string as NSString
        let chipRanges = mentions.map(\.range) + pulls.map(\.range)
        let paragraphs = Bidi.paragraphs(storage.string, skipping: chipRanges)
        var styles: [(NSRange, NSParagraphStyle)] = []
        var embeddings: [(NSRange, [NSNumber])] = []
        var caretStyle = Self.paragraphStyle(spacing: spacing, direction: nil)
        let caret = selectedRange.location
        for paragraph in paragraphs {
            let style = Self.paragraphStyle(spacing: spacing, direction: paragraph.direction)
            // The paragraph and the line break that ends it.
            let whole = NSRange(location: paragraph.range.location, length: min(ns.length, NSMaxRange(paragraph.range) + 1) - paragraph.range.location)
            if whole.length > 0 { styles.append((whole, style)) }
            if caret >= paragraph.range.location, caret <= NSMaxRange(paragraph.range) { caretStyle = style }
            // In a right-to-left paragraph a chip reads by itself, in its own words' way (a path
            // from the left, its @ before it): an embedding, so its letters stay the box's own.
            guard paragraph.direction == .rightToLeft else { continue }
            for chip in chipRanges where NSIntersectionRange(chip, paragraph.range).length == chip.length && chip.length > 0 {
                let own = Bidi.firstStrong(ns.substring(with: chip)) ?? .leftToRight
                embeddings.append((chip, ProseText.embedding(own)))
            }
        }
        func same(_ a: NSParagraphStyle?, _ b: NSParagraphStyle) -> Bool {
            a?.lineSpacing == b.lineSpacing && a?.baseWritingDirection == b.baseWritingDirection && a?.alignment == b.alignment
        }
        let restyle = styles.contains { range, style in
            var effective = NSRange()
            let have = storage.attribute(.paragraphStyle, at: range.location, longestEffectiveRange: &effective, in: range) as? NSParagraphStyle
            return !same(have, style) || NSMaxRange(effective) < NSMaxRange(range)
        }
        if restyle {
            storage.beginEditing()
            for (range, style) in styles { storage.addAttribute(.paragraphStyle, value: style, range: range) }
            storage.endEditing()
        }
        var strayDirection = false
        storage.enumerateAttribute(.writingDirection, in: full) { value, range, stop in
            guard let value = value as? [NSNumber] else { return }
            if !embeddings.contains(where: { NSEqualRanges($0.0, range) && $0.1 == value }) {
                strayDirection = true
                stop.pointee = true
            }
        }
        let missingDirection = embeddings.contains { range, value in
            var effective = NSRange()
            return (storage.attribute(.writingDirection, at: range.location, longestEffectiveRange: &effective, in: range) as? [NSNumber]) != value || !NSEqualRanges(effective, range)
        }
        if strayDirection || missingDirection {
            storage.beginEditing()
            storage.removeAttribute(.writingDirection, range: full)
            for (range, value) in embeddings { storage.addAttribute(.writingDirection, value: value, range: range) }
            storage.endEditing()
        }
        // What's typed next is plain text, also right after a chip.
        typingAttributes[.foregroundColor] = base
        typingAttributes[.kern] = nil
        typingAttributes[.writingDirection] = nil
        typingAttributes[.paragraphStyle] = caretStyle
    }

    /// A paragraph of the box: its chips' room between lines, and its words' direction (nil: the
    /// app's own, as an empty paragraph, its placeholder or its caret, keeps).
    static func paragraphStyle(spacing: CGFloat, direction: TextDirection?) -> NSParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = spacing
        // `.natural` alignment follows the app's language, not the words: say both outright.
        switch direction {
        case .rightToLeft?:
            style.baseWritingDirection = .rightToLeft
            style.alignment = .right
        case .leftToRight?:
            style.baseWritingDirection = .leftToRight
            style.alignment = .left
        case nil:
            break
        }
        return style
    }

    private func layoutChips() {
        // The text moves without its words changing: + and Send take room at its sides
        // (`textContainerInset`), and TextKit 2 places lines it hasn't laid out yet from an
        // estimate, then moves everything under them once it does (a long message, scrolled).
        // The chips stayed where the words had been, a line over or under them (2026-12-18, on
        // a phone, twice). So each pass asks where every chip's ends are now, a few rects, and
        // lays them out again when one of them moved, whatever moved it.
        let key = ChipsKey(text: text ?? "", width: bounds.width, size: font?.pointSize ?? 0, inset: textContainerInset, height: contentSize.height, ends: chipEnds())
        if let done = chipsFor, done == key { return }
        chipsFor = key
        chips.forEach { $0.removeFromSuperview() }
        chips = []
        // Where the words really are, not the estimate: a box's message is short.
        if !mentions.isEmpty || !pulls.isEmpty, let manager = textLayoutManager {
            manager.ensureLayout(for: manager.documentRange)
        }
        let size = font?.pointSize ?? 17
        let symbolSize = max(9, size * 0.55)
        let symbol = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: symbolSize, weight: .semibold))
        var boxes: [Int: (first: CGRect, last: CGRect)] = [:]
        for mention in mentions {
            guard NSMaxRange(mention.range) <= (text as NSString).length,
                  let start = position(from: beginningOfDocument, offset: mention.range.location),
                  let at = position(from: start, offset: 1),
                  let sign = textRange(from: start, to: at) else { continue }
            let mark = firstRect(for: sign)
            guard !mark.isNull, !mark.isInfinite else { continue }
            let lines = chipLines(mention.range)
            // The × keeps the chip's room on both sides, as the name's last letter has it: set
            // back from the name's first letter (its ink starts a side bearing, about 0.08 of the
            // size, past the @ and its kerning), and the chip's edge as far again before it. The
            // ×'s strokes are about 0.82 of its point size across (measured off a phone).
            let side = MentionChip.side(size)
            let half = symbolSize * 0.41
            let nameStart = caretRect(for: at).minX
            let x = nameStart + size * 0.08 - side - half
            let lastInk = inkEnd(at: NSMaxRange(mention.range) - 1, size: size)
            var first: CGRect?
            for (i, line) in lines.enumerated() {
                let box = chipBox(line, from: i == 0 ? x - half : nil, to: i == lines.count - 1 ? lastInk : nil)
                if i == 0 { first = box }
                boxes[mention.range.location] = (first ?? box, box)
                // Behind the text.
                let chip = MentionChip.view(box, fill: self.mention.fill, edge: self.mention.edge)
                insertSubview(chip, at: 0)
                chips.append(chip)
                // Over it: the name opens the file; held, it drags to another place in the text.
                let open = ChipButton(type: .custom, primaryAction: UIAction { [weak self] _ in self?.openMention?(mention) })
                open.mention = mention
                open.frame = box.union(line)
                open.accessibilityLabel = "Open \(mention.path)"
                let hold = UILongPressGestureRecognizer(target: self, action: #selector(dragChip(_:)))
                hold.minimumPressDuration = 0.25
                open.addGestureRecognizer(hold)
                addSubview(open)
                chips.append(open)
            }
            // The × in the @'s place takes it out, on the chip's middle.
            guard let first else { continue }
            let remove = UIButton(type: .custom, primaryAction: UIAction { [weak self] _ in self?.removeMention?(mention) })
            remove.frame = CGRect(x: x - mark.width / 2 - 4, y: first.minY, width: mark.width + 8, height: first.height)
            remove.setImage(symbol, for: .normal)
            remove.tintColor = self.mention.words.withAlphaComponent(0.8)
            remove.accessibilityLabel = "Remove \(mention.path)"
            addSubview(remove)
            chips.append(remove)
        }
        for link in pulls {
            guard NSMaxRange(link.range) <= (text as NSString).length else { continue }
            let lines = chipLines(link.range)
            let firstInk = position(from: beginningOfDocument, offset: link.range.location).map { caretRect(for: $0).minX + MentionChip.bearing(size) }
            let lastInk = inkEnd(at: NSMaxRange(link.range) - 1, size: size)
            for (i, line) in lines.enumerated() {
                let box = chipBox(line, from: i == 0 ? firstInk : nil, to: i == lines.count - 1 ? lastInk : nil)
                let chip = MentionChip.view(box, fill: self.mention.fill, edge: self.mention.edge)
                insertSubview(chip, at: 0)
                chips.append(chip)
                let open = ChipButton(type: .custom, primaryAction: UIAction { [weak self] _ in self?.openPull?(link) })
                open.frame = box.union(line)
                open.accessibilityLabel = "Open \(link.pull.label) in Review"
                addSubview(open)
                chips.append(open)
            }
        }
        standChipsApart(boxes, size: size)
    }

    /// Where each chip's first and last letters are, as the text system has them now.
    private func chipEnds() -> [CGPoint] {
        let length = (text as NSString).length
        let ranges = (mentions.map(\.range) + pulls.map(\.range)).filter { $0.length > 0 && NSMaxRange($0) <= length }
        return ranges.flatMap { range in
            [range.location, NSMaxRange(range) - 1].compactMap { offset in
                position(from: beginningOfDocument, offset: offset).map { caretRect(for: $0).origin }
            }
        }
    }

    /// Where a letter's ink ends, short of its kerning: where it starts, as wide as it is.
    private func inkEnd(at offset: Int, size: CGFloat) -> CGFloat? {
        position(from: beginningOfDocument, offset: offset).map { start in
            caretRect(for: start).minX + ((text as NSString).substring(with: NSRange(location: offset, length: 1)) as NSString).size(withAttributes: [.font: font ?? UIFont.systemFont(ofSize: size)]).width - MentionChip.bearing(size)
        }
    }

    /// Each space with a chip's last letter before it and another chip's @ after it.
    private func spacesBetweenChips(in text: NSString) -> [Int] {
        let sorted = mentions.filter { NSMaxRange($0.range) <= text.length }.sorted { $0.range.location < $1.range.location }
        return zip(sorted, sorted.dropFirst()).compactMap { a, b in
            let space = b.range.location - 1
            return space == NSMaxRange(a.range) && text.character(at: space) == 0x20 ? space : nil
        }
    }

    /// Chips side by side each reach into the space between them (the room at their sides, the
    /// × before the name), so their boxes meet. That space is kerned for `MentionChip.gap`
    /// between them, from two that are on one line: kerning it moves the second box and nothing
    /// in the first, so once measured it's right, and it's the same for any two at this size.
    private func standChipsApart(_ boxes: [Int: (first: CGRect, last: CGRect)], size: CGFloat) {
        let ns = textStorage.string as NSString
        for space in spacesBetweenChips(in: ns) {
            guard let a = mentions.first(where: { NSMaxRange($0.range) == space }),
                  let left = boxes[a.range.location]?.last, let right = boxes[space + 1]?.first,
                  abs(left.midY - right.midY) < 1 else { continue }
            let kern = CGFloat((textStorage.attribute(.kern, at: space, effectiveRange: nil) as? NSNumber)?.doubleValue ?? 0)
            let wanted = max(0, kern + MentionChip.gap(size) - (right.minX - left.maxX))
            if abs(wanted - kern) > 0.25 {
                between = (size, wanted)
                styleMentions()
                chipsFor = nil
                setNeedsLayout()
            }
            return
        }
    }

    /// A chip's box on one line: from the ×'s strokes (`from`, on the line the mention starts
    /// on) to the last letter's ink (`to`, on the line it ends on), with the composer's wider
    /// sides (`MentionChip.side`).
    private func chipBox(_ line: CGRect, from left: CGFloat?, to right: CGFloat?) -> CGRect {
        guard let font else { return line.insetBy(dx: -2, dy: 0) }
        return MentionChip.box(baseline: MentionChip.baseline(line, font: font, leading: MentionChip.leading(font)), left: left ?? line.minX, right: right ?? line.maxX, font: font)
    }

    private final class ChipButton: UIButton {
        var mention: Mention?
    }

    /// Held, a chip lifts: its copy follows the finger and a caret shows where it would land
    /// (the text's own nearest place); let go, it moves there.
    @objc private func dragChip(_ hold: UILongPressGestureRecognizer) {
        let point = hold.location(in: self)
        switch hold.state {
        case .began:
            guard let mention = (hold.view as? ChipButton)?.mention else { return }
            let ghost = UILabel()
            ghost.text = " \((text as NSString).substring(with: mention.range)) "
            ghost.font = font
            ghost.textColor = self.mention.words
            ghost.backgroundColor = UIColor.systemBackground.withAlphaComponent(0.95)
            ghost.layer.cornerRadius = 6
            ghost.layer.cornerCurve = .continuous
            ghost.layer.borderWidth = 1
            ghost.layer.borderColor = self.mention.edge.cgColor
            ghost.layer.masksToBounds = true
            ghost.sizeToFit()
            ghost.isUserInteractionEnabled = false
            let caret = UIView()
            caret.backgroundColor = self.mention.words
            caret.layer.cornerRadius = 1
            caret.isHidden = true
            addSubview(caret)
            addSubview(ghost)
            chipDrag = (mention, ghost, caret, nil)
            UISelectionFeedbackGenerator().selectionChanged()
            follow(point)
        case .changed:
            follow(point)
        case .ended:
            if let drag = chipDrag, let to = drag.to { moveMention?(drag.mention, to) }
            endDrag()
        default:
            endDrag()
        }
    }

    private func follow(_ point: CGPoint) {
        guard var drag = chipDrag else { return }
        // Over the finger, where it can be seen.
        drag.ghost.center = CGPoint(x: point.x, y: point.y - drag.ghost.bounds.height)
        if let position = closestPosition(to: point) {
            let rect = caretRect(for: position)
            drag.caret.frame = CGRect(x: rect.minX - 1, y: rect.minY, width: 2, height: rect.height)
            drag.caret.isHidden = false
            drag.to = offset(from: beginningOfDocument, to: position)
        }
        chipDrag = drag
    }

    private func endDrag() {
        chipDrag?.ghost.removeFromSuperview()
        chipDrag?.caret.removeFromSuperview()
        chipDrag = nil
    }

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        placeholderLabel.font = AhType.uiFont(.body)
        placeholderLabel.adjustsFontForContentSizeCategory = true
        placeholderLabel.numberOfLines = 1
        placeholderLabel.isAccessibilityElement = false
        addSubview(placeholderLabel)
        NotificationCenter.default.addObserver(self, selector: #selector(textChanged), name: UITextView.textDidChangeNotification, object: self)
        // Any edit can move a chip's letters: its words, or only how they're laid out (a
        // paragraph's room, kerning), which leaves the box as tall as it was and asks for no
        // layout pass by itself. The next pass sees where the chips' letters are now.
        NotificationCenter.default.addObserver(self, selector: #selector(storageEdited), name: NSTextStorage.didProcessEditingNotification, object: textStorage)
        NotificationCenter.default.addObserver(self, selector: #selector(undone), name: .NSUndoManagerDidUndoChange, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(undone), name: .NSUndoManagerDidRedoChange, object: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        // Every line laid out, not only those in sight: UIKit takes the others for 20 points high where
        // they're drawn 26, held a long message for shorter than it is, and wouldn't scroll to the line
        // being typed. Up to a hundred lines, about 4 ms a key; past that, and in a note, it's as UIKit has it.
        if sizesAsBox, textStorage.length <= 10_000, let manager = textLayoutManager,
           textStorage.string.utf8.count(where: { $0 == 10 }) < 100 {
            manager.ensureLayout(for: manager.documentRange)
        }
        super.layoutSubviews()
        if sizesAsBox {
            // The box grows a line after the text does, and the caret's scroll from the line before
            // stayed, cutting off the first line; once it all fits, it sits at the top. Only when
            // there's nothing to scroll: within a fraction of a point of fitting, UIKit scrolls the
            // caret into view, this put it back, and the two could take turns without end.
            centreShortLine()
            if contentSize.height <= bounds.height, contentOffset.y != -adjustedContentInset.top {
                contentOffset.y = -adjustedContentInset.top
            }
            fadeEdges()
        }
        layoutChips()
        layoutQuotes()
        placeholderLabel.frame = CGRect(x: textContainerInset.left + 5, y: textContainerInset.top, width: bounds.width - textContainerInset.left - textContainerInset.right - 10, height: placeholderLabel.font.lineHeight)
        // Hints drop from the end, whole, rather than end mid-word in an ellipsis. Fitted again
        // only when the hint, its room or its type size changes: this runs on every scroll.
        let font = placeholderLabel.font ?? AhType.uiFont(.body)
        let fit = PlaceholderFit(placeholder: placeholder, width: placeholderLabel.frame.width, size: font.pointSize)
        if fit != placeholderFit {
            placeholderFit = fit
            placeholderLabel.text = ComposerModel.fitting(placeholder, width: fit.width) { ($0 as NSString).size(withAttributes: [.font: font]).width }
        }
        placeholderLabel.isHidden = hasText
    }

    /// The room above and below the text, and the least the field stands.
    static let verticalInset: CGFloat = 6
    static let leastHeight: CGFloat = 32

    /// A line shorter than the field's least height sits in its middle: at the top, in a
    /// small text size it rode high in the box, and + and Send low beside it. Worked out
    /// from the laid-out height and the font alone, so it settles in one more pass and
    /// never feeds back into how tall the field is asked to be.
    private func centreShortLine() {
        let line = ceil(font?.lineHeight ?? 20) + Self.verticalInset * 2
        let spare = bounds.height <= Self.leastHeight + 0.5 ? max(0, bounds.height - line) / 2 : 0
        let wanted = Self.verticalInset + (spare * 2).rounded() / 2
        guard abs(textContainerInset.top - wanted) > 0.01 else { return }
        textContainerInset.top = wanted
        textContainerInset.bottom = wanted
    }

    /// A message longer than the box fades out at whichever edge has more beyond it, rather
    /// than cut a line in half there. (Laid out on every scroll, so it follows along.)
    private func fadeEdges() {
        guard contentSize.height > bounds.height + 1 else {
            if layer.mask != nil { layer.mask = nil }
            return
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if layer.mask == nil { layer.mask = fade }
        fade.frame = bounds
        let edge = min(14 / max(bounds.height, 1), 0.3)
        let above = contentOffset.y > -adjustedContentInset.top + 0.5
        let below = contentOffset.y + bounds.height < contentSize.height + adjustedContentInset.bottom - 0.5
        let solid = UIColor.black.cgColor, clear = UIColor.clear.cgColor
        fade.colors = [above ? clear : solid, solid, solid, below ? clear : solid]
        fade.locations = [0, NSNumber(value: edge), NSNumber(value: 1 - edge), 1]
        CATransaction.commit()
    }

    override var text: String! {
        didSet { placeholderLabel.isHidden = !(text ?? "").isEmpty }
    }

    @objc private func textChanged() { placeholderLabel.isHidden = !text.isEmpty }

    @objc private func storageEdited() { if !mentions.isEmpty || !pulls.isEmpty || !quotes.isEmpty { setNeedsLayout() } }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        // Composing with an input method (Japanese, Pinyin): Return picks the candidate, the
        // arrows move through them. All of it is the input method's, not a send or a recall.
        if markedTextRange != nil {
            super.pressesBegan(presses, with: event)
            return
        }
        var unhandled = Set<UIPress>()
        for press in presses {
            guard let key = press.key else {
                unhandled.insert(press)
                continue
            }
            let keyPress = KeyPress(key)
            isHardwareReturn = keyPress.key == "Enter"
            if !keyPress.isModifierOnly, coordinator?.handle(keyPress, in: self) == true { continue }
            unhandled.insert(press)
        }
        if !unhandled.isEmpty { super.pressesBegan(unhandled, with: event) }
        isHardwareReturn = false
    }

    /// A new size for the box's words and its placeholder (the app's text size), measured again.
    func setFont(_ font: UIFont) {
        self.font = font
        placeholderLabel.font = font
        styleQuotes()
        invalidateIntrinsicContentSize()
        setNeedsLayout()
    }

    /// What the box takes besides text: the types a paste (or a drop on the text) may bring.
    static let pastedTypes = [UTType.plainText, .utf8PlainText, .text, .url, .image, .audiovisualContent, .content, .archive].map(\.identifier)

    /// The box attaches pasted media (a shell's first command on New session takes none).
    var takesMedia = true

    /// Media with no text beside it: a screenshot copied on the iPad, or on a Mac nearby, a
    /// video or a recording, a PDF or another file. Told by its types, so any kind counts:
    /// the pasteboard's own image list left some out (a photo's HEIC), and those pasted as
    /// nothing. A link is text (it pastes as itself).
    static func isMedia(_ provider: NSItemProvider) -> Bool { isMedia(types: provider.registeredTypeIdentifiers) }

    static func isMedia(types identifiers: [String]) -> Bool {
        #if targetEnvironment(macCatalyst)
        if isFile(types: identifiers) { return true }
        #endif
        let types = identifiers.compactMap(UTType.init)
        return !types.contains { $0.conforms(to: .text) } && types.contains { ($0.conforms(to: .content) || $0.conforms(to: .archive)) && !$0.conforms(to: .url) }
    }

    /// A file copied in Finder (⌘C): its URL, with its name beside it as text and its icon as
    /// a picture. On the Mac it pastes as the file, as dropping it does, not as its name.
    static func isFile(types identifiers: [String]) -> Bool {
        identifiers.contains(UTType.fileURL.identifier)
    }

    /// A pasted item, for a `UITextPasteDelegate`: media goes to the owner to attach, the rest
    /// pastes as it would.
    static func paste(_ item: any UITextPasteItem, to owner: any ComposerTextViewOwner, takesMedia: Bool = true) {
        guard takesMedia, isMedia(item.itemProvider) else {
            item.setDefaultResult()
            return
        }
        owner.pasteMedia([item.itemProvider])
        item.setNoResult()
    }

    /// By the pasteboard's types alone: asked whenever a menu is checked, and reading what's
    /// on the pasteboard would ask the person to allow the paste each time.
    private var pastesMedia: Bool {
        let board = UIPasteboard.general
        return takesMedia && board.numberOfItems > 0 && Self.isMedia(types: board.types)
    }

    override func paste(_ sender: Any?) {
        if pastesMedia {
            coordinator?.pasteMedia(UIPasteboard.general.itemProviders)
            return
        }
        if let pasted = UIPasteboard.general.string, coordinator?.pasteLargeText(pasted) == true {
            return
        }
        super.paste(sender)
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)) && pastesMedia { return true }
        return super.canPerformAction(action, withSender: sender)
    }

    /// A box's height for its text at the width offered: its lines, at least one, at most
    /// eight, and no more than `maxHeight`. `kept` holds the answers so far, by text and width.
    struct Measure: Hashable {
        let text: String
        let lines: CGFloat
        let line: CGFloat
        /// What its quotes say: as tall as their cards.
        var quotes: [String] = []
    }

    func fitting(_ proposal: ProposedViewSize, maxHeight: CGFloat, kept: inout [Measure: CGFloat]) -> CGSize {
        let width = proposal.width ?? (bounds.width > 0 ? bounds.width : 320)
        let line = font?.lineHeight ?? 20
        // Measured from the text itself: the view's own answer came from its last layout, so a
        // box emptied after a long message stayed that tall around a word.
        let inset = textContainerInset
        let lines = width - inset.left - inset.right - textContainer.lineFragmentPadding * 2
        // SwiftUI asks several times a pass, at the same few widths: each answer is kept until
        // the text, the width or the type size changes.
        let key = Measure(text: text ?? "", lines: lines, line: line, quotes: quotes.map(\.quoted))
        let cap = max(Self.leastHeight, maxHeight)
        if let known = kept[key] { return CGSize(width: width, height: min(known, cap)) }
        let text = attributedText ?? NSAttributedString()
        var height = text.boundingRect(with: CGSize(width: max(lines, 1), height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil).height
        // A new line just begun counts before anything is typed on it.
        if text.string.hasSuffix("\n") { height += line }
        // Only measured here, nothing set: SwiftUI asks at several widths in one pass, and an
        // inset changed from inside the measuring (to centre a short line) changed between
        // them, each change asking for another pass. The window never drew again. The line
        // is centred where the view is laid out (`centreShortLine`).
        height = ceil(max(height, line)) + Self.verticalInset * 2
        let fitted = min(max(height, Self.leastHeight), line * 8 + 12)
        if kept.count > 8 { kept.removeAll(keepingCapacity: true) }
        kept[key] = fitted
        return CGSize(width: width, height: min(fitted, cap))
    }
}

private extension NSString {
    /// Where a UTF-16 unit is, each time.
    func utf16Offsets(of unit: unichar) -> [Int] { (0..<length).filter { character(at: $0) == unit } }
}

/// Whether a hardware keyboard is attached: hints name keys only when there are keys.

/// Queued follow-ups above the composer (`apps/server/web/QueueTray.tsx`): Send now, Edit, Cancel,
/// drag to reorder; and our own just-queued messages until the host lists them. Above them, what
/// was typed in and never seen to arrive: Send Again, Edit, Let Go.
struct QueueTrayView: View {
    @Bindable var queue: QueueModel
    let composer: ComposerModel
    var working = false
    /// Held behind the agent's folder-trust prompt: nothing goes in, or can be steered in, until it's answered.
    var held = false
    /// Why the queue isn't going in now, and since when (`queueHeld`): what its line says.
    var hold: SessionDTO.QueueHeld?
    var hardwareKeyboard = false
    /// Only its line: how many, and what goes next.
    var folded = false
    /// The most the whole tray may take, its line included: past it, the list scrolls inside the
    /// tray. Less than `leastOpen` and only the line shows (a phone on its side, the keyboard up).
    var maxHeight: CGFloat = .infinity
    var toggleFold: () -> Void = {}
    /// The whole queue in the session's Queue panel, to read and arrange it there.
    var showInPanel: (() -> Void)?
    /// Its terminal, for a prompt no card shows (`answer_in_terminal`).
    var showTerminal: (() -> Void)?
    /// Words for the session's notices.
    var tell: (String) -> Void = { _ in }
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The list's own height, the line's and the "more" row's, as laid out: the list's scroll view
    /// is no taller than its content or than what the tray's budget leaves it. None of them depends
    /// on the budget, so measuring them can't feed back.
    @State private var listHeight: CGFloat = 0
    @State private var lineHeight: CGFloat = 52
    @State private var moreHeight: CGFloat = 0
    /// A row, about: the least room worth opening the list for, and its height before it's measured.
    @ScaledMetric(relativeTo: .callout) private var rowHeight: CGFloat = 48
    /// Less budget than this and the tray keeps to its line.
    static let leastOpen: CGFloat = 110
    /// How the queue folds and opens; the conversation above it moves in the same.
    static let motion = Animation.snappy(duration: 0.25)
    private var expanded: Bool { queue.expanded }
    /// Nothing queued, only what never went in: the line says that instead of what's next.
    private var onlyUnsent: Bool { queue.onlyUnsent }
    /// Nothing of yours, only what other sessions sent: the line says that.
    private var onlyTheirs: Bool { queue.onlyTheirs && queue.pendingRows.isEmpty && queue.unsent.isEmpty }
    /// What the line counts: what's queued, else what never went in.
    private var lineCount: Int { onlyUnsent ? queue.unsent.count : queue.items.count + queue.pendingRows.count }
    private var lineTitle: String {
        if onlyUnsent { return QueueUnconfirmed.title }
        guard onlyTheirs else { return "Up next" }
        if queue.items.allSatisfy({ $0.from?.isAh == true }) { return "From Agent House" }
        guard queue.items.allSatisfy({ $0.from?.isUnknown == true }) else { return "From other sessions" }
        // One unknown sender waiting, claiming one name: the line says it, doubt and all.
        let headings = Set(queue.items.compactMap { $0.from?.heading })
        return headings.count == 1 ? headings.first! : MessageFrom.senderUnknown
    }
    /// That one claimed name, where the line's title is one: shown with its doubt uncut,
    /// the name giving way (`ClaimedSenderLine`); `lineTitle` stays what's spoken.
    private var lineClaimed: String? {
        guard onlyTheirs, !queue.items.isEmpty,
              queue.items.allSatisfy({ $0.from?.isUnknown == true }) else { return nil }
        let names = Set(queue.items.compactMap { $0.from?.claimedName })
        return names.count == 1 && queue.items.allSatisfy({ $0.from?.claimedName != nil }) ? names.first : nil
    }

    /// What's next stays in view; the rest fold into a row that says how many. Five long
    /// messages took half the screen over the conversation they were waiting on.
    private static let shownFolded = 2

    var body: some View {
        if !queue.isEmpty {
            // Folded, or no room to open: only the line, which says what goes next.
            let shut = folded || maxHeight < Self.leastOpen
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    // The line folds the queue, and opens it again.
                    Button(action: toggleFold) {
                        HStack(spacing: 8) {
                            Image(systemName: "text.line.first.and.arrowtriangle.forward").foregroundStyle(theme.accent)
                            VStack(alignment: .leading, spacing: 0) {
                                HStack(spacing: 5) {
                                    // The count rolls as messages join and leave, as the tray already moves.
                                    // A claimed name gives way; its doubt and the count stand whole.
                                    if let claimed = lineClaimed {
                                        ClaimedSenderLine(name: claimed, nameFont: .ah(.footnote).weight(.semibold), nameColor: theme.text,
                                                          doubtFont: .ah(.footnote), doubtColor: theme.muted, count: lineCount)
                                    } else {
                                        Text("\(lineTitle) · \(lineCount)").font(.ah(.footnote).weight(.semibold))
                                            .contentTransition(.numericText(value: Double(lineCount)))
                                    }
                                    Image(systemName: "chevron.down")
                                        .font(.ah(.caption2).weight(.bold))
                                        .foregroundStyle(theme.faint)
                                        .rotationEffect(.degrees(shut ? -90 : 0))
                                }
                                // Folded, it still says what goes next. A claimed sender there
                                // keeps its doubt whole, as in the title over it.
                                if shut, queue.added == nil, let claimed = queue.items.first?.from?.claimedName {
                                    ClaimedSenderLine(name: claimed, nameFont: .ah(.caption2), nameColor: theme.muted,
                                                      doubtFont: .ah(.caption2), doubtColor: theme.muted)
                                } else {
                                    Text(lineDetail(shut: shut))
                                        .font(.ah(.caption2)).foregroundStyle(theme.muted)
                                        // What to do about one that may have arrived is read whole.
                                        .lineLimit(onlyUnsent && !shut ? nil : 1)
                                        .fixedSize(horizontal: false, vertical: onlyUnsent && !shut)
                                        .multilineTextAlignment(.leading)
                                }
                            }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(lineTitle), \(lineCount)\(onlyUnsent || onlyTheirs ? "" : " queued")")
                    // What its second line says, too: what goes next, or what the queue waits for.
                    .accessibilityValue("\(shut ? "Folded" : "Open"), \(lineDetail(shut: shut))")
                    .accessibilityHint(shut ? "Shows the queued messages" : "Folds the queue to one line")
                    Spacer()
                    if let showInPanel {
                        Button(action: showInPanel) {
                            Image(systemName: "list.bullet.rectangle")
                                .font(.ah(.callout))
                                .foregroundStyle(theme.muted)
                                .frame(width: 34, height: 30)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.ahPress)
                        .accessibilityLabel("Show the queue in a panel")
                    }
                    if !held, let first = queue.items.first, !queue.sending.contains(first.id) {
                        Button {
                            Haptics.threshold()
                            Task { await queue.steer(first) }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "bolt.fill")
                                // One name for it wherever it is: the rows, the menus and the panel say Send Now.
                                Text("Send Now")
                                if hardwareKeyboard { Text("↵").foregroundStyle(theme.accent.opacity(0.7)) }
                            }
                            .font(.ah(.caption).weight(.semibold))
                        }
                        // The accent's tint, not its fill: Queue below is the one filled pink
                        // control, and two of them side by side asked for the same glance.
                        .buttonStyle(.bordered)
                        .tint(theme.accent)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                        .accessibilityHint("Stops the current turn and sends the first queued message now")
                    }
                }
                .padding(.horizontal, 12)
                .padding(.top, 10)
                .padding(.bottom, 6)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { lineHeight = $0 }
                if !shut {
                    let folds = queue.items.count > Self.shownFolded + 1
                    let shown = Array(queue.items.enumerated().prefix(folds && !expanded ? Self.shownFolded : queue.items.count))
                    // The list, with what's still uploading and any error, scrolls inside the tray's
                    // budget; the line above and the "more" row below stay put.
                    let room = max(0, maxHeight - lineHeight - (folds ? moreHeight : 0) - 4)
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(queue.unsent) { unsentRow($0) }
                            rows(shown)
                            ForEach(queue.pendingRows) { pending in
                                HStack(spacing: 10) {
                                    ProgressView().controlSize(.mini).frame(width: 20)
                                    Text(Uploads.summary(pending.text)).font(.ah(.callout)).foregroundStyle(theme.muted).lineLimit(1)
                                    Spacer()
                                    // Queued before its attachments were up: how far they've got.
                                    if let fraction = composer.outbox.progress(pending) {
                                        Text(fraction >= 0.995 ? "Finishing the upload" : "Uploading \(Int((fraction * 100).rounded()))%").font(.ah(.caption2)).monospacedDigit().foregroundStyle(theme.faint)
                                            .contentTransition(.numericText())
                                    }
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                            }
                            if let error = queue.error {
                                HStack(alignment: .firstTextBaseline) {
                                    Label(error, systemImage: "exclamationmark.triangle.fill").font(.ah(.caption)).foregroundStyle(theme.danger)
                                    // Its agent exited (agent_gone): start it again; what's queued goes in once it's back.
                                    if queue.offersResume {
                                        Spacer(minLength: 8)
                                        Button("Resume") { Task { if let said = await queue.resumeAgent() { tell(said) } } }
                                            .font(.ah(.caption).weight(.semibold))
                                            .accessibilityHint("Starts its agent again on this conversation; what's queued goes in once it's back")
                                    }
                                    // A prompt no card shows: it is in its terminal, and this is the way there.
                                    if queue.offersTerminal, let showTerminal {
                                        Spacer(minLength: 8)
                                        Button("Show Terminal", action: showTerminal)
                                            .font(.ah(.caption).weight(.semibold))
                                            .accessibilityHint("Shows its terminal, where the prompt it asks is")
                                    }
                                }
                                .padding(.horizontal, 12).padding(.bottom, 8)
                            }
                        }
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 }
                    }
                    .scrollBounceBehavior(.basedOnSize)
                    .scrollIndicators(listHeight > room ? .automatic : .hidden)
                    .frame(height: min(listHeight > 0 ? listHeight : rowHeight * CGFloat(queue.unsent.count + shown.count + queue.pendingRows.count), room))
                    if folds {
                        Button {
                            withAnimation(reduceMotion ? nil : Self.motion) { queue.expanded.toggle() }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "chevron.down")
                                    .font(.ah(.caption2).weight(.bold))
                                    .rotationEffect(.degrees(expanded ? 180 : 0))
                                Text(expanded ? "Show less" : "\(queue.items.count - Self.shownFolded) more")
                                    .font(.ah(.caption).weight(.semibold))
                                Spacer()
                            }
                            .foregroundStyle(theme.muted)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 32)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(expanded ? "Show fewer queued messages" : "Show \(queue.items.count - Self.shownFolded) more queued messages")
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { moreHeight = $0 }
                    }
                }
            }
            .padding(.bottom, 4)
            // The composer's glass, warmed with the accent: these are yours, waiting their turn.
            .ahGlass(tint: theme.accent.opacity(0.06), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            // Folding and unfolding, the rows fade inside the tray as it closes onto the box or
            // grows out of it: unclipped, they went with the line above as it moved, over the
            // box and below it.
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: queue.items.map(\.id))
            .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: queue.unsent.map(\.id))
            .animation(reduceMotion ? nil : .snappy(duration: 0.25), value: queue.sending)
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Queued messages")
            .accessibilityIdentifier("queue-tray")
        }
    }

    private func rows(_ items: [(offset: Int, element: QueueItem)]) -> some View {
        ForEach(items, id: \.element.id) { index, item in
            Group {
                // Another session's keeps its place in the queue, and its own look.
                if item.from != nil { theirRow(index: index, item: item) } else { row(index: index, item: item) }
            }
                .transition(.comes(.asymmetric(insertion: .move(edge: .bottom).combined(with: .opacity), removal: .scale(scale: 0.9).combined(with: .opacity))))
        }
    }

    /// What a row's buttons show. Each takes steady taps only: the rows stand on the message box, so one that joins
    /// or leaves the queue moves the others, and a finger on its way to Remove met the next message's.
    private func queueGlyph(_ symbol: String) -> some View {
        Image(systemName: symbol).frame(width: 34, height: 34).contentShape(Rectangle())
    }

    /// The line's second line: folded, what goes next; open, when it goes. (One expression of
    /// nested choices here took Xcode's type checker past its limit on CI.)
    private func lineDetail(shut: Bool) -> String {
        if onlyUnsent {
            if shut { return queue.unsent.first.map { Uploads.summary($0.text) } ?? "" }
            return QueueUnconfirmed.line
        }
        if shut {
            // Your newest, a moment, though others go before it: it isn't in the conversation yet.
            if let added = queue.added { return (lineCount > 1 ? "Queued: " : "") + Uploads.summary(added) }
            guard let next = queue.items.first else { return "" }
            return next.from == nil ? Uploads.summary(next.text) : theirLine(next)
        }
        // The host says what it waits for (`queueHeld`); an older one, the turn.
        if let hold { return QueueHold.line(hold, theirs: onlyTheirs) }
        if onlyTheirs { return working ? "Sent when this turn ends" : "Sending…" }
        if held { return "Sent once you answer above" }
        return working ? "Sent one by one when this turn ends" : "Sending…"
    }

    /// "Chips padding finished its turn": whom a row of theirs is from.
    private func theirLine(_ item: QueueItem) -> String {
        guard let from = item.from else { return Uploads.summary(item.text) }
        return from.heading
    }

    /// What another session sent, or the host about one, in its place in the queue: whom it's from
    /// and its line. Send Now or Remove; never Edit or a move of its own (yours move past it).
    private func theirRow(index: Int, item: QueueItem) -> some View {
        HStack(spacing: 10) {
            Text("\(index + 1)")
                .font(.ah(.caption2).weight(.bold).monospacedDigit())
                .foregroundStyle(theme.accent)
                .frame(width: 20, height: 20)
                .background(theme.accent.opacity(0.12), in: Circle())
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    FromMark(from: item.from, size: 14)
                    if let claimed = item.from?.claimedName {
                        ClaimedSenderLine(name: claimed, nameFont: .ah(.caption).weight(.semibold), nameColor: theme.accent,
                                          doubtFont: .ah(.caption), doubtColor: theme.muted)
                    } else {
                        Text(theirLine(item)).font(.ah(.caption).weight(.semibold)).foregroundStyle(theme.accent).lineLimit(1)
                    }
                }
                Text(item.from?.peek(item.text) ?? item.text).font(.ah(.callout)).foregroundStyle(theme.muted).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if queue.sending.contains(item.id) {
                ProgressView().controlSize(.small)
            } else {
                HStack(spacing: 10) {
                    if !held {
                        Button { Haptics.threshold(); Task { await queue.steer(item) } } label: { queueGlyph("bolt") }
                            .accessibilityLabel("Send Now")
                            .accessibilityHint("Stops the current turn and sends it now")
                            .takesSteadyTaps()
                    }
                    Button(role: .destructive) { Task { await queue.cancel(item) } } label: { queueGlyph("xmark") }
                        .accessibilityLabel("Remove")
                        .takesSteadyTaps()
                }
                .buttonStyle(.ahPress)
                .font(.ah(.callout))
                .foregroundStyle(theme.muted)
            }
        }
        .frame(minHeight: 34)
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 3)
        .contentShape(Rectangle())
        .contextMenu {
            if !held { Button("Send Now", systemImage: "bolt") { Task { await queue.steer(item) } } }
            Divider()
            Button("Remove", systemImage: "xmark", role: .destructive) { Task { await queue.cancel(item) } }
        }
        .accessibilityIdentifier("queue-their-row")
    }

    /// One that wasn't seen to arrive: it may be in the conversation already, so it isn't typed again
    /// unless you say so.
    private func unsentRow(_ item: QueueItem) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.circle.fill")
                .font(.ah(.callout))
                .foregroundStyle(theme.danger)
                .frame(width: 20, height: 20)
            VStack(alignment: .leading, spacing: 1) {
                Text(Uploads.summary(item.text)).font(.ah(.callout)).lineLimit(2)
                // Alone in the tray, the line above has just said it.
                if !onlyUnsent {
                    Text(QueueUnconfirmed.short).font(.ah(.caption2)).foregroundStyle(theme.danger)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if queue.sending.contains(item.id) {
                ProgressView().controlSize(.small)
            } else {
                HStack(spacing: 10) {
                    if !held {
                        Button { Haptics.threshold(); Task { await queue.steer(item) } } label: { queueGlyph("paperplane") }
                            .accessibilityLabel("Send Again")
                            .accessibilityHint("Types it in again and sends it")
                            .takesSteadyTaps()
                    }
                    Button { Task { await queue.edit(item, into: composer) } } label: { queueGlyph("pencil") }
                        .accessibilityLabel("Edit")
                        .takesSteadyTaps()
                    Button(role: .destructive) { Task { await queue.cancel(item) } } label: { queueGlyph("xmark") }
                        .accessibilityLabel("Let Go")
                        .takesSteadyTaps()
                }
                .buttonStyle(.ahPress)
                .font(.ah(.callout))
                .foregroundStyle(theme.muted)
            }
        }
        .frame(minHeight: 34)
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 3)
        .contentShape(Rectangle())
        .contextMenu {
            if !held { Button("Send Again", systemImage: "paperplane") { Task { await queue.steer(item) } } }
            Button("Edit", systemImage: "pencil") { Task { await queue.edit(item, into: composer) } }
            Divider()
            Button("Let Go", systemImage: "xmark", role: .destructive) { Task { await queue.cancel(item) } }
        }
        .accessibilityIdentifier("queue-unsent-row")
    }

    private func row(index: Int, item: QueueItem) -> some View {
        HStack(spacing: 10) {
            Text("\(index + 1)")
                .font(.ah(.caption2).weight(.bold).monospacedDigit())
                .foregroundStyle(theme.accent)
                .frame(width: 20, height: 20)
                .background(theme.accent.opacity(0.12), in: Circle())
            Text(Uploads.summary(item.text)).font(.ah(.callout)).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
            if queue.sending.contains(item.id) {
                ProgressView().controlSize(.small)
            } else {
                // Glyph-sized to look at, finger-sized to hit: they sat 14 points apart on 16,
                // then 36 on 34-point targets, a thumb's width short of Remove beside Edit.
                HStack(spacing: 10) {
                    if !held {
                        Button { Haptics.threshold(); Task { await queue.steer(item) } } label: { queueGlyph("bolt.fill") }
                            .accessibilityLabel("Send Now")
                            .accessibilityHint("Stops the current turn and sends this now")
                            .takesSteadyTaps()
                    }
                    Button { Task { await queue.edit(item, into: composer) } } label: { queueGlyph("pencil") }
                        .accessibilityLabel("Edit")
                        .takesSteadyTaps()
                    Button(role: .destructive) { Task { await queue.cancel(item) } } label: { queueGlyph("xmark") }
                        .accessibilityLabel("Remove")
                        .takesSteadyTaps()
                }
                .buttonStyle(.ahPress)
                .font(.ah(.callout))
                .foregroundStyle(theme.muted)
            }
        }
        // As tall while it sends as with its buttons; the last glyph's room is the margin.
        .frame(minHeight: 34)
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .padding(.vertical, 3)
        .contentShape(Rectangle())
        .contextMenu {
            if !held { Button("Send Now", systemImage: "bolt.fill") { Task { await queue.steer(item) } } }
            Button("Edit", systemImage: "pencil") { Task { await queue.edit(item, into: composer) } }
            if index > 0 { Button("Move Up", systemImage: "arrow.up") { Task { await queue.move(item.id, to: index - 1) } } }
            if index < queue.items.count - 1 { Button("Move Down", systemImage: "arrow.down") { Task { await queue.move(item.id, to: index + 1) } } }
            Divider()
            Button("Remove", systemImage: "xmark", role: .destructive) { Task { await queue.cancel(item) } }
        }
        .draggable(item.id) {
            Text(Uploads.summary(item.text)).padding(8).background(theme.raised, in: RoundedRectangle(cornerRadius: 10))
        }
        .dropDestination(for: String.self) { ids, _ in
            guard let id = ids.first, id != item.id else { return false }
            Task { await queue.move(id, to: index) }
            return true
        }
    }
}

/// The box's + where nothing can be attached: faded, and a tap says why.
struct AttachOff: View {
    let reason: String
    let explain: () -> Void
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control

    var body: some View {
        Button(action: explain) {
            Image(systemName: "plus")
                .font(.system(size: control * 0.41, weight: .medium))
                .foregroundStyle(theme.faint)
                .frame(width: control - 12, height: control - 12)
                .contentShape(Circle())
                .touchTarget()
        }
        .buttonStyle(.plain)
        .help(reason)
        .accessibilityLabel("Attach, off")
        .accessibilityHint(reason)
    }
}

/// + in a box's corner: attach from the photo library, the camera, Files or the clipboard
/// (and, in a session's box, go back to the previous message). The upload starts as soon as
/// something's picked. A session's composer and New session's box both have it.
struct AttachMenu: View {
    let composer: ComposerModel
    /// A session's box offers ↑'s Previous Message here too.
    var recall = false
    /// The box takes @ files, # sessions and / commands: the Mac's menu says so.
    var mentions = false
    @Environment(\.theme) private var theme
    @ScaledMetric(relativeTo: .body) private var control: CGFloat = ComposerSize.control
    @State private var choosingPhotos = false
    @State private var takingPhoto = false
    @State private var importingFiles = false

    var body: some View {
        menu.onChange(of: composer.attachFilesRequest) { importingFiles = true }
    }

    private var menu: some View {
        Menu {
            Section {
                Button("Photo Library", systemImage: "photo.on.rectangle") { choosingPhotos = true }
                if CameraPicker.isAvailable { Button("Take Photo", systemImage: "camera") { takingPhoto = true } }
                Button("Choose Files", systemImage: "folder") { importingFiles = true }
                if UIPasteboard.general.hasImages { Button("Paste Image", systemImage: "doc.on.clipboard") { AttachPickers.pasteImage(into: composer) } }
            }
            #if targetEnvironment(macCatalyst)
            // What typing each does, said here: the box itself only says whom it messages.
            if mentions, !composer.isShell {
                Section {
                    Button("Mention a File  @") { composer.insert("@") }
                    Button("Mention a Session  #") { composer.insert("#") }
                    if composer.text.isEmpty { Button("Run a Command  /") { composer.insert("/") } }
                }
            }
            #endif
            if recall, !composer.recent.isEmpty {
                // ↑ in an empty box does this from a keyboard.
                Button("Previous Message", systemImage: "clock.arrow.circlepath") { composer.recall(1) }
                Menu("Recent Prompts", systemImage: "text.quote") {
                    ForEach(Array(composer.recent.prefix(12).enumerated()), id: \.offset) { _, message in
                        Button(String(Uploads.summary(message).prefix(100))) { composer.insertReuse(message) }
                    }
                }
            }
        } label: {
            // A glyph in the box's corner, as Send is in the other: no glass of its own.
            Image(systemName: "plus")
                .font(.system(size: control * 0.41, weight: .medium))
                .foregroundStyle(theme.text2)
                .frame(width: control - 12, height: control - 12)
                .contentShape(Circle())
                .ahHover(Circle())
                .touchTarget()
        }
        // In the order written, wherever the menu opens: the library first.
        .menuOrder(.fixed)
        #if targetEnvironment(macCatalyst)
        .menuStyle(.button)
        .buttonStyle(.plain)
        #endif
        .tint(.primary)
        .accessibilityLabel("Attach")
        .modifier(AttachPickers(composer: composer, choosingPhotos: $choosingPhotos, takingPhoto: $takingPhoto, importingFiles: $importingFiles))
    }
}

/// What Attach opens: the photo library, the camera, the files. Presented from state, not from
/// inside the menu: a PhotosPicker placed in a Menu never opened. A Mac's note has no + of its
/// own; its menu opens these.
struct AttachPickers: ViewModifier {
    let composer: ComposerModel
    @Binding var choosingPhotos: Bool
    @Binding var takingPhoto: Bool
    @Binding var importingFiles: Bool
    @State private var pickingPhotos: [PhotosPickerItem] = []

    func body(content: Content) -> some View {
        content
        .onChange(of: pickingPhotos) { _, items in
            guard !items.isEmpty else { return }
            pickingPhotos = []
            for item in items {
                if let ext = Self.videoExtension(item) {
                    composer.attachVideo(name: "video.\(ext)") {
                        guard let video = try await item.loadTransferable(type: LibraryVideo.self) else { throw CocoaError(.fileNoSuchFile) }
                        return (video.file, await video.thumbnail())
                    }
                    continue
                }
                // Named for what it is; the box makes a HEIC a JPEG, which an agent can read.
                let ext = Self.photoExtension(item.supportedContentTypes)
                Task {
                    await composer.attach(name: "photo.\(ext)", image: true) {
                        guard let data = try await item.loadTransferable(type: Data.self) else { throw CocoaError(.fileNoSuchFile) }
                        return data
                    }
                }
            }
        }
        // `.current`: a video comes as it is, not transcoded first.
        .photosPicker(isPresented: $choosingPhotos, selection: $pickingPhotos, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current, photoLibrary: .shared())
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { image in
                guard let data = image.jpegData(compressionQuality: 0.85) else { return }
                Task { await composer.attach(name: "photo.jpg", data: data, image: true, thumbnail: data) }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $importingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            for url in urls {
                Task {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    guard let data = try? Data(contentsOf: url) else { return }
                    let image = UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) ?? false
                    await composer.attach(name: url.lastPathComponent, data: data, image: image, thumbnail: image ? data : nil)
                }
            }
        }
    }

    /// A picked photo's file extension: its HEIC's wherever that is in the list, else its first
    /// picture's. A Live Photo comes with a bundle too, which is no picture.
    static func photoExtension(_ types: [UTType]) -> String {
        let type = types.first { $0.conforms(to: .heic) || $0.conforms(to: .heif) } ?? types.first { $0.conforms(to: .image) }
        return type?.preferredFilenameExtension ?? "jpg"
    }

    /// A picked item's file extension if it's a video (a Live Photo is a photo).
    private static func videoExtension(_ item: PhotosPickerItem) -> String? {
        let types = item.supportedContentTypes
        guard !types.contains(where: { $0.conforms(to: .image) }), let movie = types.first(where: { $0.conforms(to: .movie) }) else { return nil }
        return movie.preferredFilenameExtension ?? "mov"
    }

    static func pasteImage(into composer: ComposerModel) {
        guard let first = UIPasteboard.general.itemProviders.first(where: { $0.canLoadObject(ofClass: UIImage.self) }) else { return }
        AttachPaste.attach([first], to: composer)
    }
}

/// What's attached, as tiles above a box's text: the picture or the file's name, the upload's
/// ring while it goes up, and × to take it off. Once up, a tile opens what it is in Quick Look.
struct AttachmentTiles: View {
    let composer: ComposerModel
    var onRemoved: ((ComposerModel.Attachment) -> Void)? = nil
    @Environment(\.theme) private var theme
    @Environment(\.hostFiles) private var hostFiles

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(composer.attachments) { file in
                    Button {
                        guard let path = file.path, let open = hostFiles?.open else { return }
                        Haptics.tap()
                        Task { await open(path) }
                    } label: {
                        Group {
                            if let data = file.thumbnail, let image = UIImage(data: data) {
                                Image(uiImage: image).resizable().scaledToFill().frame(width: 64, height: 64)
                                    .overlay(alignment: .bottomLeading) {
                                        if !file.image {
                                            Image(systemName: "play.fill").font(.ah(.caption2)).foregroundStyle(.white).shadow(radius: 2).padding(6)
                                        }
                                    }
                            } else if let kept = Self.drawn(file) {
                                // Back in the box (Edit on a message): the picture or the video's
                                // frame, from the host.
                                KeptPicture(attachment: kept, side: 64, place: hostFiles?.place ?? "")
                            } else {
                                VStack(alignment: .leading, spacing: 4) {
                                    Image(systemName: "doc.fill").font(.ah(.title3)).foregroundStyle(theme.muted)
                                    Text(file.name).font(.ah(.caption2)).foregroundStyle(.primary).lineLimit(2)
                                }
                                .padding(8)
                                .frame(width: 112, height: 64, alignment: .topLeading)
                                .background(theme.tile)
                            }
                        }
                        .overlay { if file.path == nil { UploadRing(outbox: composer.outbox, upload: file.upload) } }
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .ahHover(RoundedRectangle(cornerRadius: 12, style: .continuous), lift: true)
                    }
                    .buttonStyle(TilePress())
                    .disabled(file.path == nil || hostFiles?.open == nil)
                    .overlay(alignment: .topTrailing) {
                        Button {
                            Haptics.tap()
                            withAnimation(.moves(.snappy(duration: 0.2))) { composer.removeAttachment(file.id) }
                            onRemoved?(file)
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.ah(.body))
                                .symbolRenderingMode(.palette)
                                .foregroundStyle(.white, .black.opacity(0.55))
                                .padding(3)
                                // The glyph is small; the finger's target isn't, but keeps to the
                                // corner: at 44 it reached past the tile's middle, where a tap
                                // opens the attachment.
                                .touchTarget(36)
                        }
                        .buttonStyle(.ahPress)
                        .accessibilityLabel("Remove \(file.name)")
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(file.path == nil ? "Uploading \(file.name)" : file.name)
                    .accessibilityHint(file.path == nil || hostFiles?.open == nil ? "" : "Opens it")
                    .transition(.comes(.scale(scale: 0.8).combined(with: .opacity)))
                }
            }
            // Inset alike from the box's top and side, so a tile's corner sits concentric in
            // the box's (its 22 less this 10).
            .padding(.top, 2)
        }
        .animation(.moves(.snappy(duration: 0.25)), value: composer.attachments.map(\.id))
    }

    /// An upload with no picture of its own here that can be drawn from the host's copy: a
    /// picture or a video.
    private static func drawn(_ file: ComposerModel.Attachment) -> Attachment? {
        guard let path = file.path else { return nil }
        let kept = Attachment.upload(Uploads.Upload(path: path, name: file.name, image: file.image))
        return kept.look == .file ? nil : kept
    }
}

/// What the composer holds over its words: reused prompts and large pasted text, as compact
/// pillbox chips (a quote stands in the words, `QuoteCard`). Tapping one opens an editable popover
/// so large references stay editable without overcrowding the composer text box.
struct SnippetChips: View {
    let composer: ComposerModel
    @Environment(\.theme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var editing: ComposerModel.Snippet?

    var body: some View {
        let chips = composer.snippets.filter { $0.kind != .quote }
        pills(chips)
            .animation(reduceMotion ? nil : .snappy(duration: 0.24), value: chips.map(\.id))
            .popover(item: $editing, arrowEdge: .bottom) { snippet in
                SnippetEditorPopover(snippet: snippet) { updated in
                    composer.updateSnippet(snippet.id, body: updated)
                    editing = nil
                } onRemove: {
                    remove(snippet)
                    editing = nil
                }
                .presentationCompactAdaptation(.popover)
            }
    }

    private func remove(_ snippet: ComposerModel.Snippet) {
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
            composer.removeSnippet(snippet.id)
        }
    }

    private func pills(_ chips: [ComposerModel.Snippet]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(chips) { snippet in
                    HStack(spacing: 8) {
                        Button {
                            Haptics.tap()
                            editing = snippet
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: snippet.kind.symbol)
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(theme.accent)
                                    .frame(width: 22, height: 22)
                                    .background(theme.accent.opacity(0.12), in: Circle())
                                VStack(alignment: .leading, spacing: 1) {
                                    HStack(spacing: 4) {
                                        Text(snippet.source ?? snippet.kind.title)
                                            .font(.ah(.caption2).weight(.semibold))
                                            .foregroundStyle(theme.muted)
                                        Text("· \(snippet.body.count) chars")
                                            .font(.ah(.caption2))
                                            .foregroundStyle(theme.faint)
                                    }
                                    .lineLimit(1)
                                    Text(snippet.preview)
                                        .font(.ah(.caption))
                                        .foregroundStyle(theme.text)
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                        // Its words in their own direction, inside the pill's.
                                        .readingDirection(Bidi.firstStrong(snippet.preview))
                                }
                                .frame(maxWidth: 168, alignment: .leading)
                                Image(systemName: "pencil")
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(theme.accent)
                                    .accessibilityHidden(true)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("snippet-chip-\(snippet.kind.rawValue)")
                        .accessibilityLabel("\(snippet.kind.title), \(snippet.body.count) characters, \(snippet.preview)")
                        .accessibilityHint("Opens popover to edit this text")

                        Button {
                            Haptics.selection()
                            remove(snippet)
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 15))
                                .symbolRenderingMode(.hierarchical)
                                .foregroundStyle(theme.muted)
                                .touchTarget(32)
                        }
                        .buttonStyle(.ahPress)
                        .accessibilityLabel("Remove \(snippet.kind.title)")
                    }
                    .padding(.leading, 8)
                    .padding(.trailing, 6)
                    .padding(.vertical, 6)
                    .background(theme.tile, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(theme.line, lineWidth: 0.75))
                    .transition(.comes(.scale(scale: 0.85).combined(with: .opacity)))
                }
            }
            .padding(.horizontal, 2)
        }
    }
}

/// Popover editor opened when tapping a quoted/pasted snippet pillbox inside the composer.
struct SnippetEditorPopover: View {
    let snippet: ComposerModel.Snippet
    let onSave: (String) -> Void
    let onRemove: () -> Void
    @Environment(\.theme) private var theme
    @State private var draft: String
    @FocusState private var focused: Bool

    init(snippet: ComposerModel.Snippet, onSave: @escaping (String) -> Void, onRemove: @escaping () -> Void) {
        self.snippet = snippet
        self.onSave = onSave
        self.onRemove = onRemove
        _draft = State(initialValue: snippet.body)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Label(snippet.source ?? snippet.kind.title, systemImage: snippet.kind.symbol)
                    .font(.ah(.subheadline).weight(.semibold))
                    .foregroundStyle(theme.text)
                Text("\(draft.count) chars")
                    .font(.ah(.caption2))
                    .foregroundStyle(theme.muted)
                Spacer(minLength: 8)
                Button(role: .destructive) {
                    onRemove()
                } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(theme.danger)
                        .touchTarget(32)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(snippet.kind.title)")
                Button("Done") {
                    onSave(draft)
                }
                .font(.ah(.subheadline).weight(.semibold))
                .foregroundStyle(theme.accent)
                .buttonStyle(.plain)
                .accessibilityIdentifier("snippet-editor-done")
            }

            TextEditor(text: $draft)
                .font(.ah(.callout))
                .foregroundStyle(theme.text)
                .scrollContentBackground(.hidden)
                .padding(8)
                .background(theme.tile, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(theme.line, lineWidth: 0.75))
                .focused($focused)
                .accessibilityIdentifier("snippet-editor-text")
        }
        .padding(14)
        .frame(minWidth: 300, idealWidth: 332, maxWidth: 380, minHeight: 220, idealHeight: 250)
        .background(theme.surface)
        .onAppear { focused = true }
    }
}

/// A file dragged onto a box (from Files, a photo, another app on an iPad) attaches, as a
/// pasted image does.
enum AttachDrop {
    @MainActor
    static func attach(_ providers: [NSItemProvider], to composer: ComposerModel) -> Bool {
        guard !providers.isEmpty else { return false }
        for provider in providers { attachFile(provider, to: composer) }
        Haptics.selection()
        return true
    }

    /// One file, loaded as the type it is and named for it.
    @MainActor
    static func attachFile(_ provider: NSItemProvider, to composer: ComposerModel) {
        let type = provider.registeredContentTypes.first { !$0.conforms(to: .url) || $0.conforms(to: .fileURL) } ?? provider.registeredContentTypes.first ?? .data
        let image = type.conforms(to: .image)
        let name = name(provider, type, or: image ? "image" : "file")
        provider.loadDataRepresentation(for: type) { data, _ in
            guard let data else { return }
            Task { @MainActor in await composer.attach(name: name, data: data, image: image, thumbnail: image ? data : nil) }
        }
    }

    /// The name it came with ("Report.pdf"), or one for what it is ("video.mov").
    static func name(_ provider: NSItemProvider, _ type: UTType, or fallback: String) -> String {
        let given = provider.suggestedName ?? fallback
        if given.contains("."), !given.hasSuffix(".") { return given }
        return type.preferredFilenameExtension.map { "\(given).\($0)" } ?? given
    }
}

/// Media pasted into a box (⌘V, or Paste in the edit menu): a picture as a screenshot is, a
/// video streamed up from a file of its own (one can be too big to hold in memory), any
/// other file as it is.
enum AttachPaste {
    @MainActor
    static func attach(_ providers: [NSItemProvider], to composer: ComposerModel) {
        for provider in providers {
            let types = provider.registeredContentTypes
            #if targetEnvironment(macCatalyst)
            // A file copied in Finder: the file itself, read from where it is (its pasteboard
            // picture is only its icon). A folder goes in as its path.
            if ComposerTextView.isFile(types: provider.registeredTypeIdentifiers) {
                _ = provider.loadDataRepresentation(for: .fileURL) { data, _ in
                    guard let data, let url = URL(dataRepresentation: data, relativeTo: nil), url.isFileURL else { return }
                    Task { @MainActor in attachFile(at: url, to: composer) }
                }
                continue
            }
            #endif
            if !composer.isShell, let photo = types.first(where: { $0.conforms(to: .heic) || $0.conforms(to: .heif) }) {
                // A photo copied in Photos: its own file, which the box makes a JPEG. As a PNG it
                // was many times the size.
                provider.loadDataRepresentation(for: photo) { data, _ in
                    guard let data else { return }
                    Task { @MainActor in await composer.attach(name: "paste.heic", data: data, image: true) }
                }
            } else if types.contains(where: { $0.conforms(to: .image) }) {
                // Loaded as it comes: a screenshot handed over from a Mac (Universal Clipboard)
                // arrives a moment later.
                provider.loadObject(ofClass: UIImage.self) { object, _ in
                    guard let data = (object as? UIImage)?.pngData() else { return }
                    Task { @MainActor in await composer.attach(name: "paste.png", data: data, image: true, thumbnail: data) }
                }
            } else if let movie = types.first(where: { $0.conforms(to: .movie) }) {
                let pasted = Pasted(provider: provider)
                composer.attachVideo(name: AttachDrop.name(provider, movie, or: "video")) {
                    let file = try await copy(pasted.provider, movie)
                    return (file, await VideoFrame.first(of: file))
                }
            } else {
                AttachDrop.attachFile(provider, to: composer)
            }
        }
    }

    #if targetEnvironment(macCatalyst)
    /// A file on this Mac's disk, as dropping it attaches it: a picture with its thumbnail, a
    /// video streamed from a copy, anything else as it is; a folder's path typed in.
    @MainActor
    static func attachFile(at url: URL, to composer: ComposerModel) {
        let name = url.lastPathComponent
        if (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true {
            composer.insert(Uploads.shellQuote(url.path))
            return
        }
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        if type.conforms(to: .movie) {
            composer.attachVideo(name: name) {
                let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(url.pathExtension)
                try FileManager.default.copyItem(at: url, to: file)
                return (file, await VideoFrame.first(of: file))
            }
            return
        }
        Task { await composer.attach(name: name, image: type.conforms(to: .image)) { try Data(contentsOf: url) } }
    }
    #endif

    /// A pasted item's provider, handed to the upload that loads it: only read from there once
    /// handed over (an item provider loads on any thread).
    private struct Pasted: @unchecked Sendable {
        let provider: NSItemProvider
    }

    /// The pasted file, copied out to one of this app's own before the provider takes its away.
    private static func copy(_ provider: NSItemProvider, _ type: UTType) async throws -> URL {
        try await withCheckedThrowingContinuation { done in
            _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, error in
                guard let url else { return done.resume(throwing: error ?? CocoaError(.fileNoSuchFile)) }
                let ext = url.pathExtension.isEmpty ? (type.preferredFilenameExtension ?? "mov") : url.pathExtension
                let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
                do {
                    try FileManager.default.copyItem(at: url, to: file)
                    done.resume(returning: file)
                } catch {
                    done.resume(throwing: error)
                }
            }
        }
    }
}

/// A video's first frame, small, for its tile.
enum VideoFrame {
    static func first(of file: URL) async -> Data? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: file))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 256, height: 256)
        guard let frame = try? await generator.image(at: .zero).image else { return nil }
        return UIImage(cgImage: frame).jpegData(compressionQuality: 0.7)
    }
}

/// A video out of the photo library, as a file of this app's own: too big to load as `Data`.
private struct LibraryVideo: Transferable {
    let file: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(received.file.pathExtension)
            try FileManager.default.copyItem(at: received.file, to: file)
            return LibraryVideo(file: file)
        }
    }

    /// Its first frame for the tile.
    func thumbnail() async -> Data? { await VideoFrame.first(of: file) }
}

/// An attachment's upload as it goes, over its dimmed tile: a ring filling as the bytes go
/// up (a spinner while there's nothing to count yet, as a photo comes from iCloud). Its own
/// view, so only it draws again as the share moves.
struct UploadRing: View {
    let outbox: Outbox
    let upload: Int?
    var size: CGFloat = 26

    var body: some View {
        let fraction = upload.flatMap { outbox.uploads[$0] } ?? 0
        ZStack {
            Color.black.opacity(0.3)
            if upload == nil {
                // Nothing's going up: its host is away, and it goes with the message.
                Image(systemName: "clock").font(.system(size: size * 0.6, weight: .medium)).foregroundStyle(.white)
            } else if fraction < 0.01 {
                ProgressView().tint(.white)
            } else {
                Circle().stroke(.white.opacity(0.3), lineWidth: 3).frame(width: size, height: size)
                Circle()
                    .trim(from: 0, to: fraction)
                    .stroke(.white, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .frame(width: size, height: size)
                    .animation(.moves(.spring(duration: 0.35, bounce: 0)), value: fraction)
            }
        }
        .accessibilityHidden(true)
    }
}

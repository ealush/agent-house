#if targetEnvironment(macCatalyst)
import SwiftTerm
import SwiftUI
import UIKit

/// Setup's terminal: a command on this Mac (`LocalTerminal`), with the keyboard from the start,
/// since what runs in it asks for a password.
struct LocalTerminalView: UIViewRepresentable {
    let terminal: LocalTerminal
    let palette: TerminalPalette

    func makeCoordinator() -> Coordinator { Coordinator(terminal) }

    func makeUIView(context: Context) -> TerminalView {
        let view = FocusedTerminalView(frame: .zero, font: AhType.terminalFont(11))
        view.terminalDelegate = context.coordinator
        view.inputAccessoryView = nil
        view.apply(palette)
        view.accessibilityLabel = "Server setup terminal"
        view.accessibilityIdentifier = "serverSetupTerminal"
        terminal.show { [weak view] bytes in
            view?.feed(byteArray: bytes[...])
            return view != nil
        }
        return view
    }

    func updateUIView(_ view: TerminalView, context: Context) {
        view.apply(palette)
    }

    final class Coordinator: NSObject, TerminalViewDelegate {
        private let terminal: LocalTerminal
        init(_ terminal: LocalTerminal) { self.terminal = terminal }

        nonisolated func send(source: TerminalView, data: ArraySlice<UInt8>) {
            MainActor.assumeIsolated { terminal.send(data) }
        }

        nonisolated func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
            MainActor.assumeIsolated { terminal.resize(columns: newCols, rows: newRows) }
        }

        nonisolated func requestOpenLink(source: TerminalView, link: String, params: [String: String]) {
            MainActor.assumeIsolated {
                if case .external(let url) = LinkPolicy.classify(link) { UIApplication.shared.open(url) }
            }
        }

        nonisolated func setTerminalTitle(source: TerminalView, title: String) {}
        nonisolated func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
        nonisolated func scrolled(source: TerminalView, position: Double) {}
        nonisolated func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
    }

    private final class FocusedTerminalView: TerminalView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { _ = becomeFirstResponder() }
        }
    }
}
#endif

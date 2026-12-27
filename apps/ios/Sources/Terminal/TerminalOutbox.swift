import Foundation

/// Everything a terminal sends to its host.
@MainActor
final class TerminalOutbox {
    enum Piece: Equatable, Sendable {
        /// Typed, pasted, or from the key bar.
        case typed(String)
        /// What the emulator says by itself: tmux asks for the size, the device and the colours.
        case answer(String)
        case resize(columns: Int, rows: Int)
        case scroll(lines: Int, column: Int, row: Int)
    }

    private let connection: TerminalConnection
    private let undelivered: @MainActor () -> Void

    /// `undelivered`: something typed found no live connection.
    init(_ connection: TerminalConnection, undelivered: @escaping @MainActor () -> Void) {
        self.connection = connection
        self.undelivered = undelivered
    }

    func put(_ piece: Piece) {
        let connection = connection, undelivered = undelivered
        Task {
            switch piece {
            case .typed(let text), .answer(let text): if await !connection.send(.input(text)) { undelivered() }
            case .resize(let columns, let rows): await connection.resize(columns: columns, rows: rows)
            case .scroll(let lines, let column, let row): await connection.send(.scroll(lines: lines, column: column, row: row))
            }
        }
    }

    func close() {
        let connection = connection
        Task { await connection.stop() }
    }
}

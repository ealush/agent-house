import Foundation

/// Everything a terminal sends to its host, one piece after another in the order it was handed over. As a task each,
/// they overtook one another on the way to the socket. tmux asks for its window's size in cells and in pixels, and
/// takes the second answer as the end: the first one, arriving after it, was typed into the agent's input as
/// "[8;15;49t" and went out before the next message. It needs both, so none is left out while the terminal is open.
@MainActor
final class TerminalOutbox {
    enum Piece: Equatable, Sendable {
        /// Typed, pasted, or from the key bar.
        case typed(String)
        /// What the emulator says by itself: tmux asks for the size, the device and the colours. Nobody waits for
        /// it, so one that can't be sent isn't reported, and none is sent once the terminal closes.
        case answer(String)
        case resize(columns: Int, rows: Int)
        case scroll(lines: Int, column: Int, row: Int)
    }

    private final class State { var closing = false }

    private let pieces: AsyncStream<Piece>.Continuation
    private let state = State()

    /// `undelivered`: something typed found no live connection.
    init(_ connection: TerminalConnection, undelivered: @escaping @MainActor () -> Void) {
        let (stream, continuation) = AsyncStream<Piece>.makeStream(bufferingPolicy: .unbounded)
        pieces = continuation
        let state = state
        Task {
            for await piece in stream {
                switch piece {
                case .typed(let text): if await !connection.send(.input(text)) { undelivered() }
                case .answer(let text): if !state.closing { await connection.send(.input(text)) }
                case .resize(let columns, let rows): if !state.closing { await connection.resize(columns: columns, rows: rows) }
                case .scroll(let lines, let column, let row): if !state.closing { await connection.send(.scroll(lines: lines, column: column, row: row)) }
                }
            }
            await connection.stop()
        }
    }

    deinit { pieces.finish() }

    func put(_ piece: Piece) { pieces.yield(piece) }

    /// The terminal goes away: what was typed still goes out, then the connection ends.
    func close() {
        state.closing = true
        pieces.finish()
    }
}

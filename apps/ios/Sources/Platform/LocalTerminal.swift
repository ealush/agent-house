#if targetEnvironment(macCatalyst)
import Darwin
import Foundation

/// A command on this Mac in a terminal of its own, for one that asks things as it goes: Homebrew's
/// installer wants a Return and your password, and `sudo` reads it from the terminal only.
@MainActor
final class LocalTerminal {
    /// Everything it has said, for a view that comes later or comes back.
    private(set) var said: [UInt8] = []
    /// The views that show it: one in every window with the setup page. Each is asked whether it's still there.
    private var views: [([UInt8]) -> Bool] = []
    /// You ended it, so its exit isn't a failure.
    private(set) var cancelled = false

    private let master: Int32
    private let pid: pid_t
    private var output: DispatchSourceRead?
    private var ending: DispatchSourceProcess?
    private var exitCode: Int32?
    private var waiting: [CheckedContinuation<Int32, Never>] = []

    init(executable: String, arguments: [String], environment: [String: String], columns: Int = 80, rows: Int = 20) throws {
        var master: Int32 = -1
        var slave: Int32 = -1
        var name = [CChar](repeating: 0, count: Int(PATH_MAX))
        var size = winsize(ws_row: UInt16(rows), ws_col: UInt16(columns), ws_xpixel: 0, ws_ypixel: 0)
        guard openpty(&master, &slave, &name, nil, &size) == 0 else {
            throw LocalHostManager.Failure("Couldn’t open a terminal (errno \(errno)).")
        }
        defer { close(slave) }

        // A session of its own, and the terminal opened by it: that makes it the one /dev/tty is.
        // Nothing else this app has open goes along.
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK))
        var every = sigset_t()
        sigfillset(&every)
        posix_spawnattr_setsigdefault(&attributes, &every)
        var none = sigset_t()
        sigemptyset(&none)
        posix_spawnattr_setsigmask(&attributes, &none)
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, name, O_RDWR, 0)
        posix_spawn_file_actions_adddup2(&actions, STDIN_FILENO, STDOUT_FILENO)
        posix_spawn_file_actions_adddup2(&actions, STDIN_FILENO, STDERR_FILENO)

        let argv = ([executable] + arguments).map { strdup($0) } + [nil]
        let env = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { for string in argv + env { free(string) } }
        var pid: pid_t = 0
        let status = posix_spawn(&pid, executable, &actions, &attributes, argv, env)
        guard status == 0 else {
            close(master)
            throw LocalHostManager.Failure("Couldn’t launch \(executable) (errno \(status)).")
        }
        _ = fcntl(master, F_SETFL, O_NONBLOCK)
        self.master = master
        self.pid = pid

        let output = DispatchSource.makeReadSource(fileDescriptor: master, queue: .main)
        output.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.read() } }
        output.setCancelHandler { close(master) }
        output.resume()
        self.output = output
        let ending = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        ending.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.ended() } }
        ending.resume()
        self.ending = ending
    }

    /// What it has said so far, then all it says, until `view` answers no.
    func show(in view: @escaping ([UInt8]) -> Bool) {
        if view(said) { views.append(view) }
    }

    /// What it exits with; at once when it already has.
    func exit() async -> Int32 {
        if let exitCode { return exitCode }
        return await withCheckedContinuation { waiting.append($0) }
    }

    func send(_ bytes: ArraySlice<UInt8>) {
        guard exitCode == nil else { return }
        var rest = bytes
        while !rest.isEmpty {
            let count = rest.withUnsafeBytes { write(master, $0.baseAddress, $0.count) }
            if count > 0 {
                rest = rest.dropFirst(count)
            } else if count < 0, errno == EAGAIN {
                // Full: it reads in a moment, or it isn't reading and the rest is dropped.
                var room = pollfd(fd: master, events: Int16(POLLOUT), revents: 0)
                guard poll(&room, 1, 100) > 0 else { return }
            } else if count < 0, errno == EINTR {
                continue
            } else {
                return
            }
        }
    }

    func resize(columns: Int, rows: Int) {
        guard exitCode == nil, columns > 0, rows > 0 else { return }
        var size = winsize(ws_row: UInt16(clamping: rows), ws_col: UInt16(clamping: columns), ws_xpixel: 0, ws_ypixel: 0)
        _ = ioctl(master, TIOCSWINSZ, &size)
    }

    /// Ends it and what it started, as closing a terminal's window does.
    func cancel() {
        guard exitCode == nil else { return }
        cancelled = true
        kill(-pid, SIGHUP)
        kill(-pid, SIGTERM)
    }

    private func read() {
        var buffer = [UInt8](repeating: 0, count: 16384)
        while true {
            let count = Darwin.read(master, &buffer, buffer.count)
            if count < 0, errno == EINTR { continue }
            guard count > 0 else {
                // Nothing more now, or (0, EIO) nothing ever: a finished one would call for ever.
                if count == 0 || errno != EAGAIN { output?.cancel(); output = nil }
                return
            }
            let bytes = Array(buffer[0..<count])
            said += bytes
            views.removeAll { !$0(bytes) }
        }
    }

    private func ended() {
        guard exitCode == nil else { return }
        // Its last words first.
        if output != nil { read() }
        output?.cancel()
        output = nil
        ending?.cancel()
        ending = nil
        var status: Int32 = 0
        while waitpid(pid, &status, 0) == -1, errno == EINTR {}
        let code = status & 0x7f == 0 ? (status >> 8) & 0xff : 128 + (status & 0x7f)
        exitCode = code
        for one in waiting { one.resume(returning: code) }
        waiting = []
    }
}
#endif

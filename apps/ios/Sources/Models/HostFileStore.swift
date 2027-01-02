import Foundation
import Observation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// A file by the machine it's on: the same path on two of a House's machines is two files.
struct HostPath: Hashable, Sendable {
    /// A joined machine's id; nil: the host itself.
    var machine: String?
    var path: String
}

/// What a picture is kept under, for every session and host the app shows: where its file is
/// (`APIClient.place`), then its path.
enum PictureKey {
    static func of(_ source: String, in place: String) -> String {
        // One that came inline is its own, wherever it was, and megabytes of text: never copied
        // into a longer key.
        source.hasPrefix("data:") ? source : "\(place)\n\(source)"
    }
}

/// Copies of host files on this device: an attachment's tile draws its thumbnail from one, and
/// Quick Look opens the same copy at once rather than fetching it again. An upload never
/// changes (each is saved under a name of its own), nor does a picture that came inline, so
/// their copies are kept while the app runs; any other file is fetched afresh each time it's
/// opened (the agent may have changed it since).
@MainActor
@Observable
final class HostFileStore {
    /// How a copy comes from the host: written to the file as it arrives, given up on past the
    /// limit, telling the closure the share so far (`APIClient.download`).
    /// `media`: through the host's media stream (a picture, video or sound, when it has one).
    typealias Fetch = @Sendable (_ source: HostPath, _ file: URL, _ limit: Int?, _ media: Bool, _ progress: @escaping @Sendable (Double) -> Void) async throws -> APIClient.Download

    /// Bigger than this, a file isn't fetched only to draw its thumbnail (a screen recording);
    /// its tile says what it is, and opening it fetches it then.
    static let thumbnailLimit = 10 << 20

    /// The share fetched so far of each copy under way (0 to 1): its tile shows it.
    private var progress: [HostPath: Double] = [:]
    /// How big each file is, as far as the host has said: one too big to fetch for a thumbnail
    /// still says its size.
    private var sizes: [HostPath: Int] = [:]

    /// The copies kept: observed, so a tile that couldn't draw a big file draws
    /// it once it's been opened.
    private var kept: [HostPath: URL] = [:]
    @ObservationIgnored private let fetch: Fetch
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let streamsMedia: @MainActor () -> Bool
    @ObservationIgnored private var running: [HostPath: Task<URL?, any Error>] = [:]
    @ObservationIgnored private let reach: @MainActor () -> MachineReach

    /// `streamsMedia`: whether the host streams media (`features.media`): its pictures and videos
    /// then come through the stream, which also reads the media folders (~/Pictures…), not only
    /// the folders it browses. `reach`: the machine the files are on now (a session can move), and
    /// whether the host reads files there.
    init(fetch: @escaping Fetch, folder: URL = HostFileStore.launchFolder, streamsMedia: @escaping @MainActor () -> Bool = { false }, reach: @escaping @MainActor () -> MachineReach = { .here }) {
        self.reach = reach
        self.fetch = fetch
        self.folder = folder
        self.streamsMedia = streamsMedia
    }

    convenience init(api: APIClient, folder: URL = HostFileStore.launchFolder, streamsMedia: @escaping @MainActor () -> Bool = { false }, reach: @escaping @MainActor () -> MachineReach = { .here }) {
        self.init(fetch: { source, file, limit, media, progress in try await api.on(source.machine).download(source.path, to: file, atMost: limit, media: media, progress: progress) }, folder: folder, streamsMedia: streamsMedia, reach: reach)
    }

    private func place(_ path: String) -> HostPath { HostPath(machine: reach().machine?.id, path: path) }

    /// Whether a copy of this path is kept here.
    func has(_ path: String) -> Bool { kept[place(path)] != nil }
    func progress(of path: String) -> Double? { progress[place(path)] }
    func size(of path: String) -> Int? { sizes[place(path)] }

    /// This launch's copies, in the temporary folder; an earlier launch's are let go.
    nonisolated static let launchFolder: URL = {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("Attachments", isDirectory: true)
        try? FileManager.default.removeItem(at: root)
        return root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    }()

    /// The copy of `source` (a host path or a picture's `data:` URL) on this device, fetched if
    /// it isn't here yet; nil when it can't be had, or is bigger than `limit`.
    func local(_ source: String, atMost limit: Int? = nil) async -> URL? {
        try? await fetched(source, atMost: limit)
    }

    /// `local`, throwing why it didn't come: a picture's tile says so, and asks again.
    func fetched(_ source: String, atMost limit: Int? = nil) async throws -> URL? {
        if source.hasPrefix("data:") { return await inline(source) }
        guard reach().files else { return nil }
        let path = place(source)
        guard Uploads.isUpload(source) else { return try await download(path, limit: limit, keep: false) }
        if let url = kept[path], FileManager.default.fileExists(atPath: url.path) { return url }
        if let limit, let size = sizes[path], size > limit { return nil }
        // One fetch of a file at a time: a thumbnail's under way is the copy Quick Look opens,
        // unless it gives up on the size and this one wants it whole.
        while let task = running[path] {
            if let url = try? await task.value { return url }
            if let limit, let size = sizes[path], size > limit { return nil }
            if running[path] == task { break }
        }
        let task = Task { try await download(path, limit: limit, keep: true) }
        running[path] = task
        return try await task.value
    }

    private func download(_ path: HostPath, limit: Int?, keep: Bool) async throws -> URL? {
        let name = Uploads.stripTimestamp((path.path as NSString).lastPathComponent)
        let dir = folder.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = dir.appendingPathComponent(name.isEmpty ? "file" : name)
        let media = MediaKind(path: path.path) != nil && streamsMedia()
        progress[path] = 0
        defer {
            progress[path] = nil
            if keep { running[path] = nil }
        }
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let outcome = try await fetch(path, file, limit, media) { [weak self] share in
                Task { @MainActor in self?.progressed(path, share) }
            }
            switch outcome {
            case .saved(let bytes):
                sizes[path] = bytes
                if keep { kept[path] = file }
                return file
            case .tooBig(let bytes):
                sizes[path] = bytes
                try? FileManager.default.removeItem(at: dir)
                return nil
            }
        } catch {
            try? FileManager.default.removeItem(at: dir)
            throw error
        }
    }

    /// In steps of a percent at least, and only while it's still under way (a late hop from
    /// the network mustn't bring a finished ring back).
    private func progressed(_ path: HostPath, _ share: Double) {
        guard let was = progress[path], share >= 1 || share - was >= 0.01 else { return }
        progress[path] = min(1, share)
    }

    /// A picture that came inline, as a file named for what's in it: the same picture is one
    /// file however often it's asked for.
    private func inline(_ source: String) async -> URL? {
        let folder = folder.appendingPathComponent("inline", isDirectory: true)
        return await Task.detached(priority: .userInitiated) {
            guard case .inline(let data) = WidgetModel.imageSource(source) else { return nil }
            let digest = SHA256.hash(data: data).prefix(16).map { String(format: "%02x", $0) }.joined()
            let file = folder.appendingPathComponent("\(digest).\(Self.inlineExtension(source))")
            if FileManager.default.fileExists(atPath: file.path) { return file }
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                #if os(iOS)
                try data.write(to: file, options: [.atomic, .completeFileProtection])
                #else
                try data.write(to: file, options: [.atomic])
                #endif
                return file
            } catch {
                return nil
            }
        }.value
    }

    /// "data:image/jpeg;base64,…" → "jpg": the extension that tells Quick Look what it is.
    nonisolated static func inlineExtension(_ source: String) -> String {
        guard source.hasPrefix("data:image/"), let end = source.firstIndex(where: { $0 == ";" || $0 == "," }) else { return "png" }
        let subtype = source[source.index(source.startIndex, offsetBy: "data:image/".count)..<end].lowercased()
        switch subtype {
        case "jpeg", "pjpeg": return "jpg"
        case "svg+xml": return "svg"
        case "": return "png"
        default: return subtype.allSatisfy { $0.isLetter || $0.isNumber } ? subtype : "png"
        }
    }
}

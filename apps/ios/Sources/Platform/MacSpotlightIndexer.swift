#if targetEnvironment(macCatalyst)
import CoreSpotlight
import Foundation
import OSLog
import UniformTypeIdentifiers

private let log = Logger(subsystem: "dev.ealush.ah.native", category: "spotlight")

/// Opt-in macOS Spotlight indexer (Decision H): indexes session titles and folder names ONLY
/// into Core Spotlight when enabled in Settings → Search, deletes items when sessions disappear,
/// and wipes the entire domain the instant the switch is turned off.
@MainActor
final class MacSpotlightIndexer {
    static let shared = MacSpotlightIndexer()
    static let domainIdentifier = "dev.ealush.ah.native.sessions"

    private weak var app: AppModel?
    private var indexed: [String: MacSpotlightRecord] = [:]
    private var wasEnabled: Bool?

    private init() {}

    func install(app: AppModel) {
        self.app = app
        observe()
    }

    private func observe() {
        guard let app else { return }
        withObservationTracking {
            sync(app: app)
        } onChange: { [weak self] in
            Task { @MainActor in self?.observe() }
        }
    }

    private func sync(app: AppModel) {
        let enabled = app.preferences.macSpotlightIndexing
        guard CSSearchableIndex.isIndexingAvailable() else { return }

        if !enabled {
            // Clear everything immediately on transition off (and once at startup while off so
            // stale entries never linger).
            if wasEnabled != false || !indexed.isEmpty {
                wasEnabled = false
                indexed.removeAll()
                CSSearchableIndex.default().deleteSearchableItems(withDomainIdentifiers: [Self.domainIdentifier]) { error in
                    if let error {
                        log.error("Spotlight domain clear failed: \(error.localizedDescription, privacy: .public)")
                    }
                }
            }
            return
        }

        wasEnabled = true
        let next = currentRecords(from: app)
        let diff = MacSpotlightDiff.between(previous: indexed, next: next)
        guard !diff.isEmpty else { return }
        indexed = next

        let index = CSSearchableIndex.default()
        if !diff.remove.isEmpty {
            index.deleteSearchableItems(withIdentifiers: diff.remove) { error in
                if let error {
                    log.error("Spotlight delete failed: \(error.localizedDescription, privacy: .public)")
                }
            }
        }
        if !diff.upsert.isEmpty {
            let items = diff.upsert.map { record -> CSSearchableItem in
                let attrs = CSSearchableItemAttributeSet(contentType: .content)
                attrs.title = record.title
                if !record.folder.isEmpty {
                    attrs.contentDescription = record.folder
                }
                if !record.keywords.isEmpty {
                    attrs.keywords = record.keywords
                }
                return CSSearchableItem(
                    uniqueIdentifier: record.identifier,
                    domainIdentifier: Self.domainIdentifier,
                    attributeSet: attrs
                )
            }
            index.indexSearchableItems(items) { error in
                if let error {
                    log.error("Spotlight index failed: \(error.localizedDescription, privacy: .public)")
                }
            }
        }
    }

    private func currentRecords(from app: AppModel) -> [String: MacSpotlightRecord] {
        var map: [String: MacSpotlightRecord] = [:]
        for account in app.accounts where account.status == .signedIn {
            for row in account.hub.rows {
                let record = MacSpotlightRecord.make(
                    origin: account.origin,
                    peerHost: row.isLocal ? nil : row.host,
                    uid: row.uid,
                    title: row.title,
                    space: row.spaceName,
                    project: row.dto.project,
                    cwd: row.dto.cwd
                )
                map[record.identifier] = record
            }
        }
        return map
    }
}
#endif

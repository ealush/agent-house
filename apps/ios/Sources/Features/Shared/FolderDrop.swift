import SwiftUI
import UniformTypeIdentifiers

extension View {
    /// A Finder folder dropped here (the Mac): `take` gets its file URL. Nothing elsewhere: a
    /// folder on an iPad's disk means nothing to a host.
    func macFolderDrop(_ take: @escaping @MainActor (URL) -> Void) -> some View {
        #if targetEnvironment(macCatalyst)
        onDrop(of: [.fileURL], isTargeted: nil) { providers in
            guard let provider = providers.first(where: { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }) else { return false }
            _ = provider.loadDataRepresentation(for: .fileURL) { data, _ in
                guard let data, let url = URL(dataRepresentation: data, relativeTo: nil) else { return }
                Task { @MainActor in take(url) }
            }
            return true
        }
        #else
        self
        #endif
    }
}

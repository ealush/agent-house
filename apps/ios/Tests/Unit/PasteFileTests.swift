#if !SWIFT_PACKAGE && canImport(UIKit)
import Testing
import UIKit
import UniformTypeIdentifiers
@testable import AgentHubNative

// ⌘V of a file copied in Finder (`ComposerTextView.isFile`): its URL comes with its name as
// text and its icon as a picture, so by its types alone it read as text and pasted the name.

/// What Finder puts on the pasteboard for one copied file.
private let finderCopy = [UTType.fileURL, .utf8PlainText, .utf16PlainText, UTType("com.apple.icns")!, .tiff].map(\.identifier)

@Test @MainActor func aFileCopiedInFinderIsAFile() {
    #expect(ComposerTextView.isFile(types: finderCopy))
}

@Test @MainActor func aLinkOrTextIsNoFile() {
    #expect(!ComposerTextView.isFile(types: [UTType.url.identifier, UTType.utf8PlainText.identifier]))
    #expect(!ComposerTextView.isFile(types: [UTType.utf8PlainText.identifier]))
    #expect(!ComposerTextView.isMedia(types: [UTType.url.identifier, UTType.utf8PlainText.identifier]), "a link pastes as itself")
}

@Test @MainActor func aScreenshotIsStillMedia() {
    #expect(ComposerTextView.isMedia(types: [UTType.png.identifier]))
}

@Test @MainActor func onlyTheMacPastesAFinderFileAsTheFile() {
    #if targetEnvironment(macCatalyst)
    #expect(ComposerTextView.isMedia(types: finderCopy))
    #else
    #expect(!ComposerTextView.isMedia(types: finderCopy), "iPhone and iPad paste as they did")
    #endif
}
#endif

import Foundation
#if canImport(ImageIO)
import CoreGraphics
import ImageIO
#endif

/// A picture an agent can look at. An iPhone's photos are HEIC, and no agent reads one: Claude
/// Code turns `.heic` away, Codex decodes JPEG, PNG, GIF and WebP. So a HEIC attached to a
/// message goes to the host as a JPEG.
enum AgentPicture {
    /// The longest side sent: a 12-megapixel photo whole, a 24- or 48-megapixel one brought down
    /// to about that. More than any agent is shown at once (Claude 2,576, Codex 2,048 as a rule), so a
    /// corner it crops is still sharp.
    static let longestSide = 4096
    /// Small text on a photographed screen stays clean at this, and a photo weighs about what its HEIC did.
    static let quality = 0.85

    /// What a file goes up as: a HEIC's name with a JPEG's ending, any other nil.
    static func jpegName(for name: String) -> String? {
        let file = name as NSString
        guard ["heic", "heif", "hif"].contains(file.pathExtension.lowercased()) else { return nil }
        return file.deletingPathExtension + ".jpg"
    }

    /// The photo as a JPEG: upright, in sRGB, with nothing written beside the picture (no place,
    /// camera or time). Off the main thread.
    static func jpeg(_ data: Data) async throws -> Data {
        #if canImport(ImageIO)
        try await Task.detached(priority: .userInitiated) {
            guard let jpeg = draw(data) else { throw APIError.device("This picture can’t be read.") }
            return jpeg
        }.value
        #else
        throw CocoaError(.fileReadCorruptFile)
        #endif
    }

    #if canImport(ImageIO)
    private static func draw(_ data: Data) -> Data? {
        // Decoded at the size it's sent, turned the way it was held.
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: longestSide] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let photo = CGImageSourceCreateThumbnailAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), options),
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let page = CGContext(data: nil, width: photo.width, height: photo.height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return nil }
        // A cut-out has no ground of its own, and a JPEG would make it black.
        let whole = CGRect(x: 0, y: 0, width: photo.width, height: photo.height)
        page.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        page.fill(whole)
        page.draw(photo, in: whole)
        let out = NSMutableData()
        guard let drawn = page.makeImage(), let destination = CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, drawn, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? out as Data : nil
    }
    #endif
}

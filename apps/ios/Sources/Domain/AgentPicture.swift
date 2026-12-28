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
    /// The share sheet's: an extension gets little memory, and the photo's size is what takes it
    /// (measured on a Mac: 60 MB at this, 205 at 4,096). Small text still reads.
    static let longestSideShared = 2048
    /// Small text on a photographed screen stays clean at this, and a photo weighs about what its HEIC did.
    static let quality = 0.85

    /// What a file goes up as: a HEIC's name with a JPEG's ending, any other nil.
    static func jpegName(for name: String) -> String? {
        let file = name as NSString
        guard ["heic", "heif", "hif"].contains(file.pathExtension.lowercased()) else { return nil }
        return file.deletingPathExtension + ".jpg"
    }

    /// A file dropped on a terminal, as it goes up: a HEIC as a JPEG for an agent's, itself for a shell's.
    static func dropped(_ name: String, _ data: Data, onShell: Bool) async throws -> (name: String, data: Data) {
        guard !onShell, let jpeg = jpegName(for: name) else { return (name, data) }
        return (jpeg, try await self.jpeg(data))
    }

    /// The photo as a JPEG: upright, in sRGB, with nothing written beside the picture (no place,
    /// camera or time). Off the main thread, one photo at a time however many are attached: a
    /// decoded photo is large, and ten of them at once took over a gigabyte.
    static func jpeg(_ data: Data, longestSide: Int = longestSide) async throws -> Data {
        #if canImport(ImageIO)
        try await Darkroom.shared.jpeg(data, longestSide: longestSide)
        #else
        throw CocoaError(.fileReadCorruptFile)
        #endif
    }

    #if canImport(ImageIO)
    /// Where photos wait their turn. One taken off while it waits is never begun.
    private actor Darkroom {
        static let shared = Darkroom()

        func jpeg(_ data: Data, longestSide: Int) throws -> Data {
            try Task.checkCancellation()
            let out = NSMutableData()
            let made = autoreleasepool {
                guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                      let destination = CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil) else { return false }
                return AgentPicture.draw(source, to: destination, longestSide: longestSide)
            }
            try Task.checkCancellation()
            guard made else { throw APIError.device("This picture can’t be read.") }
            return out as Data
        }
    }

    private static func draw(_ source: CGImageSource, to destination: CGImageDestination, longestSide: Int) -> Bool {
        // Decoded at the size it's sent, turned the way it was held.
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: longestSide] as CFDictionary
        let index = CGImageSourceGetPrimaryImageIndex(source)
        guard let photo = CGImageSourceCreateThumbnailAtIndex(source, index, options),
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let page = CGContext(data: nil, width: photo.width, height: photo.height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return false }
        let whole = CGRect(x: 0, y: 0, width: photo.width, height: photo.height)
        page.draw(photo, in: whole)
        // Asked of the file: turned the right way up, every photo says it may have holes.
        let holes = (CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any])?[kCGImagePropertyHasAlpha] as? Bool ?? false
        guard arrived(on: page, all: !holes) else { return false }
        // A cut-out has no ground of its own, and a JPEG would make it black.
        page.setBlendMode(.destinationOver)
        page.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
        page.fill(whole)
        guard let drawn = page.makeImage() else { return false }
        CGImageDestinationAddImage(destination, drawn, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(destination)
    }

    /// Whether the photo is on the page. It's only decoded as it's drawn, and drawing can't say
    /// that it failed: a damaged photo leaves the page empty, and went out as a white picture.
    /// `all`: the photo has no holes, so none of the page may be empty.
    private static func arrived(on page: CGContext, all: Bool) -> Bool {
        guard let data = page.data else { return false }
        let pixels = data.assumingMemoryBound(to: UInt8.self)
        var any = false
        for y in stride(from: 0, to: page.height, by: 16) {
            for x in stride(from: 0, to: page.width, by: 16) {
                if pixels[y * page.bytesPerRow + x * 4 + 3] != 0 { any = true } else if all { return false }
            }
        }
        return any
    }
    #endif
}

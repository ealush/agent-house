#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

@MainActor
private func renderChoiceRow(key: String?, primary: Bool = false, label: String, description: String? = nil, sending: Bool, width: CGFloat = 330) -> (CGSize, UIImage) {
    let view = ScreenChoiceRow(
        label: label,
        description: description,
        key: key,
        primary: primary,
        divided: false,
        sending: sending,
        focused: false
    )
    .frame(width: width)
    .environment(\.theme, Theme(palette: .light, followsSystem: false))

    let host = UIHostingController(rootView: view)
    host.safeAreaRegions = []
    host.view.backgroundColor = UIColor.white
    let size = host.sizeThatFits(in: CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
    let window = UIApplication.shared.connectedScenes
        .compactMap { $0 as? UIWindowScene }
        .first
        .map { scene -> UIWindow in
            let w = UIWindow(windowScene: scene)
            w.overrideUserInterfaceStyle = .light
            w.frame = CGRect(origin: .zero, size: size)
            w.rootViewController = host
            w.makeKeyAndVisible()
            return w
        }
    host.view.frame = CGRect(origin: .zero, size: size)
    host.view.setNeedsLayout()
    host.view.layoutIfNeeded()

    let format = UIGraphicsImageRendererFormat()
    format.scale = 2
    format.opaque = true
    let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in
        host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
    }
    window?.isHidden = true
    return (size, image)
}

private func rgbaBytes(of image: UIImage, crop: CGRect) -> [UInt8]? {
    guard let cg = image.cgImage else { return nil }
    let scale = image.scale
    let pixelCrop = CGRect(
        x: floor(crop.minX * scale),
        y: floor(crop.minY * scale),
        width: floor(crop.width * scale),
        height: floor(crop.height * scale)
    )
    guard let cropped = cg.cropping(to: pixelCrop) else { return nil }
    let width = cropped.width
    let height = cropped.height
    var bytes = [UInt8](repeating: 0, count: width * height * 4)
    guard let context = CGContext(
        data: &bytes,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }
    context.draw(cropped, in: CGRect(x: 0, y: 0, width: width, height: height))
    return bytes
}

@Test @MainActor
func sendingAScreenChoiceKeepsTheTextLayoutIdentical() throws {
    let label = "(Recommended) Installable Mac app right away (signed .app installed into /Applications on your Mac + build/DMG script)"
    let width: CGFloat = 330

    let (idleSize, idleImage) = renderChoiceRow(key: "1", label: label, sending: false, width: width)
    let (sendingSize, sendingImage) = renderChoiceRow(key: "1", label: label, sending: true, width: width)

    #expect(idleSize == sendingSize, "sending must not change the row's measured size")

    // The key's place: 22 pt at the row's end, 14 pt in from its edge.
    let keycapArea = CGRect(x: width - 36, y: 0, width: 22, height: idleSize.height)
    let keycapBefore = try #require(rgbaBytes(of: idleImage, crop: keycapArea))
    let keycapAfter = try #require(rgbaBytes(of: sendingImage, crop: keycapArea))
    #expect(keycapBefore != keycapAfter, "keycap should swap to the spinner while sending")

    // Everything left of it is the answer's words: not a single pixel may shift or re-wrap.
    let textArea = CGRect(x: 0, y: 0, width: width - 36, height: idleSize.height)
    let before = try #require(rgbaBytes(of: idleImage, crop: textArea))
    let after = try #require(rgbaBytes(of: sendingImage, crop: textArea))
    #expect(before == after, "option text moved or re-wrapped when sending started")

    // The filled answer keeps its size too, and so does one with no key to show.
    #expect(renderChoiceRow(key: nil, primary: true, label: "Yes", sending: false).0 == renderChoiceRow(key: nil, primary: true, label: "Yes", sending: true).0)

    // Wider keycaps (like ESC) keep their exact size too when swapped to the spinner.
    let (escIdle, _) = renderChoiceRow(key: "ESC", label: label, description: "Stay on this step", sending: false, width: width)
    let (escSending, _) = renderChoiceRow(key: "ESC", label: label, description: "Stay on this step", sending: true, width: width)
    #expect(escIdle == escSending)
}
#endif

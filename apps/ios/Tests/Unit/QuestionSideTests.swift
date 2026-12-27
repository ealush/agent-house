#if !SWIFT_PACKAGE && canImport(UIKit)
import SwiftUI
import Testing
import UIKit
@testable import AgentHubNative

/// How far in from the left and from the right the words of a question's first lines (its heading and itself) stand,
/// drawn 360 points wide.
@MainActor private func margins(header: String, question: String, options: [String]) -> (left: CGFloat, right: CGFloat) {
    let form = QuestionForm(questions: [AskDTO.Question(question: question, header: header, multiSelect: false, options: options.map { AskDTO.Option(label: $0, description: nil, checked: nil) })])
    let width: CGFloat = 360, band = 30
    let view = QuestionFormView(form: form, progress: nil, keys: AskKeyInput(), takesPress: { true }) { _ in true }
        .frame(width: width).background(Color.white).environment(\.theme, Theme(palette: .light, followsSystem: false))
    let host = UIHostingController(rootView: view)
    host.safeAreaRegions = []
    let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first.map(UIWindow.init(windowScene:))
    let size = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
    window?.overrideUserInterfaceStyle = .light
    window?.frame = CGRect(origin: .zero, size: size)
    window?.rootViewController = host
    window?.makeKeyAndVisible()
    host.view.frame = CGRect(origin: .zero, size: size)
    host.view.layoutIfNeeded()
    defer { window?.isHidden = true }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let image = UIGraphicsImageRenderer(size: size, format: format).image { _ in host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true) }
    var pixels = [UInt8](repeating: 255, count: Int(width) * band)
    let context = CGContext(data: &pixels, width: Int(width), height: band, bitsPerComponent: 8, bytesPerRow: Int(width), space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    // The picture's top `band` rows.
    if let cg = image.cgImage { context?.draw(cg, in: CGRect(x: 0, y: CGFloat(band) - size.height, width: width, height: size.height)) }
    let inked = (0..<Int(width)).filter { x in (0..<band).contains { pixels[$0 * Int(width) + x] < 170 } }
    return (CGFloat(inked.first ?? 0), width - CGFloat(inked.last ?? 0))
}

/// A question starts on the side its own words do, as the message over it does: a Hebrew one at the right.
@Test @MainActor func aQuestionStartsOnItsOwnWordsSide() {
    let hebrew = margins(header: "צבע", question: "איזה צבע?", options: ["אדום", "כחול"])
    #expect(hebrew.right < 12 && hebrew.left > 180, "a Hebrew question stands at the right: \(hebrew)")
    let english = margins(header: "Color", question: "Which color?", options: ["Red", "Blue"])
    #expect(english.left < 12 && english.right > 180, "an English one where it was: \(english)")
}
#endif

#if !SWIFT_PACKAGE && canImport(UIKit)
import ImageIO
import Testing
import UIKit
import UniformTypeIdentifiers
@testable import AgentHubNative

// No agent reads a HEIC, which is what an iPhone's camera saves: the box sends a JPEG.

/// A made-up photo as a camera saves one: its left half one color and its right another, as
/// the sensor saw it, with the way it was held, a place and a camera written beside it.
private func heic(_ width: Int, _ height: Int, left: [CGFloat], right: [CGFloat], space name: CFString = CGColorSpace.sRGB, held: CGImagePropertyOrientation = .up) throws -> Data {
    let space = try #require(CGColorSpace(name: name))
    let page = try #require(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    for (color, x) in [(left, 0), (right, width / 2)] {
        page.setFillColor(try #require(CGColor(colorSpace: space, components: color + [1])))
        page.fill(CGRect(x: x, y: 0, width: width - width / 2, height: height))
    }
    let out = NSMutableData()
    let destination = try #require(CGImageDestinationCreateWithData(out, "public.heic" as CFString, 1, nil))
    CGImageDestinationAddImage(destination, try #require(page.makeImage()), [
        kCGImagePropertyOrientation: held.rawValue,
        kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 10.0, kCGImagePropertyGPSLatitudeRef: "N", kCGImagePropertyGPSLongitude: 20.0, kCGImagePropertyGPSLongitudeRef: "E"] as CFDictionary,
        kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFModel: "Made-up Camera"] as CFDictionary,
    ] as CFDictionary)
    #expect(CGImageDestinationFinalize(destination))
    return out as Data
}

private struct Read {
    let image: CGImage
    let properties: [CFString: Any]
    let type: String?

    init(_ data: Data) throws {
        let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
        type = CGImageSourceGetType(source) as String?
        image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
    }

    /// The sRGB values at a place given as shares of the picture, from its top left.
    func color(_ x: CGFloat, _ y: CGFloat) throws -> [Int] {
        var pixel = [UInt8](repeating: 0, count: 4)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        try pixel.withUnsafeMutableBytes { bytes in
            let page = try #require(CGContext(data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
            let width = CGFloat(image.width), height = CGFloat(image.height)
            page.draw(image, in: CGRect(x: -(x * width).rounded(), y: -((1 - y) * height).rounded(), width: width, height: height))
        }
        return pixel.prefix(3).map(Int.init)
    }
}

private func near(_ a: [Int], _ b: [Int]) -> Bool { zip(a, b).allSatisfy { abs($0 - $1) <= 6 } }

@Test func aPhotoHeldUprightGoesOutUprightWithNothingWrittenBesideIt() async throws {
    // Held upright, the sensor's left is the photo's top.
    let photo = try heic(640, 480, left: [0.8, 0.1, 0.1], right: [0.1, 0.1, 0.8], held: .right)
    let before = try Read(photo)
    #expect(before.type == "public.heic" && before.properties[kCGImagePropertyOrientation] as? UInt32 == 6)
    #expect(before.properties[kCGImagePropertyGPSDictionary] != nil, "the made-up photo has a place")

    let jpeg = try Read(await AgentPicture.jpeg(photo))
    #expect(jpeg.type == "public.jpeg")
    #expect(jpeg.image.width == 480 && jpeg.image.height == 640)
    #expect((jpeg.properties[kCGImagePropertyOrientation] as? UInt32 ?? 1) == 1, "turned itself, not by a note an agent may not read")
    let top = try jpeg.color(0.5, 0.2), foot = try jpeg.color(0.5, 0.8)
    #expect(near(top, [204, 26, 26]) && near(foot, [26, 26, 204]), "\(top) over \(foot)")
    #expect(jpeg.properties[kCGImagePropertyGPSDictionary] == nil, "no place")
    #expect((jpeg.properties[kCGImagePropertyTIFFDictionary] as? [CFString: Any])?[kCGImagePropertyTIFFModel] == nil, "no camera")
}

@Test func aWideColorPhotoGoesOutInSRGBLookingTheSame() async throws {
    // This Display P3 orange is sRGB's 229, 114, 25 or so: read as sRGB without converting, it'd be duller.
    let photo = try heic(640, 480, left: [0.85, 0.47, 0.2], right: [0.5, 0.5, 0.5], space: CGColorSpace.displayP3)
    let before = try Read(photo), jpeg = try Read(await AgentPicture.jpeg(photo))
    #expect(before.properties[kCGImagePropertyProfileName] as? String == "Display P3")
    #expect(jpeg.image.colorSpace?.name == CGColorSpace.sRGB)
    let was = try before.color(0.2, 0.5), now = try jpeg.color(0.2, 0.5)
    #expect(near(now, was), "\(now), was \(was)")
    #expect(!near(now, [217, 120, 51]), "the values are converted, not relabelled")
}

@Test func aLargePhotoIsBroughtDownAndASmallOneIsNotBlownUp() async throws {
    let large = try Read(await AgentPicture.jpeg(heic(8064, 6048, left: [0.2, 0.5, 0.3], right: [0.9, 0.9, 0.9], held: .right)))
    #expect(large.image.width == 3072 && large.image.height == 4096)
    let usual = try Read(await AgentPicture.jpeg(heic(4032, 3024, left: [0.2, 0.5, 0.3], right: [0.9, 0.9, 0.9])))
    #expect(usual.image.width == 4032 && usual.image.height == 3024, "a 12-megapixel photo goes whole")
}

@Test func aDamagedPhotoIsRefusedNotSentWhite() async throws {
    let photo = try heic(4032, 3024, left: [0.8, 0.1, 0.1], right: [0.1, 0.1, 0.8])
    _ = try await AgentPicture.jpeg(photo)
    for share in [0.5, 0.9] {
        let cut = photo.prefix(Int(Double(photo.count) * share))
        await #expect(throws: APIError.device("This picture can’t be read."), "\(share) of it") { _ = try await AgentPicture.jpeg(Data(cut)) }
    }
}

@Test func aPhotoTakenOffBeforeItsTurnIsNotMade() async throws {
    let photo = try heic(640, 480, left: [0.8, 0.1, 0.1], right: [0.1, 0.1, 0.8])
    let made = Task { () -> Data in
        withUnsafeCurrentTask { $0?.cancel() }
        return try await AgentPicture.jpeg(photo)
    }
    await #expect(throws: CancellationError.self) { _ = try await made.value }
}

@MainActor
@Test func aLivePhotoIsNamedForItsPictureNotItsBundle() throws {
    let bundle = try #require(UTType("com.apple.live-photo-bundle"))
    #expect(AttachPickers.photoExtension([bundle, .heic]) == "heic")
    #expect(AttachPickers.photoExtension([bundle, .jpeg]) == "jpeg")
    #expect(AttachPickers.photoExtension([.jpeg, .heic]) == "heic")
    #expect(AttachPickers.photoExtension([.png]) == "png")
    #expect(AttachPickers.photoExtension([]) == "jpg")
}

@Test func onlyAHEICIsNamedAJPEG() {
    #expect(AgentPicture.jpegName(for: "photo.heic") == "photo.jpg")
    #expect(AgentPicture.jpegName(for: "IMG_0001.HEIC") == "IMG_0001.jpg")
    #expect(AgentPicture.jpegName(for: "wall 2.1.heif") == "wall 2.1.jpg")
    for name in ["photo.png", "photo.jpg", "heic", "notes.heic.txt", "video.mov"] {
        #expect(AgentPicture.jpegName(for: name) == nil, "\(name)")
    }
}

/// Keeps what's uploaded, and gives back its name as its path.
private actor Uploaded: HTTPTransport {
    private(set) var files: [String: Data] = [:]

    /// A shell's file comes this way: its upload has no ring to fill.
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.url?.path == "/api/state" {
            func window(_ uid: String, _ agent: String) -> String { #"{"id":"@\#(uid)","uid":"\#(uid)","name":"\#(uid)","title":"\#(uid)","statusSource":"hook","project":"orbit","projectPath":"/p/orbit","status":"idle","agent":\#(agent),"activity":1}"# }
            return (Data(#"{"api":28,"hostname":"desk","windows":[\#(window("talk", #""claude""#)),\#(window("shell", "null"))]}"#.utf8), answer(request))
        }
        if request.url?.path.hasSuffix("/send") == true { return (Data(#"{"outcome":"delivered","windowId":"@1","resumed":false,"queued":0}"#.utf8), answer(request)) }
        guard request.url?.path == "/api/upload", let body = request.httpBody else { return (Data(#"{"draft":null}"#.utf8), answer(request)) }
        return keep(body, request)
    }

    func upload(for request: URLRequest, body: UploadBody, progress: @escaping @Sendable (Double) -> Void) async throws -> (Data, HTTPURLResponse) {
        switch body {
        case .data(let data): return keep(data, request)
        case .file(let file): return keep(try Data(contentsOf: file), request)
        }
    }

    private func keep(_ data: Data, _ request: URLRequest) -> (Data, HTTPURLResponse) {
        let name = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "name" }?.value ?? "?"
        files[name] = data
        return (Data(#"{"path":"/up/\#(name)"}"#.utf8), answer(request))
    }

    private nonisolated func answer(_ request: URLRequest) -> HTTPURLResponse { HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)! }
    nonisolated func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { throw CancellationError() }
    nonisolated func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func box(_ host: Uploaded, isShell: Bool = false) -> ComposerModel {
    let api = APIClient(origin: URL(string: "https://desk.example.ts.net")!, transport: host, credentials: AccountCredentials(token: "t", onRejected: {}), device: DeviceDescriptor(name: "iPhone", client: "c"))
    return ComposerModel(api: api, outbox: Outbox(), key: "u1", uid: "u1", isShell: isShell, draftDebounce: .seconds(3600))
}

@MainActor
@Test func aHEICGoesUpAsAJPEGHoweverItWasAttached() async throws {
    let host = Uploaded(), box = box(host)
    let photo = try heic(640, 480, left: [0.8, 0.1, 0.1], right: [0.1, 0.1, 0.8])
    // Dropped, pasted or picked in Files; then from the library, which hands it over later.
    await box.attach(name: "IMG_0001.HEIC", data: photo, image: true, thumbnail: photo)
    await box.attach(name: "photo.heic", image: true) { photo }
    let png = Data([0x89, 0x50, 0x4e, 0x47])
    await box.attach(name: "shot.png", data: png, image: true)
    #expect(box.attachments.map(\.name) == ["IMG_0001.jpg", "photo.jpg", "shot.png"])
    #expect(box.attachments.map(\.path) == ["/up/IMG_0001.jpg", "/up/photo.jpg", "/up/shot.png"])
    #expect(box.attachments.prefix(2).allSatisfy { $0.thumbnail != nil }, "its tile shows it, as before")
    let files = await host.files
    for name in ["IMG_0001.jpg", "photo.jpg"] {
        let sent = try Read(#require(files[name]))
        #expect(sent.type == "public.jpeg", "\(name)")
    }
    #expect(files["shot.png"] == png, "anything else goes as it is")
}

@MainActor
@Test func aHEICThatCantBeReadIsLetGoAndSaidSo() async throws {
    let host = Uploaded(), box = box(host)
    await box.attach(name: "photo.heic", data: Data("not a picture".utf8), image: true)
    #expect(box.attachments.isEmpty)
    #expect(await host.files.isEmpty, "never under a JPEG's name with something else in it")
}

@MainActor
@Test func aHEICFromTheShareSheetGoesToAnAgentAsAJPEG() async throws {
    let photo = try heic(4032, 3024, left: [0.8, 0.1, 0.1], right: [0.1, 0.1, 0.8], held: .right)
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString)-IMG_0001.HEIC")
    try photo.write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    func share(into uid: String, _ url: URL) async throws -> (ShareModel.Phase, [String: Data]) {
        let host = Uploaded()
        let item = SharedItem.file(StagedFile(name: "IMG_0001.HEIC", url: url, bytes: 1, kind: .image))
        let model = ShareModel(accounts: [SharedAccount(origin: "https://desk.example.ts.net", token: "t", expired: false)], items: [item], transport: host, device: DeviceDescriptor(name: "iPhone", client: "share"))
        await model.load()
        model.destination = .session(try #require(model.sessions.first { $0.uid == uid }))
        await model.send()
        return (model.phase, await host.files)
    }
    let (_, toAgent) = try await share(into: "talk", file)
    #expect(Array(toAgent.keys) == ["IMG_0001.jpg"])
    let sent = try Read(#require(toAgent["IMG_0001.jpg"]))
    #expect(sent.type == "public.jpeg" && sent.image.width == 1536 && sent.image.height == 2048, "smaller than the app's: an extension gets little memory")

    let (_, toShell) = try await share(into: "shell", file)
    #expect(toShell == ["IMG_0001.HEIC": photo])

    let broken = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString)-broken.HEIC")
    try photo.prefix(photo.count / 2).write(to: broken)
    defer { try? FileManager.default.removeItem(at: broken) }
    let (phase, nothing) = try await share(into: "talk", broken)
    guard case .failed(let why) = phase else { Issue.record("sent: \(phase)"); return }
    #expect(nothing.isEmpty && why.contains("Nothing was sent"), "\(why)")
}

@Test func aHEICDroppedOnAnAgentsTerminalIsAJPEGOnAShellsItself() async throws {
    let photo = try heic(640, 480, left: [0.8, 0.1, 0.1], right: [0.1, 0.1, 0.8])
    let agent = try await AgentPicture.dropped("IMG_0001.HEIC", photo, onShell: false)
    #expect(agent.name == "IMG_0001.jpg")
    let type = try Read(agent.data).type
    #expect(type == "public.jpeg")
    let shell = try await AgentPicture.dropped("IMG_0001.HEIC", photo, onShell: true)
    #expect(shell.name == "IMG_0001.HEIC" && shell.data == photo)
    let other = try await AgentPicture.dropped("notes.txt", photo, onShell: false)
    #expect(other.name == "notes.txt" && other.data == photo)
}

@MainActor
@Test func aShellGetsTheHEICItself() async throws {
    let host = Uploaded(), box = box(host, isShell: true)
    let photo = Data("any bytes".utf8)
    await box.attach(name: "photo.heic", data: photo, image: true)
    #expect(await host.files == ["photo.heic": photo])
}
#endif

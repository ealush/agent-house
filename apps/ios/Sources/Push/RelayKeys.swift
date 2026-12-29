import Foundation

extension PushTicket.RelayKey {
    /// The public keys of the developer's relay (apps/relay), the one in use and the next: what a ticket is
    /// sealed to. Which relay a host sends to is that host's own setting (`pushRelay`), and none has one by
    /// default. None for the Mac app: it has no extension to open what comes, so it asks no host and offers nothing.
    static let builtIn: [PushTicket.RelayKey] = {
        #if targetEnvironment(macCatalyst)
        return []
        #else
        return keys([
            ("k1", "BPm0IM8CaIwc1nr5Kn7aSM-2n2LMjkkx_-s6h5BnhHH5uL5TONvRl1rl4VGfxmcJgbCkMDGgfTKspNdZpb0qGNg"),
            ("k2", "BLnCs-7vvxemD5Ej2OjmG5NKflAFHYHm9a0KSbJ9E1KxwKI8DDgZCvb3nFaqb-UpKS9R28bM-7A8L5NAAZl3LVc"),
        ])
        #endif
    }()

    private static func keys(_ written: [(kid: String, point: String)]) -> [PushTicket.RelayKey] {
        written.compactMap { key in Base64URL.decode(key.point).map { PushTicket.RelayKey(kid: key.kid, publicKey: $0) } }
    }
}

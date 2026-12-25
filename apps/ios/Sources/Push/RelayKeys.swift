import Foundation

extension PushTicket.RelayKey {
    /// The relay's public keys, the one in use and the next, once there is a relay. None: this build
    /// offers no alerts through one, asks no host about it and seals nothing. Never any for the Mac app: it
    /// has no extension to open what comes.
    static let builtIn: [PushTicket.RelayKey] = []
}

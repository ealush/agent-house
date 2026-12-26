#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import Testing
@testable import AgentHubNative

/// The share extension reads the sign-ins the app saves, each in its own time.
@Test func aSignInIsThereAllTheWhileItsSavedAnew() async throws {
    let service = "dev.ealush.ah.native.tests.\(UUID().uuidString)", account = "credential:https://box.example.ts.net"
    let app = KeychainSecretStore(service: service), share = KeychainSecretStore(service: service)
    defer { try? app.set(nil, for: account) }
    try app.set(Data("first".utf8), for: account)
    let reader = Task.detached {
        var missed = 0, reads = 0
        while !Task.isCancelled || reads == 0 {
            reads += 1
            if try share.data(for: account) == nil { missed += 1 }
        }
        return missed
    }
    for n in 0..<300 { try app.set(Data("sign-in \(n)".utf8), for: account) }
    reader.cancel()
    #expect(try await reader.value == 0)
    #expect(try app.data(for: account) == Data("sign-in 299".utf8))
}

@Test func whatIsSavedCanBeSavedAgainAndTakenAway() throws {
    let store = KeychainSecretStore(service: "dev.ealush.ah.native.tests.\(UUID().uuidString)")
    #expect(try store.data(for: "a") == nil)
    try store.set(nil, for: "a")
    try store.set(Data("one".utf8), for: "a")
    try store.set(Data("two".utf8), for: "a")
    try store.set(Data("other".utf8), for: "b")
    #expect(try store.data(for: "a") == Data("two".utf8))
    try store.set(nil, for: "a")
    #expect(try store.data(for: "a") == nil && store.data(for: "b") == Data("other".utf8))
    try store.set(nil, for: "b")
}
#endif

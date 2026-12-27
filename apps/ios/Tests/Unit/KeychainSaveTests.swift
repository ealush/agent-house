#if !SWIFT_PACKAGE && canImport(UIKit)
import Foundation
import os
import Testing
@testable import AgentHubNative

/// The share extension reads the sign-ins the app saves, each in its own time. It's saved until the reader has
/// looked often enough while that went on: with none looking, this would say nothing.
@Test func aSignInIsThereAllTheWhileItsSavedAnew() async throws {
    let service = "dev.ealush.ah.native.tests.\(UUID().uuidString)", account = "credential:https://box.example.ts.net"
    let app = KeychainSecretStore(service: service), share = KeychainSecretStore(service: service)
    defer { try? app.set(nil, for: account) }
    try app.set(Data("first".utf8), for: account)
    let looks = OSAllocatedUnfairLock(initialState: (all: 0, missed: 0))
    let reader = Task.detached {
        while !Task.isCancelled {
            let there = try share.data(for: account) != nil
            looks.withLock { $0.all += 1; if !there { $0.missed += 1 } }
            await Task.yield()
        }
    }
    let clock = ContinuousClock(), giveUp = clock.now + .seconds(60)
    while looks.withLock({ $0.all }) == 0, clock.now < giveUp { try await Task.sleep(for: .milliseconds(5)) }
    let before = looks.withLock { $0.all }
    var saves = 0
    while saves < 300 || looks.withLock({ $0.all }) < before + 300, clock.now < giveUp {
        saves += 1
        try app.set(Data("sign-in \(saves)".utf8), for: account)
        await Task.yield()
    }
    let seen = looks.withLock { $0 }
    reader.cancel()
    try await reader.value
    #expect(before > 0 && seen.all >= before + 300, "it looked \(seen.all - before) times in \(saves) saves: this says nothing")
    #expect(seen.missed == 0, "gone at \(seen.missed) of \(seen.all) looks, in \(saves) saves")
    #expect(try app.data(for: account) == Data("sign-in \(saves)".utf8))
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

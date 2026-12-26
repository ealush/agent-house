import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Settings → Security: what removing a passkey ends, said before it goes.

private func signIns(_ madeWith: [String]?...) throws -> [AuthOverview.SignIn] {
    try madeWith.enumerated().map { index, ids in
        let made = try ids.map { ",\"madeWith\":\(String(decoding: try JSONEncoder().encode($0), as: UTF8.self))" } ?? ""
        let json = "{\"id\":\"s\(index)\",\"label\":\"Laptop\",\"via\":\"passkey:Laptop\",\"createdAt\":0,\"lastSeenAt\":0,\"expiresAt\":0,\"current\":false\(made)}"
        return try JSONDecoder().decode(AuthOverview.SignIn.self, from: Data(json.utf8))
    }
}

@Test func removingAPasskeySaysHowManySignInsEnd() throws {
    let first = "The web app can’t sign in with it any more."
    #expect(PasskeyRemoval(of: "a", signIns: try signIns([], ["b"]), ends: true).message == "\(first) No browser is signed in with it.")
    #expect(PasskeyRemoval(of: "a", signIns: try signIns([], ["a"], ["b"]), ends: true).message == "\(first) 1 sign-in made with it ends now.")
    let two = PasskeyRemoval(of: "a", signIns: try signIns(["a"], ["a"]), ends: true)
    #expect(two.message == "\(first) 2 sign-ins made with it end now." && two.unsure == 0)
}

@Test func signInsThatMayBeAnotherPasskeysAreSaidAndEndOnlyWhenAsked() throws {
    let removal = PasskeyRemoval(of: "a", signIns: try signIns(["a"], ["a", "b"]), ends: true)
    #expect(removal.unsure == 1 && removal.unsureVerb == "Remove, and Sign That One Out")
    #expect(removal.message.hasSuffix("1 sign-in made with it ends now. 1 sign-in was made with it or with another passkey of that name: the host can’t tell which."))
}

@Test func aHostThatLeavesThemSignedInIsSaidTo() throws {
    let removal = PasskeyRemoval(of: "a", signIns: try signIns(nil, nil), ends: false)
    #expect(removal.message.contains("stay signed in") && removal.unsure == 0)
}

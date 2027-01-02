import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// Outside agents in the app (`web/OutsideAgents.tsx`): the owner API read defensively,
// approving sends exactly the Spaces ticked, and a decided request leaves Needs you.

private final class OutsideHost: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var calls: [(method: String, path: String, body: String)] = []
    var refuse = false
    var seen: [(method: String, path: String, body: String)] { lock.withLock { calls } }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let body = request.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? ""
        lock.withLock { calls.append((request.httpMethod ?? "", request.url!.path, body)) }
        if refuse && request.httpMethod == "POST" {
            return (Data(#"{"error":"no"}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!)
        }
        let pending = calls.filter { $0.method == "POST" }.isEmpty
        let list = pending
            ? #"{"pending":[{"id":"xr-1","name":"Cosmo","avatarType":"muse","icon":"🪐","about":"Evyatar's assistant","fingerprint":"abc123","source":"a local token","spaceIds":["atlas"],"permissions":["message sessions in the Spaces you choose","receive replies"],"expiresAt":1893456000},{"name":"no id"},7],"agents":[{"id":"xa-1","name":"Carti","avatarType":"muse","state":"active","spaceIds":[],"allSpaces":true,"lastSeenAt":1893456000},{"id":"xa-2","name":"Old","state":"revoked","spaceIds":[]}],"spaces":[{"id":"atlas","name":"Atlas"},{"id":"trips","name":"Trips"}]}"#
            : #"{"pending":[],"agents":[],"spaces":[{"id":"atlas","name":"Atlas"}]}"#
        return (Data(list.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
    func stream(for request: URLRequest) async throws -> (HTTPURLResponse, AsyncThrowingStream<Data, any Error>) { fatalError("not used") }
    func webSocket(for request: URLRequest) -> any WebSocketConnection { fatalError("not used") }
}

@MainActor
private func outsideModel(_ host: OutsideHost) -> OutsideAgentsModel {
    OutsideAgentsModel(api: APIClient(origin: URL(string: "https://box.example.ts.net")!, transport: host,
                                      credentials: AccountCredentials(token: "t", onRejected: {}),
                                      device: DeviceDescriptor(name: "iPhone", client: "c")))
}

@Test func outsideAgentsAreReadDefensively() throws {
    let data = try JSONDecoder().decode(OutsideAgents.self, from: Data(#"""
    {"pending":[{"id":"xr-1","name":"Cosmo","type":"muse","askedSpaceIds":["atlas"],"requestedPermissions":["receive replies"],"expiresAt":"2030-01-01T00:00:00Z","wasRevoked":true},{"id":"","name":"blank"},null],
     "agents":[{"id":"xa-1","name":"Carti","grants":[{"spaceId":"atlas"},{}]},{"id":"xa-2","name":"All","spaceIds":["*"],"allSpaces":true}],
     "spaces":[{"id":"atlas","name":"Atlas"},{"id":"x"}],
     "claimed":{"open":true,"flipAt":1803859200}}
    """#.utf8))
    #expect(data.pending.map(\.id) == ["xr-1"])
    #expect(data.pending[0].avatarType == "muse" && data.pending[0].askedSpaceIds == ["atlas"])
    #expect(data.pending[0].permissions == ["receive replies"] && data.pending[0].expires != nil)
    #expect(data.pending[0].avatarPath == "/api/avatars/v1/muse-idle.png")
    #expect(data.agents[0].spaceIds == ["atlas"] && data.agents[0].state == "active" && !data.agents[0].allSpaces)
    #expect(data.agents[1].allSpaces && data.agents[1].spaceIds.isEmpty, "the sentinel never stands as a Space")
    #expect(data.agents[1].letInto(spaces: data.spaces) == "All spaces (including future)")
    #expect(data.spaces.map(\.id) == ["atlas"])
    #expect(data.pending[0].wasRevoked, "the card can say this name was revoked")
    #expect(data.claimed?.words.contains("still open on this host until 1 March 2027") == true, "\(data.claimed?.words ?? "none")")
    // An older host says neither: no revoked line, no claimed words, nothing invented.
    let older = try JSONDecoder().decode(OutsideAgents.self, from: Data(#"{"pending":[{"id":"xr-2","name":"Old"}],"agents":[],"spaces":[]}"#.utf8))
    #expect(older.pending[0].wasRevoked == false && older.claimed == nil)
    #expect(ClaimedState(open: false, flipAt: nil).words.contains("are closed on this host"))
    // A type that isn't a plain word names no picture, never a path.
    #expect(OutsideAgentMark.path(type: "../etc") == nil && OutsideAgentMark.path(type: nil) == nil)
}

@MainActor
@Test func approvingSendsExactlyTheSpacesTickedAndLeavesNeedsYou() async {
    let host = OutsideHost()
    let model = outsideModel(host)
    await model.load()
    #expect(model.pending.map(\.name) == ["Cosmo"], "a row with no id is no card")
    #expect(model.spaces.map(\.name) == ["Atlas", "Trips"])
    await model.approve(model.pending[0], spaceIds: ["trips"])
    #expect(model.pending.isEmpty)
    let post = host.seen.first { $0.method == "POST" }
    #expect(post?.path == "/api/external/requests/xr-1/approve")
    #expect(post?.body.contains(#""spaceIds":["trips"]"#) == true, "\(post?.body ?? "")")
    #expect(post?.body.contains(#""allSpaces":false"#) == true, "\(post?.body ?? "")")
}

@MainActor
@Test func denyingAndARefusalKeepTheCardHonest() async {
    let host = OutsideHost()
    let model = outsideModel(host)
    await model.load()
    host.refuse = true
    await model.deny(model.pending[0])
    #expect(model.pending.count == 1, "a refused decision leaves the request waiting")
    #expect(model.errors["xr-1"] != nil)
    host.refuse = false
    await model.deny(model.pending[0])
    #expect(model.pending.isEmpty)
    #expect(host.seen.last { $0.method == "POST" }?.path == "/api/external/requests/xr-1/deny")
}


@MainActor
@Test func settingsSaveAllSpacesRevokeAndCode() async {
    let host = OutsideHost()
    let model = outsideModel(host)
    model.allSpacesOffered = true
    await model.load()
    #expect(model.agents.map(\.name) == ["Carti", "Old"])
    #expect(model.agents[0].allSpaces)
    await model.saveGrants(model.agents[0], spaceIds: ["atlas"], allSpaces: true)
    let put = host.seen.first { $0.method == "PUT" }
    #expect(put?.path == "/api/external/agents/xa-1/grants")
    #expect(put?.body.contains(#""allSpaces":true"#) == true && put?.body.contains(#""spaceIds":[]"#) == true, "\(put?.body ?? "")")
    await model.change(model.agents[0], action: "revoke")
    #expect(host.seen.contains { $0.method == "POST" && $0.path == "/api/external/agents/xa-1/revoke" })
}

import Foundation
import Testing
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// Why a picture didn't come, and what's done about it.
@MainActor
struct HostPictureTests {
    @Test func aBrokenConnectionIsWorthAskingAgainAndANoIsNot() {
        #expect(PictureFault.of(URLError(.networkConnectionLost)) == .unreached)
        #expect(PictureFault.of(URLError(.timedOut)) == .unreached)
        #expect(PictureFault.of(URLError(.notConnectedToInternet)) == .unreached)
        #expect(PictureFault.of(APIError.server(status: 502, message: "Bad Gateway")) == .unreached)
        #expect(PictureFault.of(APIError.conflict("file changed; download again")) == .unreached)
        #expect(PictureFault.of(APIError.notFound("no such file or directory: /x.png")) == .absent(nil))
        #expect(PictureFault.of(APIError.notFound("That upload was removed.")) == .absent("That upload was removed."))
        #expect(PictureFault.of(APIError.forbidden("outside the folders ah serves")) == .refused)
        #expect(PictureFault.of(APIError.server(status: 400, message: "not a file")) == .refused)
    }

    @Test func anUnreachedHostIsAskedAgainAfterGrowingPauses() async {
        var asked = 0, slept: [Duration] = []
        let answer = await PictureAsk.run(sleep: { slept.append($0) }) { () -> Int in
            asked += 1
            if asked < 3 { throw URLError(.networkConnectionLost) }
            return 7
        }
        #expect(answer == .success(7))
        #expect(slept == Array(PictureAsk.pauses.prefix(2)))
        #expect(PictureAsk.pauses == PictureAsk.pauses.sorted())
    }

    @Test func itGivesUpAfterThePausesAndSaysItCouldNotReach() async {
        var asked = 0
        let answer = await PictureAsk.run(sleep: { _ in }) { () -> Int in
            asked += 1
            throw URLError(.timedOut)
        }
        #expect(answer == .failure(.unreached))
        #expect(asked == PictureAsk.pauses.count + 1)
    }

    @Test func aFileThatIsNotThereIsAskedForOnce() async {
        var asked = 0
        let answer = await PictureAsk.run(sleep: { _ in }) { () -> Int in
            asked += 1
            throw APIError.notFound("no such file")
        }
        #expect(answer == .failure(.absent(nil)))
        #expect(asked == 1)
    }

    @Test func aLoadGivenUpOnSaysNothingAboutThePicture() async throws {
        var asked = 0
        let task = Task { @MainActor in
            await PictureAsk.run { () -> Int in
                asked += 1
                try await Task.sleep(for: .seconds(60))
                return 1
            }
        }
        try await comes("the asking") { asked == 1 }
        task.cancel()
        #expect(await task.value == nil)
    }

    @Test func onlyAHostsNoIsRememberedAndOnlyForAWhile() {
        var now = Date(timeIntervalSince1970: 1000)
        let misses = PictureMisses(now: { now })
        misses.note(.unreached, for: "a")
        misses.note(.absent(nil), for: "b")
        #expect(misses.recent("a") == nil)
        #expect(misses.recent("b") == .absent(nil))
        now += PictureMisses.keep
        #expect(misses.recent("b") == nil)
    }

    @Test func aCopyThatDidNotComeSaysWhy() async throws {
        let folder = testFolder.appendingPathComponent(UUID().uuidString)
        let files = HostFileStore(fetch: { _, _, _, _, _ in throw APIError.transport("The network connection was lost.") }, folder: folder)
        await #expect(throws: APIError.transport("The network connection was lost.")) { try await files.fetched("/tmp/a.png") }
        #expect(await files.local("/tmp/a.png") == nil)
    }
}

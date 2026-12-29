import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

// What counts as read before a yes to it; the web has the same rule and the same cases (test/read-so-far.test.ts).

/// Looked at once for each: when, and what's in sight of something 400 tall then.
private func after(_ looks: [(at: Double, from: Double, to: Double)], tall: Double = 400) -> ReadSoFar {
    looks.reduce(into: ReadSoFar()) { $0.look(from: $1.from, to: $1.to, of: tall, at: $1.at) }
}
private let stands = ReadSoFar.stands
/// A moment after something came into sight.
private func soon(_ at: Double) -> Double { at + stands + 0.01 }

@Test func itIsReadOnceAllOfItHasStoodInSightForAMoment() {
    #expect(!after([(0, -50, 600)]).isRead && after([(0, -50, 600)]).comes)
    #expect(!after([(0, -50, 600), (stands - 0.01, -50, 600)]).isRead)
    let read = after([(0, -50, 600), (stands, -50, 600)])
    #expect(read.isRead && !read.comes)
}

@Test func whereItStoodUntilItsPageHadItsShapeDoesNotCount() {
    // In sight as it's drawn, and pushed under the bar by what came above it.
    #expect(!after([(0, -50, 600), (0.016, -500, -50), (stands, -500, -50), (stands * 3, -500, -50)]).isRead)
    // Or half of it.
    let half = after([(0, -50, 600), (0.016, -300, 200), (stands, -300, 200), (stands * 3, -300, 200)])
    #expect(!half.isRead && half.to == 176, "less the words the edge cuts through")
    #expect(!half.comes, "and no more of it by staying there")
}

@Test func tallerThanThePageItIsReadInPartsFromItsBeginningOn() {
    let first = [(at: 0.0, from: 0.0, to: 250.0), (at: stands, from: 0.0, to: 250.0)]
    #expect(after(first + [(0.4, 150, 400), (soon(0.4), 150, 400)]).isRead)
    // From where the page went on to, a moment after it did: not after what was there before had its own.
    #expect(!after([(0, 0, 250), (0.2, 150, 400), (soon(0.2), 150, 400)]).isRead, "the first of it was gone too soon")
    #expect(after(first + [(0.31, 150, 400), (soon(0.31), 150, 400)]).isRead)
    // Its end alone, or its end after a part that nobody saw.
    #expect(!after([(0, 150, 400), (stands, 150, 400), (stands * 2, 150, 400)]).isRead)
    #expect(!after(first + [(0.4, 240, 400), (soon(0.4), 240, 400)]).isRead)
}

@Test func aScrollThatGoesOnReadsWhatStaysLongEnoughAndNothingItFliesPast() {
    /// 2 pt down each 16 ms, once it has rested for so many of them; 250 pt of 400 are in sight.
    func scroll(rests: Int) -> ReadSoFar {
        var it = ReadSoFar()
        for i in 0..<140 {
            let y: Double = min(150, Double(max(0, i - rests) * 2))
            it.look(from: y, to: y + 250, of: 400, at: Double(i) * 0.016)
        }
        return it
    }
    #expect(scroll(rests: 20).isRead)
    #expect(!scroll(rests: 0).isRead, "its first lines were gone at once")
    var flown = ReadSoFar()
    for i in 0..<60 {
        let y = Double(i * 100)
        flown.look(from: y, to: y + 250, of: 5750, at: Double(i) * 0.016)
    }
    #expect(flown.to < 300, "\(flown)")
}

@Test func laidOutAnewItIsReadAnew() {
    var it = after([(0, 0, 250), (stands, 0, 250)])
    it.look(from: 150, to: 500, of: 500, at: 0.4)
    it.look(from: 150, to: 500, of: 500, at: soon(0.4))
    #expect(!it.isRead)
    #expect(!after([(0, 0, 0), (stands, 0, 0)], tall: 0).isRead, "nothing is there to be read")
    // The app was away in between.
    var away = after([(0, 0, 400)])
    away.rest()
    away.look(from: 0, to: 400, of: 400, at: 60)
    #expect(!away.isRead && away.comes)
}

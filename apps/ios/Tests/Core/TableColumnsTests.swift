import CoreGraphics
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

@Test func aTableThatFitsKeepsItsColumns() {
    #expect(TableColumns.widths([40, 100, 60], in: 400, spacing: 10, least: 140) == [40, 100, 60])
    #expect(TableColumns.widths([], in: 400, spacing: 10, least: 140) == [])
}

@Test func aLongColumnTakesTheRoomTheShortOnesLeave() {
    let widths = TableColumns.widths([40, 1200, 60], in: 700, spacing: 10, least: 140)
    #expect(widths == [40, 580, 60])
    #expect(widths.reduce(0, +) + 20 == 700, "it fills its place")
}

@Test func longColumnsShareAndTheLongerGetsMore() {
    let widths = TableColumns.widths([50, 400, 1600], in: 670, spacing: 10, least: 140)
    #expect(widths[0] == 50)
    #expect(widths[1] < widths[2])
    #expect(abs(widths.reduce(0, +) + 20 - 670) < 0.01)
}

@Test func aNarrowPlaceKeepsLongColumnsReadableAndScrolls() {
    #expect(TableColumns.widths([50, 400, 900], in: 200, spacing: 10, least: 140) == [50, 140, 140])
}

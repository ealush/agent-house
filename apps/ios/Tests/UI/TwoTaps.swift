import XCTest

/// Two taps at one point as a person makes them, about a quarter of a second apart. XCUITest has
/// nothing between `doubleTap`, which is over before an agent can ask again, and two `tap`s, which
/// wait for the app to be idle in between. So the touches are sent as XCUITest sends its own, by
/// name, and this fails, not passes, where a later Xcode has none by that name.
@MainActor
enum TwoTaps {
    struct Missing: Error, CustomStringConvertible { let description: String }

    /// The time between the two as it came out.
    static func tap(_ point: CGPoint, apart gap: Double) throws -> Double {
        let start = Date()
        try touch(point)
        let left = gap - Date().timeIntervalSince(start)
        if left > 0 { usleep(UInt32(left * 1_000_000)) }
        let second = Date()
        try touch(point)
        return second.timeIntervalSince(start)
    }

    private static func touch(_ point: CGPoint) throws {
        typealias MakeRecord = @convention(c) (AnyObject, Selector, NSString, Int) -> Unmanaged<AnyObject>
        typealias MakeTouch = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Unmanaged<AnyObject>
        typealias Lift = @convention(c) (AnyObject, Selector, Double) -> Void
        typealias Add = @convention(c) (AnyObject, Selector, AnyObject) -> Void
        typealias Send = @convention(c) (AnyObject, Selector, AutoreleasingUnsafeMutablePointer<NSError?>?) -> Bool

        let empty = try new("XCSynthesizedEventRecord")
        let (named, record) = try method(empty, "initWithName:interfaceOrientation:", as: MakeRecord.self)
        let event = record(empty, named, "a tap", UIInterfaceOrientation.portrait.rawValue).takeUnretainedValue()
        let blank = try new("XCPointerEventPath")
        let (at, begin) = try method(blank, "initForTouchAtPoint:offset:", as: MakeTouch.self)
        let path = begin(blank, at, point, 0).takeUnretainedValue()
        let (up, lift) = try method(path, "liftUpAtOffset:", as: Lift.self)
        lift(path, up, 0.04)
        let (adding, add) = try method(event, "addPointerEventPath:", as: Add.self)
        add(event, adding, path)
        let (sending, send) = try method(event, "synthesizeWithError:", as: Send.self)
        var error: NSError?
        guard send(event, sending, &error) else { throw error ?? Missing(description: "the touch wasn't sent") as Error }
    }

    private static func new(_ name: String) throws -> AnyObject {
        guard let made = NSClassFromString(name) as? NSObject.Type else { throw Missing(description: "this Xcode has no \(name)") }
        return made.perform(NSSelectorFromString("alloc")).takeUnretainedValue()
    }

    private static func method<T>(_ object: AnyObject, _ name: String, as _: T.Type) throws -> (Selector, T) {
        let selector = NSSelectorFromString(name)
        guard let object = object as? NSObject, object.responds(to: selector) else { throw Missing(description: "this Xcode has no \(name)") }
        return (selector, unsafeBitCast(object.method(for: selector), to: T.self))
    }
}

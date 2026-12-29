import UserNotifications

extension AlertWords {
    /// Onto the placeholder Apple delivered.
    func write(to content: UNMutableNotificationContent) {
        content.title = title
        content.subtitle = ""
        content.body = body
        if let badge { content.badge = NSNumber(value: badge) }
        content.sound = sound ? .default : nil
        content.threadIdentifier = thread
        content.categoryIdentifier = category
        content.interruptionLevel = timeSensitive ? .timeSensitive : .active
        content.userInfo = userInfo
    }
}

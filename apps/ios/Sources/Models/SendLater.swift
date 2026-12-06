import Foundation

/// Send Later: the quick times a message to a session can wait for, and the job that carries it
/// (`apps/server/web/sendLater.ts`). A job under the hood: it shows in Jobs, can be paused, and runs
/// on the host with this app closed.
enum SendLater {
    struct Choice: Equatable, Identifiable, Sendable {
        let id: String
        let title: String
        let at: Date
    }

    /// In an hour; this evening (6 pm) while it is before 5 pm; tomorrow morning (9 am); Monday
    /// morning from Friday on.
    static func choices(now: Date, calendar: Calendar = .current) -> [Choice] {
        func day(_ offset: Int, hour: Int) -> Date {
            let d = calendar.date(byAdding: .day, value: offset, to: now) ?? now
            return calendar.date(bySettingHour: hour, minute: 0, second: 0, of: d) ?? d
        }
        var out = [Choice(id: "hour", title: "In an Hour", at: now.addingTimeInterval(3600))]
        if calendar.component(.hour, from: now) < 17 { out.append(Choice(id: "evening", title: "This Evening", at: day(0, hour: 18))) }
        out.append(Choice(id: "tomorrow", title: "Tomorrow Morning", at: day(1, hour: 9)))
        let weekday = calendar.component(.weekday, from: now)  // 1 Sunday … 7 Saturday
        if weekday == 6 || weekday == 7 || weekday == 1 {
            out.append(Choice(id: "monday", title: "Monday Morning", at: day(weekday == 1 ? 1 : 9 - weekday, hour: 9)))
        }
        return out
    }

    /// The job that sends `text` to `uid` at `at`: done once the agent has it, and it says so when it lands.
    static func draft(uid: String, title: String, text: String, at: Date) -> JobDraft {
        var d = JobDraft()
        d.kind = .send
        d.target = uid
        d.text = text
        d.when = .at
        d.at = at
        d.untilDelivered = true
        d.notify = true
        let first = text.split(separator: "\n", omittingEmptySubsequences: true).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? "Message"
        d.name = String("Send to \(title): \(first)".prefix(120))
        return d
    }
}

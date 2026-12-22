/// Presentation vocabulary only. SessionDTO.Status and delivery decisions stay with their owners.
/// The web uses packages/design/status.json directly. StatusColorsTests pins these same pairs.
enum DisplayState: Hashable, Sendable {
    case session(StatusWord)
    case queued, sending, checkingDelivery, delivered, failed, error, ended, offline, unavailable

    static let all: [DisplayState] = StatusWord.allCases.map(DisplayState.session)
        + [.queued, .sending, .checkingDelivery, .delivered, .failed, .error, .ended, .offline, .unavailable]

    var label: String {
        switch self {
        case .session(let word): word.label
        case .queued: "queued"
        case .sending: "sending"
        case .checkingDelivery: "checking delivery"
        case .delivered: "delivered"
        case .failed: "failed"
        case .error: "error"
        case .ended: "ended"
        case .offline: "offline"
        case .unavailable: "unavailable"
        }
    }

    var tone: StatusTone {
        switch self {
        case .session(.needsYou): .request
        case .session(.working): .run
        case .session(.limited): .limited
        case .session(.idle), .ended, .offline, .unavailable: .quiet
        case .session(.done), .session(.newOutput), .delivered: .done
        case .queued, .sending, .checkingDelivery: .neutral
        case .failed, .error: .danger
        }
    }
}

enum StatusTone: String, Sendable, CaseIterable {
    case request, run, limited, done, quiet, neutral, danger
}

struct StatusColors: Hashable, Sendable {
    var ink: String
    var base: String

    var contrast: Double {
        let a = ThemePalette.luminance(ink), b = ThemePalette.luminance(base)
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }
}

extension ThemePalette {
    /// An opaque base keeps the same contrast on a row, a selected row and over glass.
    /// Same sRGB mixing and fallback order as web/statusColors.ts.
    func statusColors(_ tone: StatusTone) -> StatusColors {
        let color: String = switch tone {
        case .request: accentInk
        case .run: run
        case .done: done
        case .limited: limited
        case .danger: danger
        case .quiet: muted
        case .neutral: text2
        }
        let base: String = switch tone {
        case .request: accentStrong
        case .neutral, .quiet: raised
        default: Self.mix(surface, color, 0.12)
        }
        var pair = StatusColors(ink: color, base: base)
        if pair.contrast < 4.5 {
            if tone == .request {
                for step in 1...20 {
                    pair.base = Self.mix(base, text, Double(step) / 20)
                    if pair.contrast >= 4.5 { break }
                }
            } else {
                pair.ink = text
                if pair.contrast < 4.5 { pair.base = surface }
            }
        }
        return pair
    }
}

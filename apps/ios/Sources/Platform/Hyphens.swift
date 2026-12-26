import Foundation
import NaturalLanguage

/// Where a long word may break. A word wider than its line ("Datenschutzgrundverordnungskonforme" in a phone's answer,
/// "Benachrichtigungen" at the accessibility text sizes) was cut wherever the line ended, with nothing to say it goes on.
enum Hyphens {
    /// The shortest word that may be wider than a phone's answer: at the usual sizes, and at the accessibility ones.
    static func shortest(large: Bool) -> Int { large ? 12 : 32 }

    /// `text` with a soft hyphen (drawn only where a line breaks at it) at each place its language lets a long word
    /// break. Names in code (`fetchUsers`, `users_cache`, `date-formatter`, a path) stay as they are: a hyphen would be read as theirs.
    static func soft(_ text: String, large: Bool) -> String {
        let shortest = shortest(large: large)
        guard text.split(whereSeparator: \.isWhitespace).contains(where: { $0.count >= shortest }) else { return text }
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        guard let language = recognizer.dominantLanguage else { return text }
        let locale = Locale(identifier: language.rawValue) as CFLocale
        guard CFStringIsHyphenationAvailableForLocale(locale) else { return text }
        var out = ""
        var word = ""
        for character in text + "\n" {
            if !character.isWhitespace { word.append(character); continue }
            out += broken(word, shortest, locale)
            out.append(character)
            word = ""
        }
        out.removeLast()
        return out
    }

    private static func broken(_ word: String, _ shortest: Int, _ locale: CFLocale) -> String {
        let bare = word.trimmingCharacters(in: .punctuationCharacters)
        guard bare.count >= shortest, bare.allSatisfy({ $0.isLetter || $0 == "-" }), bare.split(separator: "-").allSatisfy({ part in !part.dropFirst().contains(where: \.isUppercase) || part.allSatisfy(\.isUppercase) }),
              // "internationalization-checker" is a name; "Enterprise-Mandanten" isn't.
              !bare.contains("-") || bare.contains(where: \.isUppercase)
        else { return word }
        let whole = NSMutableString(string: word)
        var end = whole.length
        while end > 0 {
            let at = CFStringGetHyphenationLocationBeforeIndex(word as CFString, end, CFRange(location: 0, length: (word as NSString).length), 0, locale, nil)
            guard at != kCFNotFound, at > 0, at < end else { break }
            if whole.character(at: at - 1) != 0x2D { whole.insert("\u{AD}", at: at) }
            end = at
        }
        return whole as String
    }
}

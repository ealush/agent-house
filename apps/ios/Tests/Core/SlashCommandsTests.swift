import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// The same ranking the iPhone and the Mac app use (`CompletionTrigger.rank`), matching the web's.
@Test func aSlashMenuKeepsTheWholeListAndFindsAnAlias() {
    let commands = (0..<80).map { SlashCommand(name: "cmd-\($0)", description: "Number \($0)", source: "built-in") }
        + [SlashCommand(name: "new", description: "Start a fresh conversation (/clear)", source: "built-in")]
    let all = CompletionTrigger.rank(commands, query: "")
    #expect(all.count == 81)
    #expect(all.first?.label == "/cmd-0")
    #expect(all.last?.label == "/new")
    let found = CompletionTrigger.rank(commands, query: "clear")
    #expect(found.map(\.label) == ["/new"])
    #expect(found.first?.value == "/new ")
}

@Test func anExactAliasBeatsANameThatOnlyContainsIt() {
    let commands = [
        SlashCommand(name: "compact", description: "Summarize the conversation", source: "built-in"),
        SlashCommand(name: "tree", description: "History as a tree", source: "built-in"),
        SlashCommand(name: "timeline", description: "A timeline", source: "built-in"),
        SlashCommand(name: "theme", description: "Switch the color theme (/t)", source: "built-in"),
        SlashCommand(name: "deep-research", description: "Research a question", source: "built-in"),
        SlashCommand(name: "remote", description: "Control this computer (/rc, /remote-control)", source: "built-in"),
        SlashCommand(name: "config-agents", description: "Agent definitions (/agents)", source: "built-in"),
        SlashCommand(name: "settings", description: "Settings (/config, /preferences, /prefs)", source: "built-in"),
        SlashCommand(name: "new", description: "Start a fresh conversation (/clear)", source: "built-in"),
        SlashCommand(name: "local:clear", description: "Not the alias of new", source: "project"),
    ]
    #expect(CompletionTrigger.rank(commands, query: "t").first?.label == "/theme")
    #expect(CompletionTrigger.rank(commands, query: "rc").first?.label == "/remote")
    #expect(CompletionTrigger.rank(commands, query: "config").first?.label == "/settings")
    #expect(CompletionTrigger.rank(commands, query: "clear").first?.label == "/new")
    #expect(CompletionTrigger.rank(commands, query: "clear").map(\.label) == ["/new", "/local:clear"])
    // A prefix of an alias does not climb over a name that starts with those letters.
    #expect(CompletionTrigger.rank(commands, query: "c").first?.label == "/compact")
}

@Test func onlyABuiltInsDescriptionEndsInItsAliases() {
    let commands = [
        SlashCommand(name: "tidy", description: "Like the built-in (/clear)", source: "skill"),
        SlashCommand(name: "clear", description: "Start over", source: "built-in"),
    ]
    #expect(CompletionTrigger.rank(commands, query: "clear").map(\.label) == ["/clear", "/tidy"])
    #expect(CompletionTrigger.rank(commands, query: "c").map(\.label) == ["/clear", "/tidy"])
}

@Test func slashCompletesOnlyAtTheStartOfTheMessage() {
    #expect(CompletionTrigger.at("/eff", caret: 4)?.kind == .slash)
    #expect(CompletionTrigger.at("/eff", caret: 4)?.query == "eff")
    #expect(CompletionTrigger.at("please /clear", caret: 13) == nil)
    #expect(CompletionTrigger.at("/local:compact", caret: 14)?.query == "local:compact")
}

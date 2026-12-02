import Foundation
import Testing
#if SWIFT_PACKAGE
@testable import AgentHubKit
#else
@testable import AgentHubNative
#endif

/// A bot's summary as CodeRabbit writes it: a linked button picture, disclosure sections inside an
/// <h6>, icons, a table of SVG badges with <br> in a cell, a task list behind <strong title>.
private let botSummary = """
<!-- This is an auto-generated comment: summarize by coderabbit.ai -->
<a href="https://app.example.com/change-stack/pull/334?scope=X&amp;cs_source=review_comment"><picture><source media="(prefers-color-scheme: dark)" srcset="https://assets.example.com/explain-change-dark.svg"><source media="(prefers-color-scheme: light)" srcset="https://assets.example.com/explain-change.svg"><img src="https://assets.example.com/explain-change.svg" alt="Explain Change →" height="32"></picture></a>

## Walkthrough

`DispatchSheet` now creates its models once.

| Layer / File(s) | Summary |
|---|---|
|**Sheet model lifecycle** <br> `apps/ios/Sources/ReviewViews.swift`|Creates the models on appear.|
| Title check | ![Passed](https://assets.example.com/pre-merge-checks-passed.svg) |

<details>
<summary><strong>Merge Risk:</strong> <strong><picture><img src="https://assets.example.com/risk-16.svg" width="16" height="16" alt=""></picture> Minimal</strong> · up to <code>small</code></summary>
<br>

Only the sheet changes.

</details>

<h6>
<details>
<summary><strong><picture><img src="https://assets.example.com/info.svg" alt=""></picture> Recent review info</strong></summary>
<dl>
<dd>
<br>

<!-- review_info_content -->
- **Run ID**: `0d80c607`
- [ ] <!-- {"checkboxId":"2708ad07"} --> <strong title="Keep fixing CodeRabbit findings">Autofix</strong> · Keep fixing findings

</dd>
</dl>
</details>
</h6>

<sub>Thanks for using <a href="https://example.com/rabbit">CodeRabbit</a>!</sub>
"""

@MainActor @Test func githubHTMLReadsAsGitHubShowsIt() {
    let blocks = ReviewContextText.markdown(botSummary)
    let shown = Markdown.plain(blocks)
    for tag in ["<a ", "<picture", "<source", "<img", "<strong", "<summary", "<details", "<h6", "<br", "<dl", "<dd", "<sub", "<!--", "</"] {
        #expect(!shown.contains(tag), "\(tag) is drawn as text")
    }
    #expect(!blocks.contains { if case .html = $0 { true } else { false } })
    // The button is a link named for its picture, its address unescaped.
    #expect(blocks.contains { if case .paragraph(let i) = $0 { i == [.link(text: [.text("Explain Change →")], url: "https://app.example.com/change-stack/pull/334?scope=X&cs_source=review_comment")] } else { false } })
    // The table keeps its rows; an SVG badge leaves its name.
    guard let table = blocks.first(where: { if case .table = $0 { true } else { false } }), case .table(_, _, let rows) = table else { Issue.record("no table"); return }
    #expect(rows.count == 2)
    #expect(rows[1][1].map(\.plain).joined() == "Passed")
    #expect(rows[0][0].contains(.code("apps/ios/Sources/ReviewViews.swift")))
    // Bold from <strong>, with or without attributes; code from <code>.
    #expect(shown.contains("Merge Risk:"))
    #expect(shown.contains("Recent review info"))
    #expect(shown.contains("Autofix · Keep fixing findings"))
    #expect(shown.contains("Thanks for using CodeRabbit!"))
    #expect(!shown.contains("**"))
}

@Test func githubHTMLLeavesCodeAndLookalikesAlone() {
    let source = """
    Use `<details>` for long output, and Vec<T> or <https://example.com> as written.

    ```html
    <!-- kept -->
    <details><summary>example</summary></details>
    ```

    <b>bold</b> and <img src="https://example.com/shot.png" alt="A shot">
    """
    let text = GitHubHTML.markdown(source)
    #expect(text.contains("`<details>`"))
    #expect(text.contains("Vec<T>"))
    #expect(text.contains("<https://example.com>"))
    #expect(text.contains("```html\n<!-- kept -->\n<details><summary>example</summary></details>\n```"))
    #expect(text.contains("**bold**"))
    // A picture the app can draw stays a picture.
    #expect(text.contains("<img src=\"https://example.com/shot.png\" alt=\"A shot\">"))
    // Text without HTML comes back as it was.
    #expect(GitHubHTML.markdown("Plain *words*.") == "Plain *words*.")
}

@Test func githubHTMLHeadingsAndLinesBecomeMarkdown() {
    #expect(GitHubHTML.markdown("<h3 align=\"center\">Release <em>notes</em></h3>\nNext").contains("### Release *notes*"))
    #expect(GitHubHTML.markdown("one<br>two") == "one\ntwo")
    #expect(GitHubHTML.markdown("| a<br/>b | c |") == "| a b | c |")
    #expect(GitHubHTML.markdown("<a href=\"https://x.example/a b\">x</a>") == "[x](https://x.example/a%20b)")
    #expect(GitHubHTML.markdown("<a href=\"https://x.example\"><img src=\"https://x.example/i.svg\" alt=\"\"></a>").isEmpty)
}

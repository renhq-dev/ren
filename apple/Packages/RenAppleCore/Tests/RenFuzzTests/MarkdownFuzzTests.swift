#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif
import RenMarkdown
import Testing

private struct Xorshift64 {
    var state: UInt64

    mutating func next() -> UInt64 {
        state ^= state << 13
        state ^= state >> 7
        state ^= state << 17
        return state
    }

    mutating func document() -> String {
        let bytes = (0..<(next() % 16)).map { _ in UInt8(truncatingIfNeeded: next()) }
        let noise = String(decoding: bytes, as: UTF8.self)
        let fragments = [
            "```swift\nlet x = 1\n``", "~~~py\n# 🐈\n~~~", "````\n```\n````", "1. One\n   - Two\n     ```sh\n     ls\n     `",
            "- Item\n  - Nested", "10. ```sh\nx\n11. Next", "|A|B|\n|:-|-:|\n|x\\|y|2|", "a|b\n-|-\n|",
            "[V](file:///tmp/%.html \"visual\")", "[V](file:///tmp/a.html \"visual\"", "![a](a.png) trailing",
            "![x](file:///tmp/x.mp4)", "[x](jAvAsCrIpT:alert(1))", "[x](data:text/html,x)", "[x](vbscript:x)",
            "[x](java&#x73;cript:x)", "[x](java\tscript:x)", "[@x](thread://host:demo)", "[a](https://example.test)",
            "## 中文 👩🏿‍💻", "> العربية עִבְרִית e\u{301}", "---", "- ", "* ", "1. ", "\n", "[]()\\**", noise,
        ]
        let count = 2 + next() % 4
        var chunks = [noise]
        for _ in 0..<count {
            chunks.append(fragments[Int(next() % UInt64(fragments.count))])
        }
        return chunks.joined(separator: next() & 1 == 0 ? "\n" : "\r\n")
    }
}

@MainActor
private func safeAndDeterministic(_ block: MarkdownBlock) -> Bool {
    let output = MarkdownFormatter.format(block)
    guard output.isEqual(to: MarkdownFormatter.format(block)) else { return false }
    var safe = true
    output.enumerateAttribute(.link, in: NSRange(location: 0, length: output.length)) { value, _, _ in
        guard let value else { return }
        let target = String(describing: value).lowercased()
        if !["http://", "https://", "thread://", "mailto:", "file://"].contains(where: target.hasPrefix) {
            safe = false
        }
    }
    return safe
}

@MainActor @Test func markdownStreamingPrefixes() {
    for seed in 1...512 {
        var random = Xorshift64(state: UInt64(seed))
        let text = random.document()
        var parser = MarkdownBlockSplitter()
        var previous: [MarkdownBlock] = []
        var prefix = ""
        for end in text.unicodeScalars.indices + [text.endIndex] {
            let blocks = parser.blocks
            guard blocks.starts(with: previous.dropLast()), blocks.starts(with: parser.settled),
                  blocks == MarkdownBlockSplitter.split(prefix, streaming: true),
                  blocks.dropFirst(max(0, previous.count - 1)).allSatisfy({ safeAndDeterministic($0) }) else {
                Issue.record("Markdown seed \(seed), prefix \(prefix.debugDescription), previous \(previous), blocks \(blocks)")
                return
            }
            previous = blocks
            if end != text.endIndex {
                let scalar = text.unicodeScalars[end]
                prefix.unicodeScalars.append(scalar)
                parser.append(String(scalar))
            }
        }
        let final = parser.finished()
        guard final.starts(with: previous.dropLast()), final == MarkdownBlockSplitter.split(text),
              final.allSatisfy({ safeAndDeterministic($0) }) else {
            Issue.record("Markdown seed \(seed), final \(text.debugDescription), blocks \(final)")
            return
        }
    }
}

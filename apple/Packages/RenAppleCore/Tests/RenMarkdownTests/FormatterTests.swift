import AppKit
import RenMarkdown
import Testing

@MainActor
private func format(_ text: String) throws -> NSAttributedString {
    let block = try #require(MarkdownBlockSplitter.split(text).first)
    return MarkdownFormatter.format(block)
}

private func links(_ text: NSAttributedString) -> [(String, String)] {
    var result: [(String, String)] = []
    text.enumerateAttribute(.link, in: NSRange(location: 0, length: text.length)) { value, range, _ in
        if let value {
            result.append(((text.string as NSString).substring(with: range), String(describing: value)))
        }
    }
    return result
}

@MainActor @Test func unicodeLinks() throws {
    let result = try format("中文 👩🏽‍💻 [שָׁלוֹם](thread://one) [@مرحبا](thread://two) [e\u{301}](thread://host:three) [👨‍👩‍👧](https://example.test)")
    #expect(result.string == "中文 👩🏽‍💻 @שָׁלוֹם @مرحبا @e\u{301} 👨‍👩‍👧")
    #expect(links(result).map(\.0) == ["@שָׁלוֹם", "@مرحبا", "@e\u{301}", "👨‍👩‍👧"])
    #expect(links(result).map(\.1) == ["thread://one", "thread://two", "thread://host:three", "https://example.test"])
    #expect(result.length == result.string.utf16.count)
    #expect(result.attribute(.underlineStyle, at: result.length - 1, effectiveRange: nil) == nil)
    #expect(result.attribute(.foregroundColor, at: result.length - 1, effectiveRange: nil) as? NSColor == .controlAccentColor)
}

@MainActor @Test func linkPolicy() throws {
    let text = "[a](http://example.test) [b](mailto:test) [c](file:///tmp/demo) [@@x](thread://demo) `[x](thread://demo)`"
    let result = try format(text)
    #expect(links(result).map(\.0) == ["a", "b", "c", "@x"])
    #expect(result.string.hasSuffix("[x](thread://demo)"))
    for destination in ["javascript:alert(1)", "jAvAsCrIpT:go", "data:text/plain,hi", "vbscript:go", "custom:go", "java&#x73;cript:go", "thread://a?q=1"] {
        let rejected = try format("[click](\(destination))")
        #expect(links(rejected).isEmpty)
    }
}

@MainActor @Test func headingHierarchy() throws {
    for level in 1...6 {
        let heading = try format(String(repeating: "#", count: level) + " Title")
        let font = try #require(heading.attribute(.font, at: 0, effectiveRange: nil) as? NSFont)
        #expect(font == NSFont.systemFont(ofSize: font.pointSize, weight: .semibold))
        let ink = heading.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor
        #expect(ink == (level <= 3 ? .labelColor : .secondaryLabelColor))
    }
    let prose = try format("🌐 **重要** and `code`")
    let range = (prose.string as NSString).range(of: "重要")
    #expect(prose.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont == NSFont.systemFont(ofSize: 16, weight: .semibold))
    #expect((prose.attribute(.font, at: prose.length - 1, effectiveRange: nil) as? NSFont)?.isFixedPitch == true)
}

@MainActor @Test func codeInkAndIndent() throws {
    let blocks = MarkdownBlockSplitter.split("1. Run\n   ```swift\n   let x = \"👨‍👩‍👧\" + 42\n   ```")
    let result = blocks.map { MarkdownFormatter.format($0) }
    let code = try #require(result.last)
    let entire = NSRange(location: 0, length: code.length)
    var inks = Set<NSColor>()
    code.enumerateAttributes(in: entire) { attrs, _, _ in
        if let color = attrs[.foregroundColor] as? NSColor { inks.insert(color) }
        #expect(attrs[.font] as? NSFont == NSFont.monospacedSystemFont(ofSize: 13, weight: .regular))
        #expect(attrs[.obliqueness] == nil)
    }
    #expect(inks.count >= 4)
    #expect(code.string == "let x = \"👨‍👩‍👧\" + 42")
    let styles = result.compactMap { $0.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle }
    #expect(styles.first?.headIndent == styles.last?.firstLineHeadIndent)
    #expect(styles.first?.headIndent == 32)
}

@MainActor @Test func tableFormatting() throws {
    let result = try format("Name|Count|Price\n:--|:--:|--:\n[Item](thread://x)|11|22")
    let style = try #require(result.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)
    #expect(style.tabStops.map(\.alignment) == [.left, .center, .right])
    #expect(links(result).map(\.0) == ["@Item"])
    let font = try #require(result.attribute(.font, at: result.length - 1, effectiveRange: nil) as? NSFont)
    #expect(font.fontDescriptor.object(forKey: .featureSettings) != nil)
    #expect(("11" as NSString).size(withAttributes: [.font: font]).width == ("88" as NSString).size(withAttributes: [.font: font]).width)
}

@MainActor @Test func nestedTablePositions() throws {
    let blocks = MarkdownBlockSplitter.split("1. Compare\n\n   A | B\n   --|--\n   1 | 2")
    let table = MarkdownFormatter.format(try #require(blocks.last))
    let style = try #require(table.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)
    #expect(style.headIndent > 0)
    #expect(style.tabStops.count == 2)
    #expect(style.tabStops.allSatisfy { $0.location > style.headIndent })
}

@MainActor @Test func remoteThreadLabels() throws {
    for id in ["one", "host:one"] {
        let target = "(thread://\(id))"
        let result = try format("See [hello `code`]\(target) [``name``]\(target) ![alt]\(target) `[raw]\(target)`")
        #expect(links(result).map(\.0) == ["@hello code", "@name"])
        #expect(links(result).map(\.1) == ["thread://\(id)", "thread://\(id)"])
    }
}

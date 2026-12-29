import RenMarkdown
import Testing

@Test func proseBoundaries() {
    let blocks = MarkdownBlockSplitter.split("# Title ##\r\nFirst\nsecond\n\n> One\n> Two\n* * *\n###### End\n####### Text")
    #expect(blocks.map(\.kind) == [.heading(level: 1), .paragraph, .quote, .thematicBreak, .heading(level: 6), .paragraph])
    #expect(blocks.map(\.text) == ["Title", "First\nsecond", "One\nTwo", "", "End", "####### Text"])
    #expect(blocks.map(\.index) == Array(blocks.indices))
}

@Test func nestedStepsAndFences() {
    let text = "10. One\n    - Two\n      wrapped\n      ````md sample\n      ```sh\n      ls\n      ```\n````\n11) Next"
    let blocks = MarkdownBlockSplitter.split(text)
    #expect(blocks.map(\.kind) == [
        .listItem(ordered: true, number: 10, indentLevel: 0),
        .listItem(ordered: false, number: nil, indentLevel: 1),
        .codeBlock(language: "md"),
        .listItem(ordered: true, number: 11, indentLevel: 0),
    ])
    #expect(blocks.map(\.text) == ["One", "Two\nwrapped", "```sh\nls\n```", "Next"])
    #expect(blocks.map(\.listIndent) == [4, 6, 6, 4])
}

@Test(arguments: [
    ("1. ```sh\nls\n```\n2. Next", "ls"),
    ("1. Run\n\n   ~~~sh\n   ls\n   ~~~\n2. Next", "ls"),
    ("1. Run\n\t```sh\n\tls\n   \t```\n2. Next", "ls"),
    ("1. Run\n   ```sh\n   ls\n2. Next", "ls"),
    ("1. Run\n   ```sh\n   2. literal\n   ```\n2. Next", "2. literal"),
    ("1. Run\n   ```sh\nfoo:\n\tbar\n   ```\n2. Next", "foo:\n\tbar"),
    ("1. Run\n   ```sh\n   foo:\n   \tbar\n   ```\n2. Next", "foo:\n\tbar"),
])
func stepCode(_ source: String, _ code: String) throws {
    let blocks = MarkdownBlockSplitter.split(source)
    let block = try #require(blocks.first { $0.kind == .codeBlock(language: "sh") })
    #expect(block.text == code)
    #expect(block.listIndent == blocks.first?.listIndent)
    #expect(blocks.last?.kind == .listItem(ordered: true, number: 2, indentLevel: 0))
}

@Test func unclosedListRecovery() {
    let text = "- Run:\n  ```sh\n  ls\n- Next\n\nEnd"
    #expect(MarkdownBlockSplitter.split(text).map(\.text) == ["Run:", "ls", "Next", "End"])
    let prefix = "10. Run:\n    ```sh\n    ls\n"
    for suffix in ["1", "11", "11.", "11. "] {
        #expect(MarkdownBlockSplitter.split(prefix + suffix, streaming: true).last?.text == "ls")
    }
}

@Test func confirmedMarkersStreamBeforeTheNewline() {
    let text = "1. Run\n   ```sh\n   ls\n2. Next"
    #expect(MarkdownBlockSplitter.split(text, streaming: true).map(\.text) == ["Run", "ls", "Next"])
    for marker in ["- Next", "### Next", "> Next"] {
        let source = "Intro\n" + marker
        #expect(MarkdownBlockSplitter.split(source, streaming: true).map(\.text) == ["Intro", "Next"])
    }
    let standalone = MarkdownBlockSplitter.split("Example:\n2. Run\n   ```sh\n   ls\n   ```")
    #expect(standalone.last?.listIndent == 0)
}

@Test func unsettledLines() {
    for line in ["```swift", "~~~", "![test](/tmp/x.png)", "[Demo](file:///tmp/demo.mp4)", "https://example.test/video.mov"] {
        let text = "Intro\n" + line
        #expect(MarkdownBlockSplitter.split(text, streaming: true).map(\.text) == ["Intro"])
        #expect(MarkdownBlockSplitter.split(text).count == 2)
        #expect(MarkdownBlockSplitter.split(text + "\n", streaming: true).count == 2)
    }
    for marker in ["```", "~~~~"] {
        let source = "  " + marker + " swift extra\n  let a = 1\n"
        for count in 1...marker.count {
            let partial = source + marker.prefix(count)
            let block = MarkdownBlockSplitter.split(partial, streaming: true).first
            #expect(block?.kind == .codeBlock(language: "swift"))
            #expect(block?.text == "let a = 1")
        }
    }
    #expect(MarkdownBlockSplitter.split("```x\na\n``").first?.text == "a\n``")
    #expect(MarkdownBlockSplitter.split("```js``` then words").first?.kind == .paragraph)
}

@Test func pipeTables() {
    let blocks = MarkdownBlockSplitter.split("Intro\nA | B | C\n:--|:-:|--:\n|a\\|b|2|3|\nx|y\n\nAfter")
    #expect(blocks.map(\.kind) == [
        .paragraph,
        .table(headers: ["A", "B", "C"], alignments: [.left, .center, .right], rows: [["a|b", "2", "3"], ["x", "y", ""]]),
        .paragraph,
    ])
    #expect(MarkdownBlockSplitter.split("A | B\n|---|").first?.kind == .paragraph)
}

@Test func visualPaths() {
    let file = "[Map](file:///tmp/a%20b%2520.html \"visual\")"
    #expect(MarkdownBlockSplitter.split(file).first?.kind == .visual(title: "Map", path: "/tmp/a b%20.html"))
    #expect(MarkdownBlockSplitter.split("[Map](file:///tmp/%.html \"visual\")").first?.kind == .visual(title: "Map", path: "/tmp/%.html"))
    #expect(MarkdownBlockSplitter.split("[Map](ren-visual://demo)").first?.kind == .visual(title: "Map", path: "ren-visual://demo"))
    for line in ["See " + file, file + " next", "[Map](file:///tmp/a.html)", "[Map](file:///tmp/a.txt \"visual\")", "[](file:///tmp/a.html \"visual\")"] {
        #expect(MarkdownBlockSplitter.split(line).first?.kind == .paragraph)
    }
}

@Test func standaloneMedia() {
    let text = [
        "![Title](/tmp/a.png \"alt\")", "![Demo](/tmp/clip.MOV)", "[clip.mp4](file:///tmp/clip.mp4)",
        "<https://example.test/a.webm?q=1>", "[Play](sandbox:/tmp/v.ogv)", "Inline ![Test](a.png)",
    ].joined(separator: "\n")
    #expect(MarkdownBlockSplitter.split(text).map(\.kind) == [
        .image(alt: "Title", src: "/tmp/a.png"),
        .video(caption: "Demo", src: "/local-video?path=%2Ftmp%2Fclip.MOV"),
        .video(caption: "", src: "/local-video?path=%2Ftmp%2Fclip.mp4"),
        .video(caption: "", src: "https://example.test/a.webm?q=1"),
        .video(caption: "Play", src: "/local-video?path=%2Ftmp%2Fv.ogv"),
        .paragraph,
    ])
}

@Test func streamingSnapshots() {
    let text = "# A\r\nIntro\nA|B\n:-|-:\n1|2\n\n1. Step\n   - ```sh\n     pwd\n     ```\n2. Next\n\n![x](a) caption\n\nEnd"
    var parser = MarkdownBlockSplitter()
    for scalar in text.unicodeScalars {
        let before = parser.blocks
        parser.append(String(scalar))
        #expect(parser.blocks.starts(with: before.dropLast()))
    }
    #expect(parser.finished() == MarkdownBlockSplitter.split(text))
    #expect(parser.settled.count == 8)
}

@Test func splitCarriageReturn() {
    for marker in ["- ", "* ", "1. "] {
        var parser = MarkdownBlockSplitter()
        parser.append("Intro\r\n" + marker + "\r")
        let before = parser.blocks
        parser.append("\n")
        #expect(parser.blocks.starts(with: before.dropLast()))
    }
    var parser = MarkdownBlockSplitter()
    parser.append("```swift\r\nlet x = 1\r\n```\r")
    #expect(parser.blocks.last?.text == "let x = 1")
    parser.append("\n")
    #expect(parser.settled.last?.text == "let x = 1")
}

public enum TableColumnAlignment: Sendable, Equatable {
    case left, center, right
}

public enum MarkdownBlockKind: Sendable, Equatable {
    case heading(level: Int)
    case paragraph
    case listItem(ordered: Bool, number: Int?, indentLevel: Int)
    case quote
    case codeBlock(language: String)
    case table(headers: [String], alignments: [TableColumnAlignment], rows: [[String]])
    case image(alt: String, src: String)
    case video(caption: String, src: String)
    case visual(title: String, path: String)
    case thematicBreak
}

public struct MarkdownBlock: Sendable, Equatable {
    public let index: Int
    public let kind: MarkdownBlockKind
    public let text: String
    public let listIndent: Int
}

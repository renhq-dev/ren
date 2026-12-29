import Foundation

public struct MarkdownBlockSplitter: Sendable {
    public private(set) var settled: [MarkdownBlock] = []

    private enum OpenBlock {
        case paragraph
        case quote
        case listItem
        case code(Fence)
        case table([String], [TableColumnAlignment])
    }

    private var open: OpenBlock?
    private var lines: [String] = []
    private var list: [ListMarker] = []
    private var pending = ""

    public init() {}

    public static func split(_ text: String, streaming: Bool = false) -> [MarkdownBlock] {
        var parser = Self()
        parser.append(text)
        return streaming ? parser.blocks : parser.finished()
    }

    private var pendingLine: String {
        pending.last == "\r" ? String(pending.dropLast()) : pending
    }

    public mutating func append(_ chunk: String) {
        guard chunk.utf8.contains(10) else {
            pending += chunk
            return
        }
        for part in chunk.utf8.split(separator: 10, omittingEmptySubsequences: false) {
            if part.startIndex != chunk.startIndex {
                consume(MarkdownLine(pendingLine))
                pending = ""
            }
            pending += String(decoding: part, as: UTF8.self)
        }
    }

    public var blocks: [MarkdownBlock] {
        var preview = self
        let tail = pendingLine
        if !tail.isEmpty {
            let line = MarkdownLine(tail)
            preview.consume(line, partial: true)
            if open != nil && preview.settled.count > settled.count && !line.startsNewBlock {
                preview = self
            }
        }
        preview.flush()
        return preview.settled
    }

    public func finished() -> [MarkdownBlock] {
        var result = self
        let tail = pendingLine
        if !tail.isEmpty { result.consume(MarkdownLine(tail)) }
        while case .code(let fence) = result.open, result.recoverOutside(fence) {}
        result.flush()
        return result.settled
    }

    private mutating func emit(_ kind: MarkdownBlockKind, _ text: String) {
        let indent = list.reduce(0) { $0 + ListMarker.indent(for: $1.number) }
        settled.append(MarkdownBlock(index: settled.count, kind: kind, text: text, listIndent: indent))
    }

    private mutating func flush() {
        guard let open else { return }
        switch open {
        case .paragraph:
            emit(.paragraph, lines.joined(separator: "\n"))
        case .quote:
            emit(.quote, lines.joined(separator: "\n"))
        case .listItem:
            let number = list.last?.number
            emit(.listItem(ordered: number != nil, number: number, indentLevel: list.count - 1),
                 lines.joined(separator: "\n"))
        case .code(let fence):
            emit(.codeBlock(language: fence.language), fence.code(lines))
        case .table(let headers, let alignments):
            let rows = lines.dropFirst(2).map { line in
                let cells = MarkdownLine.cells(line)
                return headers.indices.map { $0 < cells.count ? cells[$0] : "" }
            }
            emit(.table(headers: headers, alignments: alignments, rows: rows), lines.joined(separator: "\n"))
        }
        lines.removeAll(keepingCapacity: true)
        self.open = nil
    }

    private mutating func recoverOutside(_ fence: Fence) -> Bool {
        guard fence.listColumn > 0, let outside = lines.firstIndex(where: {
            let line = MarkdownLine($0)
            return !line.body.isEmpty && line.column < fence.listColumn
        }) else { return false }
        let rest = lines[outside...]
        lines.removeSubrange(outside...)
        endStep()
        for line in rest { consume(MarkdownLine(line)) }
        return true
    }

    private mutating func endStep() {
        while lines.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { lines.removeLast() }
        flush()
    }

    private func nextStep(_ line: MarkdownLine, partial: Bool) -> Bool {
        list.contains { item in
            guard let number = item.number, line.column <= item.column + 1 else { return false }
            if line.item?.number == number + 1 { return true }
            return partial && !line.body.isEmpty && String(number + 1).hasPrefix(line.body)
        }
    }

    private mutating func consume(_ line: MarkdownLine, partial: Bool = false) {
        if case .code(let fence) = open {
            if fence.closes(line, partial: partial) {
                if !partial { flush() }
                return
            }
            if nextStep(line, partial: partial) {
                if partial && !line.startsNewBlock { return }
                endStep()
            } else if !partial, line.body.prefix(while: { $0 == fence.marker }).count >= fence.length,
                      Fence(line.body, column: line.column, listColumn: 0) != nil, recoverOutside(fence) {
                consume(line)
                return
            } else {
                lines.append(line.raw)
                return
            }
        }

        let trimmed = line.raw.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else {
            flush()
            return
        }
        if case .paragraph = open, let last = lines.last, last.contains("|"), trimmed.contains("|"),
           let table = line.tableHeader(last) {
            if partial { return }
            lines.removeLast()
            if !lines.isEmpty { flush() }
            open = .table(table.headers, table.alignments)
            lines = [last, trimmed]
            return
        }
        if let heading = line.heading {
            flush()
            list.removeAll()
            emit(.heading(level: heading.level), heading.text)
        } else if line.isRule {
            flush()
            list.removeAll()
            emit(.thematicBreak, "")
        } else if let item = line.item, canStartItem(item) {
            flush()
            trimList(to: item.column)
            list.append(item)
            open = .listItem
            if !partial, let fence = Fence(item.content, column: item.contentColumn, listColumn: item.contentColumn) {
                flush()
                open = .code(fence)
            } else {
                lines.append(String(item.content))
            }
        } else if let fence = openingFence(line) {
            if partial { return }
            flush()
            trimList(to: fence.column)
            open = .code(fence)
        } else if let media = MarkdownBlockKind.media(trimmed) {
            if partial { return }
            flush()
            list.removeAll()
            emit(media, trimmed)
        } else if line.column < 4, line.body.first == ">" {
            switch open {
            case .quote: break
            default:
                flush()
                list.removeAll()
                open = .quote
            }
            let content = line.body.dropFirst()
            lines.append(String(content.first == " " ? content.dropFirst() : content))
        } else {
            switch open {
            case .listItem, .paragraph: break
            case .table where trimmed.contains("|"): break
            default:
                flush()
                trimList(to: line.column)
                open = .paragraph
            }
            lines.append(trimmed)
        }
    }

    private func canStartItem(_ item: ListMarker) -> Bool {
        if case .paragraph = open, list.isEmpty {
            return !item.content.isEmpty && (item.number == nil || item.number == 1)
        }
        return true
    }

    private func openingFence(_ line: MarkdownLine) -> Fence? {
        let column = list.last { $0.contentColumn <= line.column }?.contentColumn ?? 0
        guard line.column <= column + 3 else { return nil }
        return Fence(line.body, column: line.column, listColumn: column)
    }

    private mutating func trimList(to column: Int) {
        while let last = list.last, last.contentColumn > column { list.removeLast() }
    }
}

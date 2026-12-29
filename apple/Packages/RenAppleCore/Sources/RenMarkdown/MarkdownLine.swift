import Foundation

struct MarkdownLine {
    let raw: String
    let column: Int
    let body: Substring

    init(_ raw: String) {
        self.raw = raw
        let indent = raw.prefix { $0 == " " || $0 == "\t" }
        column = Self.width(indent)
        body = raw.dropFirst(indent.count)
    }

    static func width(_ prefix: Substring) -> Int {
        prefix.reduce(0) { $0 + ($1 == "\t" ? 4 - $0 % 4 : 1) }
    }

    func dedented(by width: Int) -> String {
        var remaining = raw[...]
        var at = 0
        while let ch = remaining.first, ch == " " || ch == "\t" {
            at += ch == "\t" ? 4 - at % 4 : 1
            if at > width { break }
            remaining.removeFirst()
        }
        return String(remaining)
    }

    var item: ListMarker? {
        guard let first = body.first, "-+*0123456789".contains(first),
              let m = body.prefixMatch(of: #/([-+*]|[0-9]{1,9}[.)])([ \t]+|$)/#) else { return nil }
        let number = Int(m.1.dropLast())
        let content = body[m.range.upperBound...]
        let end = column + m.1.count
        let gap = Self.width(raw[..<content.startIndex]) - end
        return ListMarker(column: column, number: number, content: content,
                          contentColumn: end + (content.isEmpty || gap > 4 ? 1 : gap))
    }

    var startsNewBlock: Bool {
        if let item, !item.content.isEmpty {
            return item.number != nil || item.content.contains { !"-:| \t".contains($0) }
        }
        if column >= 4 { return false }
        if body.first == ">" { return body.count > 1 }
        return heading?.text.isEmpty == false
    }

    var heading: (level: Int, text: String)? {
        guard column < 4, body.first == "#",
              let m = body.prefixMatch(of: #/(#{1,6})(?=[ \t]|$)/#) else { return nil }
        let text = body[m.range.upperBound...].replacing(#/[ \t]+#+[ \t]*$/#, with: "")
        return (m.1.count, text.trimmingCharacters(in: .whitespaces))
    }

    var isRule: Bool {
        guard column < 4, let marker = body.first, "-*_".contains(marker) else { return false }
        var count = 0
        for ch in body {
            if ch == marker { count += 1 }
            else if ch != " " && ch != "\t" { return false }
        }
        return count >= 3
    }

    static func cells(_ text: String) -> [String] {
        var cells: [String] = []
        var cell = ""
        var escaped = false
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        for ch in trimmed {
            if ch == "|" && !escaped {
                cells.append(cell.trimmingCharacters(in: .whitespaces))
                cell = ""
            } else {
                if ch == "|" { cell.removeLast() }
                cell.append(ch)
            }
            escaped = ch == "\\" && !escaped
        }
        if trimmed.first == "|" { cells.removeFirst() }
        if !cell.isEmpty { cells.append(cell.trimmingCharacters(in: .whitespaces)) }
        return cells
    }

    func tableHeader(_ header: String) -> (headers: [String], alignments: [TableColumnAlignment])? {
        let headers = Self.cells(header)
        let cells = Self.cells(raw)
        guard !cells.isEmpty, cells.count == headers.count,
              cells.allSatisfy({ $0.wholeMatch(of: #/:?-+:?/#) != nil }) else { return nil }
        let alignments: [TableColumnAlignment] = cells.map { cell in
            if !cell.hasSuffix(":") { return .left }
            return cell.hasPrefix(":") ? .center : .right
        }
        return (headers, alignments)
    }
}

struct ListMarker {
    let column: Int
    let number: Int?
    let content: Substring
    let contentColumn: Int

    static func indent(for number: Int?) -> Int {
        guard let number else { return 2 }
        return max(2, String(number).count) + 2
    }
}

struct Fence {
    let marker: Character
    let length: Int
    let language: String
    let column: Int
    let listColumn: Int

    init?(_ body: Substring, column: Int, listColumn: Int) {
        guard let first = body.first, first == "`" || first == "~" else { return nil }
        let run = body.prefix { $0 == first }
        guard run.count >= 3 else { return nil }
        let info = body.dropFirst(run.count)
        guard first != "`" || !info.contains("`") else { return nil }
        marker = first
        length = run.count
        language = info.split(maxSplits: 1, whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        self.column = column
        self.listColumn = listColumn
    }

    func closes(_ line: MarkdownLine, partial: Bool) -> Bool {
        guard line.column <= listColumn + 3, line.body.first == marker else { return false }
        let run = line.body.prefix { $0 == marker }
        if partial && run.count == line.body.count { return true }
        return run.count >= length && line.body.dropFirst(run.count).allSatisfy { $0 == " " || $0 == "\t" }
    }

    func code(_ lines: [String]) -> String {
        let first = lines.lazy.map(MarkdownLine.init).first { !$0.body.isEmpty }
        let width = min(column, first?.column ?? 0)
        if width == 0 { return lines.joined(separator: "\n") }
        return lines.map { MarkdownLine($0).dedented(by: width) }.joined(separator: "\n")
    }
}

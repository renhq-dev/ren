import Foundation
#if canImport(UIKit)
import UIKit
private typealias Font = UIFont
private typealias Color = UIColor
#else
import AppKit
private typealias Font = NSFont
private typealias Color = NSColor
#endif

@MainActor
public enum MarkdownFormatter {
    #if canImport(UIKit)
    private static let primary = Color.label
    private static let secondary = Color.secondaryLabel
    private static let accent = Color.link
    #else
    private static let primary = Color.labelColor
    private static let secondary = Color.secondaryLabelColor
    private static let accent = Color.controlAccentColor
    #endif

    private typealias Attributes = [NSAttributedString.Key: Any]

    private struct Style {
        var size: CGFloat = 16
        var tracking: CGFloat = -0.011
        var leading: CGFloat = 1.6
        var strong = false
        var tabular = false
        var muted = false
    }

    public static func format(_ block: MarkdownBlock) -> NSAttributedString {
        let output = NSMutableAttributedString()
        let paragraph = NSMutableParagraphStyle()
        let indent = CGFloat(block.listIndent) * 8
        paragraph.headIndent = indent
        paragraph.firstLineHeadIndent = indent
        var style = Style()
        switch block.kind {
        case .heading(let level):
            switch level {
            case 1: style = Style(size: 24, tracking: -0.028, leading: 1.2)
            case 2: style = Style(size: 18, tracking: -0.02, leading: 1.3)
            default: style = Style(size: 15, tracking: -0.008, leading: 1.45, muted: level > 3)
            }
            style.strong = true
            output.append(inline(block.text, style))
        case .paragraph:
            output.append(inline(block.text, style))
        case .listItem(_, let number, _):
            let marker = number.map { "\($0)." } ?? "•"
            paragraph.firstLineHeadIndent = indent - CGFloat(ListMarker.indent(for: number)) * 8
            paragraph.tabStops = [NSTextTab(textAlignment: .left, location: indent)]
            output.append(NSAttributedString(string: marker + "\t", attributes: attributes(style)))
            output.append(inline(block.text, style))
        case .quote:
            paragraph.firstLineHeadIndent = 16
            paragraph.headIndent = 16
            style.muted = true
            output.append(inline(block.text, style))
        case .codeBlock(let language):
            style = Style(size: 13, tracking: 0, leading: 1.45)
            output.append(NSAttributedString(string: block.text, attributes: [
                .font: Font.monospacedSystemFont(ofSize: style.size, weight: .regular),
                .foregroundColor: primary,
            ]))
            highlight(output, language: language)
        case .table(let headers, let alignments, let rows):
            style.tabular = true
            table(headers, alignments, rows, into: output, paragraph: paragraph)
        case .image(let label, _), .video(let label, _), .visual(let label, _):
            output.append(NSAttributedString(string: label, attributes: attributes(style)))
        case .thematicBreak:
            return NSAttributedString(string: "⸻", attributes: attributes(Style(muted: true)))
        }
        paragraph.minimumLineHeight = style.size * style.leading
        output.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: output.length))
        return NSAttributedString(attributedString: output)
    }

    private static func attributes(_ style: Style, intent: InlinePresentationIntent = []) -> Attributes {
        let weight: Font.Weight = style.strong || intent.contains(.stronglyEmphasized) ? .semibold : .regular
        let font: Font
        var result: Attributes = [.foregroundColor: style.muted ? secondary : primary]
        if intent.contains(.code) {
            font = .monospacedSystemFont(ofSize: min(18, max(12, style.size * 0.875)), weight: weight)
        } else {
            let base = Font.systemFont(ofSize: style.size, weight: weight)
            font = style.tabular ? tabular(base) : base
            result[.kern] = style.size * style.tracking
        }
        result[.font] = font
        if intent.contains(.emphasized) { result[.obliqueness] = 0.2 }
        if intent.contains(.strikethrough) { result[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
        return result
    }

    private static func tabular(_ font: Font) -> Font {
        #if canImport(UIKit)
        let feature: [UIFontDescriptor.FeatureKey: Int] = [
            .type: kNumberSpacingType, .selector: kMonospacedNumbersSelector,
        ]
        let descriptor = font.fontDescriptor.addingAttributes([.featureSettings: [feature]])
        return Font(descriptor: descriptor, size: font.pointSize)
        #else
        let descriptor = font.fontDescriptor.addingAttributes([.featureSettings: [[
            kCTFontFeatureTypeIdentifierKey: kNumberSpacingType,
            kCTFontFeatureSelectorIdentifierKey: kMonospacedNumbersSelector,
        ]]])
        return Font(descriptor: descriptor, size: font.pointSize) ?? font
        #endif
    }

    private static func inline(_ text: String, _ style: Style) -> NSAttributedString {
        guard text.contains(where: { "*_~`[<&\\".contains($0) }) else {
            return NSAttributedString(string: text, attributes: attributes(style))
        }
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace, appliesSourcePositionAttributes: true
        )
        guard let parsed = try? AttributedString(markdown: text, options: options) else {
            return NSAttributedString(string: text, attributes: attributes(style))
        }
        let output = NSMutableAttributedString()
        for run in parsed.runs {
            var label = String(String.UnicodeScalarView(parsed[run.range].unicodeScalars))
            var attrs = attributes(style, intent: run.inlinePresentationIntent ?? [])
            if let target = link(run, in: text) {
                if target.lowercased().hasPrefix("thread://") {
                    label = "@" + label.drop(while: { $0 == "@" })
                }
                attrs[.link] = URL(string: target) ?? target as Any
                attrs[.foregroundColor] = accent
            }
            output.append(NSAttributedString(string: label, attributes: attrs))
        }
        return output
    }

    private static func link(_ run: AttributedString.Runs.Run, in text: String) -> String? {
        if let url = run.link {
            switch url.scheme?.lowercased() {
            case "https", "http": return url.host?.isEmpty == false ? url.absoluteString : nil
            case "mailto": return url.absoluteString
            case "file": return url.absoluteString.lowercased().hasPrefix("file://") ? url.absoluteString : nil
            case "thread":
                guard url.absoluteString.wholeMatch(of: #/(?i)thread:\/\/(?:[\w-]+(?:\.[\w-]+)*:)?[\w-]+\/?/#) != nil else { return nil }
                return url.absoluteString
            default: return nil
            }
        }
        guard let position = run.markdownSourcePosition, let range = Range(position, in: text),
              run.inlinePresentationIntent?.contains(.code) != true else { return nil }
        var before = text[..<range.lowerBound]
        while before.last == "`" { before.removeLast() }
        let after = text[range.upperBound...].drop(while: { $0 == "`" })
        guard before.last == "[", !before.hasSuffix("!["),
              let match = after.prefixMatch(of: #/(?i)\]\((thread:\/\/[\w-]+(?:\.[\w-]+)*:[\w-]+\/?)\)/#)
        else { return nil }
        return String(match.1)
    }

    private static func table(
        _ headers: [String], _ alignments: [TableColumnAlignment], _ rows: [[String]],
        into output: NSMutableAttributedString, paragraph: NSMutableParagraphStyle
    ) {
        var widths = Array(repeating: CGFloat.zero, count: headers.count)
        for (index, row) in ([headers] + rows).enumerated() {
            let style = Style(strong: index == 0, tabular: true)
            if index > 0 { output.append(NSAttributedString(string: "\n")) }
            for (column, text) in row.enumerated() {
                let cell = inline(text, style)
                widths[column] = max(widths[column], ceil(cell.size().width))
                output.append(NSAttributedString(string: "\t", attributes: attributes(style)))
                output.append(cell)
            }
        }
        var x = paragraph.headIndent + 4
        paragraph.tabStops = zip(alignments, widths).map { alignment, width in
            defer { x += width + 16 }
            switch alignment {
            case .left: return NSTextTab(textAlignment: .left, location: x)
            case .center: return NSTextTab(textAlignment: .center, location: x + width / 2)
            case .right: return NSTextTab(textAlignment: .right, location: x + width)
            }
        }
    }

    private static let tokens = #/\/\/[^\n]*|\/[\*][\s\S]*?\*\/|\#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b\d+(?:\.\d+)?\b|\b(?:let|var|const|func|fn|function|class|struct|enum|import|if|else|for|in|while|return|throw|try|catch|def|from|true|false|null|nil|async|await|public|private|case|switch|export|type|interface|echo)\b/#

    private static func highlight(_ output: NSMutableAttributedString, language: String) {
        let text = output.string
        let hashComments = ["py", "python", "sh", "bash", "zsh", "ruby", "yaml", "yml"].contains(language.lowercased())
        for match in text.matches(of: tokens) {
            let color: Color
            switch match.output.first {
            case "#" where !hashComments: continue
            case "/", "#": color = secondary
            case "\"", "'": color = .systemGreen
            case let ch? where ch.isNumber: color = .systemOrange
            default: color = .systemPurple
            }
            output.addAttribute(.foregroundColor, value: color, range: NSRange(match.range, in: text))
        }
    }
}

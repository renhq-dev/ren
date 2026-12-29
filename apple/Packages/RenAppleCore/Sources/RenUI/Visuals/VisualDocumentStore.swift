import Foundation
import RenDesign
import RenProtocol

enum VisualMode: Sendable {
    case inline, interactive

    var policy: String {
        let script = self == .inline ? "'none'" : "'unsafe-inline'"
        return "default-src 'none'; script-src \(script); style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"
    }
}

actor VisualDocumentStore {
    static let shared = VisualDocumentStore()

    private var cache: [String: String] = [:]
    private var order: [String] = []
    private var bytes = 0

    static func key(serverURL: String, path: String) throws -> String {
        let hostOrigin = try RenURLHelper.httpOrigin(from: serverURL).absoluteString
        return "\(hostOrigin)\0\(path)"
    }

    private func touch(_ key: String) {
        order.removeAll { $0 == key }
        order.append(key)
    }

    func rawHTML(serverURL: String, path: String) async throws -> String {
        let key = try Self.key(serverURL: serverURL, path: path)
        if let cached = cache[key] {
            touch(key)
            return cached
        }

        let edge = try RenEdgeURLBuilder(urlString: serverURL)
        let url = try edge.visual(path: path, token: UUID().uuidString.lowercased())
        let file = try await RenResourceLoader.download(URLRequest(url: url, timeoutInterval: 10))
        defer { try? FileManager.default.removeItem(at: file) }
        try Task.checkCancellation()
        guard let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 2 * 1024 * 1024 else {
            throw URLError(.dataLengthExceedsMaximum)
        }
        let html = try String(contentsOf: file, encoding: .utf8)
        bytes -= cache.updateValue(html, forKey: key)?.utf8.count ?? 0
        bytes += html.utf8.count
        touch(key)
        while bytes > 12 * 1024 * 1024 || order.count > 48 {
            bytes -= cache.removeValue(forKey: order.removeFirst())?.utf8.count ?? 0
        }
        return html
    }

    func document(serverURL: String, path: String, mode: VisualMode, theme: RenTheme) async throws -> String {
        let html = try await rawHTML(serverURL: serverURL, path: path)
        return Self.prepareHTML(html, mode: mode, theme: theme)
    }

    static func prepareHTML(_ html: String, mode: VisualMode, theme: RenTheme = .slate) -> String {
        let prefix = """
        <!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="\(mode.policy)">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>html{color-scheme:dark;background:transparent}body{margin:0;display:flow-root;font:15px -apple-system;color:#eef0f5}</style>
        """
        var markup = VisualMarkup(html[...])
        var result = prefix + markup.filtered(mode)
        if theme == .black {
            result += """
            <style>html:root{--bg:#111419;--surface:#191e26;--surface-subtle:#20262f;--hairline:#333944;
            --ink:#eef0f5;--muted:#b4bbca;--fill-muted:#252931;--accent-soft:#152336;
            --success-soft:#122820;--warn-soft:#2b2317;--danger-soft:#321e23}</style>
            """
        }
        return result
    }
}

private struct VisualMarkup {
    private var rest: Substring

    init(_ html: Substring) {
        rest = html
    }

    mutating func filtered(_ mode: VisualMode) -> String {
        var output = ""
        while let start = rest.firstIndex(of: "<") {
            output += rest[..<start]
            rest = rest[start...]
            if rest.hasPrefix("<!--") {
                guard let end = rest.dropFirst(4).firstMatch(of: #/--!?>/#) else { return output }
                rest = rest[end.range.upperBound...]
                output += " "
                continue
            }
            guard let match = rest.prefixMatch(of: #/(?i)<\s*(\/?)\s*([a-z][a-z0-9:._-]*|!doctype)(?=[\s/>]|$)/#) else {
                output += "&lt;"
                rest.removeFirst()
                continue
            }
            let name = match.2.lowercased()
            let tag = readTag(from: match.range.upperBound)
            switch name {
            case "base", "meta", "html", "head", "!doctype":
                output += " "
            case "script":
                guard match.1.isEmpty, tag.hasSuffix(">"), !tag.hasSuffix("/>") else {
                    output += " "
                    continue
                }
                let script = readScript()
                if mode == .interactive && !tag.lowercased().contains("ren-visual-bridge") {
                    output += tag
                    output += script
                } else {
                    output += " "
                }
            default:
                output += "<" + tag.dropFirst().replacingOccurrences(of: "<", with: "&lt;")
            }
        }
        output += rest
        return output
    }

    private mutating func readTag(from start: String.Index) -> Substring {
        var end = start
        var quote: Character?
        while end < rest.endIndex {
            let character = rest[end]
            if quote == nil && character == "<" { break }
            rest.formIndex(after: &end)
            if let delimiter = quote {
                if character == delimiter { quote = nil }
            } else if character == "'" || character == "\"" {
                quote = character
            } else if character == ">" {
                break
            }
        }
        defer { rest = rest[end...] }
        return rest[..<end]
    }

    private mutating func readScript() -> Substring {
        let close = rest.firstMatch(of: #/(?i)<\/script(?=[\s/>]|$)[^>]*+(?:>|$)/#)
        let end = close?.range.upperBound ?? rest.endIndex
        defer { rest = rest[end...] }
        return rest[..<end]
    }
}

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
        let (data, response) = try await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 10))
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              data.count <= 2 * 1024 * 1024, let html = String(data: data, encoding: .utf8)
        else { throw URLError(.cannotDecodeContentData) }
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
        var result = prefix
        var rest = html[...]
        let tag = #/(?i)<\s*\/?\s*(script|base|meta|html|head|!doctype)(?=[\s/>]|$)[^<>]*+(?:>|(?=<)|$)/#
        while let match = rest.firstMatch(of: tag) {
            result += rest[..<match.range.lowerBound]
            rest = rest[match.range.upperBound...]
            let name = match.1.lowercased()
            if name == "script" {
                if mode == .interactive && !match.0.lowercased().contains("ren-visual-bridge") {
                    result += match.0
                    continue
                }
                if !match.0.hasPrefix("</") {
                    guard let close = rest.firstMatch(of: #/(?i)<\/\s*script(?=[\s/>]|$)[^<>]*+(?:>|(?=<)|$)/#) else {
                        rest = rest[rest.endIndex...]
                        break
                    }
                    rest = rest[close.range.upperBound...]
                }
            }
            result += " "
        }
        result += rest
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

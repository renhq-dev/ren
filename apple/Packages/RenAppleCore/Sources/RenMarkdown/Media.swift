import Foundation

extension MarkdownBlockKind {
    static func media(_ line: String) -> Self? {
        if line.first == "[", line.last == ")", let match = line.wholeMatch(of: #/\[([^\]]+)\]\(file:\/\/(\/[^)\s]+\.html)\s+"visual"\)/#) {
            let path = String(match.2)
            return .visual(title: String(match.1), path: path.removingPercentEncoding ?? path)
        }
        if line.first == "[", line.last == ")", let match = line.wholeMatch(of: #/\[([^\]]+)\]\((ren-visual:\/\/[^)\s]+)(?:\s+"visual")?\)/#) {
            return .visual(title: String(match.1), path: String(match.2))
        }
        if (line.first == "[" || line.hasPrefix("![")), line.last == ")",
           let match = line.wholeMatch(of: #/(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/#) {
            let label = String(match.2)
            let href = String(match.3)
            if let video = video(label, href: href) { return video }
            if match.1 == "!" { return .image(alt: label, src: href) }
        }
        if (line.hasPrefix("http") || line.hasPrefix("<http")),
           let match = line.wholeMatch(of: #/<?(https?:\/\/[^\s<>]+)>?/#) {
            return video("", href: String(match.1))
        }
        return nil
    }

    private static func video(_ label: String, href: String) -> Self? {
        guard let url = URL(string: href) else { return nil }
        let local: Bool
        let path: String
        switch url.scheme?.lowercased() {
        case "http", "https":
            guard url.host?.isEmpty == false else { return nil }
            local = false
            path = url.path(percentEncoded: true)
        case "file", "sandbox":
            guard url.host == nil || url.host == "" || url.host == "localhost" else { return nil }
            local = true
            path = url.path(percentEncoded: false)
        case nil where href.contains(#/^\/(Users|home|tmp|var\/folders|private)\/.+/#):
            local = true
            path = href
        default:
            return nil
        }
        guard path.lowercased().contains(#/\.(mp4|webm|mov|m4v|ogv)$/#) else { return nil }
        let title = label.trimmingCharacters(in: .whitespaces)
        let redundant = title == href || (url.scheme != nil && local && title == url.lastPathComponent)
        var src = href
        if local {
            let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
            guard let encoded = path.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
            src = "/local-video?path=" + encoded
        }
        return .video(caption: redundant ? "" : title, src: src)
    }
}

import Foundation

public struct RenEdgeURLBuilder: Sendable {
    private let origin: URL

    public init(urlString: String) throws {
        origin = try RenURLHelper.httpOrigin(from: urlString)
    }

    public func image(path: String) throws -> URL { try resource("/local-image", path) }
    public func video(path: String) throws -> URL { try resource("/local-video", path) }
    public func visual(path: String, token: String) throws -> URL { try resource("/local-visual", path, token) }

    public func media(source: String, video: Bool) throws -> URL {
        guard let parts = URLComponents(string: source) else { throw DaemonClientError.invalidURL }
        let path: String
        switch parts.scheme?.lowercased() {
        case "https", "http":
            guard let url = parts.url, url.host?.isEmpty == false, parts.user == nil, parts.password == nil
            else { throw DaemonClientError.invalidURL }
            return url
        case "file", "sandbox", nil:
            guard parts.host == nil || parts.host == "" || parts.host == "localhost" else {
                throw DaemonClientError.invalidURL
            }
            if parts.path == "/local-image" || parts.path == "/local-video" {
                guard let value = parts.queryItems?.first(where: { $0.name == "path" })?.value else {
                    throw DaemonClientError.invalidURL
                }
                path = value
            } else {
                path = parts.path
            }
        default: throw DaemonClientError.invalidURL
        }
        guard path.hasPrefix("/") else { throw DaemonClientError.invalidURL }
        return try video ? self.video(path: path) : self.image(path: path)
    }

    private func resource(_ route: String, _ path: String, _ token: String? = nil) throws -> URL {
        guard var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false)
        else { throw DaemonClientError.invalidURL }
        parts.path = route
        parts.queryItems = [URLQueryItem(name: "path", value: path)]
        if let token { parts.queryItems?.append(URLQueryItem(name: "token", value: token)) }
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = parts.url else { throw DaemonClientError.invalidURL }
        return url
    }
}

public enum RenResourceLoader {
    private static let session = URLSession(configuration: .ephemeral, delegate: Redirects(), delegateQueue: nil)

    public static func download(_ request: URLRequest) async throws -> URL {
        let (file, response) = try await session.download(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            try? FileManager.default.removeItem(at: file)
            throw URLError(.badServerResponse)
        }
        return file
    }

    final class Redirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest) async -> URLRequest? {
            guard let original = task.originalRequest?.url, let next = request.url,
                  let scheme = original.scheme?.lowercased(), ["http", "https"].contains(scheme),
                  next.scheme?.lowercased() == scheme, next.user == nil, next.password == nil,
                  let host = original.host?.lowercased(), next.host?.lowercased() == host else { return nil }
            let standard = scheme == "https" ? 443 : 80
            return (original.port ?? standard) == (next.port ?? standard) ? request : nil
        }
    }
}

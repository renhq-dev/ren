import Foundation

public struct ID<Tag>: RawRepresentable, Sendable, Hashable, Codable {
    public let rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ value: String) { self.rawValue = value }
    public init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

public enum HostTag {}
public enum AgentTag {}
public enum WorkspaceTag {}
public enum TerminalTag {}
public enum SubscriptionTag {}
public enum RequestTag {}

public typealias HostId = ID<HostTag>
public typealias AgentId = ID<AgentTag>
public typealias WorkspaceId = ID<WorkspaceTag>
public typealias TerminalId = ID<TerminalTag>
public typealias SubscriptionId = ID<SubscriptionTag>
public typealias RequestId = ID<RequestTag>

public struct HostKey: Sendable, Hashable, Codable {
    public let hostId: HostId?
    public let rawId: String

    public init(hostId: HostId?, rawId: String) {
        self.hostId = hostId
        self.rawId = rawId
    }
}

public enum DaemonClientError: Error, Equatable, Sendable {
    case invalidURL
    case invalidMessage
    case readOnlyBlocked
    case disconnected
    case timedOut
    case rejected(String)
    case rpc(String)
}

public enum RenURLHelper {
    public static func webSocketURL(from urlString: String) throws -> URL {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = trimmed.contains("://") ? trimmed : "ws://" + trimmed
        guard var parts = URLComponents(string: input), let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, (1...65535).contains(parts.port ?? 80)
        else { throw DaemonClientError.invalidURL }
        switch parts.scheme?.lowercased() {
        case "http", "ws": parts.scheme = "ws"
        case "https", "wss": parts.scheme = "wss"
        default: throw DaemonClientError.invalidURL
        }
        if parts.path.isEmpty || parts.path == "/" { parts.path = "/ws" }
        parts.fragment = nil
        guard let url = parts.url else { throw DaemonClientError.invalidURL }
        return url
    }

    public static func shouldDefaultToReadOnly(urlString: String) -> Bool {
        guard let url = try? webSocketURL(from: urlString) else { return true }
        return url.port == 5173 || url.port == 6768
    }

    public static func httpOrigin(from urlString: String) throws -> URL {
        let socket = try webSocketURL(from: urlString)
        guard var parts = URLComponents(url: socket, resolvingAgainstBaseURL: false)
        else { throw DaemonClientError.invalidURL }
        parts.scheme = socket.scheme == "wss" ? "https" : "http"
        parts.path = ""
        parts.query = nil
        guard let origin = parts.url else { throw DaemonClientError.invalidURL }
        return origin
    }
}

public struct RenEdgeURLBuilder: Sendable {
    private let origin: URL

    public init(urlString: String) throws {
        origin = try RenURLHelper.httpOrigin(from: urlString)
    }

    public func image(path: String) throws -> URL { try resource("/local-image", path) }
    public func video(path: String) throws -> URL { try resource("/local-video", path) }
    public func visual(path: String, token: String) throws -> URL { try resource("/local-visual", path, token) }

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

public typealias JSONObject = [String: JSONValue]

public enum JSONValue: Sendable, Codable, Equatable {
    case null
    case bool(Bool)
    case string(String)
    case number(Double)
    case object(JSONObject)
    case array([JSONValue])

    public init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let string = try? value.decode(String.self) { self = .string(string) }
        else if let bool = try? value.decode(Bool.self) { self = .bool(bool) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let array = try? value.decode([Self].self) { self = .array(array) }
        else { self = .object(try value.decode(JSONObject.self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .null: try value.encodeNil()
        case .bool(let bool): try value.encode(bool)
        case .string(let string): try value.encode(string)
        case .number(let number): try value.encode(number)
        case .object(let object): try value.encode(object)
        case .array(let array): try value.encode(array)
        }
    }

    public var string: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    static func encoded(_ value: some Encodable) throws -> Self {
        try JSONDecoder().decode(Self.self, from: JSONEncoder().encode(value))
    }

    func decoded<T: Decodable>() throws -> T {
        try JSONDecoder().decode(T.self, from: JSONEncoder().encode(self))
    }
}

extension ID {
    var wire: JSONValue { .string(rawValue) }
}

extension Dictionary where Key == String, Value == JSONValue {
    func decode<T: Decodable>(_ key: String) throws -> T {
        guard let value = self[key] else { throw DaemonClientError.invalidMessage }
        return try value.decoded()
    }
}

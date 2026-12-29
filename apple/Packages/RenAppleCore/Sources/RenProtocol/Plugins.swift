import Foundation

public enum RenPlugin: String, Sendable {
    case sidebar = "ren-sidebar"
    case predictions = "ren-prompt-predictions"
}

public struct SidebarFolder: Codable, Sendable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public enum SidebarSortMode: String, Codable, Sendable { case attention, recent, name }

public struct SidebarState: Decodable, Sendable {
    public let version: Int
    public let rev: Int
    public let folders: [SidebarFolder]
    public let agentFolders: [AgentId: String]
    public let pinnedIds: [AgentId]
    public let unreadIds: [AgentId]
    public let sortMode: SidebarSortMode
    public let recentDestinations: [JSONObject]
    public let lastProvider: String?
    public let providerPrefs: [String: JSONObject]
    public let usagePins: [String]?
    public let usageUnpinned: [String]?
    public let usageOrder: [String]?
    public let usageHidden: [String]?
    public let defaultProjectId: String?
    public let projectLocationDefaults: [String: String]?
    public let projectDefaults: [String: JSONObject]?
}

public struct SidebarChanges: Encodable, Sendable {
    public let rev: Int
    public var folders: [SidebarFolder]?
    public var agentFolders: [AgentId: String]?
    public var pinnedIds: [AgentId]?
    public var unreadIds: [AgentId]?
    public var sortMode: SidebarSortMode?
    public var recentDestinations: [JSONObject]?
    public var lastProvider: String?
    public var providerPrefs: [String: JSONObject]?
    public var usagePins: [String]?
    public var usageUnpinned: [String]?
    public var usageOrder: [String]?
    public var usageHidden: [String]?
    public var defaultProjectId: String?
    public var projectLocationDefaults: [String: String]?
    public var projectDefaults: [String: JSONObject]?

    public init(rev: Int) { self.rev = rev }
}

public struct SidebarSaveResult: Decodable, Sendable {
    public let saved: Bool
    public let state: SidebarState
}

public struct DelegationStatus: Decodable, Sendable {
    public let inboundControllerId: HostId?
    public let inboundConnected: Bool
    public let controlledPeers: [HostId]
    public let peerPolicies: [HostId: Bool]
}

public struct PromptPrediction: Decodable, Sendable {
    public let turnKey: String
    public let predictions: [String]
    public let updatedAt: String
}

public enum PromptPredictionsEvent: Decodable, Sendable {
    case snapshot([AgentId: PromptPrediction])
    case update([AgentId: PromptPrediction?])

    private enum Keys: CodingKey { case type, entries, changes }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        switch try values.decode(String.self, forKey: .type) {
        case "snapshot":
            self = .snapshot(try values.decode([AgentId: PromptPrediction].self, forKey: .entries))
        case "update":
            self = .update(try values.decode([AgentId: PromptPrediction?].self, forKey: .changes))
        default: throw DaemonClientError.invalidMessage
        }
    }
}

private struct PluginResponse<Output: Decodable & Sendable>: Decodable, Sendable {
    let output: Output
}

extension DaemonClient {
    private func invokeRenRpc<T: Decodable & Sendable>(_ plugin: RenPlugin, method: String,
                                                       input: JSONValue) async throws -> T {
        let result: PluginResponse<T> = try await request("plugin.rpc.invoke.request", [
            "pluginId": .string(plugin.rawValue), "method": .string(method), "input": input,
        ])
        return result.output
    }

    public func saveSidebar(_ changes: SidebarChanges) async throws -> SidebarSaveResult {
        try requireWrite()
        return try await invokeRenRpc(.sidebar, method: "save", input: .encoded(changes))
    }

    public func getDelegationStatus() async throws -> DelegationStatus {
        try await invokeRenRpc(.sidebar, method: "get-delegation-status", input: .object([:]))
    }

    public func subscribePlugin(_ plugin: RenPlugin) async throws -> SubscriptionId {
        let result: Subscription = try await request("plugin.rpc.subscribe.request", [
            "pluginId": .string(plugin.rawValue), "method": .string("state"), "input": .object([:]),
        ])
        return result.subscriptionId
    }
}

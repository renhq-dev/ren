import Foundation

public struct ServerInfo: Sendable, Decodable, Equatable {
    public let serverId: HostId
    public let hostname: String?
    public let version: String?
    public let protocolVersion: Int?
    public let homeDir: String?
    public let permissions: [String]?
    public let features: JSONObject?
}

public enum ConnectionState: Sendable, Equatable {
    case disconnected
    case connecting
    case connected(ServerInfo, epoch: Int)
    case reconnecting(attempt: Int)
    case failed(String)
}

public struct AgentSnapshot: Sendable, Decodable {
    public let id: AgentId
    public let provider: String
    public let cwd: String
    public let workspaceId: WorkspaceId?
    public let title: String?
    public let status: String
    public let createdAt: String
    public let updatedAt: String
    public let archivedAt: String?
    public let lastUserMessageAt: String?
    public let lastError: String?
    public let labels: [String: String]
    public let metadata: JSONObject?
    public let requiresAttention: Bool?
    public let attentionReason: String?
    public let waitingOn: Int?
    public let activeTurn: JSONObject?
    public let capabilities: JSONObject
    public let currentModeId: String?
    public let availableModes: [ProviderMode]
    public let model: String?
    public let thinkingOptionId: String?
    public let effectiveThinkingOptionId: String?
    public let pendingPermissions: [PermissionRequest]
}

public struct AgentEntry: Sendable, Decodable {
    public let agent: AgentSnapshot
    public let project: JSONObject?
}

public struct Workspace: Sendable, Decodable {
    public let id: WorkspaceId
    public let parentWorkspaceId: WorkspaceId?
    public let name: String
    public let title: String?
    public let workspaceDirectory: String
    public let workspaceKind: String
    public let projectId: String?
    public let projectRootPath: String?
    public let projectDisplayName: String?
    public let projectCustomName: String?
    public let projectKind: String?
    public let worktreeSlug: String?
    public let branch: String?
    public let baseBranch: String?
    public let status: String
    public let setupStatus: String?
    public let activityAt: String?
    public let pinnedAt: String?
    public let metadata: JSONObject?
}

public struct Project: Sendable, Decodable {
    public let projectId: String
    public let projectKey: String?
    public let projectDisplayName: String
    public let projectCustomName: String?
    public let projectRootPath: String
    public let projectDefaultBaseBranch: String?
    public let projectKind: String
}

public struct DirectoryPage<Entry: Sendable & Decodable>: Sendable, Decodable {
    public struct PageInfo: Sendable, Decodable {
        public let nextCursor: String?
        public let prevCursor: String?
        public let hasMore: Bool
        public let totalCount: Int?
    }

    public let entries: [Entry]
    public let subscriptionId: SubscriptionId?
    public let pageInfo: PageInfo
    public let emptyProjects: [Project]?
}

public enum DirectoryUpdate<Entry: Sendable, Identifier: Sendable>: Sendable {
    case upsert(Entry)
    case remove(Identifier)
}

public struct PermissionRequest: Sendable, Decodable {
    public struct Action: Sendable, Decodable {
        public let id: String
        public let label: String
        public let behavior: String
        public let intent: String?
        public let variant: String?
    }

    public let id: RequestId
    public let provider: String
    public let name: String
    public let kind: String
    public let title: String?
    public let description: String?
    public let input: JSONObject?
    public let detail: JSONObject?
    public let suggestions: [JSONObject]?
    public let actions: [Action]?
    public let metadata: JSONObject?
}

public enum PermissionDecision: Sendable {
    case allow(updatedInput: JSONObject? = nil)
    case deny(message: String? = nil, interrupt: Bool = false)
    case always(updatedPermissions: [JSONObject])
}

public struct PermissionResolution: Sendable, Decodable {
    public let behavior: String
    public let selectedActionId: String?
    public let updatedInput: JSONObject?
    public let updatedPermissions: [JSONObject]?
    public let message: String?
    public let interrupt: Bool?
}

public struct ProviderMode: Sendable, Decodable {
    public let id: String
    public let label: String
    public let description: String?
    public let isUnattended: Bool?
}

public struct ProviderModel: Sendable, Decodable {
    public struct ThinkingOption: Sendable, Decodable {
        public let id: String
        public let label: String
        public let description: String?
        public let isDefault: Bool?
    }

    public let provider: String
    public let id: String
    public let label: String
    public let description: String?
    public let isSelectable: Bool?
    public let isDefault: Bool?
    public let thinkingOptions: [ThinkingOption]?
    public let defaultThinkingOptionId: String?
}

public struct ProvidersSnapshot: Sendable, Decodable {
    public struct Entry: Sendable, Decodable {
        public let provider: String
        public let label: String?
        public let status: String
        public let authStatus: String?
        public let enabled: Bool?
        public let error: String?
        public let models: [ProviderModel]?
        public let modes: [ProviderMode]?
        public let defaultModeId: String?
        public let shownModels: [String]?
    }

    public let cwd: String?
    public let entries: [Entry]
    public let generatedAt: String
}

public enum AgentSetting: Sendable {
    case mode(String)
    case model(String?)
    case thinking(String?)
}

public enum ActiveTurnBehavior: String, Sendable, Codable {
    case steer, queue, interrupt
}

public struct MessageReceipt: Sendable, Decodable {
    public let agentId: AgentId
    public let disposition: String?
    public let deliveryStatus: String?
    public let activeTurnBehavior: ActiveTurnBehavior?
    public let messageId: String?
    public let guidance: String?
}

public struct UploadedFile: Sendable, Codable {
    public let type: String
    public let id: String
    public let fileName: String
    public let mimeType: String
    public let size: Int
    public let path: String
    public var role: String?
}

public struct TerminalInfo: Sendable, Decodable {
    public let id: TerminalId
    public let name: String
    public let title: String?
    public let cwd: String?
    public let workspaceId: WorkspaceId?
}

public struct TerminalSubscription: Sendable, Decodable {
    public let subscriptionId: SubscriptionId
    public let terminalId: TerminalId
    public let slot: UInt8
}

public enum ResizeIntent: String, Sendable { case claim, update }

public enum DaemonEvent: Sendable {
    case connection(ConnectionState)
    case agent(SubscriptionId?, DirectoryUpdate<AgentEntry, AgentId>)
    case workspace(SubscriptionId?, DirectoryUpdate<Workspace, WorkspaceId>)
    case stream(AgentStream)
    case replacement(agentId: AgentId, epoch: String)
    case permission(agentId: AgentId, request: PermissionRequest)
    case resolved(agentId: AgentId, requestId: RequestId, resolution: PermissionResolution)
    case providers(ProvidersSnapshot)
    case terminal(TerminalSubscription, TerminalStreamFrame)
    case terminalExit(TerminalId, SubscriptionId?, error: String?)
    case sidebar(SubscriptionId, SidebarState)
    case predictions(SubscriptionId, PromptPredictionsEvent)
    case pluginClosed(SubscriptionId, error: String?)
    case malformed(String)
}

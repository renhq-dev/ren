import Foundation
import Observation
import RenProtocol

public enum ThreadStatus: String, Sendable {
    case needsInput = "needs_input"
    case failed, working, waiting, finished, idle

    public init(_ agent: AgentSnapshot, unread: Bool = false) {
        let reason = agent.requiresAttention == true ? agent.attentionReason : nil
        if !agent.pendingPermissions.isEmpty || reason == "permission" { self = .needsInput }
        else if agent.status == "error" || reason == "error" { self = .failed }
        else if agent.status == "running" || agent.status == "initializing" { self = .working }
        else if (agent.waitingOn ?? 0) > 0 { self = .waiting }
        else if agent.requiresAttention == true || unread { self = .finished }
        else { self = .idle }
    }

    var rank: Int {
        switch self {
        case .needsInput: 0
        case .failed: 1
        case .finished: 2
        case .working, .waiting: 3
        case .idle: 4
        }
    }
}

public enum SidebarAction: Sendable {
    case pin(AgentId, Bool)
    case unread(AgentId, Bool)
    case move(AgentId, folder: String?)
    case folders([SidebarFolder])
    case sort(SidebarSortMode)

    func changes(from state: SidebarState) -> SidebarChanges {
        func setting(_ ids: [String], _ id: AgentId, _ enabled: Bool) -> [String] {
            if enabled { return ids.contains(id.rawValue) ? ids : ids + [id.rawValue] }
            return ids.filter { $0 != id.rawValue }
        }
        var changes = SidebarChanges(rev: state.rev)
        changes.folders = state.folders
        changes.agentFolders = state.agentFolders
        changes.pinnedIds = state.pinnedIds
        changes.unreadIds = state.unreadIds
        changes.sortMode = state.sortMode
        changes.recentDestinations = state.recentDestinations
        changes.lastProvider = state.lastProvider
        changes.providerPrefs = state.providerPrefs
        changes.usagePins = state.usagePins
        changes.usageUnpinned = state.usageUnpinned
        changes.usageOrder = state.usageOrder
        changes.usageHidden = state.usageHidden
        changes.defaultProjectId = state.defaultProjectId
        changes.projectLocationDefaults = state.projectLocationDefaults
        changes.projectDefaults = state.projectDefaults
        switch self {
        case .pin(let id, let value): changes.pinnedIds = setting(state.pinnedIds, id, value)
        case .unread(let id, let value): changes.unreadIds = setting(state.unreadIds, id, value)
        case .move(let id, let folder):
            changes.agentFolders?[id.rawValue] = folder
        case .folders(let folders): changes.folders = folders
        case .sort(let mode): changes.sortMode = mode
        }
        return changes
    }
}

@MainActor @Observable
public final class SidebarStore {
    public private(set) var agents: [AgentId: AgentSnapshot] = [:]
    public private(set) var workspaces: [WorkspaceId: Workspace] = [:]
    public internal(set) var projects: [Project] = []
    public private(set) var settings: SidebarState?
    public var searchQuery = ""

    private let connection: ConnectionStore
    init(connection: ConnectionStore) { self.connection = connection }

    public func status(of agent: AgentSnapshot) -> ThreadStatus {
        ThreadStatus(agent, unread: settings?.unreadIds.contains(agent.id.rawValue) == true)
    }

    public var attentionCount: Int {
        agents.values.count { $0.archivedAt == nil && status(of: $0).rank <= 2 }
    }

    public var orderedThreads: [AgentSnapshot] {
        let mode = settings?.sortMode ?? .attention
        let pins = settings?.pinnedIds ?? []
        let folders = settings?.folders.map(\.id) ?? []
        let query = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        func section(_ agent: AgentSnapshot) -> Int {
            if let index = pins.firstIndex(of: agent.id.rawValue) { return index }
            let folder = settings?.agentFolders[agent.id.rawValue]
            return pins.count + (folders.firstIndex { $0 == folder } ?? folders.count)
        }
        let visible = agents.values.filter {
            $0.archivedAt == nil && (query.isEmpty || ($0.title ?? $0.id.rawValue).localizedCaseInsensitiveContains(query))
        }
        return visible.sorted { a, b in
            let left = section(a), right = section(b)
            if left != right { return left < right }
            switch mode {
            case .attention:
                let x = status(of: a).rank, y = status(of: b).rank
                if x != y { return x < y }
                let first = a.lastUserMessageAt ?? a.createdAt, second = b.lastUserMessageAt ?? b.createdAt
                if first != second { return first > second }
            case .name:
                let order = (a.title ?? "").localizedCaseInsensitiveCompare(b.title ?? "")
                if order != .orderedSame { return order == .orderedAscending }
            case .recent:
                if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
            }
            return a.id.rawValue < b.id.rawValue
        }
    }

    func reset() {
        resetDirectory()
        searchQuery = ""
    }

    func resetDirectory() {
        agents.removeAll()
        workspaces.removeAll()
        projects.removeAll()
        settings = nil
    }

    func apply(_ update: DirectoryUpdate<AgentEntry, AgentId>) {
        switch update {
        case .upsert(let entry): agents[entry.agent.id] = entry.agent
        case .remove(let id): agents[id] = nil
        }
    }

    func apply(_ update: DirectoryUpdate<Workspace, WorkspaceId>) {
        switch update {
        case .upsert(let workspace): workspaces[workspace.id] = workspace
        case .remove(let id): workspaces[id] = nil
        }
    }

    func apply(_ state: SidebarState) {
        if state.rev >= (settings?.rev ?? 0) { settings = state }
    }

    public func save(_ action: SidebarAction) async throws {
        let client = try connection.writableClient()
        let epoch = connection.epoch
        for _ in 0..<2 {
            guard let settings else { throw DaemonClientError.invalidMessage }
            let result = try await client.saveSidebar(action.changes(from: settings))
            guard epoch == connection.epoch, connection.client === client else { throw CancellationError() }
            apply(result.state)
            if result.saved { return }
        }
        throw DaemonClientError.rpc("sidebar conflict")
    }

    public func archive(_ id: AgentId) async throws {
        try await connection.writableClient().archiveAgent(id)
    }

    public func rename(_ id: AgentId, to name: String) async throws {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw DaemonClientError.invalidMessage }
        try await connection.writableClient().renameAgent(id, name: trimmed)
    }

    public func newThread(provider: String, cwd: String, workspace: WorkspaceId? = nil,
                          title: String? = nil) async throws -> AgentSnapshot {
        try await connection.writableClient().createAgent(provider: provider, cwd: cwd, workspaceId: workspace, title: title)
    }

    public func newWorktree(project: String, branch: String, base: String? = nil) async throws -> Workspace {
        try await connection.writableClient().createWorkspace(source: .worktree(projectId: project, branch: branch, base: base))
    }
}

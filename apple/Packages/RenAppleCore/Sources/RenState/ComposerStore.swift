import Foundation
import Observation
import RenProtocol

public struct ComposerDraft: Codable, Sendable {
    public enum Delivery: String, Codable, Sendable { case steer, queue }

    public var text = ""
    public var attachments: [UploadedFile] = []
    public var delivery: Delivery = .steer

    public init() {}
}

public enum VisualDraftResult: Equatable, Sendable {
    case appended
    case copyToClipboard(String)
}

public enum PromptCard: Sendable {
    case permission(PermissionRequest)
    case question(PermissionRequest)
    case plan(PermissionRequest)

    init(_ request: PermissionRequest) {
        switch request.kind {
        case "question": self = .question(request)
        case "plan": self = .plan(request)
        default: self = .permission(request)
        }
    }

    public var request: PermissionRequest {
        switch self {
        case .permission(let value), .question(let value), .plan(let value): value
        }
    }

    public var allowRules: [JSONObject] {
        (request.suggestions ?? []).filter {
            guard case .array = $0["rules"] else { return false }
            return $0["type"] == .string("addRules") && $0["behavior"] == .string("allow")
        }
    }
}

public enum PromptReply: Sendable {
    case allow(input: JSONObject? = nil)
    case deny
    case alwaysAllow
    case action(String)
}

@MainActor @Observable
public final class ComposerStore {
    private let preferences: any PreferencesStore
    private let connection: ConnectionStore
    private let stage: StageStore
    private var host: HostId?
    private var drafts: [AgentId: ComposerDraft] = [:]
    private var confirmed: [AgentId: AgentSnapshot] = [:]
    private var switching: [AgentId: String] = [:]
    private var pending: [AgentId: [PromptCard]] = [:]
    private var sending: Set<AgentId> = []
    @ObservationIgnored private var edits: [AgentId: Int] = [:]

    init(preferences: any PreferencesStore, connection: ConnectionStore, stage: StageStore) {
        self.preferences = preferences
        self.connection = connection
        self.stage = stage
    }

    func bind(to server: HostId) {
        if host != server {
            host = server
            drafts.removeAll()
            edits.removeAll()
        }
        confirmed.removeAll()
        switching.removeAll()
        pending.removeAll()
        sending.removeAll()
    }

    func confirm(_ agent: AgentSnapshot) {
        confirmed[agent.id] = agent
        if switching[agent.id] == agent.provider { switching[agent.id] = nil }
        pending[agent.id] = agent.pendingPermissions.map(PromptCard.init)
    }

    func remove(_ id: AgentId) {
        confirmed[id] = nil
        switching[id] = nil
        pending[id] = nil
    }

    func receive(_ request: PermissionRequest, for id: AgentId) {
        guard pending[id]?.contains(where: { $0.request.id == request.id }) != true else { return }
        pending[id, default: []].append(PromptCard(request))
    }

    func resolve(_ request: RequestId, for id: AgentId) {
        pending[id]?.removeAll { $0.request.id == request }
    }

    public var settings: AgentSnapshot? { stage.presented.flatMap { confirmed[$0] } }
    public var pendingHarness: String? { stage.presented.flatMap { switching[$0] } }
    public var modeId: String? { pendingHarness == nil ? settings?.currentModeId : nil }
    public var activePrompt: PromptCard? { stage.presented.flatMap { pending[$0]?.first } }

    public var isComposerLocked: Bool {
        connection.readOnly || !connection.isConnected || stage.isSwitching || stage.presented == nil || host == nil
    }

    private func key(_ id: AgentId, on host: HostId) -> String {
        "ren.draft.\(host.rawValue.utf8.count).\(host.rawValue).\(id.rawValue)"
    }

    public var draft: ComposerDraft {
        get {
            guard let id = stage.presented, let host else { return ComposerDraft() }
            if let cached = drafts[id] { return cached }
            guard let data = preferences.data(forKey: key(id, on: host)),
                  let value = try? JSONDecoder().decode(ComposerDraft.self, from: data) else { return ComposerDraft() }
            return value
        }
        set {
            guard !isComposerLocked, let id = stage.presented, let host else { return }
            persist(newValue, for: id, on: host)
        }
    }

    private func persist(_ draft: ComposerDraft, for id: AgentId, on host: HostId) {
        drafts[id] = draft
        edits[id, default: 0] += 1
        let empty = draft.text.isEmpty && draft.attachments.isEmpty && draft.delivery == .steer
        preferences.set(empty ? nil : try? JSONEncoder().encode(draft), forKey: key(id, on: host))
    }

    public func appendVisualDraft(_ text: String) -> VisualDraftResult {
        guard !isComposerLocked else { return .copyToClipboard(text) }
        draft.text += (draft.text.isEmpty ? "" : "\n") + text
        return .appended
    }

    private func target() throws -> AgentId {
        _ = try connection.writableClient()
        guard case .ready(let id) = stage.phase else { throw DaemonClientError.invalidMessage }
        return id
    }

    public func switchHarness(to provider: String) async throws {
        let id = try target()
        guard let settings, settings.provider != provider, pendingHarness == nil else {
            throw DaemonClientError.invalidMessage
        }
        switching[id] = provider
        let epoch = connection.epoch
        do {
            try await connection.client.switchProvider(id, provider: provider)
        } catch {
            if connection.epoch == epoch { switching[id] = nil }
            throw error
        }
    }

    public func set(_ setting: AgentSetting) async throws {
        let id = try target()
        guard let settings, pendingHarness == nil else { throw DaemonClientError.invalidMessage }
        try await connection.client.setAgentSettings(id, expectedProvider: settings.provider, setting: setting)
    }

    public func reply(to requestId: RequestId, with reply: PromptReply) async throws {
        let id = try target()
        guard let card = activePrompt, card.request.id == requestId else { throw DaemonClientError.invalidMessage }
        let decision: PermissionDecision
        var actionId: String?
        switch reply {
        case .allow(let input): decision = .allow(updatedInput: input)
        case .deny: decision = .deny()
        case .alwaysAllow:
            guard !card.allowRules.isEmpty else { throw DaemonClientError.invalidMessage }
            decision = .always(updatedPermissions: card.allowRules)
        case .action(let choice):
            guard let action = card.request.actions?.first(where: { $0.id == choice }) else {
                throw DaemonClientError.invalidMessage
            }
            actionId = action.id
            decision = action.behavior == "allow" ? .allow() : .deny()
        }
        try await connection.client.respondToPermission(agentId: id, requestId: requestId, decision: decision,
                                                        selectedActionId: actionId)
    }

    public var canSend: Bool {
        guard !isComposerLocked, let id = stage.presented, modeId != nil, !sending.contains(id) else { return false }
        let value = draft
        return !value.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !value.attachments.isEmpty
    }

    @discardableResult
    public func send(_ delivery: ComposerDraft.Delivery? = nil) async throws -> MessageReceipt {
        let id = try target()
        guard canSend, let host else { throw DaemonClientError.invalidMessage }
        let epoch = connection.epoch
        let edit = edits[id]
        let value = draft
        sending.insert(id)
        defer { if epoch == connection.epoch { sending.remove(id) } }
        let receipt = try await connection.client.sendAgentMessage(
            id, text: value.text, activeTurnBehavior: (delivery ?? value.delivery) == .queue ? .queue : .steer,
            attachments: value.attachments
        )
        if receipt.agentId == id, epoch == connection.epoch, edit == edits[id] {
            persist(ComposerDraft(), for: id, on: host)
        }
        return receipt
    }

    public func stop() async throws {
        try await connection.client.cancelAgent(target())
    }
}

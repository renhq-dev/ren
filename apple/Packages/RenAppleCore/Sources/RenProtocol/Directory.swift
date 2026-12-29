import Foundation

public enum WorkspaceSource: Sendable {
    case main(Project)
    case directory(path: String, projectId: String? = nil)
    case managedDirectory
    case worktree(projectId: String, branch: String, base: String? = nil)
    case checkout(projectId: String, branch: String)

    var fields: JSONObject {
        switch self {
        case .main(let project):
            return Self.directory(path: project.projectRootPath, projectId: project.projectId).fields
        case .directory(let path, let projectId):
            var fields: JSONObject = ["kind": .string("directory"), "path": .string(path)]
            fields["projectId"] = projectId.map(JSONValue.string)
            return fields
        case .managedDirectory:
            return ["kind": .string("managed_directory")]
        case .worktree(let projectId, let branch, let base):
            var fields: JSONObject = [
                "kind": .string("worktree"), "action": .string("branch-off"),
                "projectId": .string(projectId), "branchName": .string(branch),
            ]
            fields["baseBranch"] = base.map(JSONValue.string)
            return fields
        case .checkout(let projectId, let branch):
            return [
                "kind": .string("worktree"), "action": .string("checkout"),
                "projectId": .string(projectId), "refName": .string(branch),
            ]
        }
    }
}

public struct ThreadProfile: Decodable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let provider: String
    public let model: String?
    public let modeId: String?
    public let thinkingOptionId: String?
    public let options: JSONObject?
    public let systemPrompt: String?
}

extension DaemonClient {
    public func listProfiles() async throws -> [ThreadProfile] {
        struct Config: Decodable { let agentProfiles: [ThreadProfile]? }
        struct Response: Decodable { let config: Config }
        let result: Response = try await request("get_daemon_config_request")
        return result.config.agentProfiles ?? []
    }

    private func directoryFields(subscribe: Bool, limit: Int, cursor: String?) throws -> JSONObject {
        guard (1...200).contains(limit) else { throw DaemonClientError.invalidMessage }
        var page: JSONObject = ["limit": .number(Double(limit))]
        page["cursor"] = cursor.map(JSONValue.string)
        var fields: JSONObject = ["page": .object(page)]
        if subscribe { fields["subscribe"] = .object([:]) }
        return fields
    }

    public func fetchAgents(subscribe: Bool = false, limit: Int = 200,
                            cursor: String? = nil) async throws -> DirectoryPage<AgentEntry> {
        try await request("fetch_agents_request", directoryFields(subscribe: subscribe, limit: limit, cursor: cursor))
    }

    public func fetchWorkspaces(subscribe: Bool = false, limit: Int = 200,
                                cursor: String? = nil) async throws -> DirectoryPage<Workspace> {
        try await request("fetch_workspaces_request", directoryFields(subscribe: subscribe, limit: limit, cursor: cursor))
    }

    public func listProjects() async throws -> [Project] {
        struct Response: Decodable { let projects: [Project] }
        let result: Response = try await request("project.list.request")
        return result.projects
    }

    public func createWorkspace(source: WorkspaceSource, title: String? = nil) async throws -> Workspace {
        struct Response: Decodable { let workspace: Workspace }
        var fields: JSONObject = ["source": .object(source.fields)]
        fields["title"] = title.map(JSONValue.string)
        let result: Response = try await request("workspace.create.request", fields)
        return result.workspace
    }

    public func createAgent(provider: String, cwd: String, workspaceId: WorkspaceId? = nil,
                            title: String? = nil, model: String? = nil, modeId: String? = nil,
                            thinkingOptionId: String? = nil, initialPrompt: String? = nil,
                            attachments: [UploadedFile] = [], profile: ThreadProfile? = nil,
                            newBranch: String? = nil) async throws -> AgentSnapshot {
        struct Response: Decodable { let agent: AgentSnapshot }
        var config: JSONObject = ["provider": .string(provider), "cwd": .string(cwd)]
        config["title"] = title.map(JSONValue.string)
        if let profile, profile.provider != provider { throw DaemonClientError.invalidMessage }
        config["model"] = (model ?? profile?.model).map(JSONValue.string)
        config["modeId"] = (modeId ?? profile?.modeId).map(JSONValue.string)
        config["thinkingOptionId"] = (thinkingOptionId ?? profile?.thinkingOptionId).map(JSONValue.string)
        config["providerOptions"] = profile?.options.map(JSONValue.object)
        config["systemPrompt"] = profile?.systemPrompt.map(JSONValue.string)
        var fields: JSONObject = ["config": .object(config), "attachments": try .encoded(attachments)]
        if let newBranch {
            fields["worktree"] = .object(["mode": .string("branch-off"), "newBranch": .string(newBranch)])
        }
        fields["workspaceId"] = workspaceId?.wire
        fields["initialPrompt"] = initialPrompt.map(JSONValue.string)
        let result: Response = try await request("agent.create.request", fields)
        return result.agent
    }

    public func renameAgent(_ id: AgentId, name: String) async throws {
        let _: Receipt = try await request("update_agent_request", ["agentId": id.wire, "name": .string(name)])
    }

    public func archiveAgent(_ id: AgentId) async throws {
        let _: Receipt = try await request("archive_agent_request", ["agentId": id.wire], response: "agent_archived")
    }

    public func deleteAgent(_ id: AgentId) async throws {
        let _: Receipt = try await request("delete_agent_request", ["agentId": id.wire], response: "agent_deleted")
    }

    public func cancelAgent(_ id: AgentId) async throws {
        let _: Receipt = try await request("cancel_agent_request", ["agentId": id.wire])
    }

    @discardableResult
    public func sendAgentMessage(_ id: AgentId, text: String, activeTurnBehavior: ActiveTurnBehavior = .steer,
                                 messageId: String = UUID().uuidString,
                                 attachments: [UploadedFile] = []) async throws -> MessageReceipt {
        try await request("send_agent_message_request", [
            "agentId": id.wire, "text": .string(text), "messageId": .string(messageId),
            "activeTurnBehavior": .string(activeTurnBehavior.rawValue), "attachments": try .encoded(attachments),
        ])
    }

    public func respondToPermission(agentId: AgentId, requestId: RequestId, decision: PermissionDecision,
                                    selectedActionId: String? = nil) async throws {
        var response: JSONObject
        switch decision {
        case .allow(let input):
            response = ["behavior": .string("allow")]
            response["updatedInput"] = input.map(JSONValue.object)
        case .always(let permissions):
            response = ["behavior": .string("allow"), "updatedPermissions": .array(permissions.map(JSONValue.object))]
        case .deny(let message, let interrupt):
            response = ["behavior": .string("deny"), "interrupt": .bool(interrupt)]
            response["message"] = message.map(JSONValue.string)
        }
        response["selectedActionId"] = selectedActionId.map(JSONValue.string)
        try await sendMutation([
            "type": .string("agent_permission_response"), "agentId": agentId.wire,
            "requestId": requestId.wire, "response": .object(response),
        ])
    }

    private func providerFields(_ provider: String?, cwd: String?) -> JSONObject {
        var fields: JSONObject = [:]
        fields["provider"] = provider.map(JSONValue.string)
        fields["cwd"] = cwd.map(JSONValue.string)
        return fields
    }

    public func getProvidersSnapshot(cwd: String? = nil) async throws -> ProvidersSnapshot {
        try await request("get_providers_snapshot_request", providerFields(nil, cwd: cwd))
    }

    public func listProviderModels(_ provider: String, cwd: String? = nil) async throws -> [ProviderModel] {
        struct Response: Decodable { let models: [ProviderModel] }
        let result: Response = try await request("list_provider_models_request", providerFields(provider, cwd: cwd))
        return result.models
    }

    public func listProviderModes(_ provider: String, cwd: String? = nil) async throws -> [ProviderMode] {
        struct Response: Decodable { let modes: [ProviderMode] }
        let result: Response = try await request("list_provider_modes_request", providerFields(provider, cwd: cwd))
        return result.modes
    }

    public func setAgentSettings(_ id: AgentId, expectedProvider: String, setting: AgentSetting) async throws {
        var fields: JSONObject = ["agentId": id.wire, "expectedProvider": .string(expectedProvider)]
        let method: String
        switch setting {
        case .mode(let mode):
            fields["modeId"] = .string(mode)
            method = "set_agent_mode_request"
        case .model(let model):
            fields["modelId"] = model.map(JSONValue.string) ?? .null
            method = "set_agent_model_request"
        case .thinking(let thinking):
            fields["thinkingOptionId"] = thinking.map(JSONValue.string) ?? .null
            method = "set_agent_thinking_request"
        }
        let _: Receipt = try await request(method, fields)
    }

    public func switchProvider(_ id: AgentId, provider: String, model: String? = nil,
                               modeId: String? = nil, thinkingOptionId: String? = nil) async throws {
        var fields: JSONObject = ["agentId": id.wire, "provider": .string(provider)]
        fields["model"] = model.map(JSONValue.string)
        fields["modeId"] = modeId.map(JSONValue.string)
        fields["thinkingOptionId"] = thinkingOptionId.map(JSONValue.string)
        let _: Receipt = try await request("agent.provider.switch.request", fields)
    }
}

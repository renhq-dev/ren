import Foundation
import Testing
@testable import RenProtocol

private func withinDeadline(_ work: @escaping @Sendable () async throws -> Void) async throws {
    try await withThrowingTaskGroup(of: Void.self) { group in
        group.addTask(operation: work)
        group.addTask {
            try await Task.sleep(for: .seconds(12))
            throw DaemonClientError.timedOut
        }
        defer { group.cancelAll() }
        try await group.next()
    }
}

private func verifyOutput(_ events: AsyncStream<DaemonEvent>, subscription: TerminalSubscription) async throws {
    try await withinDeadline {
        var output = Data()
        var began = false
        var ended = false
        for await event in events {
            guard case .terminal(let stream, let frame) = event,
                  stream.subscriptionId == subscription.subscriptionId else { continue }
            #expect(stream.terminalId == subscription.terminalId)
            switch frame.opcode {
            case .replayBegin: began = frame.replayMetadata != nil
            case .replayEnd: ended = began
            case .output, .replayData:
                output.append(frame.payload)
            default: break
            }
            if ended && output.range(of: Data("ren-binary-ok".utf8)) != nil { return }
        }
        throw DaemonClientError.disconnected
    }
}

private func exerciseWrites(_ client: DaemonClient, seed: AgentSnapshot) async throws {
    let file = try await client.uploadFile(Data(repeating: 42, count: 150000),
                                           fileName: "fixture.bin", mimeType: "application/octet-stream")
    #expect(file.type == "uploaded_file")
    #expect(file.size == 150000)
    let workspace = try await client.createWorkspace(source: .directory(path: seed.cwd))
    let agent = try await client.createAgent(provider: seed.provider, cwd: seed.cwd, workspaceId: workspace.id)
    let events = await client.events()
    let timeline = try await client.setTimelineSubscription([agent.id])
    try await client.sendAgentMessage(agent.id, text: "ask permission", activeTurnBehavior: .queue)
    try await withinDeadline {
        var requestId: RequestId?
        var tool = false
        var denied = false
        for await event in events {
            switch event {
            case .permission(let id, let request) where id == agent.id:
                requestId = request.id
                try await client.respondToPermission(agentId: id, requestId: request.id, decision: .deny())
            case .resolved(let id, let request, let decision) where id == agent.id:
                denied = request == requestId && decision.behavior == "deny"
            case .stream(let stream) where stream.agentId == agent.id && stream.event.item?.type == .tool:
                tool = true
            case .malformed(let type): Issue.record("Malformed event \(type)")
            default: break
            }
            if tool && denied { return }
        }
        throw DaemonClientError.disconnected
    }
    if let timeline { try await client.release(timeline) }
    try await client.archiveAgent(agent.id)
    try await client.deleteAgent(agent.id)
}

private func exerciseSandbox(_ client: DaemonClient, allowPTY: Bool) async throws {
    let info = try await client.connect()
    #expect(!info.serverId.rawValue.isEmpty)
    let directory = try await client.fetchAgents(subscribe: true)
    let agent = try #require(directory.entries.first?.agent)
    let directoryId = try #require(directory.subscriptionId)
    let workspaces = try await client.fetchWorkspaces(subscribe: true)
    #expect(!workspaces.entries.isEmpty)
    #expect(try await !client.listProjects().isEmpty)
    #expect(try await !client.getProvidersSnapshot().entries.isEmpty)
    let timelineId = try await client.setTimelineSubscription([agent.id])
    let tail = try await client.fetchAgentTimeline(agent.id, limit: 1)
    let start = try #require(tail.startCursor)
    #expect(tail.hasOlder)
    let older = try await client.fetchAgentTimeline(agent.id, direction: .before(start), limit: 1)
    let previous = try #require(older.startCursor)
    #expect(previous.seq < start.seq)
    let newer = try await client.fetchAgentTimeline(agent.id, direction: .after(previous), limit: 2)
    #expect(!newer.entries.isEmpty)
    var reducer = TimelineReducer(agentId: agent.id)
    reducer.apply(tail)
    reducer.apply(older)
    reducer.apply(newer)
    #expect(reducer.entries.count >= 2)
    if let timelineId { try await client.release(timelineId) }
    try await client.release(directoryId)
    if let id = workspaces.subscriptionId { try await client.release(id) }
    _ = try await client.getDelegationStatus()
    for plugin in [RenPlugin.sidebar, .predictions] {
        let id = try await client.subscribePlugin(plugin)
        try await client.release(id)
    }
    await client.handleSystemWake()
    #expect(await client.state == .connected(info, epoch: 1))
    let states = await client.events()
    await client.dropTransport()
    try await withinDeadline {
        for await event in states {
            if case .connection(.connected(let restored, 2)) = event {
                #expect(restored.serverId == info.serverId)
                return
            }
        }
        throw DaemonClientError.disconnected
    }
    #expect(try await !client.fetchAgents().entries.isEmpty)
    guard allowPTY else { return }
    if let sandboxId = ProcessInfo.processInfo.environment["REN_TEST_SANDBOX_ID"] {
        try #require(info.serverId == HostId(sandboxId))
        try await exerciseWrites(client, seed: agent)
    }
    let events = await client.events()
    let terminal = try await client.createTerminal(cwd: agent.cwd)
    do {
        let list = try await client.listTerminals(cwd: agent.cwd)
        #expect(list.contains { $0.id == terminal.id })
        let sub = try await client.subscribeTerminal(terminal.id)
        try await client.resizeTerminal(terminal.id, rows: 28, cols: 84, intent: .claim)
        try await client.sendTerminalInput(terminal.id, data: "printf 'ren-%s-ok\\n' binary\r")
        try await verifyOutput(events, subscription: sub)
        try await client.release(sub.subscriptionId)
    } catch {
        try? await client.killTerminal(terminal.id)
        throw error
    }
    try await client.killTerminal(terminal.id)
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["REN_TEST_WS_URL"] != nil))
func isolatedSandbox() async throws {
    let environment = ProcessInfo.processInfo.environment
    let address = try #require(environment["REN_TEST_WS_URL"])
    let url = try RenURLHelper.webSocketURL(from: address)
    try #require(url.host == "127.0.0.1" || url.host == "localhost")
    try #require((url.port ?? 0) > 1024 && url.port != 5174)
    try #require(!RenURLHelper.shouldDefaultToReadOnly(urlString: address))
    let writable = environment["REN_TEST_ALLOW_PTY"] == "1"
    let client = try DaemonClient(urlString: address, appVersion: "1.0", readOnly: !writable)
    do {
        try await exerciseSandbox(client, allowPTY: writable)
    } catch {
        await client.disconnect()
        throw error
    }
    await client.disconnect()
}

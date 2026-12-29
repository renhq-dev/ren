import Foundation
import Synchronization
import Testing
@testable import RenProtocol

private final class Socket: DaemonSocket {
    typealias Message = URLSessionWebSocketTask.Message
    private let inbound = AsyncStream<Message>.makeStream()
    private let writes = Mutex<[String]>([])
    private let rejection: String?
    let deferred = AsyncStream<String>.makeStream()
    let releases = AsyncStream<SubscriptionId>.makeStream()

    init(rejection: String? = nil) { self.rejection = rejection }
    var sent: [String] { writes.withLock { $0 } }
    func close() { inbound.continuation.finish() }

    func send(_ message: Message) async throws {
        guard case .string(let text) = message else {
            writes.withLock { $0.append("binary") }
            return
        }
        writes.withLock { $0.append(text) }
        let envelope = try JSONDecoder().decode(JSONObject.self, from: Data(text.utf8))
        if envelope["type"] == .string("hello") {
            if let rejection {
                inbound.continuation.yield(.string(#"{"type":"hello.rejected","reason":"\#(rejection)"}"#))
            } else {
                emit("status", #"{"status":"server_info","serverId":"host"}"#)
            }
            return
        }
        let body: JSONObject = try envelope.decode("message")
        let request = body["requestId"]?.string ?? ""
        switch body["type"]?.string {
        case "session.events.set_subscription.request":
            emit("session.events.set_subscription.response", #"{"requestId":"\#(request)","subscriptionId":"events"}"#)
        case "subscribe_terminal_request":
            if body["terminalId"] == .string("deferred") {
                deferred.continuation.yield(request)
                return
            }
            emit("subscribe_terminal_response",
                 #"{"requestId":"\#(request)","slot":12,"terminalId":"t","subscriptionId":"sub","error":null}"#)
            inbound.continuation.yield(.data(Data([7, 12, 65])))
        case "subscription.release.request":
            releases.continuation.yield(try body.decode("subscriptionId"))
            emit("subscription.release.response", #"{"requestId":"\#(request)","subscriptionId":"sub"}"#)
            inbound.continuation.yield(.data(Data([1, 12, 66])))
        case "plugin.rpc.subscribe.request":
            emit("plugin.rpc.subscribe.response", #"{"requestId":"\#(request)","subscriptionId":"predictions"}"#)
            emit("plugin.rpc.event", #"{"subscriptionId":"predictions","event":{"type":"update","changes":{"a":null}}}"#)
        default:
            if !request.isEmpty {
                emit("rpc_error", #"{"requestId":"\#(request)","error":"unexpected"}"#)
            }
        }
    }

    func emit(_ type: String, _ payload: String) {
        let text = #"{"type":"session","message":{"type":"\#(type)","payload":\#(payload)}}"#
        inbound.continuation.yield(.string(text))
    }

    func receive() async throws -> Message {
        for await message in inbound.stream { return message }
        throw DaemonClientError.disconnected
    }
}

@Test func readOnlyBlocksEveryMutationBeforeWriting() async throws {
    let socket = Socket()
    let client = try DaemonClient(appVersion: "1", readOnly: true) { socket }
    try await client.connect()
    let baseline = socket.sent
    let a = AgentId("a")
    let t = TerminalId("t")
    let operations: [@Sendable () async throws -> Void] = [
        { try await client.sendAgentMessage(a, text: "one") },
        { try await client.sendAgentMessage(a, text: "two", activeTurnBehavior: .queue) },
        { try await client.cancelAgent(a) },
        { _ = try await client.createAgent(provider: "p", cwd: "/") },
        { try await client.archiveAgent(a) },
        { try await client.deleteAgent(a) },
        { _ = try await client.createWorkspace(source: .directory(path: "/")) },
        { _ = try await client.createWorkspace(source: .worktree(projectId: "p", branch: "new")) },
        { try await client.respondToPermission(agentId: a, requestId: RequestId("r"), decision: .allow()) },
        { try await client.respondToPermission(agentId: a, requestId: RequestId("r"), decision: .deny()) },
        { try await client.respondToPermission(agentId: a, requestId: RequestId("r"), decision: .always(updatedPermissions: [])) },
        { try await client.setAgentSettings(a, expectedProvider: "p", setting: .mode("m")) },
        { try await client.setAgentSettings(a, expectedProvider: "p", setting: .model(nil)) },
        { try await client.setAgentSettings(a, expectedProvider: "p", setting: .thinking(nil)) },
        { try await client.switchProvider(a, provider: "p") },
        { _ = try await client.uploadFile(Data([1]), fileName: "a", mimeType: "text/plain") },
        { _ = try await client.createTerminal(cwd: "/") },
        { try await client.sendTerminalInput(t, data: "x") },
        { try await client.sendTerminalInput(t, data: "x", queryReply: true) },
        { try await client.resizeTerminal(t, rows: 1, cols: 1, intent: .claim) },
        { try await client.resizeTerminal(t, rows: 1, cols: 1, intent: .update) },
        { try await client.killTerminal(t) },
        { _ = try await client.saveSidebar(SidebarChanges(rev: 1)) },
    ]
    for operation in operations {
        await #expect(throws: DaemonClientError.readOnlyBlocked) { try await operation() }
    }
    #expect(socket.sent == baseline)
    await client.disconnect()
}

@Test(.timeLimit(.minutes(1))) func handshakeReconnectAndWake() async throws {
    let first = Socket()
    let second = Socket()
    let third = Socket()
    let connections = Mutex([first, second, third])
    let client = try DaemonClient(password: "fixture", appVersion: "2", readOnly: false) {
        connections.withLock { $0.removeFirst() }
    }
    let events = await client.events()
    try await client.connect()
    let hello = try JSONDecoder().decode(JSONObject.self, from: Data(try #require(first.sent.first).utf8))
    #expect(hello["auth"] == .object(["kind": .string("password"), "password": .string("fixture")]))
    #expect(hello["appVersion"] == .string("2"))
    #if os(macOS)
    #expect(hello["clientType"] == .string("browser"))
    #expect(hello["clientInfo"] == .object(["name": .string("ren-apple"), "platform": .string("macos")]))
    #endif
    let caps: JSONObject = try hello.decode("capabilities")
    #expect(caps.count == 14)
    #expect(caps["owned_subscriptions"] == .bool(true))
    #expect(caps["frame_codecs"] == nil)
    first.close()
    var epochs: [Int] = []
    var attempts: [Int] = []
    for await event in events {
        if case .connection(.reconnecting(let attempt)) = event { attempts.append(attempt) }
        if case .connection(.connected(_, let epoch)) = event {
            epochs.append(epoch)
            if epoch == 2 { await client.handleSystemWake() }
            if epoch == 3 { break }
        }
    }
    #expect(epochs == [1, 2, 3])
    #expect(attempts == [1, 1])
    #expect(second.sent.count == 2)
    #expect(third.sent.count == 2)
    await client.disconnect()
}

@Test func rejectedHello() async throws {
    let client = try DaemonClient(appVersion: "1", readOnly: false) { Socket(rejection: "incorrect_password") }
    await #expect(throws: DaemonClientError.rejected("incorrect_password")) { try await client.connect() }
    #expect(await client.state == .failed("incorrect_password"))
}

@Test(.timeLimit(.minutes(1))) func immediateFramesAndEvents() async throws {
    let socket = Socket()
    let client = try DaemonClient(appVersion: "1", readOnly: true) { socket }
    try await client.connect()
    let events = await client.events()
    let terminal = try await client.subscribeTerminal(TerminalId("t"))
    let text = try #require(socket.sent.last)
    let envelope = try JSONDecoder().decode(JSONObject.self, from: Data(text.utf8))
    let subscribe: JSONObject = try envelope.decode("message")
    #expect(subscribe["answersQueries"] == .bool(false))
    try await client.release(terminal.subscriptionId)
    let predictions = try await client.subscribePlugin(.predictions)
    socket.emit("workspace_update", """
        {"kind":"upsert","workspace":{"id":"w","name":"name","status":"waiting","projectId":null,
        "workspaceDirectory":"/tmp","workspaceKind":"worktree","branch":"branch"}}
        """)
    socket.emit("agent_permission_request", """
        {"agentId":"a","request":{"id":"r","provider":"p","kind":"tool","name":"write",
        "suggestions":[{"type":"addRules","behavior":"allow","rules":[]}]}}
        """)
    socket.emit("agent_permission_resolved", #"{"agentId":"a","requestId":"r","resolution":{"behavior":"allow"}}"#)
    socket.emit("agent_update", #"{"kind":"remove","agentId":"a"}"#)
    var delivered: [String] = []
    for await event in events {
        if case .agent(_, .remove(let id)) = event {
            #expect(id == AgentId("a"))
            break
        }
        switch event {
        case .terminal(let sub, let frame):
            #expect(sub.terminalId == terminal.terminalId)
            #expect(frame.opcode == .replayData)
            #expect(frame.payload == Data([65]))
            delivered.append("replay")
        case .predictions(let id, .update(let changes)):
            #expect(id == predictions)
            #expect(changes.keys.contains(AgentId("a")))
            delivered.append("predictions")
        case .workspace(_, .upsert(let workspace)):
            #expect(workspace.branch == "branch")
            #expect(workspace.projectId == nil)
            delivered.append("workspace")
        case .permission(let agent, let request):
            #expect(agent == AgentId("a"))
            #expect(request.id == RequestId("r"))
            #expect(request.suggestions?.first?["behavior"] == .string("allow"))
            delivered.append("request")
        case .resolved(_, let id, let answer):
            #expect(id == RequestId("r"))
            #expect(answer.behavior == "allow")
            delivered.append("resolved")
        case .malformed(let type): Issue.record("Malformed event \(type)")
        default: break
        }
    }
    #expect(delivered == ["replay", "predictions", "workspace", "request", "resolved"])
    await client.disconnect()
}

@Test(.timeLimit(.minutes(1))) func cancelDuringSubscription() async throws {
    let socket = Socket()
    let client = try DaemonClient(appVersion: "1", readOnly: true) { socket }
    try await client.connect()
    let task = Task { try await client.subscribeTerminal(TerminalId("deferred")) }
    var requests = socket.deferred.stream.makeAsyncIterator()
    let request = try #require(await requests.next())
    task.cancel()
    await #expect(throws: CancellationError.self) { try await task.value }
    socket.emit("subscribe_terminal_response",
                #"{"requestId":"\#(request)","slot":5,"terminalId":"deferred","subscriptionId":"late","error":null}"#)
    var releases = socket.releases.stream.makeAsyncIterator()
    #expect(await releases.next() == SubscriptionId("late"))
    await client.disconnect()
}

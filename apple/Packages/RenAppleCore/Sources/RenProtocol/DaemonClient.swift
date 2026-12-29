import Foundation

protocol DaemonSocket: AnyObject, Sendable {
    func send(_ message: URLSessionWebSocketTask.Message) async throws
    func receive() async throws -> URLSessionWebSocketTask.Message
    func close()
}

extension URLSessionWebSocketTask: DaemonSocket {
    func close() { cancel(with: .goingAway, reason: nil) }
}

public actor DaemonClient {
    public nonisolated let readOnly: Bool
    public private(set) var state: ConnectionState = .disconnected {
        didSet { publish(.connection(state)) }
    }
    public private(set) var connectionEpoch = 0

    private let makeSocket: @Sendable () -> any DaemonSocket
    private let hello: String
    private var socket: (any DaemonSocket)?
    private var reader: Task<Void, Never>?
    private var reconnect: Task<Void, Never>?
    private var handshake: CheckedContinuation<ServerInfo, Error>?
    private var eventRequest: (id: String, info: ServerInfo)?
    private var handshakeDeadline: Task<Void, Never>?
    private var observers: [UUID: AsyncStream<DaemonEvent>.Continuation] = [:]
    private var slots: [UInt8: TerminalSubscription] = [:]
    private var plugins: [SubscriptionId: RenPlugin] = [:]
    private var pending: [RequestId: Pending] = [:]

    private struct Pending {
        let plugin: RenPlugin?
        let response: String
        let continuation: CheckedContinuation<Data, Error>
        let task: Task<Void, Never>
    }

    public init(urlString: String, password: String? = nil, appVersion: String,
                clientId: String = UUID().uuidString, readOnly: Bool? = nil) throws {
        let url = try RenURLHelper.webSocketURL(from: urlString)
        try self.init(password: password, appVersion: appVersion, clientId: clientId,
                      readOnly: readOnly ?? RenURLHelper.shouldDefaultToReadOnly(urlString: urlString)) {
            let task = URLSession.shared.webSocketTask(with: URLRequest(url: url))
            task.maximumMessageSize = 100 * 1024 * 1024
            task.resume()
            return task
        }
    }

    init(password: String? = nil, appVersion: String, clientId: String = UUID().uuidString,
         readOnly: Bool, makeSocket: @escaping @Sendable () -> any DaemonSocket) throws {
        self.readOnly = readOnly
        self.makeSocket = makeSocket
        #if os(iOS)
        let platform = "ios"
        #else
        let platform = "macos"
        #endif
        let capabilities = [
            "owned_subscriptions", "selective_agent_timeline", "bounded_timeline_pages", "hello_rejection",
            "evolvable_hello_rejection", "timeline_notifications", "explicit_event_subscriptions",
            "reasoning_merge_enum", "timeline_replacement_invalidation", "terminal_chunked_replay",
            "timeline_provider_switches", "agent_active_turn_behaviors", "workspace_waiting_status",
            "projectless_workspaces",
        ]
        var fields: JSONObject = [
            "type": .string("hello"), "clientId": .string(clientId), "protocolVersion": .number(1),
            "clientType": .string(platform == "ios" ? "mobile" : "browser"),
            "clientInfo": .object(["name": .string("ren-apple"), "platform": .string(platform)]),
            "appVersion": .string(appVersion),
            "capabilities": .object(Dictionary(uniqueKeysWithValues: capabilities.map { ($0, .bool(true)) })),
        ]
        if let password {
            fields["auth"] = .object(["kind": .string("password"), "password": .string(password)])
        }
        hello = try Self.text(fields)
    }

    deinit {
        socket?.close()
        reader?.cancel()
        reconnect?.cancel()
        handshakeDeadline?.cancel()
        for observer in observers.values { observer.finish() }
    }

    public func events() -> AsyncStream<DaemonEvent> {
        let id = UUID()
        let (stream, observer) = AsyncStream<DaemonEvent>.makeStream()
        observers[id] = observer
        observer.yield(.connection(state))
        observer.onTermination = { [weak self] _ in Task { await self?.removeObserver(id) } }
        return stream
    }

    private func removeObserver(_ id: UUID) { observers[id] = nil }

    private func publish(_ event: DaemonEvent) {
        for observer in observers.values { observer.yield(event) }
    }

    @discardableResult
    public func connect() async throws -> ServerInfo {
        if case .connected(let info, _) = state { return info }
        try Task.checkCancellation()
        if state != .disconnected { disconnect() }
        state = .connecting
        return try await open()
    }

    public func disconnect() {
        reconnect?.cancel()
        reconnect = nil
        tearDown(DaemonClientError.disconnected)
        state = .disconnected
    }

    public func handleSystemWake() {
        switch state {
        case .disconnected, .failed: return
        default:
            tearDown(DaemonClientError.disconnected)
            scheduleReconnect(attempt: 1, immediate: true)
        }
    }

    private func open() async throws -> ServerInfo {
        try Task.checkCancellation()
        let connection = makeSocket()
        socket = connection
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                handshake = continuation
                handshakeDeadline = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(15)) } catch { return }
                    await self?.lost(connection, error: DaemonClientError.timedOut)
                }
                reader = Task { [weak self, hello] in
                    do {
                        try await connection.send(.string(hello))
                        while !Task.isCancelled {
                            let message = try await connection.receive()
                            try await self?.receive(message, from: connection)
                        }
                    } catch {
                        await self?.lost(connection, error: error)
                    }
                }
            }
        } onCancel: {
            Task { await self.cancelOpen(connection) }
        }
    }

    private func cancelOpen(_ connection: any DaemonSocket) {
        guard socket === connection, handshake != nil else { return }
        tearDown(CancellationError())
        state = .disconnected
    }

    private func tearDown(_ error: Error) {
        reader?.cancel()
        reader = nil
        socket?.close()
        socket = nil
        slots.removeAll()
        plugins.removeAll()
        eventRequest = nil
        handshakeDeadline?.cancel()
        handshake?.resume(throwing: error)
        handshake = nil
        for id in pending.keys { finish(id, .failure(error)) }
    }

    private func lost(_ connection: any DaemonSocket, error: Error) {
        guard socket === connection else { return }
        tearDown(error)
        if case DaemonClientError.rejected(let reason) = error {
            state = .failed(reason)
        } else if case .reconnecting(let attempt) = state {
            scheduleReconnect(attempt: attempt + 1)
        } else {
            scheduleReconnect(attempt: 1)
        }
    }

    private func scheduleReconnect(attempt: Int, immediate: Bool = false) {
        reconnect?.cancel()
        state = .reconnecting(attempt: attempt)
        reconnect = Task { [weak self] in
            do {
                if !immediate { try await Task.sleep(for: .milliseconds(250 << min(attempt - 1, 7))) }
                try Task.checkCancellation()
                _ = try await self?.open()
            } catch { return }
        }
    }

    private static func text(_ fields: JSONObject) throws -> String {
        String(decoding: try JSONEncoder().encode(fields), as: UTF8.self)
    }

    private static func session(_ fields: JSONObject) throws -> String {
        try text(["type": .string("session"), "message": .object(fields)])
    }

    func requireWrite() throws {
        if readOnly { throw DaemonClientError.readOnlyBlocked }
    }

    func sendMutation(_ fields: JSONObject) async throws {
        try requireWrite()
        guard case .connected = state, let socket else { throw DaemonClientError.disconnected }
        try await socket.send(.string(Self.session(fields)))
    }

    func request<T: Decodable & Sendable>(_ type: String, _ fields: JSONObject = [:],
                                          response: String? = nil, upload: Data? = nil) async throws -> T {
        switch type {
        case "fetch_agents_request", "fetch_workspaces_request", "project.list.request", "get_daemon_config_request",
             "agent.timeline.set_subscription.request", "fetch_agent_timeline_request",
             "get_providers_snapshot_request", "list_provider_models_request", "list_provider_modes_request",
             "list_terminals_request", "subscribe_terminal_request", "subscription.release.request",
             "plugin.rpc.subscribe.request": break
        case "plugin.rpc.invoke.request" where fields["pluginId"] == .string(RenPlugin.sidebar.rawValue)
            && fields["method"] == .string("get-delegation-status"): break
        default: try requireWrite()
        }
        guard case .connected = state, let connection = socket else { throw DaemonClientError.disconnected }
        let id = RequestId(UUID().uuidString)
        var message = fields
        message["type"] = .string(type)
        message["requestId"] = id.wire
        let wire = try Self.session(message)
        let expected = response ?? String(type.dropLast("request".count)) + "response"
        let data: Data = try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                let task = Task { [weak self] in
                    do {
                        try Task.checkCancellation()
                        try await connection.send(.string(wire))
                        if let upload { try await Self.sendUpload(upload, fields: fields, id: id, socket: connection) }
                        try await Task.sleep(for: .seconds(60))
                        await self?.finish(id, .failure(DaemonClientError.timedOut))
                    } catch {
                        await self?.finish(id, .failure(error))
                    }
                }
                pending[id] = Pending(
                    plugin: fields["pluginId"]?.string.flatMap(RenPlugin.init),
                    response: expected, continuation: continuation, task: task
                )
            }
        } onCancel: {
            Task { await self.finish(id, .failure(CancellationError())) }
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func finish(_ id: RequestId, _ result: Result<Data, Error>) {
        guard let entry = pending.removeValue(forKey: id) else { return }
        entry.task.cancel()
        entry.continuation.resume(with: result)
    }

    private func receive(_ message: URLSessionWebSocketTask.Message, from connection: any DaemonSocket) async throws {
        guard socket === connection else { return }
        switch message {
        case .data(let bytes):
            if let frame = TerminalStreamFrame.decode(bytes), let terminal = slots[frame.slot] {
                publish(.terminal(terminal, frame))
            }
        case .string(let text):
            guard let envelope = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
            else { throw DaemonClientError.invalidMessage }
            if envelope["type"] as? String == "hello.rejected" {
                throw DaemonClientError.rejected(envelope["reason"] as? String ?? "rejected")
            }
            guard envelope["type"] as? String == "session", let body = envelope["message"] as? [String: Any],
                  let type = body["type"] as? String, let payload = body["payload"] as? [String: Any] else { return }
            let data = try JSONSerialization.data(withJSONObject: payload)
            if type == "status", payload["status"] as? String == "server_info", handshake != nil, eventRequest == nil {
                let id = UUID().uuidString
                eventRequest = (id, try JSONDecoder().decode(ServerInfo.self, from: data))
                let events = ["agent_permission_request", "agent_permission_resolved", "providers_snapshot_update"]
                let subscribe = try Self.session([
                    "type": .string("session.events.set_subscription.request"),
                    "events": .array(events.map(JSONValue.string)), "requestId": .string(id),
                ])
                try await connection.send(.string(subscribe))
                return
            }
            if let request = eventRequest, let waiting = handshake, payload["requestId"] as? String == request.id {
                guard type == "session.events.set_subscription.response" else {
                    throw DaemonClientError.rejected(payload["error"] as? String ?? type)
                }
                eventRequest = nil
                handshakeDeadline?.cancel()
                handshake = nil
                connectionEpoch += 1
                state = .connected(request.info, epoch: connectionEpoch)
                waiting.resume(returning: request.info)
                return
            }
            let id = (payload["requestId"] as? String).map { RequestId($0) }
            if let id, pending[id] == nil, let subscription = payload["subscriptionId"] as? String {
                switch type {
                case "subscribe_terminal_response", "plugin.rpc.subscribe.response", "fetch_agents_response",
                     "fetch_workspaces_response", "agent.timeline.set_subscription.response":
                    let release = try Self.session([
                        "type": .string("subscription.release.request"), "subscriptionId": .string(subscription),
                        "requestId": .string(UUID().uuidString),
                    ])
                    try await connection.send(.string(release))
                    return
                case "subscription.release.response":
                    detach(SubscriptionId(subscription))
                    return
                default: break
                }
            }
            handleSessionMessage(type, data: data, requestId: id, error: payload["error"] as? String,
                                 accepted: payload["accepted"] as? Bool)
        @unknown default: return
        }
    }

    private func detach(_ id: SubscriptionId) {
        slots = slots.filter { $0.value.subscriptionId != id }
        plugins[id] = nil
    }

    private func handleSessionMessage(_ type: String, data: Data, requestId: RequestId?, error: String?, accepted: Bool?) {
        let decoder = JSONDecoder()
        if let id = requestId, let entry = pending[id], type == entry.response || type == "rpc_error" {
            if let error {
                finish(id, .failure(DaemonClientError.rpc(error)))
                return
            }
            if accepted == false || type == "rpc_error" {
                finish(id, .failure(DaemonClientError.rpc(type)))
                return
            }
            do {
                switch type {
                case "subscribe_terminal_response":
                    let terminal = try decoder.decode(TerminalSubscription.self, from: data)
                    slots[terminal.slot] = terminal
                case "subscription.release.response":
                    detach(try decoder.decode(Subscription.self, from: data).subscriptionId)
                case "plugin.rpc.subscribe.response":
                    let subscription = try decoder.decode(Subscription.self, from: data)
                    plugins[subscription.subscriptionId] = entry.plugin
                default: break
                }
                finish(id, .success(data))
            } catch { finish(id, .failure(error)) }
            return
        }
        do {
            let fields = try decoder.decode(JSONObject.self, from: data)
            let sub = fields["subscriptionId"]?.string.map { SubscriptionId($0) }
            switch type {
            case "agent_update":
                switch fields["kind"]?.string {
                case "upsert": publish(.agent(sub, .upsert(try decoder.decode(AgentEntry.self, from: data))))
                case "remove": publish(.agent(sub, .remove(try fields.decode("agentId"))))
                default: throw DaemonClientError.invalidMessage
                }
            case "workspace_update":
                switch fields["kind"]?.string {
                case "upsert": publish(.workspace(sub, .upsert(try fields.decode("workspace"))))
                case "remove": publish(.workspace(sub, .remove(try fields.decode("id"))))
                default: throw DaemonClientError.invalidMessage
                }
            case "agent_stream": publish(.stream(try decoder.decode(AgentStream.self, from: data)))
            case "agent.timeline.replacement":
                publish(.replacement(agentId: try fields.decode("agentId"), epoch: try fields.decode("epoch")))
            case "agent_permission_request":
                publish(.permission(agentId: try fields.decode("agentId"), request: try fields.decode("request")))
            case "agent_permission_resolved":
                publish(.resolved(agentId: try fields.decode("agentId"), requestId: try fields.decode("requestId"),
                                  resolution: try fields.decode("resolution")))
            case "providers_snapshot_update": publish(.providers(try decoder.decode(ProvidersSnapshot.self, from: data)))
            case "terminal_stream_exit":
                let id: TerminalId = try fields.decode("terminalId")
                slots = slots.filter { sub == nil ? $0.value.terminalId != id : $0.value.subscriptionId != sub }
                publish(.terminalExit(id, sub, error: error))
            case "plugin.rpc.event":
                guard let sub, let plugin = plugins[sub] else { return }
                switch plugin {
                case .sidebar: publish(.sidebar(sub, try fields.decode("event")))
                case .predictions: publish(.predictions(sub, try fields.decode("event")))
                }
            case "plugin.rpc.closed":
                guard let sub else { return }
                plugins[sub] = nil
                publish(.pluginClosed(sub, error: error))
            default: break
            }
        } catch { publish(.malformed(type)) }
    }
}

struct Subscription: Decodable, Sendable {
    let subscriptionId: SubscriptionId
}

struct Receipt: Decodable, Sendable {
    let requestId: RequestId
}

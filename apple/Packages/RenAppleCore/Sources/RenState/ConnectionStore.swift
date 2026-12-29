import Observation
import RenProtocol

public struct StagedConnectionDraft: Equatable, Sendable {
    public var serverURL: String
    public var readOnly: Bool

    public init(serverURL: String, readOnly: Bool = true) {
        self.serverURL = serverURL
        self.readOnly = readOnly
    }

    func client(appVersion: String, password: String? = nil) throws -> DaemonClient {
        try DaemonClient(urlString: serverURL, password: password, appVersion: appVersion, readOnly: readOnly)
    }
}

@MainActor @Observable
public final class ConnectionStore {
    public var staged: StagedConnectionDraft
    public private(set) var serverURL: String
    public private(set) var client: DaemonClient
    public private(set) var status: ConnectionState = .disconnected
    public private(set) var epoch = 0
    public var readOnly: Bool { client.readOnly }
    public var isConnected: Bool {
        if case .connected = status { return true }
        return false
    }

    private let preferences: any PreferencesStore
    private let appVersion: String
    @ObservationIgnored private var password: String?
    @ObservationIgnored private var listener: Task<Void, Never>?
    @ObservationIgnored weak var coordinator: RenAppCoordinator?

    init(config: StagedConnectionDraft, appVersion: String, preferences: any PreferencesStore) throws {
        self.preferences = preferences
        self.appVersion = appVersion
        staged = config
        serverURL = config.serverURL
        client = try config.client(appVersion: appVersion)
    }

    deinit { listener?.cancel() }

    public func discardDraft() {
        staged = StagedConnectionDraft(serverURL: serverURL, readOnly: readOnly)
    }

    public func unlock() async throws {
        guard isConnected, readOnly else { return }
        staged = StagedConnectionDraft(serverURL: serverURL, readOnly: false)
        try await commitAndConnect(password: password)
    }

    public func connectAndSave(_ draft: StagedConnectionDraft, password: String?) async throws {
        staged = draft
        try await commitAndConnect(password: password)
        guard isConnected, serverURL == draft.serverURL, readOnly == draft.readOnly else { throw CancellationError() }
        preferences.savedConnection = draft
    }

    public func commitAndConnect(password: String? = nil) async throws {
        let next = try staged.client(appVersion: appVersion, password: password)
        self.password = password
        let previous = client
        listener?.cancel()
        client = next
        serverURL = staged.serverURL
        transition(to: .connecting)
        await previous.disconnect()
        guard client === next, status == .connecting else { throw CancellationError() }
        do {
            try await next.connect()
        } catch {
            await observe(next)
            throw error
        }
        await observe(next)
    }

    private func observe(_ next: DaemonClient) async {
        let events = await next.events()
        var iterator = events.makeAsyncIterator()
        guard case .connection(let state) = await iterator.next(), client === next, status != .disconnected else { return }
        transition(to: state)
        listener = Task { [weak self] in
            guard !Task.isCancelled else { return }
            if self?.isConnected == true { await self?.coordinator?.restore() }
            for await event in events {
                guard !Task.isCancelled, self?.client === next else { return }
                if case .connection(let state) = event {
                    self?.transition(to: state)
                    if self?.isConnected == true { await self?.coordinator?.restore() }
                } else {
                    self?.coordinator?.receive(event)
                }
            }
        }
    }

    public func disconnect() async {
        listener?.cancel()
        transition(to: .disconnected)
        await client.disconnect()
    }

    public func handleSystemWake() async {
        await client.handleSystemWake()
    }

    func transition(to state: ConnectionState) {
        status = state
        if case .connected(let info, _) = state {
            epoch += 1
            coordinator?.connected(to: info.serverId)
        } else {
            coordinator?.disconnected()
        }
    }

    func writableClient() throws -> DaemonClient {
        guard !readOnly else { throw DaemonClientError.readOnlyBlocked }
        guard isConnected else { throw DaemonClientError.disconnected }
        return client
    }
}

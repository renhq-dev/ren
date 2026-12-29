import Observation
import RenProtocol

public enum TerminalMode: Sendable {
    case localDemo
    case daemon(TerminalInfo)
}

@MainActor @Observable
public final class TerminalStore {
    private enum Drawer { case unmounted, hidden, open, expanded }
    private var drawer = Drawer.unmounted
    public var isOpen: Bool { drawer == .open || drawer == .expanded }
    public var hasMountedSurface: Bool { drawer != .unmounted }
    public var isExpanded: Bool {
        get { drawer == .expanded }
        set { if isOpen { drawer = newValue ? .expanded : .open } }
    }
    public private(set) var mode: TerminalMode = .localDemo
    public private(set) var discovered: [TerminalInfo] = []

    private enum Feed {
        case inactive
        case subscribing
        case attached(TerminalSubscription)
    }

    private var feed: Feed = .inactive
    @ObservationIgnored private var buffered: [DaemonEvent] = []

    public var subscription: TerminalSubscription? {
        if case .attached(let sub) = feed { return sub }
        return nil
    }

    public private(set) var claimedResizeTerminalId: TerminalId?
    public private(set) var gridCols = 80
    public private(set) var gridRows = 24
    public private(set) var bytesReceived = 0
    public private(set) var statusText = ""
    public private(set) var errorText: String?
    @ObservationIgnored public var onSelect: ((TerminalMode) -> Void)?
    @ObservationIgnored public var onFrame: ((TerminalStreamFrame) -> Void)?
    @ObservationIgnored private var generation = 0
    private let connection: ConnectionStore

    init(connection: ConnectionStore) { self.connection = connection }

    public func open() {
        if !isOpen { drawer = .open }
    }

    public func close() {
        if isOpen { drawer = .hidden }
    }

    public func discover(cwd: String? = nil, workspace: WorkspaceId? = nil) async throws {
        let epoch = connection.epoch
        let list = try await connection.client.listTerminals(cwd: cwd, workspaceId: workspace)
        if epoch == connection.epoch, connection.isConnected { discovered = list }
    }

    func select(_ target: TerminalMode) {
        generation += 1
        mode = target
        onSelect?(target)
        buffered.removeAll()
        feed = .inactive
        claimedResizeTerminalId = nil
        bytesReceived = 0
        errorText = nil
        switch target {
        case .localDemo: statusText = ""
        case .daemon(let info):
            feed = .subscribing
            statusText = info.name
        }
    }

    func restore() async throws {
        guard case .inactive = feed, case .daemon = mode else { return }
        try await switchTo(mode)
    }

    public func switchTo(_ target: TerminalMode) async throws {
        let client = connection.client
        let prior = subscription
        select(target)
        let ticket = generation
        do {
            if let prior { try await client.release(prior.subscriptionId) }
            guard ticket == generation, case .daemon(let info) = target else { return }
            let sub = try await client.subscribeTerminal(info.id, answersQueries: !client.readOnly)
            guard generation == ticket else {
                try await client.release(sub.subscriptionId)
                return
            }
            attach(sub)
            if !client.readOnly { try await resize(cols: gridCols, rows: gridRows) }
        } catch {
            if generation == ticket {
                if case .subscribing = feed {
                    buffered.removeAll()
                    feed = .inactive
                }
                errorText = String(describing: error)
            }
            throw error
        }
    }

    func attach(_ sub: TerminalSubscription) {
        guard case .subscribing = feed, case .daemon(let info) = mode, info.id == sub.terminalId else { return }
        feed = .attached(sub)
        statusText = info.title ?? info.name
        let events = buffered
        buffered.removeAll()
        for event in events { receive(event) }
    }

    func receive(_ event: DaemonEvent) {
        guard case .daemon(let info) = mode else { return }
        switch event {
        case .terminal(let sub, let frame) where sub.terminalId == info.id:
            if case .subscribing = feed {
                buffered.append(event)
                return
            }
            guard subscription?.subscriptionId == sub.subscriptionId, frame.slot == subscription?.slot else { return }
            if frame.opcode == .output || frame.opcode == .replayData { bytesReceived += frame.payload.count }
            statusText = String(describing: frame.opcode)
            onFrame?(frame)
        case .terminalExit(let id, let sub, let error) where id == info.id:
            if case .subscribing = feed {
                buffered.append(event)
                return
            }
            guard let subscription, sub == nil || sub == subscription.subscriptionId else { return }
            clearFeed()
            discovered.removeAll { $0.id == id }
            errorText = error
        default: break
        }
    }

    public func markDisconnected() {
        clearFeed()
        discovered.removeAll()
    }

    private func clearFeed() {
        generation += 1
        buffered.removeAll()
        feed = .inactive
        claimedResizeTerminalId = nil
        statusText = ""
        errorText = nil
    }

    func setGrid(cols: Int, rows: Int) -> ResizeIntent? {
        guard cols > 0, rows > 0 else { return nil }
        gridCols = cols
        gridRows = rows
        guard let subscription, !connection.readOnly else { return nil }
        return claimedResizeTerminalId == subscription.terminalId ? .update : .claim
    }

    public func resize(cols: Int, rows: Int) async throws {
        guard let intent = setGrid(cols: cols, rows: rows), let sub = subscription else { return }
        try await connection.client.resizeTerminal(sub.terminalId, rows: rows, cols: cols, intent: intent)
        if sub.subscriptionId == subscription?.subscriptionId { claimedResizeTerminalId = sub.terminalId }
    }
}

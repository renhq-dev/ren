import Observation
import RenProtocol

public enum TerminalMode: Sendable {
    case localDemo
    case daemon(TerminalInfo)
}

@MainActor @Observable
public final class TerminalStore {
    public private(set) var isOpen = false
    public private(set) var hasMountedSurface = false
    public var isExpanded = false
    public private(set) var mode: TerminalMode = .localDemo
    public private(set) var discovered: [TerminalInfo] = []
    public private(set) var subscription: TerminalSubscription?
    public private(set) var claimedResizeTerminalId: TerminalId?
    public private(set) var gridCols = 80
    public private(set) var gridRows = 24
    public private(set) var bytesReceived = 0
    public private(set) var statusText = ""
    public private(set) var errorText: String?
    @ObservationIgnored public var onFrame: ((TerminalStreamFrame) -> Void)?
    @ObservationIgnored private var generation = 0
    private let connection: ConnectionStore

    init(connection: ConnectionStore) { self.connection = connection }

    public func open() {
        isOpen = true
        hasMountedSurface = true
    }

    public func close() {
        isOpen = false
        isExpanded = false
    }

    public func discover(cwd: String? = nil, workspace: WorkspaceId? = nil) async throws {
        let epoch = connection.epoch
        let list = try await connection.client.listTerminals(cwd: cwd, workspaceId: workspace)
        if epoch == connection.epoch, connection.isConnected { discovered = list }
    }

    func select(_ target: TerminalMode) {
        generation += 1
        mode = target
        subscription = nil
        claimedResizeTerminalId = nil
        bytesReceived = 0
        errorText = nil
        switch target {
        case .localDemo: statusText = ""
        case .daemon(let info): statusText = info.name
        }
    }

    public func switchTo(_ target: TerminalMode) async throws {
        let client = connection.client
        let prior = subscription
        select(target)
        let ticket = generation
        if let prior { try await client.release(prior.subscriptionId) }
        guard ticket == generation, case .daemon(let info) = target else { return }
        do {
            let sub = try await client.subscribeTerminal(info.id)
            guard generation == ticket else {
                try await client.release(sub.subscriptionId)
                return
            }
            attach(sub)
            if !client.readOnly { try await resize(cols: gridCols, rows: gridRows) }
        } catch {
            if generation == ticket { errorText = String(describing: error) }
            throw error
        }
    }

    func attach(_ sub: TerminalSubscription) {
        guard case .daemon(let info) = mode, info.id == sub.terminalId else { return }
        subscription = sub
        claimedResizeTerminalId = nil
        statusText = info.title ?? info.name
    }

    func receive(_ frame: TerminalStreamFrame, from sub: TerminalSubscription) {
        guard subscription?.subscriptionId == sub.subscriptionId, subscription?.terminalId == sub.terminalId,
              frame.slot == subscription?.slot else { return }
        if frame.opcode == .output || frame.opcode == .replayData {
            bytesReceived += frame.payload.count
        }
        statusText = String(describing: frame.opcode)
        onFrame?(frame)
    }

    func exit(_ id: TerminalId, subscriptionId: SubscriptionId?, error: String?) {
        guard subscription?.terminalId == id, subscriptionId == nil || subscriptionId == subscription?.subscriptionId else {
            return
        }
        markDisconnected()
        errorText = error
    }

    public func markDisconnected() {
        generation += 1
        subscription = nil
        claimedResizeTerminalId = nil
        discovered.removeAll()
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

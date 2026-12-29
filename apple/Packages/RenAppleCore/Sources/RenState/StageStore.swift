import Observation
import RenProtocol

public enum StageSwitch: Equatable, Sendable {
    case idle
    case loading(target: AgentId)
    case ready(AgentId)
}

public enum StageSurface: Sendable {
    case slate, black
}

public struct VisualDescriptor: Equatable, Sendable {
    public let title: String
    public let path: String

    public init(title: String, path: String) {
        self.title = title
        self.path = path
    }
}

@MainActor @Observable
public final class StageStore {
    public private(set) var presented: AgentId?
    public private(set) var phase: StageSwitch = .idle
    public var surface: StageSurface = .slate
    public var visual: VisualDescriptor?
    public private(set) var notices: [String] = []

    public var selected: AgentId? {
        switch phase {
        case .idle: nil
        case .ready(let id), .loading(let id): id
        }
    }

    public var isSwitching: Bool {
        if case .loading = phase { return true }
        return false
    }

    public func select(_ target: AgentId?) {
        if target == nil { presented = nil }
        phase = target.map { .loading(target: $0) } ?? .idle
        visual = nil
    }

    public func ready(_ id: AgentId) {
        guard phase == .loading(target: id) else { return }
        phase = .ready(id)
        presented = id
    }

    public func cancelSwitch() {
        guard isSwitching else { return }
        phase = presented.map(StageSwitch.ready) ?? .idle
    }

    public func notify(_ message: String) { notices.append(message) }

    public func dismissNotice() {
        if !notices.isEmpty { notices.removeFirst() }
    }

    public func dismissNotice(_ message: String) {
        notices.removeAll { $0 == message }
    }
}

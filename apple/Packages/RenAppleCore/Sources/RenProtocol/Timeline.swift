import Foundation

public struct TimelineCursor: Sendable, Codable, Equatable {
    public let epoch: String
    public let seq: Int

    public init(epoch: String, seq: Int) {
        self.epoch = epoch
        self.seq = seq
    }
}

public enum TimelineDirection: Sendable {
    case tail
    case before(TimelineCursor)
    case after(TimelineCursor)
}

public struct TimelineItem: Sendable, Decodable {
    public enum Kind: String, Decodable, Sendable {
        case user = "user_message"
        case assistant = "assistant_message"
        case reasoning
        case tool = "tool_call"
        case todo, error, notification, compaction, plugin
        case providerSwitch = "provider_switch"
    }

    public let type: Kind
    public private(set) var fields: JSONObject
    public var text: String? { fields["text"]?.string }
    public var messageId: String? { fields["messageId"]?.string }
    public var callId: String? { fields["callId"]?.string }

    public init(from decoder: Decoder) throws {
        let fields = try JSONObject(from: decoder)
        guard let raw = fields["type"]?.string, let kind = Kind(rawValue: raw) else {
            throw DaemonClientError.invalidMessage
        }
        type = kind
        self.fields = fields
    }

    fileprivate mutating func append(_ delta: TimelineItem) {
        fields["text"] = .string((text ?? "") + (delta.text ?? ""))
        if let messageId = delta.messageId { fields["messageId"] = .string(messageId) }
    }
}

public struct AgentStream: Sendable, Decodable {
    public struct Event: Sendable, Decodable {
        public enum Kind: String, Sendable, Decodable {
            case threadStarted = "thread_started"
            case turnStarted = "turn_started"
            case turnCompleted = "turn_completed"
            case turnFailed = "turn_failed"
            case turnCanceled = "turn_canceled"
            case timeline
            case permissionRequested = "permission_requested"
            case permissionResolved = "permission_resolved"
        }

        public let type: Kind
        public let provider: String
        public let turnId: String?
        public let sessionId: String?
        public let item: TimelineItem?
        public let error: String?
        public let reason: String?
        public let rejected: Bool?
        public let request: PermissionRequest?
        public let requestId: RequestId?
        public let resolution: PermissionResolution?
        public let nextTurnPending: Bool?
        public let usage: JSONObject?
        public let metrics: [JSONObject]?
        public let turnMetrics: [JSONObject]?
    }

    public let agentId: AgentId
    public let subscriptionId: SubscriptionId?
    public let event: Event
    public let timestamp: String
    public let seq: Int?
    public let seqStart: Int?
    public let epoch: String?
}

public struct TimelineEntry: Sendable, Decodable, Identifiable {
    public var id: Int { seqStart }
    public let seqStart: Int
    public let seqEnd: Int
    public let provider: String
    public let turnId: String?
    public let timestamp: String
    public let item: TimelineItem
    public let rejected: Bool?
    public let turnMetrics: [JSONObject]?
}

public struct TimelinePage: Sendable, Decodable {
    public enum Direction: String, Sendable, Decodable { case tail, before, after }

    public struct Window: Sendable, Decodable {
        public let minSeq: Int
        public let maxSeq: Int
        public let nextSeq: Int
    }

    public let agentId: AgentId
    public let agent: AgentSnapshot?
    public let direction: Direction
    public let epoch: String
    public let reset: Bool
    public let staleCursor: Bool
    public let gap: Bool
    public let window: Window
    public let startCursor: TimelineCursor?
    public let endCursor: TimelineCursor?
    public let hasOlder: Bool
    public let hasNewer: Bool
    public let entries: [TimelineEntry]
    public let totalCount: Int?
}

extension DaemonClient {
    public func setTimelineSubscription(_ ids: [AgentId]) async throws -> SubscriptionId? {
        struct Response: Decodable { let subscriptionId: SubscriptionId? }
        let result: Response = try await request("agent.timeline.set_subscription.request", [
            "agentIds": .array(ids.map(\.wire)),
        ])
        return result.subscriptionId
    }

    public func fetchAgentTimeline(_ id: AgentId, direction: TimelineDirection = .tail,
                                   limit: Int = 100, wholeTurns: Bool = false) async throws -> TimelinePage {
        guard limit > 0 else { throw DaemonClientError.invalidMessage }
        var fields: JSONObject = [
            "agentId": id.wire, "projection": .string("projected"), "limit": .number(Double(limit)),
        ]
        if wholeTurns, case .connected(let info, _) = state, info.features?["wholeTurnTimeline"] == .bool(true) {
            fields["wholeTurns"] = .bool(true)
        }
        switch direction {
        case .tail: fields["direction"] = .string("tail")
        case .before(let cursor):
            fields["direction"] = .string("before")
            fields["cursor"] = try .encoded(cursor)
        case .after(let cursor):
            fields["direction"] = .string("after")
            fields["cursor"] = try .encoded(cursor)
        }
        return try await request("fetch_agent_timeline_request", fields)
    }
}

public struct TimelineReducer: Sendable {
    public let agentId: AgentId
    public private(set) var epoch: String?
    public private(set) var entries: [TimelineEntry] = []
    public private(set) var startCursor: TimelineCursor?
    public private(set) var endCursor: TimelineCursor?
    public private(set) var hasOlder = false
    public private(set) var needsTail = true
    public var hasGap: Bool { needsTail || !buffered.isEmpty || hasNewer }

    private var hasNewer = false
    private var buffered: [Int: AgentStream] = [:]
    private var retired: Set<String> = []

    public init(agentId: AgentId) { self.agentId = agentId }

    public mutating func replace(epoch newEpoch: String) {
        guard !retired.contains(newEpoch) else { return }
        if let epoch, epoch != newEpoch { retired.insert(epoch) }
        epoch = newEpoch
        entries.removeAll()
        buffered.removeAll()
        startCursor = nil
        endCursor = nil
        hasOlder = false
        hasNewer = false
        needsTail = true
    }

    public mutating func apply(_ event: DaemonEvent) {
        switch event {
        case .replacement(let id, let epoch) where id == agentId: replace(epoch: epoch)
        case .stream(let stream): apply(stream)
        default: break
        }
    }

    public mutating func apply(_ page: TimelinePage) {
        guard page.agentId == agentId, !retired.contains(page.epoch) else { return }
        let reset = page.reset || page.staleCursor || page.gap
        let tail = reset || page.direction == .tail
        if epoch != page.epoch || reset {
            replace(epoch: page.epoch)
        } else if tail, let endCursor {
            guard (page.endCursor?.seq ?? page.window.maxSeq) >= endCursor.seq else { return }
            if let start = page.startCursor, start.seq > 0, start.seq - 1 > endCursor.seq {
                entries.removeAll()
                startCursor = nil
            }
        }
        if tail || page.direction == .before {
            if let start = page.startCursor, start.seq <= (startCursor?.seq ?? Int.max) {
                startCursor = start
                hasOlder = page.hasOlder
            } else if page.direction == .before && !page.hasOlder {
                hasOlder = false
            }
        }
        if tail || page.direction == .after {
            let covered = page.endCursor?.seq ?? (page.hasNewer ? endCursor?.seq ?? 0 : page.window.maxSeq)
            if covered >= (endCursor?.seq ?? 0) {
                endCursor = TimelineCursor(epoch: page.epoch, seq: covered)
                hasNewer = page.hasNewer
                needsTail = false
            }
        }
        var rows = Dictionary(uniqueKeysWithValues: entries.map { ($0.seqStart, $0) })
        for row in page.entries where row.seqEnd >= (rows[row.seqStart]?.seqEnd ?? 0) {
            if !tail && page.direction == .after && row.seqStart < (startCursor?.seq ?? 0) { continue }
            rows[row.seqStart] = row
        }
        entries = rows.values.sorted { $0.seqStart < $1.seqStart }
        buffered = buffered.filter { $0.key > (endCursor?.seq ?? 0) }
        drain()
    }

    public mutating func apply(_ stream: AgentStream) {
        guard stream.agentId == agentId, stream.event.type == .timeline else { return }
        guard let incoming = stream.epoch, let seq = stream.seq, stream.event.item != nil else {
            needsTail = true
            return
        }
        guard !retired.contains(incoming) else { return }
        if incoming != epoch { replace(epoch: incoming) }
        guard seq > (endCursor?.seq ?? 0) else { return }
        buffered[seq] = stream
        drain()
    }

    private mutating func drain() {
        guard let epoch, !needsTail else { return }
        var covered = endCursor?.seq ?? 0
        while covered < Int.max, let stream = buffered.removeValue(forKey: covered + 1),
              let seq = stream.seq, var item = stream.event.item {
            let anchor = stream.seqStart ?? seq
            if anchor < (startCursor?.seq ?? 0) {
                covered = seq
                continue
            }
            if let index = entries.lastIndex(where: { $0.seqStart == anchor }) {
                let current = entries[index]
                if current.seqEnd < seq {
                    if (item.type == .assistant || item.type == .reasoning) && current.item.type == item.type {
                        var combined = current.item
                        combined.append(item)
                        item = combined
                    }
                    entries[index] = entry(stream, item, anchor, seq)
                }
            } else if anchor == seq {
                let row = entry(stream, item, anchor, seq)
                if let position = entries.firstIndex(where: { $0.seqStart > anchor }) {
                    entries.insert(row, at: position)
                } else {
                    entries.append(row)
                }
            } else {
                buffered[seq] = stream
                break
            }
            covered = seq
        }
        if startCursor == nil, let first = entries.first {
            startCursor = TimelineCursor(epoch: epoch, seq: first.seqStart)
        }
        endCursor = TimelineCursor(epoch: epoch, seq: covered)
    }

    private func entry(_ stream: AgentStream, _ item: TimelineItem, _ start: Int, _ end: Int) -> TimelineEntry {
        TimelineEntry(seqStart: start, seqEnd: end, provider: stream.event.provider, turnId: stream.event.turnId,
                      timestamp: stream.timestamp, item: item, rejected: stream.event.rejected,
                      turnMetrics: stream.event.turnMetrics)
    }
}

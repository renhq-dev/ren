import Foundation
import Observation
import RenMarkdown
import RenProtocol

public struct StepsGroup: Sendable {
    public let id: Int
    public fileprivate(set) var entries: [TimelineEntry]
    public fileprivate(set) var isExpanded: Bool
}

public enum TimelineDisplayItem: Identifiable, Sendable {
    case markdown(entryId: Int, block: MarkdownBlock, settled: Bool)
    case steps(StepsGroup)
    case entry(TimelineEntry)

    public enum ID: Hashable, Sendable {
        case block(Int, Int)
        case steps(Int)
        case entry(Int)
    }

    public var id: ID {
        switch self {
        case .markdown(let entry, let block, _): .block(entry, block.index)
        case .steps(let group): .steps(group.id)
        case .entry(let row): .entry(row.id)
        }
    }

    fileprivate func matches(_ query: String) -> Bool {
        switch self {
        case .markdown(_, let block, _): block.text.localizedCaseInsensitiveContains(query)
        case .steps(let group): group.entries.contains { $0.item.matches(query) }
        case .entry(let row): row.item.matches(query)
        }
    }
}

private extension TimelineItem {
    func matches(_ query: String) -> Bool {
        fields.contains { $0.key != "type" && $0.value.string?.localizedCaseInsensitiveContains(query) == true }
    }
}

public struct TimelineState: Sendable {
    public private(set) var timeline: TimelineReducer
    public private(set) var items: [TimelineDisplayItem] = []
    public private(set) var liveArrivalIds: Set<Int> = []
    public private(set) var streamingEntryId: Int?
    public private(set) var revision = 0
    public fileprivate(set) var isFollowingBottom = true
    public fileprivate(set) var jumpToBottomSignal = 0
    public fileprivate(set) var loadingOlder = false
    public fileprivate(set) var searchQuery = ""
    public fileprivate(set) var currentMatch: TimelineDisplayItem.ID?
    public var matches: [TimelineDisplayItem.ID] {
        searchQuery.isEmpty ? [] : items.filter { $0.matches(searchQuery) }.map(\.id)
    }

    private var parser = MarkdownBlockSplitter()
    private var previewCount = 0

    fileprivate init(_ id: AgentId) {
        timeline = TimelineReducer(agentId: id)
    }

    private mutating func renderTail(_ id: Int, delta: String? = nil) {
        items.removeLast(previewCount)
        let frozen = parser.settled.count
        if let delta { parser.append(delta) }
        let finished = delta == nil
        let blocks = finished ? parser.finished() : parser.blocks
        for block in blocks.dropFirst(frozen) {
            items.append(.markdown(entryId: id, block: block, settled: finished || block.index < parser.settled.count))
        }
        previewCount = finished ? 0 : blocks.count - parser.settled.count
    }

    fileprivate mutating func finishStreaming() {
        guard let id = streamingEntryId else { return }
        renderTail(id)
        parser = MarkdownBlockSplitter()
        streamingEntryId = nil
        revision += 1
    }

    private mutating func append(_ row: TimelineEntry, streaming: Bool, expanded: Bool = false) {
        switch row.item.type {
        case .assistant:
            if streaming {
                streamingEntryId = row.id
                renderTail(row.id, delta: row.item.text ?? "")
            } else {
                for block in MarkdownBlockSplitter.split(row.item.text ?? "") {
                    items.append(.markdown(entryId: row.id, block: block, settled: true))
                }
            }
        case .reasoning, .tool:
            if case .steps(var group) = items.last {
                items.removeLast()
                if group.entries.last?.id == row.id { group.entries.removeLast() }
                group.entries.append(row)
                group.isExpanded = group.isExpanded || expanded
                items.append(.steps(group))
            } else {
                items.append(.steps(StepsGroup(id: row.id, entries: [row], isExpanded: expanded)))
            }
        default: items.append(.entry(row))
        }
    }

    private mutating func rebuild(streaming: Int?, reset: Bool = false) {
        var expanded: Set<Int> = []
        if reset {
            liveArrivalIds.removeAll()
            currentMatch = nil
        } else {
            for case .steps(let group) in items where group.isExpanded { expanded.insert(group.id) }
            liveArrivalIds.formIntersection(timeline.entries.map(\.id))
        }
        items.removeAll(keepingCapacity: true)
        streamingEntryId = nil
        parser = MarkdownBlockSplitter()
        previewCount = 0
        for row in timeline.entries {
            append(row, streaming: row.id == streaming && row.id == timeline.entries.last?.id,
                   expanded: expanded.contains(row.id))
        }
        revision += 1
    }

    fileprivate mutating func apply(_ page: TimelinePage) {
        let old = timeline.epoch
        let covered = timeline.endCursor?.seq ?? 0
        timeline.apply(page)
        guard timeline.epoch == page.epoch else { return }
        let reset = old != page.epoch || page.reset || page.staleCursor || page.gap
        let buffered = (timeline.endCursor?.seq ?? 0) > (page.endCursor?.seq ?? page.window.maxSeq)
        let live = buffered && (timeline.endCursor?.seq ?? 0) > covered
        rebuild(streaming: live ? timeline.entries.last?.id : reset ? nil : streamingEntryId, reset: reset)
        if live {
            liveArrivalIds.formUnion(timeline.entries.lazy.filter { $0.id > (page.endCursor?.seq ?? 0) }.map(\.id))
        }
    }

    fileprivate mutating func apply(_ stream: AgentStream) {
        switch stream.event.type {
        case .turnCompleted, .turnFailed, .turnCanceled:
            if stream.epoch == nil || stream.epoch == timeline.epoch { finishStreaming() }
        case .timeline:
            let old = timeline.epoch
            let covered = timeline.endCursor?.seq ?? 0
            let count = timeline.entries.count
            timeline.apply(stream)
            if timeline.epoch != old { rebuild(streaming: nil, reset: true) }
            guard let end = timeline.endCursor?.seq, end > covered, let row = timeline.entries.last else { return }
            if end != covered + 1 || row.seqEnd != end {
                let tail = row.seqEnd > covered ? row.id : streamingEntryId
                rebuild(streaming: tail)
                liveArrivalIds.formUnion(timeline.entries.lazy.filter { $0.id > covered }.map(\.id))
                return
            }
            if timeline.entries.count > count {
                finishStreaming()
                liveArrivalIds.insert(row.id)
                append(row, streaming: true)
            } else if streamingEntryId == row.id, stream.event.item?.type == .assistant {
                renderTail(row.id, delta: stream.event.item?.text ?? "")
            } else if row.item.type == .tool || row.item.type == .reasoning, case .steps = items.last {
                append(row, streaming: false)
            } else {
                rebuild(streaming: row.id)
                return
            }
            revision += 1
        default: break
        }
    }

    fileprivate mutating func replace(epoch: String) {
        timeline.replace(epoch: epoch)
        if timeline.epoch == epoch { rebuild(streaming: nil, reset: true) }
    }

    fileprivate mutating func toggleSteps(_ groupId: Int) {
        guard let index = items.firstIndex(where: { $0.id == .steps(groupId) }),
              case .steps(var group) = items[index] else { return }
        group.isExpanded.toggle()
        items[index] = .steps(group)
        revision += 1
    }
}

@MainActor @Observable
public final class TimelineStore {
    private var states: [AgentId: TimelineState] = [:]

    public func state(for id: AgentId) -> TimelineState {
        states[id] ?? TimelineState(id)
    }

    public func apply(_ page: TimelinePage) {
        states[page.agentId, default: TimelineState(page.agentId)].apply(page)
    }

    public func apply(_ stream: AgentStream) {
        states[stream.agentId, default: TimelineState(stream.agentId)].apply(stream)
    }

    func replace(_ id: AgentId, epoch: String) {
        states[id, default: TimelineState(id)].replace(epoch: epoch)
    }

    func reset() { states.removeAll() }

    func disconnect() {
        for id in states.keys { states[id]?.finishStreaming() }
    }

    public func toggleSteps(_ groupId: Int, for id: AgentId) {
        states[id]?.toggleSteps(groupId)
    }

    public func followBottom(_ follow: Bool, for id: AgentId) {
        states[id, default: TimelineState(id)].isFollowingBottom = follow
    }

    public func jumpToBottom(for id: AgentId) {
        followBottom(true, for: id)
        states[id]?.jumpToBottomSignal += 1
    }

    public func search(_ query: String, for id: AgentId) {
        states[id, default: TimelineState(id)].searchQuery = query
        let first = states[id]?.matches.first
        states[id]?.currentMatch = first
    }

    public func moveMatch(backward: Bool = false, for id: AgentId) {
        let state = state(for: id)
        let matches = state.matches
        guard let index = state.currentMatch.flatMap(matches.firstIndex) else {
            states[id]?.currentMatch = backward ? matches.last : matches.first
            return
        }
        states[id]?.currentMatch = matches[(index + (backward ? matches.count - 1 : 1)) % matches.count]
    }

    func loadOlder(for id: AgentId, client: DaemonClient) async throws {
        guard states[id]?.loadingOlder == false, states[id]?.timeline.hasOlder == true,
              let cursor = states[id]?.timeline.startCursor else { return }
        states[id]?.loadingOlder = true
        defer { states[id]?.loadingOlder = false }
        let page = try await client.fetchAgentTimeline(id, direction: .before(cursor))
        if states[id]?.timeline.startCursor == cursor { apply(page) }
    }
}

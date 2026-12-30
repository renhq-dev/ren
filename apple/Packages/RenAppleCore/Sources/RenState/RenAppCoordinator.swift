import RenProtocol

@MainActor
public final class RenAppCoordinator {
    public let connection: ConnectionStore
    public let sidebar: SidebarStore
    public let stage = StageStore()
    public let timeline = TimelineStore()
    public let composer: ComposerStore
    public let terminal: TerminalStore

    private var host: HostId?
    private var selection = 0
    private var subscription: SubscriptionId?
    private var catchUp: Task<Void, Never>?

    public init(config: StagedConnectionDraft, appVersion: String,
                preferences: any PreferencesStore = UserDefaultsPreferencesStore()) throws {
        connection = try ConnectionStore(config: config, appVersion: appVersion, preferences: preferences)
        sidebar = SidebarStore(connection: connection)
        composer = ComposerStore(preferences: preferences, connection: connection, stage: stage)
        terminal = TerminalStore(connection: connection)
        connection.coordinator = self
    }

    func connected(to server: HostId) {
        if host != server {
            host = server
            stage.select(nil)
            sidebar.reset()
            timeline.reset()
            terminal.select(.localDemo)
        }
        composer.bind(to: server)
        terminal.markDisconnected()
    }

    func disconnected() {
        selection += 1
        stage.cancelSwitch()
        subscription = nil
        catchUp?.cancel()
        catchUp = nil
        timeline.disconnect()
        terminal.markDisconnected()
    }

    func restore() async {
        let client = connection.client
        do {
            _ = try await client.subscribePlugin(.sidebar)
            var agents = try await client.fetchAgents(subscribe: true)
            var workspaces = try await client.fetchWorkspaces(subscribe: true)
            let projects = try await client.listProjects()
            try Task.checkCancellation()
            sidebar.resetDirectory()
            sidebar.projects = projects
            while true {
                for entry in agents.entries { upsert(entry) }
                guard agents.pageInfo.hasMore, let cursor = agents.pageInfo.nextCursor else { break }
                agents = try await client.fetchAgents(cursor: cursor)
                try Task.checkCancellation()
            }
            while true {
                for workspace in workspaces.entries { sidebar.apply(.upsert(workspace)) }
                guard workspaces.pageInfo.hasMore, let cursor = workspaces.pageInfo.nextCursor else { break }
                workspaces = try await client.fetchWorkspaces(cursor: cursor)
                try Task.checkCancellation()
            }
            if let id = stage.selected, subscription == nil, !stage.isSwitching {
                try await select(sidebar.agents[id] == nil ? nil : id)
            }
        } catch {
            if !Task.isCancelled { stage.notify(String(describing: error)) }
        }
        guard !Task.isCancelled else { return }
        do {
            try await terminal.restore()
        } catch {
            if !Task.isCancelled { stage.notify(String(describing: error)) }
        }
    }

    private func upsert(_ entry: AgentEntry) {
        sidebar.apply(.upsert(entry))
        composer.confirm(entry.agent)
    }

    func receive(_ event: DaemonEvent) {
        switch event {
        case .agent(_, .upsert(let entry)): upsert(entry)
        case .agent(_, .remove(let id)):
            sidebar.apply(.remove(id))
            composer.remove(id)
        case .workspace(_, let update): sidebar.apply(update)
        case .sidebar(_, let settings): sidebar.apply(settings)
        case .permission(let id, let request): composer.receive(request, for: id)
        case .resolved(let id, let request, _): composer.resolve(request, for: id)
        case .stream(let stream):
            timeline.apply(stream)
            if let request = stream.event.request { composer.receive(request, for: stream.agentId) }
            if let id = stream.event.requestId, stream.event.type == .permissionResolved {
                composer.resolve(id, for: stream.agentId)
            }
            if timeline.state(for: stream.agentId).timeline.hasGap { recover(stream.agentId) }
        case .replacement(let id, let epoch):
            timeline.replace(id, epoch: epoch)
            recover(id)
        case .terminal, .terminalExit: terminal.receive(event)
        case .pluginClosed(_, let error):
            if let error { stage.notify(error) }
        case .malformed(let type): stage.notify(type)
        case .connection, .providers, .predictions: break
        }
    }

    public func select(_ id: AgentId?) async throws {
        let client = connection.client
        let switching = stage.presented != id
        selection += 1
        let ticket = selection
        catchUp?.cancel()
        catchUp = nil
        stage.select(id)
        let previous = subscription
        guard let id else {
            subscription = nil
            if let previous { try await client.release(previous) }
            return
        }
        var next: SubscriptionId?
        do {
            next = try await client.setTimelineSubscription([id])
            guard selection == ticket else { throw CancellationError() }
            let tail = try await client.fetchAgentTimeline(id, limit: TimelineStore.pageLimit, wholeTurns: true)
            guard selection == ticket else { throw CancellationError() }
            timeline.apply(tail)
            if let agent = tail.agent { composer.confirm(agent) }
            let visible = timeline.visibleMessageCount(for: id)
            if visible < TimelineStore.initialTargetMessages, timeline.state(for: id).timeline.hasOlder,
               !tail.reset, !tail.staleCursor {
                try await timeline.loadOlder(for: id, targetMessages: TimelineStore.initialTargetMessages - visible,
                                             maxPages: TimelineStore.initialMaxPages - 1) { cursor in
                    guard self.selection == ticket else { throw CancellationError() }
                    return try await client.fetchAgentTimeline(id, direction: .before(cursor),
                                                               limit: TimelineStore.pageLimit, wholeTurns: true)
                }
                guard selection == ticket else { throw CancellationError() }
            }
            if switching { timeline.followBottom(true, for: id) }
            subscription = next
            stage.ready(id)
        } catch {
            if selection == ticket { stage.cancelSwitch() }
            if let next { try? await client.release(next) }
            throw error
        }
        if timeline.state(for: id).timeline.hasGap { recover(id) }
        if let previous, previous != next { try await client.release(previous) }
    }

    private func recover(_ id: AgentId) {
        guard stage.phase == .ready(id), catchUp == nil, connection.isConnected else { return }
        catchUp = Task { [weak self, client = connection.client] in
            defer { if !Task.isCancelled { self?.catchUp = nil } }
            do {
                while !Task.isCancelled, let state = self?.timeline.state(for: id).timeline, state.hasGap {
                    let cursor = state.needsTail ? nil : state.endCursor
                    let page = try await client.fetchAgentTimeline(id, direction: cursor.map(TimelineDirection.after) ?? .tail)
                    try Task.checkCancellation()
                    self?.timeline.apply(page)
                    if self?.timeline.state(for: id).timeline.endCursor == state.endCursor { break }
                }
            } catch {
                if !Task.isCancelled { self?.stage.notify(String(describing: error)) }
            }
        }
    }

    public func loadOlder() async throws {
        guard case .ready(let id) = stage.phase else { return }
        try await timeline.loadOlder(for: id, client: connection.client)
    }
}

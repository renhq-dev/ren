import RenDesign
import RenProtocol
import RenState
import SwiftUI

struct ShellView<Content: View>: View {
    let app: RenAppCoordinator
    @ViewBuilder let content: (Binding<Bool>) -> Content

    @State private var preferredCompactColumn = NavigationSplitViewColumn.sidebar
    @State private var showingSearch = false
    @State private var unlocking = false
    @State private var sheet: ShellSheet?
    @State private var archiveTarget: AgentSnapshot?
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    #endif

    var body: some View {
        let theme: RenTheme = app.stage.surface == .black ? .black : .slate
        navigation
            #if os(macOS)
            .background(WindowAppearance(theme: theme, shortcut: shortcut))
            #endif
            .sheet(item: $sheet) { item in
                switch item {
                case .connection:
                    ConnectionSheetView(connection: app.connection)
                case .newThread:
                    NewThreadSheet(store: app.sidebar, connection: app.connection, select: select)
                case .rename(let agent):
                    RenameSheet(agent: agent, store: app.sidebar)
                }
            }
            .confirmationDialog("Archive thread?", isPresented: Binding(
                get: { archiveTarget != nil }, set: { if !$0 { archiveTarget = nil } }
            ), titleVisibility: .visible, presenting: archiveTarget) { agent in
                Button("Archive", role: .destructive) {
                    RenHaptics.confirm.play()
                    perform {
                        try await app.sidebar.archive(agent.id)
                        if app.stage.selected == agent.id { try await app.select(nil) }
                    }
                }
            } message: { agent in
                Text(agent.shellTitle)
            }
            .onChange(of: app.connection.epoch) {
                archiveTarget = nil
                if case .connection = sheet { return }
                sheet = nil
            }
            .onChange(of: app.stage.selected) {
                if app.stage.selected == nil { preferredCompactColumn = .sidebar }
                showingSearch = false
            }
            .environment(\.renTheme, theme)
            .tint(theme.palette.accent)
            .preferredColorScheme(.dark)
    }

    @ViewBuilder private var navigation: some View {
        #if os(iOS)
        if sizeClass == .compact {
            NavigationSplitView(preferredCompactColumn: $preferredCompactColumn) {
                sidebar.toolbar(.hidden, for: .navigationBar)
            } detail: {
                stage(compact: true)
            }
        } else {
            columns
        }
        #else
        columns
        #endif
    }

    private var columns: some View {
        HStack(spacing: 0) {
            sidebar.frame(minWidth: 220, idealWidth: 264, maxWidth: 288)
            stage(compact: false).frame(minWidth: 320, maxWidth: .infinity)
        }
    }

    private var sidebar: some View {
        Sidebar(store: app.sidebar, connection: app.connection, selected: app.stage.selected,
                newThread: { sheet = .newThread }, connect: { sheet = .connection },
                select: select, actions: actions)
    }

    private func stage(compact: Bool) -> some View {
        let agent = app.stage.presented.flatMap { app.sidebar.agents[$0] }
        let palette = (app.stage.surface == .black ? RenTheme.black : .slate).palette
        return GeometryReader { geometry in
            let height = geometry.size.height
            let drawer = app.terminal.isExpanded ? height : min(height, max(272, height * 0.48))
            stageContent(palette)
                .padding(.bottom, app.terminal.isOpen ? drawer : 0)
                .overlay(alignment: .bottom) {
                    if app.terminal.hasMountedSurface {
                        TerminalPanelHost(app: app)
                            .frame(height: drawer)
                    }
                }
        }
        .safeAreaInset(edge: .bottom, spacing: app.terminal.isOpen ? 0 : 8) {
            VStack(spacing: 8) {
                if let notice = app.stage.notices.first {
                    HStack {
                        RenCallout(notice, tone: .error)
                        RenButton("Dismiss", icon: .dismiss, action: app.stage.dismissNotice)
                    }
                }
                if !app.terminal.isOpen && (unlocking || (app.connection.readOnly && app.connection.isConnected)) {
                    HStack {
                        Label("Read-Only", systemImage: "lock.fill").font(RenTypography.button)
                        Spacer()
                        if unlocking { ProgressView() }
                        RenButton("Unlock", style: .secondary) {
                            unlocking = true
                            Task {
                                defer { unlocking = false }
                                do { try await app.connection.unlock() }
                                catch { app.stage.notify("Couldn’t unlock the connection.") }
                            }
                        }
                        .disabled(unlocking)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
                    .background(palette.bgRaised, in: RoundedRectangle(cornerRadius: 16))
                }
                if app.stage.presented != nil && !app.terminal.isOpen {
                    ComposerDock(composer: app.composer, connection: app.connection)
                        .id(app.stage.presented)
                }
            }
            .frame(maxWidth: RenLayout.readingColumnMaxWidth)
            .padding(.horizontal, compact ? 12 : 20)
            .padding(.bottom, app.terminal.isOpen ? 0 : 12)
            .frame(maxWidth: .infinity)
            .background {
                LinearGradient(colors: [.clear, palette.bgCanvas, palette.bgCanvas],
                               startPoint: .top, endPoint: .bottom)
                    .padding(.top, app.terminal.isOpen ? 0 : -RenLayout.minTouchTarget)
                    .ignoresSafeArea(edges: .bottom)
                    .allowsHitTesting(false)
            }
        }
        .modifier(StageTopChrome(compact: compact, agent: agent, stage: app.stage,
                                 terminal: app.terminal, showingSearch: $showingSearch, actions: actions))
    }

    private func stageContent(_ palette: RenPalette) -> some View {
        ZStack {
            palette.bgCanvas.ignoresSafeArea()
            if app.stage.presented != nil {
                content($showingSearch)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if app.stage.isSwitching {
                ProgressView()
            } else if !unlocking && (!app.connection.isConnected || !app.connection.readOnly) {
                RenButton(app.connection.isConnected ? "New thread" : "Connect", style: .secondary) {
                    sheet = app.connection.isConnected ? .newThread : .connection
                }
            }
        }
    }

    #if os(macOS)
    private func shortcut(_ key: String) -> Bool {
        guard sheet == nil, archiveTarget == nil, app.stage.visual == nil else { return false }
        switch key {
        case "j":
            if app.terminal.isOpen { app.terminal.close() } else { app.terminal.open() }
        case "f" where app.stage.presented != nil:
            app.terminal.close()
            showingSearch.toggle()
        case "n" where app.connection.isConnected && !app.connection.readOnly:
            sheet = .newThread
        case ",": sheet = .connection
        default: return false
        }
        return true
    }
    #endif

    private func select(_ id: AgentId) {
        preferredCompactColumn = .detail
        guard app.stage.selected != id else { return }
        perform { try await app.select(id) }
    }

    private func actions(_ agent: AgentSnapshot) -> ThreadActions {
        ThreadActions(agent: agent, settings: app.sidebar.settings,
                      writable: app.connection.isConnected && !app.connection.readOnly,
                      save: { action in perform { try await app.sidebar.save(action) } },
                      rename: { sheet = .rename(agent) }, archive: { archiveTarget = agent })
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        Task {
            do { try await operation() }
            catch is CancellationError {}
            catch { app.stage.notify("Couldn’t update the thread.") }
        }
    }
}

private enum ShellSheet: Identifiable {
    case newThread, connection, rename(AgentSnapshot)

    var id: String {
        switch self {
        case .newThread: "new"
        case .connection: "connection"
        case .rename(let agent): "rename-" + agent.id.rawValue
        }
    }
}

import GhosttyTerminal
import RenDesign
import RenProtocol
import RenState
import SwiftUI

struct TerminalPanelHost: View {
    let app: RenAppCoordinator
    @Environment(\.renTheme) private var theme
    @StateObject private var session: TerminalSession

    init(app: RenAppCoordinator) {
        self.app = app
        _session = StateObject(wrappedValue: TerminalSession(app: app))
    }

    var body: some View {
        let open = app.terminal.isOpen
        let state = session.mount(theme: theme)
        TerminalDrawerView(app: app, session: session, state: state)
            .opacity(open ? 1 : 0)
            .allowsHitTesting(open)
            .accessibilityHidden(!open)
            .task { await session.restoreIfNeeded() }
            .onAppear { session.visibility(open) }
            .onDisappear { session.visibility(false) }
            .onChange(of: open) { session.visibility(open) }
            .onChange(of: theme) { state.setTheme(theme.terminalTheme) }
    }
}

private struct TerminalDrawerView: View {
    let app: RenAppCoordinator
    let session: TerminalSession
    let state: TerminalViewState
    @Environment(\.renPalette) private var palette
    @State private var busy = false
    @State private var killTarget: TerminalInfo?

    private var store: TerminalStore { app.terminal }
    private var connection: ConnectionStore { app.connection }
    private var thread: AgentSnapshot? { app.stage.presented.flatMap { app.sidebar.agents[$0] } }
    private var current: TerminalInfo? {
        if case .daemon(let info) = store.mode { return info }
        return nil
    }
    private var writable: Bool { connection.isConnected && !connection.readOnly }

    var body: some View {
        VStack(spacing: 0) {
            header
            TerminalSurfaceView(context: state)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(8)
            #if os(iOS)
            HStack(spacing: 0) {
                key("Esc", .escape)
                key("Tab", .tab)
                key("Ctrl+C", .c, .ctrl)
                key("↑", .arrowUp)
                key("↓", .arrowDown)
                key("Clear", .l, .ctrl)
            }
            .disabled(!session.acceptsInput)
            .background(palette.bgRaised)
            #endif
        }
        .font(RenTypography.button)
        .foregroundStyle(palette.textPrimary)
        .buttonStyle(.plain)
        .background(palette.theme == .black ? Color.black : palette.bgSurface)
        .clipped()
        .task(id: store.isOpen && connection.isConnected) {
            if store.isOpen && connection.isConnected { await refresh() }
        }
        .onChange(of: connection.epoch) { killTarget = nil }
        .confirmationDialog("Kill terminal?", isPresented: Binding(
            get: { killTarget != nil }, set: { if !$0 { killTarget = nil } }
        ), titleVisibility: .visible, presenting: killTarget) { info in
            Button("Kill terminal", role: .destructive) {
                perform {
                    guard writable, current?.id == info.id else { return }
                    let client = connection.client
                    try await client.killTerminal(info.id)
                    guard client === connection.client else { return }
                    try await store.switchTo(.localDemo)
                    await refresh()
                }
            }
        } message: { info in
            Text(info.name)
        }
    }

    private var header: some View {
        HStack(spacing: 0) {
            Menu {
                Button("Local Metal Demo") { perform { try await store.switchTo(.localDemo) } }
                ForEach(store.discovered, id: \.id) { info in
                    Button {
                        perform { try await store.switchTo(.daemon(info)) }
                    } label: {
                        if info.id == current?.id {
                            Label(info.name, systemImage: "checkmark")
                        } else {
                            Text(info.name)
                        }
                    }
                }
                Divider()
                Button("Refresh", systemImage: "arrow.clockwise") { perform { await refresh() } }
                    .disabled(!connection.isConnected)
                if let current {
                    Button("Kill terminal", systemImage: "trash", role: .destructive) { killTarget = current }
                        .disabled(!writable)
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "terminal")
                    Text(current?.name ?? "Local Metal Demo")
                        .lineLimit(1).truncationMode(.middle)
                    Image(systemName: "chevron.down").font(.caption2)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.plain)
            .disabled(busy)
            if busy {
                ProgressView().controlSize(.small).frame(width: 44)
            } else if current == nil {
                RenButton("Burst", action: session.runBurst).fixedSize()
            } else if store.subscription == nil {
                RenButton("Retry") { perform { try await store.switchTo(store.mode) } }
                    .fixedSize()
                    .disabled(!connection.isConnected)
            }
            if connection.readOnly {
                RenButton("Unlock", style: .secondary) { perform { try await connection.unlock() } }
                    .fixedSize()
                    .disabled(!connection.isConnected || busy)
            } else {
                icon("New terminal", "plus", action: create)
                    .disabled(!writable || thread == nil || busy || app.stage.isSwitching)
            }
            icon(store.isExpanded ? "Restore height" : "Expand terminal",
                 store.isExpanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") {
                store.isExpanded.toggle()
            }
            icon("Close terminal", "xmark", action: store.close)
        }
        .padding(.vertical, connection.readOnly ? 4 : 0)
        .padding(.leading, 12)
        .padding(.trailing, 4)
        .background(palette.bgRaised)
    }

    private func icon(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(title)
        .help(title)
    }

    #if os(iOS)
    private func key(_ title: String, _ key: TerminalKey, _ modifiers: TerminalInputModifiers = []) -> some View {
        Button { state.sendKey(key, modifiers: modifiers) } label: {
            Text(title).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
    }
    #endif

    private func create() {
        guard writable, let thread else { return }
        let client = connection.client
        perform {
            let info = try await client.createTerminal(cwd: thread.cwd, workspaceId: thread.workspaceId,
                                                       rows: store.gridRows, cols: store.gridCols)
            guard client === connection.client else { return }
            try await store.switchTo(.daemon(info))
            await refresh()
        }
    }

    private func refresh() async {
        do { try await store.discover() }
        catch { if !Task.isCancelled { app.stage.notify("Couldn’t list terminals.") } }
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        busy = true
        Task {
            defer { busy = false }
            do { try await operation() }
            catch is CancellationError {}
            catch { app.stage.notify("Couldn’t update the terminal.") }
        }
    }
}

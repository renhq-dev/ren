import GhosttyTerminal
import RenDesign
import RenProtocol
import RenState
import SwiftUI

extension RenTheme {
    var terminalTheme: TerminalTheme {
        let colors = [
            "242932", "E48896", "65B89E", "D4AE6A", "7DB1F2", "BA9CE6", "76BFCB", "B4BBCA",
            "8F97A6", "F6A4AF", "86D3B7", "EBC989", "A2CBFF", "D5B9F8", "99DAE3", "EEF0F5",
        ]
        let config = TerminalConfiguration { builder in
            builder.withBackground(self == .black ? "000000" : "11151B")
            builder.withForeground("EEF0F5")
            builder.withCursorColor("7DB1F2")
            builder.withSelectionBackground("344764")
            for (index, color) in colors.enumerated() {
                builder.withPalette(index, color: "#" + color)
            }
        }
        return TerminalTheme(light: config, dark: config)
    }
}

@MainActor
final class TerminalSession: ObservableObject {
    private let app: RenAppCoordinator
    private var store: TerminalStore { app.terminal }
    private var existingSubscription: SubscriptionId?
    var acceptsInput: Bool {
        switch store.mode {
        case .localDemo: true
        case .daemon: app.connection.isConnected && !app.connection.readOnly && store.subscription != nil
        }
    }
    private(set) var activeSession: InMemoryTerminalSession?
    private var sink: AsyncStream<Input>.Continuation?
    private var input: Task<Void, Never>?
    private var burst: Task<Void, Never>?
    private(set) var surface: TerminalViewState?

    init(app: RenAppCoordinator) {
        self.app = app
        existingSubscription = app.terminal.subscription?.subscriptionId
        store.onSelect = { [weak self] mode in self?.select(mode) }
        store.onFrame = { [weak self] frame in self?.receive(frame) }
        select(store.mode)
    }

    deinit {
        input?.cancel()
        burst?.cancel()
    }

    func restoreIfNeeded() async {
        guard let existingSubscription else { return }
        self.existingSubscription = nil
        guard store.subscription?.subscriptionId == existingSubscription else { return }
        do { try await store.switchTo(store.mode) }
        catch { if !Task.isCancelled { app.stage.notify("Couldn’t reattach the terminal.") } }
    }

    func mount(theme: RenTheme) -> TerminalViewState {
        if let surface { return surface }
        let state = TerminalViewState(theme: theme.terminalTheme)
        #if os(iOS)
        state.inputAccessoryItems = []
        state.makePlatformView = { [weak self] in
            let view = DrawerTerminalView(frame: .zero)
            view.session = self
            return view
        }
        #endif
        if let activeSession { state.configuration = options(for: activeSession) }
        surface = state
        return state
    }

    func visibility(_ visible: Bool) {
        guard let surface else { return }
        surface.isSurfaceVisible = visible
        if visible {
            if let size = surface.surfaceSize,
               Int(size.columns) != store.gridCols || Int(size.rows) != store.gridRows {
                sink?.yield(.resize(Int(size.columns), Int(size.rows)))
            }
            #if os(macOS)
            surface.requestFocus()
            #endif
        } else {
            burst?.cancel()
            #if os(iOS)
            surface.attachedPlatformView?.resignFirstResponder()
            #else
            if let view = surface.attachedPlatformView, view.window?.firstResponder === view {
                view.window?.makeFirstResponder(nil)
            }
            #endif
        }
    }

    private func options(for session: InMemoryTerminalSession) -> TerminalSurfaceOptions {
        .init(backend: .inMemory(session), fontSize: 13, resizeThrottleMilliseconds: 80)
    }

    private enum Input: Sendable {
        case write(Data)
        case resize(Int, Int)
    }

    private func select(_ mode: TerminalMode) {
        input?.cancel()
        burst?.cancel()
        let (events, sink) = AsyncStream<Input>.makeStream()
        self.sink = sink
        let session = InMemoryTerminalSession(
            write: { sink.yield(.write($0)) },
            resize: { sink.yield(.resize(Int($0.columns), Int($0.rows))) },
            suppressesPixelOnlyResizes: true
        )
        activeSession = session
        surface?.configuration = options(for: session)
        if case .localDemo = mode {
            session.receive("\u{1B}[1;34mLocal Metal Demo\u{1B}[0m\r\nType to echo here or run a burst.\r\n\r\n› ")
        }
        input = Task { [weak self] in
            for await event in events {
                guard !Task.isCancelled, let self else { return }
                do {
                    switch event {
                    case .resize(let cols, let rows):
                        guard store.isOpen else { continue }
                        try await store.resize(cols: cols, rows: rows)
                    case .write(let bytes):
                        guard store.isOpen else { continue }
                        switch mode {
                        case .localDemo:
                            echo(bytes, into: session)
                        case .daemon(let info):
                            guard acceptsInput, store.subscription?.terminalId == info.id else { continue }
                            try await app.connection.client.sendTerminalInput(info.id, data: String(decoding: bytes, as: UTF8.self))
                        }
                    }
                } catch {
                    if !Task.isCancelled { app.stage.notify("Couldn’t send terminal input.") }
                }
            }
        }
    }

    private func receive(_ frame: TerminalStreamFrame) {
        switch frame.opcode {
        case .replayBegin, .restore:
            activeSession?.discardPendingOutput()
            activeSession?.receiveReplay(Data("\u{1B}c".utf8))
            if frame.opcode == .restore { activeSession?.receiveReplay(frame.payload) }
        case .replayData: activeSession?.receiveReplay(frame.payload)
        case .output: activeSession?.receive(frame.payload)
        default: break
        }
    }

    private func echo(_ data: Data, into session: InMemoryTerminalSession) {
        let text = String(decoding: data, as: UTF8.self)
        switch text {
        case "\r", "\n": session.receive("\r\n› ")
        case "\u{7F}", "\u{8}": session.receive("\u{8} \u{8}")
        case "\u{3}":
            burst?.cancel()
            session.receive("^C\r\n› ")
        case "\u{C}": session.receive("\u{1B}[2J\u{1B}[H› ")
        default: session.receive(text)
        }
    }

    func runBurst() {
        guard case .localDemo = store.mode, let session = activeSession else { return }
        burst?.cancel()
        burst = Task { [weak self] in
            for line in 1...120 {
                guard !Task.isCancelled, self?.activeSession === session else { return }
                session.receive("\r\n\u{1B}[3\(line % 6 + 1)m◆\u{1B}[0m  Frame \(line)  ·  Metal")
                try? await Task.sleep(for: .milliseconds(16))
            }
            guard !Task.isCancelled, self?.activeSession === session else { return }
            session.receive("\r\n› ")
        }
    }
}

#if os(iOS)
private final class DrawerTerminalView: UITerminalView {
    weak var session: TerminalSession?

    override func toggleSoftwareKeyboard() {
        if session?.acceptsInput == true {
            super.toggleSoftwareKeyboard()
        } else {
            resignFirstResponder()
        }
    }
}
#endif

import RenDesign
import RenProtocol
import RenState
import SwiftUI

struct LaunchConnection {
    static let savedKey = "serverURL"
    static let readOnlyKey = "serverReadOnly"
    let address: String?
    let readOnly: Bool

    init(arguments: [String], environment: [String: String], saved: String?, bundled: String?,
         savedReadOnly: Bool = false) {
        let argument = arguments.firstIndex(of: "--ws-url").flatMap { arguments.dropFirst($0 + 1).first }
        let selected = [argument, environment["REN_WS_URL"], saved, bundled]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
        address = selected
        readOnly = (savedReadOnly && selected == saved?.trimmingCharacters(in: .whitespacesAndNewlines))
            || RenURLHelper.shouldDefaultToReadOnly(urlString: selected ?? "")
    }
}

public struct RenRootView: View {
    @Environment(\.scenePhase) private var phase
    @State private var app: RenAppCoordinator?

    public init() {}

    public var body: some View {
        Group {
            if let app {
                ShellView(app: app) { searching in
                    if let id = app.stage.presented {
                        RenTimelineView(coordinator: app, agentId: id, searching: searching) { link in
                            let target = AgentId(String(link.dropFirst("thread://".count)))
                            guard app.sidebar.agents[target] != nil else {
                                app.stage.notify("Thread unavailable on this host.")
                                return
                            }
                            Task {
                                do { try await app.select(target) }
                                catch is CancellationError {}
                                catch { app.stage.notify("Couldn’t open the thread.") }
                            }
                        }
                    }
                }
                #if os(macOS)
                .frame(minWidth: 720, minHeight: 460)
                #endif
            } else {
                Color.black.ignoresSafeArea()
            }
        }
        .preferredColorScheme(.dark)
        #if os(iOS)
        .onChange(of: phase, initial: true) {
            guard phase == .active else { return }
            Task {
                if let app {
                    await app.connection.handleSystemWake()
                } else {
                    await start()
                }
            }
        }
        #else
        .task { if app == nil { await start() } }
        #endif
    }

    private func start() async {
        let launch = LaunchConnection(arguments: CommandLine.arguments, environment: ProcessInfo.processInfo.environment,
                                      saved: UserDefaults.standard.string(forKey: LaunchConnection.savedKey),
                                      bundled: Bundle.main.object(forInfoDictionaryKey: "RenDefaultWSURL") as? String,
                                      savedReadOnly: UserDefaults.standard.bool(forKey: LaunchConnection.readOnlyKey))
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1"
        let url = launch.address ?? ConnectionForm.local.draftURL
        let config = StagedConnectionDraft(serverURL: url, readOnly: launch.readOnly)
        do {
            let coordinator = try RenAppCoordinator(config: config, appVersion: version)
            app = coordinator
            if launch.address != nil { try await coordinator.connection.commitAndConnect() }
        } catch {
            if app == nil {
                app = try? RenAppCoordinator(config: .init(serverURL: ConnectionForm.local.draftURL), appVersion: version)
            }
            app?.stage.notify("Couldn’t connect. Check the server address.")
        }
    }
}

#if os(macOS)
struct WindowAppearance: NSViewRepresentable {
    let slate: Bool
    let shortcut: (String) -> Bool
    @Environment(\.accessibilityReduceTransparency) private var reduced

    final class Anchor: NSView {
        var shortcut: ((String) -> Bool)?
        private var monitor: Any?
        var translucent = false { didSet { update() } }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            NotificationCenter.default.removeObserver(self)
            if let monitor {
                NSEvent.removeMonitor(monitor)
                self.monitor = nil
            }
            guard let window else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                guard let self, event.window === self.window, event.window?.attachedSheet == nil,
                      event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command,
                      let key = event.charactersIgnoringModifiers,
                      self.shortcut?(key) == true else { return event }
                return nil
            }
            for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification] {
                NotificationCenter.default.addObserver(self, selector: #selector(update), name: name, object: window)
            }
            update()
        }

        @objc func update() {
            guard let window else { return }
            let transparent = translucent && !window.styleMask.contains(.fullScreen)
            window.titlebarAppearsTransparent = true
            window.isOpaque = !transparent
            window.backgroundColor = transparent ? .clear : .black
        }
    }

    func makeNSView(context: Context) -> Anchor { Anchor() }
    func updateNSView(_ view: Anchor, context: Context) {
        view.translucent = slate && !reduced
        view.shortcut = shortcut
    }
}
#endif

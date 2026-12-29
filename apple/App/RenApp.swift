import RenUI
import SwiftUI

@main
struct RenAppleApp: App {
    var body: some Scene {
        #if os(macOS)
        Window("ren", id: "ren") {
            RenRootView()
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1120, height: 800)
        #else
        WindowGroup {
            RenRootView()
        }
        #endif
    }
}

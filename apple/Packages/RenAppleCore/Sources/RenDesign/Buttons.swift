import SwiftUI
#if os(iOS)
import UIKit
#endif

public enum RenHaptics: Sendable {
    case select, commit, record, confirm

    @MainActor public func play() {
        #if os(iOS)
        guard UIDevice.current.userInterfaceIdiom == .phone, !ProcessInfo.processInfo.isiOSAppOnMac else { return }
        switch self {
        case .select: UISelectionFeedbackGenerator().selectionChanged()
        case .commit: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .record, .confirm: UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
        #endif
    }
}

public struct RenButton: View {
    public enum Style: Sendable {
        case primary, secondary, ghost
    }

    private let title: String
    private let icon: RenIcon.Symbol?
    private let style: Style
    private let haptic: RenHaptics?
    private let action: () -> Void

    public init(_ title: String, icon: RenIcon.Symbol? = nil, style: Style = .ghost,
                haptic: RenHaptics? = nil, action: @escaping () -> Void) {
        self.title = title
        self.icon = icon
        self.style = style
        self.haptic = haptic
        self.action = action
    }

    public var body: some View {
        Button {
            haptic?.play()
            action()
        } label: {
            if let icon {
                RenIcon(icon)
            } else {
                Text(title)
            }
        }
        .buttonStyle(ControlStyle(style: style, circular: icon != nil, danger: icon == .stop))
        .accessibilityLabel(title)
        .help(icon == nil ? "" : title)
    }
}

private struct ControlStyle: ButtonStyle {
    @Environment(\.renPalette) private var palette
    @Environment(\.isEnabled) private var enabled
    @State private var hovered = false
    let style: RenButton.Style
    var circular = false
    var danger = false

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: circular ? RenLayout.minTouchTarget / 2 : 10)
        let primary = style == .primary && enabled && !danger
        let ink = danger ? palette.danger : primary ? palette.textOnAccent : palette.textPrimary
        let fill = danger ? palette.softFill(palette.danger) : primary ? palette.accent
            : style == .ghost ? Color.clear : palette.bgControl
        configuration.label
            .font(RenTypography.button)
            .foregroundStyle(enabled ? ink : palette.textMuted)
            .padding(.horizontal, circular ? 0 : 12)
            .frame(minWidth: RenLayout.minTouchTarget, minHeight: RenLayout.minTouchTarget)
            .background {
                shape.fill(fill)
                if enabled && (configuration.isPressed || hovered) {
                    let base = style == .ghost && !danger ? palette.bgActive : fill
                    shape.fill(base.mix(with: ink, by: configuration.isPressed ? 0.16 : 0.08))
                }
                if style == .secondary && palette.theme == .slate {
                    shape.strokeBorder(palette.borderControl, lineWidth: 1)
                }
            }
            .contentShape(Rectangle())
            .onHover { hovered = $0 }
    }
}

struct ArmConfirmation: Equatable {
    private(set) var deadline: ContinuousClock.Instant?

    mutating func press(at now: ContinuousClock.Instant) -> Bool {
        if let deadline, now < deadline {
            self.deadline = nil
            return true
        }
        deadline = now + .seconds(4)
        return false
    }
}

public struct RenArmedButton: View {
    @State private var confirmation = ArmConfirmation()
    @FocusState private var focused: Bool
    @Environment(\.isEnabled) private var enabled
    private let title: String
    private let confirmTitle: String
    private let action: () -> Void

    public init(_ title: String, confirmTitle: String, action: @escaping () -> Void) {
        self.title = title
        self.confirmTitle = confirmTitle
        self.action = action
    }

    public var body: some View {
        let armed = confirmation.deadline != nil
        Button {
            if confirmation.press(at: .now) {
                RenHaptics.confirm.play()
                action()
            } else {
                RenHaptics.select.play()
                AccessibilityNotification.Announcement(confirmTitle).post()
            }
        } label: {
            ZStack {
                Text(title).opacity(armed ? 0 : 1)
                Text(confirmTitle).opacity(armed ? 1 : 0)
            }
        }
        .buttonStyle(ControlStyle(style: .ghost, danger: true))
        .accessibilityLabel(armed ? confirmTitle : title)
        .buttonRepeatBehavior(.disabled)
        .focused($focused)
        .onKeyPress(keys: [.return, .space], phases: .repeat) { _ in .handled }
        .onKeyPress(.escape) {
            guard armed else { return .ignored }
            confirmation = ArmConfirmation()
            return .handled
        }
        .task(id: confirmation.deadline) {
            guard let deadline = confirmation.deadline else { return }
            do {
                try await Task.sleep(until: deadline, clock: .continuous)
                confirmation = ArmConfirmation()
            } catch {}
        }
        .onChange(of: enabled) { if !enabled { confirmation = ArmConfirmation() } }
        .onChange(of: focused) { if !focused { confirmation = ArmConfirmation() } }
        .onDisappear { confirmation = ArmConfirmation() }
    }
}

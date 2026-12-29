import SwiftUI

public struct RenStatusGlyph: View {
    public enum State: Sendable {
        case working, waiting, needsInput, failed, finished, idle
    }

    @Environment(\.renPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    private let state: State
    private let brand: RenIcon.Brand?
    private let label: String

    public init(_ state: State, label: String, brand: RenIcon.Brand? = nil) {
        self.state = state
        self.label = label
        self.brand = brand
    }

    public var body: some View {
        ZStack {
            if let brand {
                RenIcon(brand: brand)
                    .foregroundStyle(palette.textSecondary)
                    .overlay(alignment: .bottomTrailing) {
                        if state != .idle {
                            badgeSlot { Circle().blendMode(.destinationOut) }
                        }
                    }
                    .compositingGroup()
                    .overlay(alignment: .bottomTrailing) {
                        if state != .idle {
                            badgeSlot { mark }
                        }
                    }
            } else {
                mark
            }
        }
        .frame(width: 24, height: 24)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }

    private func badgeSlot(@ViewBuilder content: () -> some View) -> some View {
        content().frame(width: 12, height: 12).offset(x: 4, y: 4)
    }

    @ViewBuilder private var mark: some View {
        switch state {
        case .working:
            Image(systemName: "circle.fill")
                .resizable()
                .frame(width: 8, height: 8)
                .foregroundStyle(palette.accent)
                .symbolEffect(.pulse, isActive: !reducedMotion)
        case .finished: Circle().fill(palette.success).frame(width: 8, height: 8)
        case .idle: Circle().fill(palette.borderControl).frame(width: 8, height: 8)
        case .failed: RenIcon(.failed, size: 12).foregroundStyle(palette.danger)
        case .waiting: RenIcon(.waiting, size: 12).foregroundStyle(palette.textSecondary)
        case .needsInput: RenIcon(.warning, size: 12).foregroundStyle(palette.warn)
        }
    }
}

public struct RenRow<Label: View, Actions: View>: View {
    @Environment(\.renPalette) private var palette
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @State private var hovered = false
    @FocusState private var focused: Bool
    private let selected: Bool
    private let action: () -> Void
    private let label: Label
    private let actions: Actions

    public init(selected: Bool = false, action: @escaping () -> Void,
                @ViewBuilder label: () -> Label, @ViewBuilder actions: () -> Actions = { EmptyView() }) {
        self.selected = selected
        self.action = action
        self.label = label()
        self.actions = actions()
    }

    private var showActions: Bool {
        #if os(macOS)
        hovered || focused || voiceOver
        #else
        true
        #endif
    }

    public var body: some View {
        HStack(spacing: 0) {
            Button(action: action) {
                label
                    .font(selected ? RenTypography.button : RenTypography.chrome)
                    .foregroundStyle(selected ? palette.textPrimary : palette.textSecondary)
                    .padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, minHeight: RenLayout.minTouchTarget, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
            actions
                .opacity(showActions ? 1 : 0)
                .allowsHitTesting(showActions)
        }
        .background(selected ? palette.bgActive : hovered ? palette.bgHover : Color.clear)
        .focused($focused)
        .onHover { hovered = $0 }
    }
}

public struct RenDisclosure<Label: View, Content: View>: View {
    @Environment(\.renPalette) private var palette
    @Binding private var expanded: Bool
    private let label: Label
    private let content: Content

    public init(expanded: Binding<Bool>, @ViewBuilder label: () -> Label, @ViewBuilder content: () -> Content) {
        _expanded = expanded
        self.label = label()
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 8) {
                    label
                    Spacer(minLength: 0)
                    RenIcon(expanded ? .down : .forward, size: 12)
                }
                .frame(minHeight: RenLayout.minTouchTarget)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .font(RenTypography.metrics)
            .foregroundStyle(palette.textMuted)
            .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            if expanded { content }
        }
    }
}

public struct RenGroupCard<Content: View>: View {
    @Environment(\.renPalette) private var palette
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.bgRaised)
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }
}

public struct RenCallout: View {
    public enum Tone: Sendable { case warning, error }
    public enum Style: Sendable { case filled, banner }

    @Environment(\.renPalette) private var palette
    private let message: String
    private let tone: Tone
    private let style: Style

    public init(_ message: String, tone: Tone, style: Style = .filled) {
        self.message = message
        self.tone = tone
        self.style = style
    }

    public var body: some View {
        let signal = tone == .warning ? palette.warn : palette.danger
        let shape = RoundedRectangle(cornerRadius: style == .filled ? 12 : 0)
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            RenIcon(tone == .warning ? .warning : .failed)
                .foregroundStyle(signal)
            Text(message).foregroundStyle(palette.textPrimary)
        }
        .font(RenTypography.chrome)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(palette.softFill(signal), in: shape)
        .overlay {
            if palette.theme == .slate {
                shape.strokeBorder(palette.signalBorder(signal))
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(tone == .warning ? "Warning" : "Error")
        .accessibilityValue(message)
    }
}

public struct RenMiddleTruncate: View {
    private let value: String

    public init(_ value: String) {
        self.value = value
    }

    public var body: some View {
        Text(verbatim: value)
            .lineLimit(1)
            .truncationMode(.middle)
            .textSelection(.enabled)
            .help(value)
            .accessibilityLabel(value)
    }
}

public struct RenFileChip: View {
    @Environment(\.renPalette) private var palette
    private let name: String
    private let open: () -> Void
    private let remove: (() -> Void)?

    public init(_ name: String, open: @escaping () -> Void, remove: (() -> Void)? = nil) {
        self.name = name
        self.open = open
        self.remove = remove
    }

    public var body: some View {
        HStack(spacing: 0) {
            Button(action: open) {
                HStack(spacing: 8) {
                    RenIcon(.file)
                    RenMiddleTruncate(name)
                }
                .padding(.horizontal, 12)
                .frame(minHeight: RenLayout.minTouchTarget)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if let remove {
                RenButton("Remove \(name)", icon: .dismiss, action: remove)
            }
        }
        .font(RenTypography.button)
        .foregroundStyle(palette.textSecondary)
        .background(palette.bgControl, in: Capsule())
    }
}

import SwiftUI

public struct RenSidebar<Content: View>: View {
    @Environment(\.renPalette) private var palette
    @Environment(\.accessibilityReduceTransparency) private var reduced
    private let windowed: Bool
    private let content: Content

    public init(windowed: Bool = true, @ViewBuilder content: () -> Content) {
        self.windowed = windowed
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background {
                ZStack {
                    palette.bgShell
                    #if os(macOS)
                    if palette.theme.usesVibrancy(reduceTransparency: reduced, windowed: windowed) {
                        SidebarEffect()
                            .overlay(palette.bgShell.opacity(0.52))
                    }
                    #endif
                }
                .ignoresSafeArea()
            }
    }
}

#if os(macOS)
private struct SidebarEffect: NSViewRepresentable {
    final class Effect: NSVisualEffectView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            let center = NotificationCenter.default
            for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification] {
                center.removeObserver(self, name: name, object: nil)
                if let window {
                    center.addObserver(self, selector: #selector(updateVisibility), name: name, object: window)
                }
            }
            updateVisibility()
        }

        @objc private func updateVisibility() {
            isHidden = window?.styleMask.contains(.fullScreen) != false
        }
    }

    func makeNSView(context: Context) -> Effect {
        let effect = Effect()
        effect.material = .sidebar
        effect.blendingMode = .behindWindow
        return effect
    }

    func updateNSView(_ nsView: Effect, context: Context) {}
}
#endif

private struct FloatingSurface<S: InsettableShape>: View {
    @Environment(\.renPalette) private var palette
    @Environment(\.accessibilityReduceTransparency) private var reduced
    @Environment(\.colorSchemeContrast) private var contrast
    let shape: S

    var body: some View {
        if palette.theme.usesGlass(reduceTransparency: reduced) {
            ZStack {
                if #available(macOS 26, iOS 26, *) {
                    Color.clear.glassEffect(.regular.tint(palette.bgRaised.opacity(0.24)), in: shape)
                } else {
                    shape.fill(.regularMaterial)
                }
                shape.fill(LinearGradient(
                    colors: [palette.bgControl.opacity(0.84), palette.bgRaised.opacity(0.58)],
                    startPoint: .top, endPoint: .bottom
                ))
                shape.strokeBorder(
                    LinearGradient(
                        colors: [palette.textPrimary.opacity(contrast == .increased ? 0.5 : 0.28),
                                 palette.textSecondary.opacity(0.18)],
                        startPoint: .top, endPoint: .bottom
                    ),
                    lineWidth: 1
                )
            }
            .environment(\.colorScheme, .dark)
            .shadow(color: .black.opacity(0.24), radius: 10, y: 4)
        } else {
            shape.fill(palette.bgRaised)
        }
    }
}

public struct RenGlassPill<Content: View>: View {
    @Environment(\.renPalette) private var palette
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        HStack(spacing: 0) { content }
            .font(RenTypography.button)
            .foregroundStyle(palette.textPrimary)
            .padding(.horizontal, 14)
            .frame(minWidth: RenLayout.minTouchTarget, minHeight: RenLayout.minTouchTarget)
            .background(FloatingSurface(shape: Capsule()))
    }
}

public struct RenJoinedGlassPill<Leading: View, Trailing: View>: View {
    private let leading: Leading
    private let trailing: Trailing

    public init(@ViewBuilder leading: () -> Leading, @ViewBuilder trailing: () -> Trailing) {
        self.leading = leading()
        self.trailing = trailing()
    }

    public var body: some View {
        RenGlassPill {
            leading
            trailing
        }
    }
}

public struct RenGlassDock<Content: View>: View {
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .padding(12)
            .frame(maxWidth: RenLayout.readingColumnMaxWidth, alignment: .leading)
            .background(FloatingSurface(shape: RoundedRectangle(cornerRadius: RenLayout.composerCornerRadius)))
    }
}

public struct RenProgressiveTopFade: View {
    @Environment(\.renPalette) private var palette
    @Environment(\.accessibilityReduceTransparency) private var reduced

    public init() {}

    public var body: some View {
        ZStack {
            if palette.theme.usesGlass(reduceTransparency: reduced) {
                Rectangle().fill(.ultraThinMaterial)
                Rectangle().fill(.regularMaterial)
                    .mask(LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom))
                palette.bgCanvas.opacity(0.86)
            } else {
                palette.bgCanvas
            }
        }
        .mask(LinearGradient(
            colors: [.black, .black, .clear],
            startPoint: .top, endPoint: .bottom
        ))
        .environment(\.colorScheme, .dark)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

public struct RenTopEdgeFade: View {
    @Environment(\.renPalette) private var palette

    public init() {}

    public var body: some View {
        let top = palette.theme == .black ? 0.96 : 0.94
        let upper = palette.theme == .black ? 0.80 : 0.78
        LinearGradient(
            stops: [
                .init(color: palette.bgCanvas.opacity(top), location: 0),
                .init(color: palette.bgCanvas.opacity(upper), location: 0.24),
                .init(color: palette.bgCanvas.opacity(0.34), location: 0.58),
                .init(color: .clear, location: 1),
            ],
            startPoint: .top, endPoint: .bottom
        )
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

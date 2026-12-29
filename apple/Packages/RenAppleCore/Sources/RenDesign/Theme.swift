import SwiftUI

public enum RenTheme: String, CaseIterable, Sendable {
    case slate, black

    public var palette: RenPalette { RenPalette(theme: self) }

    func usesGlass(reduceTransparency: Bool) -> Bool {
        self == .slate && !reduceTransparency
    }

    public func usesVibrancy(reduceTransparency: Bool, windowed: Bool) -> Bool {
        #if os(macOS)
        usesGlass(reduceTransparency: reduceTransparency) && windowed
        #else
        false
        #endif
    }
}

extension EnvironmentValues {
    @Entry public var renTheme: RenTheme = .slate
    public var renPalette: RenPalette { renTheme.palette }
}

extension Color {
    fileprivate init(rgb: UInt32) {
        self.init(.sRGB, red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}

public struct RenPalette: Sendable {
    public let theme: RenTheme
    public var bgShell: Color { Color(rgb: theme == .slate ? 0x0E1116 : 0) }
    public var bgCanvas: Color { Color(rgb: theme == .slate ? 0x161A20 : 0) }
    public var bgSurface: Color { Color(rgb: theme == .slate ? 0x11151B : 0x0A0C10) }
    public var bgRaised: Color { Color(rgb: theme == .slate ? 0x1B1F26 : 0x111419) }
    public var bgControl: Color { Color(rgb: theme == .slate ? 0x242932 : 0x191E26) }
    public var bgHover: Color { Color(rgb: theme == .slate ? 0x1F242C : 0x161A21) }
    public var bgActive: Color { Color(rgb: theme == .slate ? 0x292F38 : 0x20262F) }
    public var bgUserBubble: Color { Color(rgb: theme == .slate ? 0x212730 : 0x141920) }

    public let textPrimary = Color(rgb: 0xEEF0F5)
    public let textSecondary = Color(rgb: 0xB4BBCA)
    public let textMuted = Color(rgb: 0x8F97A6)
    public var textPlaceholder: Color { textMuted }
    public let textOnAccent = Color(rgb: 0x0E1218)
    public let borderControl = Color(rgb: 0x6E7A8E)
    public let accent = Color(rgb: 0x7DB1F2)
    public let success = Color(rgb: 0x65B89E)
    public let warn = Color(rgb: 0xD4AE6A)
    public let danger = Color(rgb: 0xE48896)

    public func softFill(_ signal: Color) -> Color {
        bgSurface.mix(with: signal, by: 0.14)
    }

    public func signalBorder(_ signal: Color) -> Color {
        bgSurface.mix(with: signal, by: 0.26)
    }
}

public enum RenLayout {
    public static let readingColumnMaxWidth: CGFloat = 640
    public static let bubbleCornerRadius: CGFloat = 20
    public static let composerCornerRadius: CGFloat = 24
    public static let minTouchTarget: CGFloat = 44
}

public enum RenTypography {
    public static let title = Font.system(size: 20, weight: .semibold)
    public static let body = Font.system(size: 16)
    public static let chrome = Font.system(size: 13)
    public static let button = Font.system(size: 13, weight: .medium)
    public static let metrics = chrome.monospacedDigit()
}

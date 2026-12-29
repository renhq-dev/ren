import SwiftUI
import Testing
@testable import RenDesign

private func luminance(_ color: Color) -> Double {
    let rgb = color.resolve(in: EnvironmentValues())
    func linear(_ channel: Float) -> Double {
        let value = Double(channel)
        return value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * linear(rgb.red) + 0.7152 * linear(rgb.green) + 0.0722 * linear(rgb.blue)
}

private func contrast(_ foreground: Color, _ background: Color) -> Double {
    let a = luminance(foreground)
    let b = luminance(background)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)
}

private func readable(_ ink: Color, on background: Color, minimum: Double) -> Bool {
    ink.resolve(in: EnvironmentValues()).opacity == 1 && contrast(ink, background) >= minimum
}

private func opaqueBlack(_ surface: Color, glass: Bool, vibrancy: Bool) -> Bool {
    surface.resolve(in: EnvironmentValues()).opacity == 1 && !glass && !vibrancy
}

@Test func surfaceContracts() throws {
    let source = try String(contentsOf: packageRoot.appending(path: "Sources/RenDesign/Theme.swift"), encoding: .utf8)
    let lines = source.components(separatedBy: "\n")
    try #require(!source.isEmpty && !RenTheme.allCases.isEmpty, "Theme.swift:1 Restore RenTheme and its palette.")
    func report(_ symbol: String, _ fix: String) {
        let line = lines.firstIndex { $0.contains(" \(symbol) ") || $0.contains(" \(symbol)(") } ?? 0
        Issue.record(Comment(rawValue: "Sources/RenDesign/Theme.swift:\(line + 1) \(symbol) \(fix)"))
    }
    for theme in RenTheme.allCases {
        let p = theme.palette
        let surfaces = [
            "bgShell": p.bgShell, "bgCanvas": p.bgCanvas, "bgSurface": p.bgSurface, "bgRaised": p.bgRaised,
            "bgControl": p.bgControl, "bgHover": p.bgHover, "bgActive": p.bgActive, "bgUserBubble": p.bgUserBubble,
            "warning": p.softFill(p.warn), "error": p.softFill(p.danger),
        ]
        let ink = [
            "textPrimary": p.textPrimary, "textSecondary": p.textSecondary, "textMuted": p.textMuted,
            "textPlaceholder": p.textPlaceholder, "accent": p.accent, "success": p.success, "warn": p.warn, "danger": p.danger,
        ]
        try #require(!surfaces.isEmpty && !ink.isEmpty, "Theme.swift:1 Contrast: restore text and surface pairs.")
        for (name, background) in surfaces {
            if background.resolve(in: EnvironmentValues()).opacity != 1 {
                report(name, "Surface opacity: use an opaque \(theme) fill.")
            }
            for (role, color) in ink where !readable(color, on: background, minimum: 4.5) {
                report(role, "Text contrast: use opaque ink with at least 4.5:1 on \(theme) \(name).")
            }
            if !readable(p.borderControl, on: background, minimum: 3) {
                report("borderControl", "Essential strokes: raise contrast to 3:1 on \(theme) \(name).")
            }
        }
        if !readable(p.textOnAccent, on: p.accent, minimum: 4.5) {
            report("textOnAccent", "Text contrast: use opaque ink with at least 4.5:1 on \(theme) accent.")
        }
        for reduced in [false, true] {
            let glass = theme.usesGlass(reduceTransparency: reduced)
            if glass != (theme == .slate && !reduced) {
                report("usesGlass", "Materials: enable glass only on Slate without Reduce Transparency.")
            }
            for windowed in [false, true] {
                let vibrancy = theme.usesVibrancy(reduceTransparency: reduced, windowed: windowed)
                if theme == .black && !opaqueBlack(p.bgShell, glass: glass, vibrancy: vibrancy) {
                    report("usesVibrancy", "Black surface: use opaque fills and disable glass and vibrancy.")
                }
                #if os(macOS)
                if vibrancy != (glass && windowed) {
                    report("usesVibrancy", "Materials: enable vibrancy only for windowed Slate with glass.")
                }
                #endif
            }
        }
    }
}

@Test func rejectsLowContrastAndTranslucency() {
    #expect(!readable(.black, on: .black, minimum: 4.5))
    #expect(!readable(.black, on: .black, minimum: 3))
    #expect(!readable(.white.opacity(0.1), on: .black, minimum: 4.5))
    #expect(!opaqueBlack(.black.opacity(0.99), glass: false, vibrancy: false))
    #expect(!opaqueBlack(.black, glass: true, vibrancy: false))
    #expect(!opaqueBlack(.black, glass: false, vibrancy: true))
}

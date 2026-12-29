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

@Test(arguments: RenTheme.allCases)
func surfaceContracts(theme: RenTheme) {
    let p = theme.palette
    let surfaces = [
        "shell": p.bgShell, "canvas": p.bgCanvas, "surface": p.bgSurface, "raised": p.bgRaised,
        "control": p.bgControl, "hover": p.bgHover, "active": p.bgActive, "bubble": p.bgUserBubble,
        "warning": p.softFill(p.warn), "error": p.softFill(p.danger),
    ]
    for (name, background) in surfaces {
        #expect(background.resolve(in: EnvironmentValues()).opacity == 1, "\(theme) \(name) must be opaque")
        for (role, ink) in ["primary": p.textPrimary, "secondary": p.textSecondary] {
            #expect(contrast(ink, background) >= 4.5, "\(theme) \(role) on \(name) needs AA body contrast")
        }
        for (role, ink) in ["muted": p.textMuted, "accent": p.accent, "border": p.borderControl] {
            #expect(contrast(ink, background) >= 3, "\(theme) \(role) on \(name) needs 3:1 contrast")
        }
    }
    #expect(contrast(p.textOnAccent, p.accent) >= 4.5)
    #expect(contrast(p.danger, p.softFill(p.danger)) >= 4.5)
}

@Test(arguments: RenTheme.allCases, [true, false])
func materialPolicy(theme: RenTheme, reduceTransparency: Bool) {
    let glass = theme == .slate && !reduceTransparency
    #expect(theme.usesGlass(reduceTransparency: reduceTransparency) == glass)
    #expect(!theme.usesVibrancy(reduceTransparency: reduceTransparency, windowed: false))
    #if os(macOS)
    #expect(theme.usesVibrancy(reduceTransparency: reduceTransparency, windowed: true) == glass)
    #else
    #expect(!theme.usesVibrancy(reduceTransparency: reduceTransparency, windowed: true))
    #endif
}

@Test func confirmingConsumesTheArmAndLatePressRearms() {
    let now = ContinuousClock.now
    var confirmation = ArmConfirmation()
    let results = [0, 1, 2, 6, 7].map { confirmation.press(at: now + .seconds($0)) }
    #expect(results == [false, true, false, false, true])
    #expect(confirmation.deadline == nil)
}

#if os(macOS)
@Test @MainActor func systemSymbolsExist() {
    for symbol in RenIcon.Symbol.allCases {
        #expect(NSImage(systemSymbolName: symbol.rawValue, accessibilityDescription: nil) != nil, "\(symbol)")
    }
}

@Test @MainActor func dockFitsTheAvailableColumn() throws {
    let renderer = ImageRenderer(content: RenGlassDock {
        Text("Draft")
        RenButton("Send", icon: .send, style: .primary) {}
    })
    for width in [360, 900] {
        renderer.proposedSize = ProposedViewSize(width: CGFloat(width), height: nil)
        let image = try #require(renderer.cgImage)
        #expect(image.width == min(width, 640))
    }
}

@Test @MainActor func renderSpecimens() throws {
    let destination = ProcessInfo.processInfo.environment["REN_DESIGN_EVIDENCE_DIR"]
    let directory = destination.map { URL(filePath: $0, directoryHint: .isDirectory) }
        ?? FileManager.default.temporaryDirectory.appending(path: "RenDesign")
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    for theme in RenTheme.allCases {
        let specimen = RenDesignSpecimenView()
            .environment(\.renTheme, theme)
            .frame(width: 1360, height: 760)
        let renderer = ImageRenderer(content: specimen)
        renderer.scale = 2
        let image = try #require(renderer.cgImage)
        #expect(image.width == 2720 && image.height == 1520)
        let bitmap = NSBitmapImageRep(cgImage: image)
        let rail = try #require(bitmap.colorAt(x: 1, y: 1))
        let shell = theme.palette.bgShell.resolve(in: EnvironmentValues())
        #expect(abs(rail.redComponent - CGFloat(shell.red)) < 0.005)
        #expect(abs(rail.greenComponent - CGFloat(shell.green)) < 0.005)
        #expect(abs(rail.blueComponent - CGFloat(shell.blue)) < 0.005)
        #expect(rail.alphaComponent == 1)
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: directory.appending(path: "specimen-\(theme.rawValue).png"), options: .atomic)
    }
}
#endif

import SwiftUI
import Testing
@testable import RenDesign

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

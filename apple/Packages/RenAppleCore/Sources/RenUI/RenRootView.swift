import RenDesign
import SwiftUI

public struct RenRootView: View {
    @Environment(\.renPalette) private var palette

    public init() {}

    public var body: some View {
        ZStack {
            palette.bgShell.ignoresSafeArea()
            Text("ren", bundle: .module)
                .font(RenTypography.title)
                .foregroundStyle(palette.textPrimary)
        }
        .preferredColorScheme(.dark)
    }
}

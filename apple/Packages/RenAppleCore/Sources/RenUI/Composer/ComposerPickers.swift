import RenDesign
import RenProtocol
import SwiftUI

struct DockChoice: View {
    let title: String
    @Environment(\.renPalette) private var palette

    var body: some View {
        Text(title)
            .font(RenTypography.button)
            .lineLimit(1)
            .foregroundStyle(palette.textSecondary)
            .padding(.horizontal, 10)
            .frame(minWidth: RenLayout.minTouchTarget, minHeight: RenLayout.minTouchTarget)
            .background(palette.bgControl, in: Capsule())
    }
}

struct ComposerPickers: View {
    let agent: AgentSnapshot
    let providers: [ProvidersSnapshot.Entry]
    let pending: String?
    let changeHarness: (String) -> Void
    let set: (AgentSetting) -> Void

    private var entry: ProvidersSnapshot.Entry? { providers.first { $0.provider == agent.provider } }
    private var model: ProviderModel? {
        if let id = agent.model { return entry?.models?.first { $0.id == id } }
        return entry?.models?.first { $0.isDefault == true }
    }
    private var modes: [ProviderMode] { agent.availableModes.isEmpty ? entry?.modes ?? [] : agent.availableModes }
    private var modelTitle: String { pending ?? model?.label ?? agent.model ?? entry?.displayName ?? "Model" }
    private var reasoningTitle: String {
        let current = agent.effectiveThinkingOptionId ?? agent.thinkingOptionId
        return model?.thinkingOptions?.first { $0.id == current }?.label ?? current?.capitalized ?? "Reasoning"
    }
    private var modeTitle: String {
        modes.first { $0.id == agent.currentModeId }?.label ?? "Permissions"
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                Menu { models } label: { DockChoice(title: modelTitle) }
                    .accessibilityHint("Choose model")
                Menu { reasoning } label: { DockChoice(title: reasoningTitle) }
                    .accessibilityHint("Choose reasoning")
                Menu { permissions } label: { DockChoice(title: modeTitle) }
                    .accessibilityHint("Choose permissions")
            }
            .fixedSize()
            Menu {
                models
                reasoning
                permissions
            } label: {
                DockChoice(title: modelTitle)
            }
            .accessibilityHint("Choose model, reasoning and permissions")
        }
    }

    @ViewBuilder private var models: some View {
        Picker("Harness", selection: Binding(get: { agent.provider }, set: {
            if $0 != agent.provider { changeHarness($0) }
        })) {
            if entry == nil { Text(agent.provider).tag(agent.provider) }
            ForEach(providers, id: \.provider) { Text($0.displayName).tag($0.provider) }
        }
        Picker("Model", selection: Binding(get: { agent.model }, set: {
            if $0 != agent.model { set(.model($0)) }
        })) {
            Text("Default").tag(String?.none)
            ForEach(entry?.choices ?? [], id: \.id) { Text($0.label).tag(Optional($0.id)) }
        }
    }

    private var reasoning: some View {
        Picker("Reasoning", selection: Binding(get: { agent.thinkingOptionId }, set: {
            if $0 != agent.thinkingOptionId { set(.thinking($0)) }
        })) {
            Text("Default").tag(String?.none)
            ForEach(model?.thinkingOptions ?? [], id: \.id) { Text($0.label).tag(Optional($0.id)) }
        }
    }

    private var permissions: some View {
        Picker("Permissions", selection: Binding(get: { agent.currentModeId }, set: { mode in
            if let mode, mode != agent.currentModeId { set(.mode(mode)) }
        })) {
            ForEach(modes, id: \.id) { Text($0.label).tag(Optional($0.id)) }
        }
    }
}

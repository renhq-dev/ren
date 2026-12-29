import RenDesign
import RenProtocol
import RenState
import SwiftUI

private extension TimelineItem {
    var status: String { fields["status"]?.string ?? "" }

    var stepName: String {
        if type == .reasoning { return "Reasoning" }
        return fields["name"]?.string ?? "Tool"
    }

    var details: String {
        if let text, !text.isEmpty { return text }
        if let error = fields["error"]?.string { return error }
        guard let detail = fields["detail"] else { return "" }
        if let value = detail.string { return value }
        guard case .object(let fields) = detail else { return "" }
        return ["command", "path", "description", "query", "input", "output", "result", "error"]
            .compactMap { fields[$0]?.string }
            .joined(separator: "\n")
    }
}

struct StepsGroupCell: View {
    let group: StepsGroup
    let toggle: () -> Void
    @Environment(\.renPalette) private var palette

    private var state: RenStatusGlyph.State {
        if group.entries.contains(where: { $0.item.status == "running" }) { return .working }
        if group.entries.contains(where: { $0.item.status == "failed" }) { return .failed }
        if group.entries.last?.item.status == "canceled" { return .idle }
        return .finished
    }

    var body: some View {
        RenDisclosure(expanded: Binding(get: { group.isExpanded }, set: { _ in toggle() })) {
            RenStatusGlyph(state, label: String(describing: state))
            Text(group.entries.count == 1 ? "1 step" : "\(group.entries.count) steps")
                .fixedSize()
            if let last = group.entries.last?.item {
                Text(last.stepName).foregroundStyle(palette.textSecondary).lineLimit(1)
            }
        } content: {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(group.entries) { row in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(row.item.stepName).font(RenTypography.button)
                            Text(row.item.status).foregroundStyle(palette.textMuted)
                        }
                        let details = row.item.details
                        if !details.isEmpty {
                            Text(details)
                                .foregroundStyle(palette.textSecondary)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            .padding(.leading, 32)
            .padding(.bottom, 12)
            .font(RenTypography.chrome)
        }
    }
}

struct ChecklistAndNoticeCells: View {
    let item: TimelineItem
    @Environment(\.renPalette) private var palette

    private var message: String {
        item.fields["message"]?.string ?? item.text ?? item.fields["name"]?.string ?? "Event"
    }

    var body: some View {
        Group {
            switch item.type {
            case .user:
                HStack(spacing: 0) {
                    Spacer(minLength: 24)
                    Text(item.text ?? "")
                        .textSelection(.enabled)
                        .lineSpacing(4)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(palette.bgUserBubble, in: RoundedRectangle(cornerRadius: RenLayout.bubbleCornerRadius))
                }
            case .todo:
                checklist
            case .error:
                RenGroupCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Label("Turn failed", systemImage: RenIcon.Symbol.failed.rawValue)
                            .foregroundStyle(palette.danger)
                            .font(RenTypography.button)
                        Text(message).textSelection(.enabled)
                        if let diagnostics = item.fields["diagnostics"]?.string {
                            Text(diagnostics)
                                .font(RenTypography.chrome.monospaced())
                                .foregroundStyle(palette.textSecondary)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(16)
                }
            case .compaction, .providerSwitch:
                HStack(spacing: 12) {
                    rule
                    if item.type == .compaction {
                        Text(item.status == "running" ? "Compacting context" : "Context compacted")
                    } else {
                        RenIcon(.switchHarness)
                        Text([item.fields["fromProvider"]?.string, item.fields["toProvider"]?.string]
                            .compactMap { $0 }.joined(separator: " → "))
                    }
                    rule
                }
                .font(RenTypography.chrome)
                .foregroundStyle(palette.textMuted)
            default:
                Text(message)
                    .font(RenTypography.chrome)
                    .foregroundStyle(item.fields["level"]?.string == "warning" ? palette.warn : palette.textSecondary)
                    .textSelection(.enabled)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var rule: some View {
        Rectangle().fill(palette.bgControl).frame(height: 1)
    }

    @ViewBuilder private var checklist: some View {
        if case .array(let tasks) = item.fields["items"] {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(tasks.indices, id: \.self) { index in
                    if case .object(let task) = tasks[index] {
                        let done = task["completed"] == .bool(true) || task["status"] == .string("completed")
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: done ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(done ? palette.success : palette.textMuted)
                                .accessibilityLabel(done ? "Completed" : "Pending")
                            Text(task["text"]?.string ?? "")
                                .foregroundStyle(done ? palette.textSecondary : palette.textPrimary)
                        }
                    }
                }
            }
        }
    }
}

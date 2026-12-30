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

extension TimelineItem {
    var userMedia: [UserAttachmentMedia] {
        var result: [UserAttachmentMedia] = []
        var imageIds: Set<String> = []
        var imagePaths: Set<String> = []
        if case .array(let images) = fields["images"] {
            for (index, entry) in images.enumerated() {
                guard case .object(let object) = entry,
                      let path = object["path"]?.string, Self.isSafeMediaSource(path) else { continue }
                let id = object["id"]?.string ?? "img-\(index)-\(path)"
                let caption = object["fileName"]?.string ?? ""
                imageIds.insert(id)
                imagePaths.insert(path)
                result.append(UserAttachmentMedia(id: "\(id)#\(index)",
                                                  media: TimelineMedia(source: path, caption: caption, video: false,
                                                                       localPath: Self.isSafeLocalPath(path))))
            }
        }
        if case .array(let attachments) = fields["attachments"] {
            for (index, entry) in attachments.enumerated() {
                guard case .object(let object) = entry, object["type"]?.string == "uploaded_file",
                      let path = object["path"]?.string, Self.isSafeLocalPath(path) else { continue }
                let id = object["id"]?.string ?? "att-\(index)-\(path)"
                let mime = (object["mimeType"]?.string ?? "").lowercased()
                let isImage = object["role"]?.string == "image" || mime.hasPrefix("image/")
                let caption = object["fileName"]?.string ?? ""
                if isImage {
                    guard !imageIds.contains(id) && !imagePaths.contains(path) else { continue }
                    result.append(UserAttachmentMedia(id: "\(id)#\(index)",
                                                      media: TimelineMedia(source: path, caption: caption, video: false,
                                                                           localPath: true)))
                } else if Self.isVideoPath(path) {
                    result.append(UserAttachmentMedia(id: "\(id)#\(index)",
                                                      media: TimelineMedia(source: path, caption: caption, video: true,
                                                                           localPath: true)))
                }
            }
        }
        return result
    }

    var userFiles: [UserAttachmentFile] {
        guard case .array(let attachments) = fields["attachments"] else { return [] }
        var result: [UserAttachmentFile] = []
        for (index, entry) in attachments.enumerated() {
            guard case .object(let object) = entry, let kind = object["type"]?.string else { continue }
            if kind == "uploaded_file" {
                guard let path = object["path"]?.string, Self.isSafeLocalPath(path) else { continue }
                let mime = (object["mimeType"]?.string ?? "").lowercased()
                let isImage = object["role"]?.string == "image" || mime.hasPrefix("image/")
                guard !isImage && !Self.isVideoPath(path) else { continue }
                let name = (object["fileName"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let id = object["id"]?.string ?? "file-\(index)"
                result.append(UserAttachmentFile(id: "\(id)#\(index)", name: name.isEmpty ? "Attached file" : name))
            } else if kind == "text" {
                guard object["contextKind"]?.string != "chat_history" else { continue }
                let title = (object["title"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                result.append(UserAttachmentFile(id: "text-\(index)", name: title.isEmpty ? "Pasted text" : title))
            }
        }
        return result
    }

    private static func isSafeLocalPath(_ path: String) -> Bool {
        path.hasPrefix("/") && !path.hasPrefix("//")
    }

    private static func isSafeMediaSource(_ path: String) -> Bool {
        if isSafeLocalPath(path) { return true }
        let lower = path.lowercased()
        return lower.hasPrefix("http://") || lower.hasPrefix("https://")
    }

    private static func isVideoPath(_ path: String) -> Bool {
        path.lowercased().contains(#/\.(mp4|webm|mov|m4v|ogv)$/#)
    }
}

struct UserAttachmentMedia: Identifiable, Equatable {
    let id: String
    let media: TimelineMedia
}

struct UserAttachmentFile: Identifiable, Equatable {
    let id: String
    let name: String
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
    var serverURL = ""
    var width: CGFloat = RenLayout.readingColumnMaxWidth
    @Environment(\.renPalette) private var palette

    private var message: String {
        item.fields["message"]?.string ?? item.text ?? item.fields["name"]?.string ?? "Event"
    }

    var body: some View {
        Group {
            switch item.type {
            case .user:
                userBubble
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

    private var userBubble: some View {
        let media = item.userMedia
        let files = item.userFiles
        let rawText = item.text ?? ""
        let hasText = !rawText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let mediaOnly = (!media.isEmpty || !files.isEmpty) && !hasText
        let horizontalPadding: CGFloat = mediaOnly ? 10 : 16
        let verticalPadding: CGFloat = mediaOnly ? 10 : 12
        let maxBubbleWidth = max(120, width - 24)
        let columns = max(1, Int((maxBubbleWidth - horizontalPadding * 2 + 8) / 64))
        let rows = stride(from: 0, to: media.count, by: columns).map { start in
            Array(media[start..<min(start + columns, media.count)])
        }
        return HStack(spacing: 0) {
            Spacer(minLength: 24)
            VStack(alignment: .leading, spacing: 8) {
                if !rows.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(rows.indices, id: \.self) { rowIndex in
                            HStack(spacing: 8) {
                                ForEach(rows[rowIndex]) { attachment in
                                    UserMediaTile(media: attachment.media, serverURL: serverURL)
                                }
                            }
                        }
                    }
                }
                if !files.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(files) { file in
                            HStack(spacing: 6) {
                                RenIcon(.file, size: 13)
                                Text(file.name)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                            .font(RenTypography.chrome)
                            .foregroundStyle(palette.textSecondary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(palette.bgControl, in: Capsule())
                        }
                    }
                }
                if hasText || (media.isEmpty && files.isEmpty) {
                    Text(rawText)
                        .textSelection(.enabled)
                        .lineSpacing(4)
                }
            }
            .padding(.horizontal, horizontalPadding)
            .padding(.vertical, verticalPadding)
            .background(palette.bgUserBubble, in: RoundedRectangle(cornerRadius: RenLayout.bubbleCornerRadius))
        }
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

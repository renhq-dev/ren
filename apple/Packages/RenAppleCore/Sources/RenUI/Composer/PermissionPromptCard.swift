import RenDesign
import RenProtocol
import RenState
import SwiftUI

struct PromptQuestion {
    let question: String
    let header: String
    let options: [String]
    let multiple: Bool
    let custom: Bool
    let secret: Bool
    let optional: Bool

    static func questions(in request: PermissionRequest) -> [Self] {
        guard request.kind == "question", case .array(let items) = request.input?["questions"] else { return [] }
        return items.compactMap {
            guard case .object(let fields) = $0, let text = fields["question"]?.string else { return nil }
            var options: [String] = []
            if case .array(let choices) = fields["options"] {
                options = choices.compactMap { value in
                    guard case .object(let option) = value else { return nil }
                    return option["label"]?.string
                }
            }
            return Self(question: text, header: fields["header"]?.string ?? text, options: options,
                        multiple: fields["multiSelect"] == .bool(true),
                        custom: options.isEmpty || fields["allowOther"] == .bool(true) || fields["isOther"] == .bool(true),
                        secret: fields["isSecret"] == .bool(true), optional: fields["allowEmpty"] == .bool(true))
        }
    }

    struct Answer {
        var selected: [String] = []
        var text = ""

        var value: String {
            (selected + [text.trimmingCharacters(in: .whitespacesAndNewlines)]).filter { !$0.isEmpty }.joined(separator: ", ")
        }
    }

    static func input(for questions: [Self], answers: [Int: Answer], provider: String) -> JSONObject? {
        var result: JSONObject = [:]
        for (index, item) in questions.enumerated() {
            let value = answers[index]?.value ?? ""
            guard !value.isEmpty || item.optional else { return nil }
            if provider == "claude" {
                result[item.question] = .string(value)
            } else {
                let shared = questions.count { $0.header == item.header } > 1
                let entry = shared ? "\(item.question): \(value)" : value
                result[item.header] = .string((result[item.header]?.string).map { $0 + "\n" + entry } ?? entry)
            }
        }
        return ["answers": .object(result)]
    }
}

struct PermissionPromptCard: View {
    let prompt: PromptCard
    let composer: ComposerStore
    @Environment(\.renPalette) private var palette
    @State private var answers: [Int: PromptQuestion.Answer] = [:]
    @State private var sending = false
    @State private var failed = false

    private var request: PermissionRequest { prompt.request }
    private var summary: String? {
        let detail = request.detail ?? [:]
        let input = request.input ?? [:]
        if let command = input["command"]?.string ?? detail["command"]?.string { return command }
        if let plan = request.metadata?["planText"]?.string ?? input["plan"]?.string { return plan }
        let target = ["filePath", "url", "query", "text"].compactMap { detail[$0]?.string }.first
        let content = detail["unifiedDiff"]?.string ?? detail["content"]?.string
        if let target { return [target, content].compactMap { $0 }.joined(separator: "\n") }
        if !input.isEmpty, let data = try? JSONEncoder().encode(input) {
            return String(decoding: data, as: UTF8.self)
        }
        return request.description
    }

    var body: some View {
        let questions = PromptQuestion.questions(in: request)
        RenGroupCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    RenIcon(.warning).foregroundStyle(palette.warn)
                    Text(request.title ?? request.name).font(RenTypography.body.weight(.medium))
                    Spacer()
                    if sending { ProgressView().controlSize(.small) }
                }
                ViewThatFits(in: .vertical) {
                    details(questions).fixedSize(horizontal: false, vertical: true)
                    ScrollView { details(questions) }
                }
                .frame(maxHeight: 180)
                .fixedSize(horizontal: false, vertical: true)
                if failed { Text("Couldn’t send your reply.").foregroundStyle(palette.danger) }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { actions(questions) }.fixedSize()
                    VStack(alignment: .leading, spacing: 4) { actions(questions) }
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .disabled(sending)
            }
            .padding(16)
        }
        .font(RenTypography.chrome)
    }

    @ViewBuilder private func details(_ questions: [PromptQuestion]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if questions.isEmpty, let summary {
                Text(verbatim: summary)
                    .font(RenTypography.chrome.monospaced())
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(palette.bgSurface, in: RoundedRectangle(cornerRadius: 10))
            }
            ForEach(questions.indices, id: \.self) { index in
                let question = questions[index]
                Text(question.question)
                ForEach(question.options, id: \.self) { option in
                    let selected = answers[index]?.selected.contains(option) == true
                    Button {
                        var answer = answers[index] ?? .init()
                        if selected { answer.selected.removeAll { $0 == option } }
                        else if question.multiple { answer.selected.append(option) }
                        else { answer = .init(selected: [option]) }
                        answers[index] = answer
                    } label: {
                        Label(option, systemImage: selected ? "checkmark.circle.fill" : "circle")
                            .frame(minHeight: 44)
                    }
                    .buttonStyle(.plain)
                }
                if question.custom {
                    let binding = Binding(get: { answers[index]?.text ?? "" }, set: { value in
                        if !question.multiple { answers[index] = .init() }
                        answers[index, default: .init()].text = value
                    })
                    if question.secret { SecureField("Answer", text: binding) }
                    else { TextField("Answer", text: binding) }
                }
            }
        }
    }

    @ViewBuilder private func actions(_ questions: [PromptQuestion]) -> some View {
        if !questions.isEmpty {
            let input = PromptQuestion.input(for: questions, answers: answers, provider: request.provider)
            RenButton("Deny", style: .secondary) { reply(.deny) }
            RenButton("Send", style: .primary) { reply(.allow(input: input)) }.disabled(input == nil)
        } else if let actions = request.actions, !actions.isEmpty {
            let primary = actions.first { $0.variant == "primary" } ?? actions.first { $0.behavior == "allow" }
            ForEach(actions, id: \.id) { action in
                RenButton(action.label, style: action.id == primary?.id ? .primary : .secondary) {
                    reply(.action(action.id))
                }
            }
        } else {
            if !prompt.allowRules.isEmpty {
                RenButton("Always allow") { reply(.alwaysAllow) }
            }
            RenButton("Deny", style: .secondary) { reply(.deny) }
            RenButton("Allow", style: .primary) { reply(.allow()) }
        }
    }

    private func reply(_ reply: PromptReply) {
        guard !sending, !composer.isComposerLocked else { return }
        sending = true
        failed = false
        RenHaptics.commit.play()
        Task {
            do { try await composer.reply(to: request.id, with: reply) }
            catch {
                sending = false
                failed = true
            }
        }
    }
}

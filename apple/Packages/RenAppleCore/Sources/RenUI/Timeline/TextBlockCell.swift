import RenDesign
import RenMarkdown
import RenProtocol
import SwiftUI

@MainActor
struct TextPresentation {
    let text: NSAttributedString
    let height: CGFloat
    let width: CGFloat

    init(_ block: MarkdownBlock, width: CGFloat, palette: RenPalette) {
        let value = NSMutableAttributedString(attributedString: MarkdownFormatter.format(block))
        #if os(iOS)
        let primary = UIColor.label
        let secondary = UIColor.secondaryLabel
        #else
        let primary = NSColor.labelColor
        let secondary = NSColor.secondaryLabelColor
        #endif
        let range = NSRange(location: 0, length: value.length)
        value.enumerateAttribute(.foregroundColor, in: range) { ink, range, _ in
            guard let ink = ink as? TimelineInk else { return }
            if ink == primary || ink == secondary {
                value.addAttribute(.foregroundColor, value: TimelineInk(ink == primary ? palette.textPrimary : palette.textSecondary), range: range)
            }
        }
        value.enumerateAttribute(.link, in: range) { link, range, _ in
            guard let raw = link as? String, raw.lowercased().hasPrefix("thread://"),
                  let url = URL(string: "thread:" + raw.dropFirst(9)) else { return }
            value.addAttribute(.link, value: url, range: range)
        }
        if case .table = block.kind {
            self.width = max(width, ceil(value.size().width) + 8)
        } else {
            self.width = width
        }
        text = value
        let storage = NSTextStorage(attributedString: value)
        let manager = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: self.width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        manager.addTextContainer(container)
        storage.addLayoutManager(manager)
        manager.ensureLayout(for: container)
        height = max(20, ceil(manager.usedRect(for: container).height))
    }
}

@MainActor
final class TextInteraction: NSObject {
    let veils = WordVeils()
    var onThread: (HostKey) -> Void

    init(onThread: @escaping (HostKey) -> Void) {
        self.onThread = onThread
    }

    func open(_ url: URL) {
        let raw = url.absoluteString
        let prefix = raw.lowercased().hasPrefix("thread://") ? "thread://" : "thread:"
        let target = raw.dropFirst(prefix.count).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let separator = target.firstIndex(of: ":") {
            let host = HostId(String(target[..<separator]))
            onThread(HostKey(hostId: host, rawId: String(target[target.index(after: separator)...])))
        } else {
            onThread(HostKey(hostId: nil, rawId: target))
        }
    }
}

@MainActor
struct TextBlockCell {
    let presentation: TextPresentation
    let background: Color
    let streaming: Bool
    let onThread: (HostKey) -> Void
    @Environment(\.renPalette) var palette
    @Environment(\.accessibilityReduceMotion) var reducedMotion

    func makeCoordinator() -> TextInteraction { TextInteraction(onThread: onThread) }

    func apply(to view: NativeText, interaction: TextInteraction) {
        interaction.onThread = onThread
        let text = presentation.text
        #if os(iOS)
        guard !view.attributedText.isEqual(to: text) else { return }
        view.attributedText = text
        view.layoutIfNeeded()
        #else
        guard view.textStorage?.isEqual(to: text) != true else { return }
        view.textStorage?.setAttributedString(text)
        #endif
        interaction.veils.reveal(view, text: text.string, color: TimelineInk(background).cgColor,
                                 animated: streaming && !reducedMotion)
    }
}

#if os(iOS)
extension TextInteraction: UITextViewDelegate {
    func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem,
                  defaultAction: UIAction) -> UIAction? {
        guard case .link(let url) = textItem.content else { return defaultAction }
        if url.isFileURL { return nil }
        guard url.scheme?.lowercased() == "thread" else { return defaultAction }
        return UIAction { [weak self] _ in self?.open(url) }
    }
}

extension TextBlockCell: UIViewRepresentable {
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: false)
        view.isEditable = false
        view.isScrollEnabled = false
        view.contentInsetAdjustmentBehavior = .never
        view.automaticallyAdjustsScrollIndicatorInsets = false
        view.insetsLayoutMarginsFromSafeArea = false
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.linkTextAttributes = [.foregroundColor: UIColor(palette.accent)]
        view.delegate = context.coordinator
        return view
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        CGSize(width: presentation.width, height: presentation.height)
    }

    func updateUIView(_ uiView: UITextView, context: Context) {
        apply(to: uiView, interaction: context.coordinator)
    }
}
#else
extension TextInteraction: NSTextViewDelegate {
    func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
        guard let url = link as? URL ?? URL(string: String(describing: link)) else { return true }
        guard url.scheme?.lowercased() == "thread" else { return url.isFileURL }
        open(url)
        return true
    }
}

extension TextBlockCell: NSViewRepresentable {
    func makeNSView(context: Context) -> NSTextView {
        let view = NSTextView()
        view.isEditable = false
        view.drawsBackground = false
        view.wantsLayer = true
        view.isHorizontallyResizable = false
        view.isVerticallyResizable = false
        view.textContainerInset = .zero
        view.textContainer?.lineFragmentPadding = 0
        view.textContainer?.widthTracksTextView = true
        view.linkTextAttributes = [.foregroundColor: NSColor(palette.accent)]
        view.delegate = context.coordinator
        return view
    }

    func updateNSView(_ nsView: NSTextView, context: Context) {
        apply(to: nsView, interaction: context.coordinator)
    }
}
#endif

struct CodeWell: View {
    let language: String
    let code: String
    let content: TextBlockCell
    @Environment(\.renPalette) private var palette

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(language.isEmpty ? "Code" : language)
                    .font(RenTypography.chrome.monospaced())
                    .lineLimit(1)
                    .foregroundStyle(palette.textMuted)
                Spacer()
                RenButton("Copy") { TimelineClipboard.copy(code) }
            }
            .padding(.leading, 16)
            .padding(.trailing, 4)
            .frame(height: RenLayout.minTouchTarget)
            content
                .frame(height: content.presentation.height)
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
        }
        .background(palette.bgSurface, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(palette.textMuted.opacity(0.14)))
    }
}

enum TimelineClipboard {
    @MainActor static func copy(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
}

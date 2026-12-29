import RenDesign
import SwiftUI

struct EditorMeasurement {
    private var previousText: String?
    private var previousWidth: CGFloat = 0
    private var height: CGFloat = 0

    mutating func size(text: String, width: CGFloat?, measure: (CGFloat) -> CGFloat) -> CGSize? {
        guard let width, width.isFinite, width > 0 else { return nil }
        if previousText != text || previousWidth != width {
            height = min(148, max(24, ceil(measure(width))))
            previousText = text
            previousWidth = width
        }
        return CGSize(width: width, height: height)
    }
}

struct ComposerEditor {
    @Binding var text: String
    let send: () -> Void
    @Environment(\.renPalette) private var palette
    @Environment(\.isEnabled) private var enabled

    private let placeholder = "Reply to thread…"
}

#if os(iOS)
import UIKit

extension ComposerEditor: UIViewRepresentable {
    final class Editor: UITextView, UITextViewDelegate {
        let hint = UILabel()
        var measurement = EditorMeasurement()
        var owner: ComposerEditor

        init(owner: ComposerEditor) {
            self.owner = owner
            super.init(frame: .zero, textContainer: nil)
            delegate = self
            backgroundColor = .clear
            textContainerInset = .zero
            textContainer.lineFragmentPadding = 0
            font = .systemFont(ofSize: 16)
            accessibilityLabel = owner.placeholder
            hint.font = font
            hint.text = owner.placeholder
            hint.lineBreakMode = .byTruncatingTail
            hint.isAccessibilityElement = false
            hint.translatesAutoresizingMaskIntoConstraints = false
            addSubview(hint)
            NSLayoutConstraint.activate([
                hint.leadingAnchor.constraint(equalTo: frameLayoutGuide.leadingAnchor),
                hint.trailingAnchor.constraint(equalTo: frameLayoutGuide.trailingAnchor),
                hint.topAnchor.constraint(equalTo: frameLayoutGuide.topAnchor)
            ])
        }

        required init?(coder: NSCoder) { nil }

        func textViewDidChange(_ textView: UITextView) {
            hint.isHidden = !text.isEmpty
            owner.text = text
            invalidateIntrinsicContentSize()
        }

        override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
            if isEditable, markedTextRange == nil, let key = presses.first?.key,
               key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter {
                if key.modifierFlags.contains(.shift) { insertText("\n") }
                else { owner.send() }
                return
            }
            super.pressesBegan(presses, with: event)
        }
    }

    func makeUIView(context: Context) -> Editor { Editor(owner: self) }

    func updateUIView(_ view: Editor, context: Context) {
        view.owner = self
        if view.isEditable != enabled {
            if view.isFirstResponder {
                Task { @MainActor [weak view] in
                    guard let view else { return }
                    view.isEditable = view.owner.enabled
                }
            } else {
                view.isEditable = enabled
            }
        }
        view.textColor = UIColor(palette.textPrimary)
        view.hint.textColor = UIColor(palette.textPlaceholder)
        if view.text != text, view.markedTextRange == nil {
            view.text = text
            view.invalidateIntrinsicContentSize()
        }
        view.hint.isHidden = !view.text.isEmpty
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Editor, context: Context) -> CGSize? {
        uiView.measurement.size(text: uiView.text, width: proposal.width) { width in
            uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        }
    }
}
#else
import AppKit

extension ComposerEditor: NSViewRepresentable {
    final class Editor: NSTextView, NSTextViewDelegate {
        let hint = NSTextField(labelWithString: "")
        var measurement = EditorMeasurement()
        var owner: ComposerEditor?

        func configure(placeholder: String) {
            delegate = self
            drawsBackground = false
            isRichText = false
            allowsUndo = true
            maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
            isVerticallyResizable = true
            autoresizingMask = [.width]
            textContainer?.widthTracksTextView = true
            textContainer?.lineFragmentPadding = 0
            font = .systemFont(ofSize: 16)
            setAccessibilityLabel(placeholder)
            hint.font = font
            hint.stringValue = placeholder
            hint.lineBreakMode = .byTruncatingTail
            hint.translatesAutoresizingMaskIntoConstraints = false
            addSubview(hint)
            NSLayoutConstraint.activate([
                hint.leadingAnchor.constraint(equalTo: leadingAnchor),
                hint.trailingAnchor.constraint(equalTo: trailingAnchor),
                hint.topAnchor.constraint(equalTo: topAnchor)
            ])
        }

        func textDidChange(_ notification: Notification) {
            hint.isHidden = !string.isEmpty
            owner?.text = string
            enclosingScrollView?.invalidateIntrinsicContentSize()
        }

        override func keyDown(with event: NSEvent) {
            if isEditable, !hasMarkedText(), event.keyCode == 36 || event.keyCode == 76 {
                if event.modifierFlags.contains(.shift) { insertNewline(nil) }
                else if !event.isARepeat { owner?.send() }
                return
            }
            super.keyDown(with: event)
        }

        override func performKeyEquivalent(with event: NSEvent) -> Bool {
            if event.modifierFlags.contains(.command), event.keyCode == 36 || event.keyCode == 76,
               window?.firstResponder === self, !hasMarkedText() {
                keyDown(with: event)
                return true
            }
            return super.performKeyEquivalent(with: event)
        }
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        let editor = Editor(frame: .zero)
        editor.configure(placeholder: placeholder)
        scroll.documentView = editor
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let view = scroll.documentView as? Editor else { return }
        view.owner = self
        view.isEditable = enabled
        view.textColor = NSColor(palette.textPrimary)
        view.insertionPointColor = NSColor(palette.accent)
        view.hint.textColor = NSColor(palette.textPlaceholder)
        if view.string != text, !view.hasMarkedText() {
            view.string = text
            scroll.invalidateIntrinsicContentSize()
        }
        view.hint.isHidden = !view.string.isEmpty
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        guard let view = nsView.documentView as? Editor else { return nil }
        return view.measurement.size(text: view.string, width: proposal.width) { width in
            let font = view.font ?? .systemFont(ofSize: 16)
            return (view.string + "\u{200B}" as NSString).boundingRect(
                with: CGSize(width: width, height: .greatestFiniteMagnitude),
                options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font]
            ).height
        }
    }
}
#endif

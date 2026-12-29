import RenDesign
import RenState
import SwiftUI
import WebKit

@MainActor
final class VisualBridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    private let mode: VisualMode
    private let height: (CGFloat) -> Void
    private let draft: (String) -> Void
    private(set) var isDocumentLoaded = false

    init(mode: VisualMode, height: @escaping (CGFloat) -> Void, draft: @escaping (String) -> Void) {
        self.mode = mode
        self.height = height
        self.draft = draft
    }

    func configuration() -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = mode == .interactive
        let controller = configuration.userContentController
        controller.add(self, contentWorld: .defaultClient, name: "renVisual")
        controller.addUserScript(WKUserScript(
            source: Self.source, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient
        ))
        return configuration
    }

    func load(_ html: String, in webView: WKWebView) {
        webView.navigationDelegate = self
        isDocumentLoaded = true
        webView.loadHTMLString(html, baseURL: nil)
    }

    func prepareForReuse(_ webView: WKWebView) {
        isDocumentLoaded = false
        webView.stopLoading()
        let controller = webView.configuration.userContentController
        controller.removeScriptMessageHandler(forName: "renVisual", contentWorld: .defaultClient)
        controller.removeAllUserScripts()
        webView.loadHTMLString("", baseURL: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.targetFrame?.isMainFrame == true && action.request.url?.absoluteString == "about:blank"
            && action.navigationType == .other ? .allow : .cancel
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard isDocumentLoaded, message.frameInfo.isMainFrame,
              let payload = message.body as? [String: Any] else { return }
        if mode == .inline, let value = payload["height"] as? Double, value.isFinite {
            height(min(8192, max(1, value)))
        }
        if let text = payload["draft"] as? String, !text.isEmpty {
            draft(text)
        }
    }

    private static let source = #"""
    (() => {
        const post = value => window.webkit.messageHandlers.renVisual.postMessage(value);
        const body = document.body;
        if (body) {
            const measure = () => post({height: Math.ceil(Math.max(body.getBoundingClientRect().height, body.offsetHeight))});
            new ResizeObserver(measure).observe(body);
            measure();
        }
        document.addEventListener("click", e => {
            if (!(e.isTrusted && (typeof e.button !== "number" || e.button === 0))) return;
            const el = e.target.closest?.("[data-ren-draft]");
            if (!el || el.disabled || el.matches(":disabled") || el.getAttribute("aria-disabled") === "true") return;
            const draft = el.getAttribute("data-ren-draft").slice(0, 32768)
                .replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, "")
                .trim().slice(0, 8192).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
            if (!draft) return;
            e.preventDefault();
            post({draft});
        }, {capture: false});
    })();
    """#
}

#if os(macOS)
private final class InlineWebView: WKWebView {
    override func scrollWheel(with event: NSEvent) {
        enclosingScrollView?.scrollWheel(with: event)
    }
}
#endif

@MainActor private struct VisualWebView {
    let html: String
    let mode: VisualMode
    let height: (CGFloat) -> Void
    let draft: (String) -> Void

    func makeCoordinator() -> VisualBridge {
        VisualBridge(mode: mode, height: height, draft: draft)
    }
}

#if os(iOS)
extension VisualWebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView {
        let webView = WKWebView(frame: .zero, configuration: context.coordinator.configuration())
        webView.isOpaque = false
        webView.backgroundColor = .clear
        if mode == .inline {
            webView.scrollView.isScrollEnabled = false
            webView.scrollView.bounces = false
            webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        }
        context.coordinator.load(html, in: webView)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: VisualBridge) {
        coordinator.prepareForReuse(uiView)
    }
}
#else
extension VisualWebView: NSViewRepresentable {
    func makeNSView(context: Context) -> WKWebView {
        let configuration = context.coordinator.configuration()
        let view = mode == .inline ? InlineWebView(frame: .zero, configuration: configuration)
            : WKWebView(frame: .zero, configuration: configuration)
        view.underPageBackgroundColor = .clear
        context.coordinator.load(html, in: view)
        return view
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}

    static func dismantleNSView(_ nsView: WKWebView, coordinator: VisualBridge) {
        coordinator.prepareForReuse(nsView)
    }
}
#endif

struct VisualDocumentView: View {
    let serverURL: String
    let descriptor: VisualDescriptor
    let mode: VisualMode
    let height: (CGFloat) -> Void
    let draft: (String) -> Void
    @Environment(\.renTheme) private var theme
    @State private var document: Result<String, Error>?

    var body: some View {
        Group {
            switch document {
            case .success(let html):
                VisualWebView(html: html, mode: mode, height: height, draft: draft)
            case .failure:
                ContentUnavailableView("Visual unavailable", systemImage: "exclamationmark.triangle")
            case nil:
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task {
            do {
                let html = try await VisualDocumentStore.shared.document(
                    serverURL: serverURL, path: descriptor.path, mode: mode, theme: theme
                )
                try Task.checkCancellation()
                document = .success(html)
            } catch {
                if !Task.isCancelled { document = .failure(error) }
            }
        }
    }
}

struct VisualModalSheet: View {
    let serverURL: String
    let descriptor: VisualDescriptor
    let draft: (String) -> Void
    @Environment(\.renPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(descriptor.title).font(RenTypography.title).lineLimit(1)
                Spacer()
                RenButton("Close", icon: .dismiss) { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.leading, 20)
            .padding(.trailing, 8)
            .padding(.vertical, 8)
            VisualDocumentView(serverURL: serverURL, descriptor: descriptor, mode: .interactive,
                               height: { _ in }, draft: draft)
                .id(palette.theme)
        }
        .foregroundStyle(palette.textPrimary)
        .background(palette.bgRaised)
        #if os(iOS)
        .presentationSizing(.page)
        #else
        .frame(minWidth: 720, idealWidth: 940, minHeight: 540, idealHeight: 720)
        #endif
    }
}

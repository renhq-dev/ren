import AVKit
import QuickLook
import RenDesign
import RenProtocol
import SwiftUI
import UniformTypeIdentifiers

struct TimelineMedia: Equatable {
    let source: String
    let caption: String
    let video: Bool

    func url(serverURL: String) throws -> URL {
        try RenEdgeURLBuilder(urlString: serverURL).media(source: source, video: video)
    }
}

struct MediaCell: View {
    let media: TimelineMedia
    let serverURL: String
    let width: CGFloat
    let resize: (CGFloat) -> Void
    @Environment(\.renPalette) private var palette

    private enum Phase {
        case loading
        case ready(URL, CGImage?)
        case failed
    }

    @State private var phase = Phase.loading
    @State private var preview: URL?
    @State private var playing = false

    private var loaded: URL? {
        if case .ready(let url, _) = phase { return url }
        return nil
    }

    private var image: CGImage? {
        if case .ready(_, let image) = phase { return image }
        return nil
    }

    var body: some View {
        Button {
            if media.video { playing = true } else { preview = loaded }
        } label: {
            ZStack {
                if let image {
                    Image(decorative: image, scale: 1).resizable().scaledToFit()
                } else if case .failed = phase {
                    Label("Media unavailable", systemImage: "exclamationmark.triangle")
                        .font(RenTypography.chrome)
                } else if loaded == nil {
                    ProgressView()
                }
                if media.video && loaded != nil {
                    Image(systemName: "play.fill")
                        .padding(16)
                        .background(palette.bgRaised, in: Circle())
                }
            }
            .frame(maxWidth: image == nil ? .infinity : nil, maxHeight: image == nil ? .infinity : nil)
            .background(palette.bgSurface)
            .clipShape(RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(palette.textPrimary.opacity(0.16)))
        }
        .buttonStyle(.plain)
        .disabled(loaded == nil)
        .accessibilityLabel(media.caption.isEmpty ? (media.video ? "Play video" : "Inspect image") : media.caption)
        .quickLookPreview($preview)
        #if os(iOS)
        .fullScreenCover(isPresented: $playing) {
            if let loaded {
                VideoInspector(url: loaded)
                    .ignoresSafeArea()
                    .overlay(alignment: .topTrailing) {
                        RenGlassPill { RenButton("Close", icon: .dismiss) { playing = false } }
                            .padding(12)
                    }
            }
        }
        #else
        .sheet(isPresented: $playing) {
            if let loaded { VideoInspector(url: loaded).frame(minWidth: 720, minHeight: 480) }
        }
        #endif
        .task(id: width) { await load() }
        .onDisappear {
            if !media.video, let loaded { try? FileManager.default.removeItem(at: loaded) }
            phase = .loading
        }
    }

    private func load() async {
        do {
            let url = try media.url(serverURL: serverURL)
            if media.video {
                phase = .ready(url, nil)
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 1440, height: 1440)
                let poster = try? await generator.image(at: .zero).image
                try Task.checkCancellation()
                phase = .ready(url, poster)
            } else {
                let file = try await RenResourceLoader.download(URLRequest(url: url))
                defer { try? FileManager.default.removeItem(at: file) }
                try Task.checkCancellation()
                guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
                      let type = CGImageSourceGetType(source) as String?,
                      let ext = UTType(type)?.preferredFilenameExtension,
                      let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 1600,
                      ] as CFDictionary) else { throw URLError(.cannotDecodeContentData) }
                let saved = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    .appendingPathExtension(ext)
                try FileManager.default.moveItem(at: file, to: saved)
                if let loaded { try? FileManager.default.removeItem(at: loaded) }
                phase = .ready(saved, thumbnail)
            }
            if let image, !Task.isCancelled {
                resize(min(480, ceil(width * CGFloat(image.height) / CGFloat(image.width))))
            }
        } catch {
            if !Task.isCancelled && loaded == nil { phase = .failed }
        }
    }
}

#if os(iOS)
private struct VideoInspector: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = AVPlayer(url: url)
        controller.player?.play()
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {}

    static func dismantleUIViewController(_ controller: AVPlayerViewController, coordinator: ()) {
        controller.player?.pause()
    }
}
#else
private struct VideoInspector: View {
    let url: URL
    @State private var player: AVPlayer?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VideoPlayer(player: player)
            .onAppear {
                player = AVPlayer(url: url)
                player?.play()
            }
            .onDisappear { player?.pause() }
            .toolbar { Button("Done") { dismiss() }.keyboardShortcut(.cancelAction) }
    }
}
#endif

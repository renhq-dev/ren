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
    var localPath = false

    func url(serverURL: String) throws -> URL {
        let builder = try RenEdgeURLBuilder(urlString: serverURL)
        if localPath {
            return try video ? builder.video(path: source) : builder.image(path: source)
        }
        return try builder.media(source: source, video: video)
    }
}

@MainActor
final class TimelineMediaCache {
    enum Variant: String {
        case full
        case thumbnail
    }

    struct CachedEntry {
        let url: URL
        let image: CGImage?
        let cost: Int
    }

    static let shared = TimelineMediaCache()

    private let maxDims: Int
    private let maxEntries: Int
    private let maxBytes: Int

    private var dims: [String: (width: Int, height: Int)] = [:]
    private var dimsOrder: [String] = []
    private var entries: [String: CachedEntry] = [:]
    private var entryOrder: [String] = []
    private var totalBytes = 0
    private var retainedFiles: [URL: Int] = [:]
    private var pendingDeletes: Set<URL> = []

    init(maxDims: Int = 256, maxEntries: Int = 32, maxBytes: Int = 48 * 1024 * 1024) {
        self.maxDims = maxDims
        self.maxEntries = maxEntries
        self.maxBytes = maxBytes
    }

    static func key(serverURL: String, source: String, localPath: Bool = false, variant: Variant = .full) -> String {
        let origin = (try? RenURLHelper.httpOrigin(from: serverURL).absoluteString) ?? serverURL
        return "\(variant.rawValue)\0\(localPath ? "path" : "url")\0\(origin)\0\(source)"
    }

    static func fittedHeight(imageWidth: Int, imageHeight: Int, columnWidth: CGFloat) -> CGFloat {
        guard imageWidth > 0, imageHeight > 0, columnWidth > 0 else {
            return min(360, max(1, columnWidth) * 0.5625)
        }
        let naturalWidth = CGFloat(imageWidth)
        let naturalHeight = CGFloat(imageHeight)
        let targetWidth = min(columnWidth, naturalWidth)
        return max(44, min(480, ceil(targetWidth * naturalHeight / naturalWidth)))
    }

    func cachedHeight(serverURL: String, source: String, width: CGFloat) -> CGFloat? {
        let cacheKey = Self.key(serverURL: serverURL, source: source)
        guard let size = dims[cacheKey] else { return nil }
        dimsOrder.removeAll { $0 == cacheKey }
        dimsOrder.append(cacheKey)
        return Self.fittedHeight(imageWidth: size.width, imageHeight: size.height, columnWidth: width)
    }

    func storeDims(serverURL: String, source: String, width: Int, height: Int) {
        guard width > 0, height > 0 else { return }
        let cacheKey = Self.key(serverURL: serverURL, source: source)
        dims[cacheKey] = (width, height)
        dimsOrder.removeAll { $0 == cacheKey }
        dimsOrder.append(cacheKey)
        while dimsOrder.count > maxDims {
            dims.removeValue(forKey: dimsOrder.removeFirst())
        }
    }

    func retainFile(_ url: URL) {
        guard url.isFileURL else { return }
        retainedFiles[url, default: 0] += 1
    }

    func releaseFile(_ url: URL) {
        guard url.isFileURL, let count = retainedFiles[url] else { return }
        if count > 1 {
            retainedFiles[url] = count - 1
            return
        }
        retainedFiles.removeValue(forKey: url)
        if pendingDeletes.remove(url) != nil {
            try? FileManager.default.removeItem(at: url)
        }
    }

    func peekEntry(serverURL: String, source: String, localPath: Bool = false, variant: Variant = .full) -> CachedEntry? {
        entries[Self.key(serverURL: serverURL, source: source, localPath: localPath, variant: variant)]
    }

    func entry(serverURL: String, source: String, localPath: Bool = false, variant: Variant = .full) -> CachedEntry? {
        let cacheKey = Self.key(serverURL: serverURL, source: source, localPath: localPath, variant: variant)
        guard let existing = entries[cacheKey] else { return nil }
        if existing.url.isFileURL && !FileManager.default.fileExists(atPath: existing.url.path) {
            removeEntry(forKey: cacheKey)
            return nil
        }
        entryOrder.removeAll { $0 == cacheKey }
        entryOrder.append(cacheKey)
        return existing
    }

    func store(serverURL: String, source: String, url: URL, image: CGImage?,
               localPath: Bool = false, variant: Variant = .full) {
        let cacheKey = Self.key(serverURL: serverURL, source: source, localPath: localPath, variant: variant)
        if variant == .full && !localPath, let image, image.width > 0, image.height > 0 {
            storeDims(serverURL: serverURL, source: source, width: image.width, height: image.height)
        }
        let imageBytes = image.map { $0.bytesPerRow * $0.height } ?? 0
        let fileBytes = url.isFileURL ? ((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) : 0
        let cost = imageBytes + fileBytes
        if cost > maxBytes {
            removeEntry(forKey: cacheKey)
            if url.isFileURL { scheduleDelete(url) }
            return
        }
        if let previous = entries[cacheKey] {
            totalBytes -= previous.cost
            if previous.url.isFileURL && previous.url != url {
                scheduleDelete(previous.url)
            }
        }
        entries[cacheKey] = CachedEntry(url: url, image: image, cost: cost)
        totalBytes += cost
        entryOrder.removeAll { $0 == cacheKey }
        entryOrder.append(cacheKey)
        while entryOrder.count > maxEntries || totalBytes > maxBytes {
            removeEntry(forKey: entryOrder.removeFirst())
        }
    }

    func clear() {
        for entry in entries.values where entry.url.isFileURL {
            scheduleDelete(entry.url)
        }
        entries.removeAll()
        entryOrder.removeAll()
        totalBytes = 0
        dims.removeAll()
        dimsOrder.removeAll()
    }

    private func removeEntry(forKey key: String) {
        entryOrder.removeAll { $0 == key }
        guard let removed = entries.removeValue(forKey: key) else { return }
        totalBytes -= removed.cost
        if removed.url.isFileURL {
            scheduleDelete(removed.url)
        }
    }

    private func scheduleDelete(_ url: URL) {
        if retainedFiles[url, default: 0] > 0 {
            pendingDeletes.insert(url)
        } else {
            pendingDeletes.remove(url)
            try? FileManager.default.removeItem(at: url)
        }
    }
}

enum MediaDecoder {
    @concurrent static func decodeThumbnail(from file: URL, maxPixelSize: Int,
                                            persistFile: Bool) async throws -> (URL?, CGImage) {
        defer { try? FileManager.default.removeItem(at: file) }
        try Task.checkCancellation()
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let type = CGImageSourceGetType(source) as String?,
              let ext = UTType(type)?.preferredFilenameExtension,
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
              ] as CFDictionary) else { throw URLError(.cannotDecodeContentData) }
        try Task.checkCancellation()
        guard persistFile else { return (nil, thumbnail) }
        let saved = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            .appendingPathExtension(ext)
        try FileManager.default.moveItem(at: file, to: saved)
        return (saved, thumbnail)
    }
}

@MainActor
private final class MediaFileLease {
    private var file: URL?
    private var preview: URL?

    func setFile(_ next: URL?) { update(&file, to: next) }
    func setPreview(_ next: URL?) { update(&preview, to: next) }

    private func update(_ slot: inout URL?, to next: URL?) {
        guard slot != next else { return }
        if let next { TimelineMediaCache.shared.retainFile(next) }
        if let previous = slot { TimelineMediaCache.shared.releaseFile(previous) }
        slot = next
    }

    deinit {
        let urls = [file, preview].compactMap { $0 }
        guard !urls.isEmpty else { return }
        Task { @MainActor in
            for url in urls { TimelineMediaCache.shared.releaseFile(url) }
        }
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
        case ready(String, URL, CGImage?)
        case failed(String)
    }

    private struct MeasureKey: Equatable {
        let key: String
        let width: CGFloat
        let imageWidth: Int
        let imageHeight: Int
    }

    @State private var phase = Phase.loading
    @State private var preview: URL?
    @State private var playing = false
    @State private var lease = MediaFileLease()

    private var cacheKey: String {
        TimelineMediaCache.key(serverURL: serverURL, source: media.source, localPath: media.localPath)
    }

    private var resolvedPhase: Phase {
        if case .ready(let key, _, _) = phase, key == cacheKey { return phase }
        if let cached = TimelineMediaCache.shared.peekEntry(serverURL: serverURL, source: media.source,
                                                            localPath: media.localPath) {
            return .ready(cacheKey, cached.url, cached.image)
        }
        if case .failed(let key) = phase, key == cacheKey { return phase }
        return .loading
    }

    private var loaded: URL? {
        if case .ready(_, let url, _) = resolvedPhase { return url }
        return nil
    }

    private var image: CGImage? {
        if case .ready(_, _, let image) = resolvedPhase { return image }
        return nil
    }

    private var measureKey: MeasureKey? {
        guard let image, image.width > 0, image.height > 0 else { return nil }
        return MeasureKey(key: cacheKey, width: width, imageWidth: image.width, imageHeight: image.height)
    }

    var body: some View {
        Button {
            if media.video {
                playing = true
            } else if let current = TimelineMediaCache.shared.entry(serverURL: serverURL, source: media.source,
                                                                    localPath: media.localPath)?.url {
                preview = current
            } else if let loaded, FileManager.default.fileExists(atPath: loaded.path) {
                preview = loaded
            } else {
                Task { await load(openPreview: true) }
            }
        } label: {
            ZStack {
                if let image {
                    Image(decorative: image, scale: 1).resizable().scaledToFit()
                } else if case .failed = resolvedPhase {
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
        .task(id: cacheKey) { await load() }
        .onChange(of: measureKey, initial: true) { _, next in
            guard let next else { return }
            resize(TimelineMediaCache.fittedHeight(imageWidth: next.imageWidth, imageHeight: next.imageHeight,
                                                   columnWidth: next.width))
        }
        .onChange(of: loaded, initial: true) { _, next in
            lease.setFile(next)
        }
        .onChange(of: preview) { _, next in
            lease.setPreview(next)
        }
        .onDisappear {
            lease.setFile(nil)
            if preview == nil { lease.setPreview(nil) }
        }
    }

    private func load(openPreview: Bool = false) async {
        let key = cacheKey
        if let cached = TimelineMediaCache.shared.entry(serverURL: serverURL, source: media.source,
                                                        localPath: media.localPath) {
            phase = .ready(key, cached.url, cached.image)
            if openPreview && !media.video { preview = cached.url }
            return
        }
        phase = .loading
        do {
            let url = try media.url(serverURL: serverURL)
            if media.video {
                phase = .ready(key, url, nil)
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 1440, height: 1440)
                let poster = try? await generator.image(at: .zero).image
                try Task.checkCancellation()
                if let poster {
                    TimelineMediaCache.shared.store(serverURL: serverURL, source: media.source, url: url, image: poster,
                                                    localPath: media.localPath)
                }
                phase = .ready(key, url, poster)
            } else {
                let file = try await RenResourceLoader.download(URLRequest(url: url))
                let (saved, thumbnail) = try await MediaDecoder.decodeThumbnail(
                    from: file, maxPixelSize: 1600, persistFile: true
                )
                guard let saved else { throw URLError(.cannotDecodeContentData) }
                if Task.isCancelled {
                    try? FileManager.default.removeItem(at: saved)
                    return
                }
                lease.setFile(saved)
                TimelineMediaCache.shared.store(serverURL: serverURL, source: media.source, url: saved,
                                                image: thumbnail, localPath: media.localPath)
                phase = .ready(key, saved, thumbnail)
                if openPreview {
                    lease.setPreview(saved)
                    preview = saved
                }
            }
        } catch {
            if !Task.isCancelled && loaded == nil { phase = .failed(key) }
        }
    }
}

struct UserMediaTile: View {
    let media: TimelineMedia
    let serverURL: String
    @Environment(\.renPalette) private var palette

    private enum Phase {
        case loading
        case ready(String, URL, CGImage?)
        case failed(String)
    }

    @State private var phase = Phase.loading
    @State private var preview: URL?
    @State private var playing = false
    @State private var openingPreview = false
    @State private var previewFailed = false
    @State private var previewTask: Task<Void, Never>?
    @State private var lease = MediaFileLease()

    private var cacheKey: String {
        TimelineMediaCache.key(serverURL: serverURL, source: media.source, localPath: media.localPath,
                               variant: .thumbnail)
    }

    private var resolvedPhase: Phase {
        if case .ready(let key, _, _) = phase, key == cacheKey { return phase }
        if let cached = TimelineMediaCache.shared.peekEntry(serverURL: serverURL, source: media.source,
                                                            localPath: media.localPath, variant: .thumbnail)
            ?? TimelineMediaCache.shared.peekEntry(serverURL: serverURL, source: media.source,
                                                   localPath: media.localPath, variant: .full) {
            return .ready(cacheKey, cached.url, cached.image)
        }
        if case .failed(let key) = phase, key == cacheKey { return phase }
        return .loading
    }

    private var loaded: URL? {
        if case .ready(_, let url, _) = resolvedPhase { return url }
        return nil
    }

    private var image: CGImage? {
        if case .ready(_, _, let image) = resolvedPhase { return image }
        return nil
    }

    var body: some View {
        Button {
            if media.video {
                playing = true
            } else if let current = TimelineMediaCache.shared.entry(serverURL: serverURL, source: media.source,
                                                                    localPath: media.localPath, variant: .full)?.url {
                lease.setPreview(current)
                preview = current
            } else {
                previewTask?.cancel()
                previewTask = Task { await openImagePreview() }
            }
        } label: {
            ZStack {
                if let image {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .scaledToFill()
                } else if case .failed = resolvedPhase {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.caption)
                        .foregroundStyle(palette.textMuted)
                } else if loaded == nil {
                    ProgressView().controlSize(.mini)
                }
                if media.video && loaded != nil {
                    Image(systemName: "play.fill")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(palette.textPrimary)
                        .frame(width: 24, height: 24)
                        .background(palette.bgRaised.opacity(0.86), in: Circle())
                }
                if openingPreview {
                    ProgressView().controlSize(.small)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(palette.bgCanvas.opacity(0.5))
                } else if previewFailed {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(palette.warn)
                        .frame(width: 24, height: 24)
                        .background(palette.bgCanvas.opacity(0.78), in: Circle())
                }
            }
            .frame(width: 56, height: 56)
            .background(palette.bgRaised)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(palette.textPrimary.opacity(0.16)))
        }
        .buttonStyle(.plain)
        .disabled((media.video && loaded == nil) || openingPreview)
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
        .task(id: cacheKey) { await loadThumbnail() }
        .onChange(of: cacheKey) {
            previewTask?.cancel()
            previewTask = nil
            previewFailed = false
        }
        .onChange(of: preview) { _, next in
            lease.setPreview(next)
        }
        .onDisappear {
            previewTask?.cancel()
            previewTask = nil
            if preview == nil { lease.setPreview(nil) }
        }
    }

    private func loadThumbnail() async {
        let key = cacheKey
        if let cached = TimelineMediaCache.shared.entry(serverURL: serverURL, source: media.source,
                                                        localPath: media.localPath, variant: .thumbnail)
            ?? TimelineMediaCache.shared.entry(serverURL: serverURL, source: media.source,
                                               localPath: media.localPath, variant: .full) {
            phase = .ready(key, cached.url, cached.image)
            return
        }
        phase = .loading
        do {
            let url = try media.url(serverURL: serverURL)
            if media.video {
                phase = .ready(key, url, nil)
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 240, height: 240)
                let poster = try? await generator.image(at: .zero).image
                try Task.checkCancellation()
                if let poster {
                    TimelineMediaCache.shared.store(serverURL: serverURL, source: media.source, url: url,
                                                    image: poster, localPath: media.localPath, variant: .thumbnail)
                }
                phase = .ready(key, url, poster)
            } else {
                let file = try await RenResourceLoader.download(URLRequest(url: url))
                let (_, thumbnail) = try await MediaDecoder.decodeThumbnail(
                    from: file, maxPixelSize: 240, persistFile: false
                )
                try Task.checkCancellation()
                TimelineMediaCache.shared.store(serverURL: serverURL, source: media.source, url: url,
                                                image: thumbnail, localPath: media.localPath, variant: .thumbnail)
                phase = .ready(key, url, thumbnail)
            }
        } catch {
            if !Task.isCancelled && loaded == nil { phase = .failed(key) }
        }
    }

    private func openImagePreview() async {
        guard !openingPreview else { return }
        let key = cacheKey
        openingPreview = true
        previewFailed = false
        defer { openingPreview = false }
        do {
            let url = try media.url(serverURL: serverURL)
            let file = try await RenResourceLoader.download(URLRequest(url: url))
            let (saved, thumbnail) = try await MediaDecoder.decodeThumbnail(
                from: file, maxPixelSize: 1600, persistFile: true
            )
            guard let saved else {
                if !Task.isCancelled && cacheKey == key { previewFailed = true }
                return
            }
            if Task.isCancelled || cacheKey != key {
                try? FileManager.default.removeItem(at: saved)
                return
            }
            lease.setPreview(saved)
            TimelineMediaCache.shared.store(serverURL: serverURL, source: media.source, url: saved,
                                            image: thumbnail, localPath: media.localPath, variant: .full)
            preview = saved
        } catch {
            if !Task.isCancelled && cacheKey == key { previewFailed = true }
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

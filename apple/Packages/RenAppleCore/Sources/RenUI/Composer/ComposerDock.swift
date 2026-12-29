import PhotosUI
import RenDesign
import RenProtocol
import RenState
import SwiftUI
import UniformTypeIdentifiers

struct ComposerDock: View {
    @Bindable var composer: ComposerStore
    let connection: ConnectionStore
    @Environment(\.renPalette) private var palette
    @State private var providers: [ProvidersSnapshot.Entry] = []
    @State private var pickingFile = false
    @State private var pickingPhoto = false
    @State private var photo: PhotosPickerItem?
    @State private var fileInfo: UploadedFile?
    @State private var stopping = false
    @State private var activity: Activity?
    @State private var failure: String?

    private enum Activity: String {
        case send = "send the message"
        case upload = "upload the file"
        case setting = "change the settings"
        case unlock = "unlock the connection"
    }

    private var working: Bool {
        guard let agent = composer.settings else { return false }
        return agent.activeTurn != nil || agent.status == "running" || agent.status == "initializing"
    }

    private var canSend: Bool { composer.canSend && activity == nil && !stopping }

    var body: some View {
        let target = composer.settings?.id
        let client = connection.client
        return VStack(spacing: 10) {
            if let failure {
                HStack {
                    RenCallout(failure, tone: .error)
                    RenButton("Dismiss", icon: .dismiss) { self.failure = nil }
                }
            }
            if connection.readOnly && connection.isConnected {
                HStack {
                    Label("Read-Only", systemImage: "lock.fill").font(RenTypography.button)
                    Spacer()
                    if activity == .unlock { ProgressView() }
                    RenButton("Unlock", style: .secondary) {
                        perform(.unlock) { try await connection.unlock() }
                    }
                    .disabled(activity != nil)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .background(palette.bgRaised, in: RoundedRectangle(cornerRadius: 16))
            }
            if let prompt = composer.activePrompt {
                PermissionPromptCard(prompt: prompt, composer: composer)
                    .id(prompt.request.id)
                    .disabled(composer.isComposerLocked)
            }
            if let agent = composer.settings {
                RenGlassDock {
                    attachments
                    ComposerEditor(text: $composer.draft.text, send: send)
                        .padding(.horizontal, 6)
                        .padding(.top, 4)
                    controls(agent)
                }
                .disabled(composer.isComposerLocked)
                .task(id: connection.epoch) {
                    do {
                        let snapshot = try await connection.client.getProvidersSnapshot(cwd: agent.cwd)
                        try Task.checkCancellation()
                        providers = snapshot.entries.filter { $0.enabled != false }
                    } catch {
                        if !Task.isCancelled && connection.isConnected { failure = "Couldn’t load harnesses." }
                    }
                }
            }
        }
        .frame(maxWidth: RenLayout.readingColumnMaxWidth)
        .foregroundStyle(palette.textPrimary)
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.item]) { result in
            perform(.upload) {
                let url = try result.get()
                let bytes = try await Self.read(url)
                let type = UTType(filenameExtension: url.pathExtension) ?? .data
                try await upload(bytes, to: target, on: client, name: url.lastPathComponent, type: type)
            }
        }
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) {
            guard let photo else { return }
            self.photo = nil
            perform(.upload) {
                guard let bytes = try await photo.loadTransferable(type: Data.self) else {
                    throw DaemonClientError.invalidMessage
                }
                let type = photo.supportedContentTypes.first ?? .image
                try await upload(bytes, to: target, on: client, name: "Photo." + (type.preferredFilenameExtension ?? "jpg"), type: type)
            }
        }
        .alert("Attachment", isPresented: Binding(
            get: { fileInfo != nil }, set: { if !$0 { fileInfo = nil } }
        ), presenting: fileInfo) { _ in
            Button("Done") {}
        } message: { file in
            Text("\(file.fileName)\n\(file.mimeType)\n\(file.size.formatted(.byteCount(style: .file)))")
        }
    }

    @ViewBuilder private var attachments: some View {
        if !composer.draft.attachments.isEmpty {
            ScrollView(.horizontal) {
                HStack {
                    ForEach(composer.draft.attachments, id: \.id) { file in
                        RenFileChip(file.fileName) {
                            fileInfo = file
                        } remove: {
                            composer.draft.attachments.removeAll { $0.id == file.id }
                        }
                        .frame(maxWidth: 240)
                    }
                }
            }
            .scrollIndicators(.hidden)
        }
    }

    private func controls(_ agent: AgentSnapshot) -> some View {
        HStack(spacing: 4) {
            Menu {
                Button("Photos", systemImage: "photo") { pickingPhoto = true }
                Button("Files", systemImage: "folder") { pickingFile = true }
            } label: {
                RenIcon(.add, size: 16)
                    .frame(width: 36, height: 36)
                    .background(palette.bgControl, in: Circle())
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Attach")
            .disabled(activity != nil)
            ComposerPickers(agent: agent, providers: providers, pending: composer.pendingHarness) { provider in
                perform(.setting) { try await composer.switchHarness(to: provider) }
            } set: { setting in
                perform(.setting) { try await composer.set(setting) }
            }
            .disabled(activity != nil || composer.pendingHarness != nil)
            Spacer(minLength: 0)
            if stopping || (activity != nil && activity != .unlock) {
                ProgressView().controlSize(.small)
            }
            if working {
                Menu {
                    Picker("Delivery", selection: $composer.draft.delivery) {
                        Text("Steer").tag(ComposerDraft.Delivery.steer)
                        Text("Queue").tag(ComposerDraft.Delivery.queue)
                    }
                } label: {
                    DockChoice(title: composer.draft.delivery == .steer ? "Steer" : "Queue")
                }
                .fixedSize()
                RenButton("Stop", icon: .stop, haptic: .confirm) {
                    stopping = true
                    Task {
                        defer { stopping = false }
                        guard composer.settings?.id == agent.id else { return }
                        do { try await composer.stop() }
                        catch { failure = "Couldn’t stop the turn." }
                    }
                }
                .disabled(stopping)
            }
            RenButton("Send", icon: .send, style: .primary, action: send)
                .disabled(!canSend)
        }
        .menuStyle(.button).buttonStyle(.plain)
        .menuIndicator(.hidden)
        .foregroundStyle(palette.textSecondary)
    }

    private func send() {
        guard canSend else { return }
        RenHaptics.commit.play()
        perform(.send) { try await composer.send(working ? composer.draft.delivery : .steer) }
    }

    private func perform(_ action: Activity, operation: @escaping @MainActor () async throws -> Void) {
        guard activity == nil else { return }
        let id = composer.settings?.id
        let client = connection.client
        failure = nil
        activity = action
        Task {
            defer { activity = nil }
            guard connection.client === client, composer.settings?.id == id else { return }
            do { try await operation() }
            catch { failure = "Couldn’t \(action.rawValue)." }
        }
    }

    @concurrent private static func read(_ url: URL) async throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
        guard let size, size <= 50 * 1024 * 1024 else { throw DaemonClientError.invalidMessage }
        return try Data(contentsOf: url)
    }

    private func upload(_ data: Data, to id: AgentId?, on client: DaemonClient, name: String, type: UTType) async throws {
        guard let id, composer.settings?.id == id, client === connection.client, !composer.isComposerLocked else { return }
        let file = try await client.uploadFile(data, fileName: name, mimeType: type.preferredMIMEType ?? "application/octet-stream")
        guard client === connection.client, composer.settings?.id == id else { return }
        composer.draft.attachments.append(file)
    }
}

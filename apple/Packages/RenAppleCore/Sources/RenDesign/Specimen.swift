import SwiftUI

struct RenDesignSpecimenView: View {
    @Environment(\.renPalette) private var palette
    @State private var expanded = false

    var body: some View {
        HStack(spacing: 0) {
            sidebar.frame(width: 244)
            stage(compact: false)
            palette.bgShell.frame(width: 16)
            stage(compact: true).frame(width: 360)
        }
        .foregroundStyle(palette.textPrimary)
        .font(RenTypography.body)
        .environment(\.colorScheme, .dark)
    }

    private var sidebar: some View {
        RenSidebar(windowed: false) {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text("ren").font(RenTypography.title)
                    Spacer()
                    RenButton("New thread", icon: .add) {}
                }
                .padding(.leading, 16)
                .padding(.trailing, 4)
                .padding(.top, 12)
                HStack {
                    RenIcon(.search)
                    Text("Search threads…")
                    Spacer()
                }
                .foregroundStyle(palette.textPlaceholder)
                .font(RenTypography.chrome)
                .padding(12)
                .background(palette.bgControl, in: RoundedRectangle(cornerRadius: 10))
                .padding(12)
                section("Pinned")
                thread("Apple P1", .working, "Working", selected: true)
                thread("Auth flow", .needsInput, "Needs input")
                section("Inbox")
                thread("PTY resize", .finished, "Finished")
                thread("Notes", .idle, "Idle")
                Spacer()
                section("Harnesses")
                thread("Claude Code", .waiting, "Waiting", brand: .claude)
                thread("Codex", .working, "Working", brand: .codex)
                thread("Gemini", .idle, "Idle", brand: .gemini)
            }
            .padding(.bottom, 16)
        }
    }

    private func section(_ title: String) -> some View {
        Text(title)
            .font(RenTypography.button)
            .foregroundStyle(palette.textMuted)
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 8)
    }

    private func thread(_ title: String, _ state: RenStatusGlyph.State, _ label: String,
                        selected: Bool = false, brand: RenIcon.Brand? = nil) -> some View {
        RenRow(selected: selected, action: {}) {
            HStack(spacing: 8) {
                RenStatusGlyph(state, label: label, brand: brand)
                Text(title)
            }
        } actions: {
            RenButton("Thread actions", icon: .more) {}
        }
    }

    private func stage(compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Spacer(minLength: 20)
                Text(compact ? "Check the scroll anchor." : "Keep all composer actions inside one unified glass dock.")
                    .lineSpacing(4)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .background(palette.bgUserBubble, in: RoundedRectangle(cornerRadius: RenLayout.bubbleCornerRadius))
            }
            RenDisclosure(expanded: $expanded) {
                RenStatusGlyph(.finished, label: "Finished")
                Text(compact ? "2 steps" : "3 steps, swift test")
            } content: {
                Text("Tests passed").font(RenTypography.chrome)
            }
            Text(compact ? "The top controls float above the thread. The dock takes the full column width."
                 : "The composer follows the 640 pt reading column. Attachments, model choices and send stay inside the dock.")
                .lineSpacing(5)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 0) {
                Text("let ").foregroundStyle(palette.accent)
                Text(compact ? "inset = " : "dockWidth: CGFloat = ")
                Text(compact ? "16" : "640").foregroundStyle(palette.warn)
            }
            .font(RenTypography.chrome.monospaced())
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.bgSurface, in: RoundedRectangle(cornerRadius: 10))
            .padding(.vertical, 16)
            if compact {
                RenFileChip("Sources/RenDesign/Surfaces.swift", open: {}, remove: {})
                    .frame(maxWidth: 252)
                RenCallout("Couldn’t open the attachment.", tone: .error, style: .banner)
                    .padding(.top, 16)
            } else {
                RenGroupCard {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Changes").font(RenTypography.button)
                        RenFileChip("Surfaces.swift", open: {}, remove: {})
                        RenCallout("Review the changes before committing.", tone: .warning)
                        HStack(spacing: 8) {
                            RenButton("Review changes", style: .primary) {}
                            RenButton("Open files", style: .secondary) {}
                            RenButton("Later") {}
                            Spacer()
                            RenArmedButton("Discard", confirmTitle: "Confirm discard") {}
                        }
                    }
                    .padding(16)
                }
            }
            Spacer(minLength: 24)
            composer(compact: compact)
        }
        .frame(maxWidth: RenLayout.readingColumnMaxWidth)
        .padding(.horizontal, compact ? 12 : 32)
        .padding(.top, 88)
        .padding(.bottom, 20)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .top) {
            RenProgressiveTopFade().frame(height: 84)
            HStack(spacing: 8) {
                if compact {
                    RenGlassPill { RenIcon(.back) }
                    RenGlassPill { Text("Apple P1").frame(maxWidth: .infinity) }
                    RenGlassPill { RenIcon(.more) }
                } else {
                    RenGlassPill { Text("Apple P1") }
                    Spacer()
                    RenJoinedGlassPill {
                        RenButton("Terminal") {}
                    } trailing: {
                        RenButton("Files") {}
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
        }
        .background(palette.bgCanvas)
    }

    private func composer(compact: Bool) -> some View {
        RenGlassDock {
            Text("Reply to thread…")
                .foregroundStyle(palette.textPlaceholder)
                .padding(.horizontal, 6)
                .padding(.top, 4)
            HStack(spacing: 4) {
                RenButton("Attach", icon: .add) {}
                    .background(Circle().fill(palette.bgControl).frame(width: 36, height: 36))
                ForEach(["Sonnet 4", "High", "Full"], id: \.self) { choice in
                    Text(choice)
                        .font(RenTypography.button)
                        .foregroundStyle(palette.textSecondary)
                        .padding(.horizontal, 10)
                        .frame(minWidth: RenLayout.minTouchTarget, minHeight: 36)
                        .background(palette.bgControl, in: Capsule())
                        .frame(minHeight: RenLayout.minTouchTarget)
                }
                Spacer(minLength: 0)
                if compact {
                    RenButton("Stop", icon: .stop, haptic: .confirm) {}
                } else {
                    RenButton("Send", icon: .send, style: .primary, haptic: .commit) {}
                }
            }
        }
    }
}

import { describe, expect, it } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  classifyManualCheckResult,
  dismissNoticeInState,
  evaluateBundleUpdate,
  formatAboutVersion,
  formatBuildTimestampTitle,
  formatBuildTooltip,
  formatManualCheckError,
  hasReleaseUpdate,
  INITIAL_DISMISSED,
  isNativeChannelBusy,
  isNoticeDismissed,
  READY_DISMISS_FALLBACK,
  readBundleChannelError,
  readNativeChannelError,
  reduceBundleChannel,
  reduceNativeChannel,
  reduceReleaseChannel,
  resolveActiveNotices,
  resolveNativeAutoCheckTarget,
  resolveNativeAvailableVersion,
  resolveNativeVersion,
  resolveOfferKey,
  sidebarUpdateSpec,
  updateDotTone,
  type AppUpdateNotice,
  type BundleChannelEvent,
  type BundleChannelState,
  type DismissedUpdates,
  type NativeChannelEvent,
  type NativeChannelState,
  type ReleaseChannelEvent,
  type ReleaseChannelState,
} from "./appUpdateState";
import type { BundleManifest } from "./bundleManifest";
import {
  CHANGELOG_URL,
  changelogUrlForVersion,
  formatReleaseDate,
  inlineNodesToPlainText,
  markWhatsNewSeen,
  needsTitleSeparatorSpace,
  parseChangelogSections,
  parseReleaseDate,
  parseReleaseSectionBody,
  resolvePostUpdateRelease,
  safeExternalHref,
  tokenizeInlineMarkdown,
  WHATS_NEW_SEEN_VERSION_KEY,
  type ChangelogInlineNode,
  type ReleaseMetadata,
} from "./changelog";
import type { NativeShell, NativeUpdateStatus } from "./platform";
import { isNewerVersion, readReleaseVersion, type ReleaseCheck } from "./releaseCheck";

const BUNDLE_SEEDS = Array.from({ length: 40 }, (_, i) => 0x9100_0001 + i * 7919);
const RELEASE_SEEDS = Array.from({ length: 40 }, (_, i) => 0x9200_0001 + i * 6271);
const NATIVE_SEEDS = Array.from({ length: 45 }, (_, i) => 0x9300_0001 + i * 5381);
const DISMISS_SEEDS = Array.from({ length: 30 }, (_, i) => 0x9400_0001 + i * 4999);
const CHANGELOG_SEEDS = Array.from({ length: 40 }, (_, i) => 0x9500_0001 + i * 4219);
const DATE_URL_SEEDS = Array.from({ length: 40 }, (_, i) => 0x9600_0001 + i * 3571);

const VERSIONS = [
  "0.0.1",
  "0.1.0",
  "0.2.0",
  "0.2.1",
  "0.10.0",
  "1.0.0",
  "2.5.12",
  "",
  "  ",
  "v0.3.0",
  "0.2.0-beta.1",
  "bad",
] as const;

const ADVERSARIAL_VERSIONS: readonly (string | null)[] = [
  null,
  "",
  "   ",
  "0.0.0",
  "0.2.0",
  "v0.2.0",
  "V1.2.3",
  "  v10.20.30  ",
  "01.2.3",
  "1.02.3",
  "1.2.3-rc.1",
  "1.2.3+build.1",
  "../etc/passwd",
  "0.2.0/../../evil",
  "0.2.0?foo=bar",
  "0.2.0#injected",
  "0.2.0 javascript:alert(1)",
  "0.2.0\n#v9.9.9",
  "0.2.0\r\n",
  "0.2.0\0",
  "v 0.2.0",
  "https://evil.example/0.2.0",
  "__proto__",
  "constructor",
  `${"9".repeat(60)}.0.0`,
];

const SHELLS: readonly (NativeShell | null)[] = [
  null,
  { platform: "ios", home: "tauri://localhost", nativeApi: 1, appVersion: "0.1.0" },
  { platform: "ios", home: "tauri://localhost", nativeApi: 3, appVersion: "0.2.0" },
  { platform: "macos", home: "tauri://localhost", nativeApi: 1, appVersion: "0.1.0" },
  {
    platform: "macos",
    home: "tauri://localhost",
    nativeApi: 2,
    appVersion: "0.2.0",
    commands: ["native_update_status", "check_native_update", "relaunch_app"],
  },
];

const EXPECTED_CHANGELOG_URL = new URL(CHANGELOG_URL);
const VALID_CHANGELOG_HASH_RE = /^#v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function assertInvariant(condition: boolean, context: string, detail: string): asserts condition {
  if (!condition) {
    throw new Error(`updatesAndChangelog fuzz invariant failed (${context}): ${detail}`);
  }
}

function withContext<T>(context: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes(context)) throw err;
    throw new Error(`updatesAndChangelog fuzz threw (${context}): ${msg}`, { cause: err });
  }
}

function formatNativeStatus(status: NativeUpdateStatus): string {
  if (status.status === "ready" || status.status === "installing") {
    return `${status.status}:${JSON.stringify(status.version)}`;
  }
  if (status.status === "error") {
    return `error:${status.code ?? "none"}:${JSON.stringify(status.message)}`;
  }
  return status.status;
}

function makeManifest(rng: SeededPrng): BundleManifest {
  return {
    bundleId: rng.pick(["b-cur", "b-1", "b-2", "b-3", "b-4"]),
    builtAt: rng.pick(["2026-12-24T10:00:00.000Z", "", "not-a-date"]),
    minNativeApi: rng.pick([1, 2, 3, 5, 0, -1, Number.NaN]),
    appVersion: rng.pick(VERSIONS),
  };
}

function makeNativeStatus(rng: SeededPrng): NativeUpdateStatus {
  const kind = rng.int(5);
  if (kind === 0) return { status: "idle" };
  if (kind === 1) return { status: "checking" };
  if (kind === 2) return { status: "installing", version: rng.pick(VERSIONS) };
  if (kind === 3) return { status: "ready", version: rng.pick(VERSIONS) };
  const code = rng.bool(0.25)
    ? undefined
    : rng.pick(["updater_unavailable", "check_failed", "install_failed"] as const);
  return {
    status: "error",
    message: rng.pick(["", "   ", "offline", "Signature failed", "TLS error"]),
    ...(code ? { code } : {}),
  };
}

function assertValidBundleState(state: BundleChannelState, ctx: string): void {
  const err = readBundleChannelError(state);
  switch (state.kind) {
    case "idle":
      assertInvariant(err === null, ctx, `idle bundle state had error=${JSON.stringify(err)}`);
      return;
    case "up-to-date":
      assertInvariant(
        typeof state.hostManifest.bundleId === "string" && err === null,
        ctx,
        `invalid up-to-date bundle state`,
      );
      return;
    case "update-ready":
    case "native-update-required":
      assertInvariant(
        typeof state.hostManifest.bundleId === "string" &&
          (state.checkError === null || typeof state.checkError === "string") &&
          err === state.checkError,
        ctx,
        `invalid offered bundle state`,
      );
      return;
    case "error":
      assertInvariant(
        typeof state.error === "string" && err === state.error,
        ctx,
        `invalid error bundle state`,
      );
      return;
    default: {
      const unexpected: never = state;
      assertInvariant(false, ctx, `unknown bundle state ${String(unexpected)}`);
    }
  }
}

function assertValidReleaseState(state: ReleaseChannelState, ctx: string): void {
  assertInvariant(
    state.kind === "idle" || state.kind === "loaded" || state.kind === "error",
    ctx,
    `unknown release kind ${String((state as { kind: unknown }).kind)}`,
  );
  if (state.kind === "idle") {
    assertInvariant(state.latestVersion === null, ctx, `idle release had non-null latestVersion`);
  } else {
    assertInvariant(
      state.latestVersion === null || typeof state.latestVersion === "string",
      ctx,
      `invalid release latestVersion`,
    );
  }
}

function assertValidNativeState(state: NativeChannelState, ctx: string): void {
  const err = readNativeChannelError(state);
  const busy = isNativeChannelBusy(state);
  assertInvariant(typeof busy === "boolean", ctx, `isNativeChannelBusy not boolean`);
  switch (state.kind) {
    case "idle":
      assertInvariant(
        (state.noticeError === null || typeof state.noticeError === "string") &&
          err === state.noticeError,
        ctx,
        `invalid idle native state`,
      );
      return;
    case "checking":
      assertInvariant(
        typeof state.automatic === "boolean" && err === null && busy,
        ctx,
        `invalid checking native state`,
      );
      return;
    case "installing":
      assertInvariant(err === null && busy, ctx, `invalid installing native state`);
      return;
    case "error":
      assertInvariant(
        typeof state.message === "string" && err === state.message,
        ctx,
        `invalid error native state`,
      );
      return;
    default: {
      const unexpected: never = state;
      assertInvariant(false, ctx, `unknown native state ${String(unexpected)}`);
    }
  }
}

function assertValidInlineNodes(
  nodes: readonly ChangelogInlineNode[],
  insideLink: boolean,
  ctx: string,
): void {
  for (const node of nodes) {
    if (node.kind === "text" || node.kind === "code") {
      assertInvariant(typeof node.text === "string", ctx, `non-string inline text`);
    } else if (node.kind === "strong") {
      assertValidInlineNodes(node.children, insideLink, ctx);
    } else if (node.kind === "link") {
      assertInvariant(!insideLink, ctx, `nested link node emitted`);
      const parsed = new URL(node.href);
      assertInvariant(
        parsed.protocol === "https:" || parsed.protocol === "http:",
        ctx,
        `unsafe link protocol ${parsed.protocol}`,
      );
      assertValidInlineNodes(node.children, true, ctx);
    } else {
      assertInvariant(false, ctx, `unknown inline node kind`);
    }
  }
}

function makeAdversarialMarkdown(rng: SeededPrng): string {
  const pieces = [
    "# Changelog",
    "## [Unreleased]",
    "## [0.2.0] - 2026-12-24",
    "## [0.1.0] - 2026-02-30",
    "## [unclosed",
    "## [] - 2026-12-24",
    "### Added",
    "### Fixed",
    "### Empty",
    "#### Deep",
    "- **Title:** item with `code` and [ok](https://renhq.dev/docs)",
    "- **Bad link:** [click](javascript:alert(1)) and [data](data:text/html,hi)",
    "- **Nested:** [**bold** `c`](https://example.com/a?x=1#y)",
    "  continued line",
    "```markdown",
    "```",
    "~~~",
    "> quote",
    "[0.2.0]: https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0",
    "[0.1.0]: javascript:alert(1)",
    "[broken\nlabel]: https://renhq.dev",
    "[unclosed",
    "`".repeat(1 + rng.int(12)),
    "*".repeat(1 + rng.int(12)),
    "",
  ];
  const lineCount = rng.int(35);
  const lines: string[] = [];
  for (let i = 0; i < lineCount; i++) {
    lines.push(rng.pick(pieces));
  }
  return lines.join(rng.pick(["\n", "\r\n", "\r"]));
}

function makeMemoryStorage(throwOnRead = false, throwOnWrite = false) {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (key: string) => {
        if (throwOnRead) throw new Error("storage read failed");
        return map.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (throwOnWrite) throw new Error("quota exceeded");
        map.set(key, value);
      },
      removeItem: (key: string) => {
        if (throwOnWrite) throw new Error("remove failed");
        map.delete(key);
      },
    },
  };
}

describe("appUpdateState reducers and coordination fuzz", () => {
  it("keeps reduceBundleChannel valid and preserves offered states across errors", async () => {
    let transitions = 0;

    for (const seed of BUNDLE_SEEDS) {
      await runSeeded("bundle-channel", seed, (rng) => {
        let state: BundleChannelState = { kind: "idle" };
        const current: BundleManifest = {
          bundleId: "b-cur",
          builtAt: "2026-12-20T00:00:00.000Z",
          minNativeApi: 1,
          appVersion: "0.1.0",
        };
        const history: string[] = [];

        for (let step = 0; step < 30; step++) {
          const event: BundleChannelEvent = rng.bool(0.55)
            ? {
                type: "manifest",
                current,
                manifest: makeManifest(rng),
                shell: rng.pick(SHELLS),
              }
            : {
                type: "error",
                error: rng.pick(["offline", "HTTP 502", ""]),
                manual: rng.bool(0.5),
              };
          history.push(
            event.type === "manifest"
              ? `manifest(${event.manifest.bundleId},api=${event.manifest.minNativeApi})`
              : `error(${event.manual ? "manual" : "bg"}:${event.error})`,
          );
          const ctx = `seed=${seed} step=${step} history=${history.join(" -> ")}`;
          const next = withContext(ctx, () => reduceBundleChannel(state, event));
          transitions++;
          assertValidBundleState(next, ctx);

          if (event.type === "error" && !event.manual) {
            assertInvariant(next === state, ctx, `background error mutated bundle state`);
          }
          if (
            event.type === "error" &&
            event.manual &&
            (state.kind === "update-ready" || state.kind === "native-update-required")
          ) {
            assertInvariant(
              next.kind === state.kind &&
                next.hostManifest === state.hostManifest &&
                next.checkError === event.error,
              ctx,
              `manual error regressed offered bundle state ${state.kind} -> ${next.kind}`,
            );
          }
          if (event.type === "manifest") {
            const expected = evaluateBundleUpdate(event.current, event.manifest, event.shell);
            assertInvariant(
              next.kind === expected && next.hostManifest === event.manifest,
              ctx,
              `manifest transition expected ${expected}, got ${next.kind}`,
            );
            assertInvariant(
              readBundleChannelError(next) === null,
              ctx,
              `manifest transition did not clear checkError`,
            );
          }
          state = next;
        }
      });
    }

    expect(transitions).toBe(BUNDLE_SEEDS.length * 30);
  });

  it("keeps reduceReleaseChannel valid and never loses version or manual error on background failure", async () => {
    let transitions = 0;

    for (const seed of RELEASE_SEEDS) {
      await runSeeded("release-channel", seed, (rng) => {
        let state: ReleaseChannelState = { kind: "idle", latestVersion: null };
        const history: string[] = [];

        for (let step = 0; step < 30; step++) {
          const event: ReleaseChannelEvent = rng.bool(0.35)
            ? { type: "network-error", manual: rng.bool(0.5) }
            : {
                type: "response",
                manual: rng.bool(0.5),
                release: {
                  latestVersion: rng.bool(0.45) ? null : rng.pick(["0.1.0", "0.2.0", "0.3.0"]),
                  checkedAt: rng.bool(0.2) ? null : step,
                  ...(rng.bool(0.2) ? { disabled: true as const } : {}),
                  ...(rng.bool(0.4) ? { error: rng.pick(["offline", "rate-limit", ""]) } : {}),
                } satisfies ReleaseCheck,
              };
          history.push(
            event.type === "network-error"
              ? `netErr(${event.manual})`
              : `resp(${event.manual},v=${event.release.latestVersion},err=${event.release.error ?? "none"})`,
          );
          const ctx = `seed=${seed} step=${step} history=${history.join(" -> ")}`;
          const next = withContext(ctx, () => reduceReleaseChannel(state, event));
          transitions++;
          assertValidReleaseState(next, ctx);

          if (event.type === "network-error") {
            if (!event.manual) {
              assertInvariant(next === state, ctx, `background network-error mutated state`);
            } else {
              assertInvariant(
                next.kind === "error" && next.latestVersion === state.latestVersion,
                ctx,
                `manual network-error lost latestVersion or error kind`,
              );
            }
          } else if (event.release.error === undefined) {
            assertInvariant(
              next.kind === "loaded" && next.latestVersion === event.release.latestVersion,
              ctx,
              `successful release response did not transition to loaded`,
            );
          } else {
            const expectedVer: string | null = event.release.latestVersion ?? state.latestVersion;
            assertInvariant(
              next.latestVersion === expectedVer,
              ctx,
              `error response dropped latestVersion: expected ${expectedVer}, got ${next.latestVersion}`,
            );
            if (event.manual || state.kind === "error") {
              assertInvariant(
                next.kind === "error",
                ctx,
                `error response failed to preserve/enter error kind`,
              );
            }
          }
          state = next;
        }
      });
    }

    expect(transitions).toBe(RELEASE_SEEDS.length * 30);
  });

  it("keeps reduceNativeChannel valid and protects installing and ready states from stale checks", async () => {
    let transitions = 0;

    for (const seed of NATIVE_SEEDS) {
      await runSeeded("native-channel", seed, (rng) => {
        let state: NativeChannelState = {
          kind: "idle",
          status: { status: "idle" },
          noticeError: null,
        };
        const history: string[] = [];

        for (let step = 0; step < 40; step++) {
          const roll = rng.int(9);
          let event: NativeChannelEvent;
          if (roll === 0) event = { type: "sync", status: makeNativeStatus(rng) };
          else if (roll === 1) event = { type: "start-check", automatic: rng.bool(0.5) };
          else if (roll === 2) event = { type: "end-check" };
          else if (roll === 3) {
            event = {
              type: "apply-check",
              status: makeNativeStatus(rng),
              manual: rng.bool(0.5),
            };
          } else if (roll === 4) event = { type: "start-install" };
          else if (roll === 5) event = { type: "install-status", status: makeNativeStatus(rng) };
          else if (roll === 6) {
            event = {
              type: "finish-install",
              ...(rng.bool(0.5) ? { status: makeNativeStatus(rng) } : {}),
            };
          } else if (roll === 7) {
            event = {
              type: "install-notice",
              message: rng.pick(["No build yet", "Restart failed"]),
              ...(rng.bool(0.5) ? { status: makeNativeStatus(rng) } : {}),
            };
          } else {
            event = {
              type: "install-error",
              message: rng.pick(["Signature failed", "Disk full"]),
              ...(rng.bool(0.5) ? { status: makeNativeStatus(rng) } : {}),
            };
          }

          history.push(
            `${event.type}${
              "status" in event && event.status ? `(${formatNativeStatus(event.status)})` : ""
            }${"manual" in event ? `[${event.manual ? "m" : "bg"}]` : ""}`,
          );
          const ctx = `seed=${seed} step=${step} history=${history.join(" -> ")}`;
          const next = withContext(ctx, () => reduceNativeChannel(state, event));
          transitions++;
          assertValidNativeState(next, ctx);

          if (state.kind === "installing") {
            if (
              event.type === "start-check" ||
              event.type === "end-check" ||
              event.type === "apply-check" ||
              event.type === "start-install"
            ) {
              assertInvariant(
                next === state,
                ctx,
                `${event.type} regressed installing state to ${next.kind}`,
              );
            }
            if (event.type === "sync" || event.type === "install-status") {
              assertInvariant(
                next.kind === "installing",
                ctx,
                `${event.type} exited installing state`,
              );
            }
          } else if (
            event.type === "install-status" ||
            event.type === "finish-install" ||
            event.type === "install-notice" ||
            event.type === "install-error"
          ) {
            assertInvariant(
              next === state,
              ctx,
              `stale ${event.type} mutated non-installing state ${state.kind}`,
            );
          }

          if (
            (event.type === "apply-check" || event.type === "sync") &&
            state.status.status === "ready"
          ) {
            assertInvariant(
              next.status.status === "ready",
              ctx,
              `${event.type} regressed ready status to ${next.status.status}`,
            );
            const prevVer = state.status.version.trim();
            const nextVer = next.status.version.trim();
            if (prevVer) {
              assertInvariant(
                nextVer.length > 0 && !isNewerVersion(prevVer, nextVer),
                ctx,
                `${event.type} regressed ready version ${prevVer} -> ${nextVer}`,
              );
            }
          }

          if (
            event.type === "apply-check" &&
            state.kind !== "installing" &&
            state.status.status === "installing"
          ) {
            assertInvariant(
              next.status.status === "installing" || next.status.status === "ready",
              ctx,
              `apply-check regressed installing status to ${next.status.status}`,
            );
            const prevVer = state.status.version.trim();
            const nextVer = next.status.version.trim();
            if (prevVer) {
              assertInvariant(
                nextVer.length > 0 && !isNewerVersion(prevVer, nextVer),
                ctx,
                `apply-check regressed installing version ${prevVer} -> ${nextVer}`,
              );
            }
          }

          if (
            event.type === "apply-check" &&
            !event.manual &&
            event.status.status === "error" &&
            state.kind === "error"
          ) {
            assertInvariant(
              next.kind === "error",
              ctx,
              `background error cleared prior manual error`,
            );
          }

          state = next;
        }
      });
    }

    expect(transitions).toBe(NATIVE_SEEDS.length * 40);
  });

  it("keeps dismissal, notice precedence, offer keys, and sidebar specs consistent", async () => {
    let checked = 0;

    for (const seed of DISMISS_SEEDS) {
      await runSeeded("dismissal-coordination", seed, (rng) => {
        let dismissed: DismissedUpdates = INITIAL_DISMISSED;

        for (let step = 0; step < 25; step++) {
          const shell = rng.pick(SHELLS);
          const bundleState = rng.pick([
            "idle",
            "up-to-date",
            "update-ready",
            "native-update-required",
            "error",
          ] as const);
          const nativeStatus = makeNativeStatus(rng);
          const currentAppVersion = rng.pick(["0.1.0", "0.2.0", "0.3.0"]);
          const hostAppVersion = rng.bool(0.3) ? undefined : rng.pick(["0.1.0", "0.2.0", "0.3.0"]);
          const latestVersion = rng.bool(0.35) ? null : rng.pick(["0.1.0", "0.2.0", "0.4.0"]);
          const hostBundleId = rng.bool(0.25) ? undefined : rng.pick(["b-1", "b-2", "b-3"]);
          const nativeSupported =
            shell?.platform === "macos" && Boolean(shell.commands?.includes("check_native_update"));
          const ctx = `seed=${seed} step=${step} bundle=${bundleState} native=${formatNativeStatus(nativeStatus)} cur=${currentAppVersion} host=${String(hostAppVersion)} latest=${String(latestVersion)} bundleId=${String(hostBundleId)}`;
          const nativeVersion = withContext(ctx, () => resolveNativeVersion(nativeStatus));
          const nativeAvailableVersion = withContext(ctx, () =>
            resolveNativeAvailableVersion(shell, nativeSupported, currentAppVersion, latestVersion),
          );
          const releaseAvailable = withContext(ctx, () =>
            hasReleaseUpdate(currentAppVersion, hostAppVersion, latestVersion),
          );
          const nativeDismissKey = nativeVersion ?? READY_DISMISS_FALLBACK;

          const current = {
            nativeDismissKey,
            latestVersion,
            nativeAvailableVersion,
            hostBundleId,
          };

          const allCandidates: readonly AppUpdateNotice[] = [
            "native-update-required",
            "native-update-ready",
            "update-ready",
            "release-available",
            "native-update-available",
          ];
          for (const candidate of allCandidates) {
            assertInvariant(
              !isNoticeDismissed(candidate, INITIAL_DISMISSED, current),
              ctx,
              `INITIAL_DISMISSED falsely matched ${candidate}`,
            );
          }

          const active = resolveActiveNotices({
            bundleState,
            nativeStatus,
            releaseAvailable,
            nativeAvailableVersion,
          });
          assertInvariant(
            new Set(active).size === active.length,
            ctx,
            `duplicate active notices: ${active.join(",")}`,
          );

          const visible =
            active.find((candidate) => !isNoticeDismissed(candidate, dismissed, current)) ?? null;
          if (visible && rng.bool(0.5)) {
            const after = dismissNoticeInState(dismissed, visible, {
              ...current,
              hostBundleId: hostBundleId ?? null,
            });
            const hasKey =
              visible === "native-update-ready"
                ? true
                : visible === "release-available"
                  ? latestVersion !== null
                  : visible === "native-update-available"
                    ? nativeAvailableVersion !== null
                    : hostBundleId !== undefined;
            if (hasKey) {
              assertInvariant(
                isNoticeDismissed(visible, after, current),
                ctx,
                `dismissing ${visible} did not mark it dismissed`,
              );
            }
            dismissed = after;
          } else if (rng.bool(0.15)) {
            dismissed = INITIAL_DISMISSED;
          }

          const offerKey = resolveOfferKey({
            notice: visible,
            nativeVersion,
            nativeAvailableVersion,
            latestVersion,
            hostBundleId,
          });
          assertInvariant(
            visible === null ? offerKey === null : typeof offerKey === "string",
            ctx,
            `offerKey mismatch for visible=${String(visible)}`,
          );

          const tone = updateDotTone(visible);
          assertInvariant(
            visible === null
              ? tone === null
              : tone === (visible === "native-update-required" ? "warn" : "accent"),
            ctx,
            `unexpected dot tone ${String(tone)}`,
          );

          if (visible) {
            const spec = sidebarUpdateSpec(visible, shell, {
              latestVersion,
              hostVersion: hostAppVersion,
              hostLabel: rng.pick([null, "", "studio", "  "]),
              nativeStatus,
              nativeVersion,
              nativeAvailableVersion,
            });
            assertInvariant(
              spec.title.length > 0 && spec.action.label.length > 0,
              ctx,
              `empty sidebar spec text for ${visible}`,
            );
          }

          const classified = classifyManualCheckResult({
            nextState: active[0] ?? bundleState,
            hostError: rng.bool(0.25) ? "HTTP 502" : null,
            releaseFailed: rng.bool(0.25),
            nativeFailed: rng.bool(0.25),
            nativeError: rng.bool(0.5) ? "native err" : null,
          });
          if (classified.outcome === "error") {
            const formatted = formatManualCheckError({
              kind: "error",
              title: classified.title,
              detail: classified.detail,
            });
            assertInvariant(formatted.length > 0, ctx, `empty formatted manual check error`);
          }

          resolveNativeAutoCheckTarget(
            shell,
            nativeSupported,
            currentAppVersion,
            hostAppVersion,
            latestVersion,
          );
          formatAboutVersion(currentAppVersion, shell);
          formatBuildTooltip("rev-1", rng.pick(["", "bad", "2026-12-24T10:00:00.000Z"]));
          formatBuildTimestampTitle(rng.pick(["", "bad", "2026-12-24T10:00:00.000Z"]));
          checked++;
        }
      });
    }

    expect(checked).toBe(DISMISS_SEEDS.length * 25);
  });

  it("regression: preserves ready status, guards stale install events, preserves manual release errors, and rejects null dismissals", () => {
    expect(
      isNoticeDismissed("release-available", INITIAL_DISMISSED, {
        nativeDismissKey: READY_DISMISS_FALLBACK,
        latestVersion: null,
        nativeAvailableVersion: null,
        hostBundleId: undefined,
      }),
    ).toBe(false);
    expect(
      isNoticeDismissed("native-update-available", INITIAL_DISMISSED, {
        nativeDismissKey: READY_DISMISS_FALLBACK,
        latestVersion: null,
        nativeAvailableVersion: null,
        hostBundleId: undefined,
      }),
    ).toBe(false);

    const erroredRelease: ReleaseChannelState = { kind: "error", latestVersion: "0.2.0" };
    expect(
      reduceReleaseChannel(erroredRelease, {
        type: "response",
        manual: false,
        release: { latestVersion: null, checkedAt: 1, error: "offline" },
      }),
    ).toEqual({ kind: "error", latestVersion: "0.2.0" });
    expect(
      reduceReleaseChannel(
        { kind: "idle", latestVersion: null },
        {
          type: "response",
          manual: false,
          release: { latestVersion: null, checkedAt: 1, error: "offline" },
        },
      ),
    ).toEqual({ kind: "idle", latestVersion: null });

    const readyNative: NativeChannelState = {
      kind: "idle",
      status: { status: "ready", version: "0.30.0" },
      noticeError: null,
    };
    expect(
      reduceNativeChannel(readyNative, {
        type: "apply-check",
        manual: false,
        status: { status: "error", message: "offline" },
      }),
    ).toEqual({
      kind: "idle",
      status: { status: "ready", version: "0.30.0" },
      noticeError: null,
    });
    expect(
      reduceNativeChannel(readyNative, {
        type: "apply-check",
        manual: true,
        status: { status: "error", message: "offline" },
      }),
    ).toEqual({
      kind: "error",
      status: { status: "ready", version: "0.30.0" },
      message: "offline",
    });
    expect(
      reduceNativeChannel(readyNative, {
        type: "apply-check",
        manual: true,
        status: { status: "ready", version: "0.29.0" },
      }),
    ).toEqual({
      kind: "idle",
      status: { status: "ready", version: "0.30.0" },
      noticeError: null,
    });
    expect(
      reduceNativeChannel(readyNative, {
        type: "sync",
        status: { status: "idle" },
      }),
    ).toEqual(readyNative);
    expect(
      reduceNativeChannel(readyNative, {
        type: "sync",
        status: { status: "ready", version: "0.29.0" },
      }),
    ).toEqual(readyNative);
    const syncedInstalling: NativeChannelState = {
      kind: "checking",
      status: { status: "installing", version: "0.30.0" },
      automatic: false,
    };
    const afterStaleCheck = reduceNativeChannel(syncedInstalling, {
      type: "apply-check",
      manual: true,
      status: { status: "idle" },
    });
    expect(afterStaleCheck).toEqual({
      kind: "idle",
      status: { status: "installing", version: "0.30.0" },
      noticeError: null,
    });
    expect(isNativeChannelBusy(afterStaleCheck)).toBe(true);
    expect(
      reduceNativeChannel(readyNative, {
        type: "install-error",
        message: "stale failure",
      }),
    ).toBe(readyNative);
    expect(
      reduceNativeChannel(readyNative, {
        type: "install-notice",
        message: "stale notice",
      }),
    ).toBe(readyNative);
  });
});

describe("changelog parser, dates, and URLs fuzz", () => {
  it("parses adversarial Markdown safely without multi-line heading corruption or unsafe links", async () => {
    let parsedSections = 0;

    for (const seed of CHANGELOG_SEEDS) {
      await runSeeded("changelog-markdown", seed, (rng) => {
        for (let trial = 0; trial < 12; trial++) {
          const md = makeAdversarialMarkdown(rng);
          const ctx = `seed=${seed} trial=${trial} input=${JSON.stringify(md)}`;
          const sections = withContext(ctx, () => parseChangelogSections(md));
          parsedSections += sections.length;

          withContext(ctx, () => {
            for (const section of sections) {
              assertInvariant(
                !section.label.includes("\n") && !section.label.includes("\r"),
                ctx,
                `section label spanned multiple lines: ${JSON.stringify(section.label)}`,
              );
              if (section.compareUrl !== null) {
                const parsed = new URL(section.compareUrl);
                assertInvariant(
                  parsed.protocol === "https:" || parsed.protocol === "http:",
                  ctx,
                  `unsafe compareUrl protocol: ${section.compareUrl}`,
                );
              }
              const parsedBody = parseReleaseSectionBody(section.body);
              for (const intro of parsedBody.intro) {
                const nodes = tokenizeInlineMarkdown(intro);
                assertValidInlineNodes(nodes, false, ctx);
                inlineNodesToPlainText(nodes);
              }
              for (const group of parsedBody.groups) {
                assertInvariant(
                  group.items.length > 0,
                  ctx,
                  `empty group ${group.heading} was not filtered`,
                );
                for (const item of group.items) {
                  assertInvariant(item.length > 0, ctx, `empty item in group ${group.heading}`);
                  const tokenized = item.map((paragraph) => tokenizeInlineMarkdown(paragraph));
                  for (const nodes of tokenized) {
                    assertValidInlineNodes(nodes, false, ctx);
                  }
                  if (tokenized[0]) {
                    needsTitleSeparatorSpace(tokenized[0], tokenized[1]);
                  }
                }
              }
            }

            const rawBody = parseReleaseSectionBody(md);
            for (const group of rawBody.groups) {
              assertInvariant(group.items.length > 0, ctx, `empty group in raw body`);
            }
            const inline = tokenizeInlineMarkdown(md, rng.bool(0.7));
            assertValidInlineNodes(inline, false, ctx);
          });
        }
      });
    }

    expect(parsedSections).toBeGreaterThan(0);
  });

  it("enforces strict changelog URL origin/hash invariants, calendar date validation, and seen-version monotonicity", async () => {
    let validDateCount = 0;

    for (const seed of DATE_URL_SEEDS) {
      await runSeeded("changelog-dates-urls", seed, (rng) => {
        for (let trial = 0; trial < 20; trial++) {
          const rawVersion = rng.bool(0.08)
            ? undefined
            : rng.bool(0.6)
              ? rng.pick(ADVERSARIAL_VERSIONS)
              : `${rng.pick(["", "v", "V", "  ", "../"])}${rng.int(20)}.${rng.int(20)}.${rng.int(20)}${rng.pick(["", " ", "?a=1", "#x", "/y", "\n", "-beta"])}`;
          const versionCtx = `seed=${seed} trial=${trial} version=${JSON.stringify(rawVersion)}`;
          const url = withContext(versionCtx, () => changelogUrlForVersion(rawVersion));
          const ctx = `${versionCtx} url=${url}`;
          const parsedUrl = withContext(ctx, () => new URL(url));
          assertInvariant(parsedUrl.protocol === "https:", ctx, `non-https changelog URL`);
          assertInvariant(
            parsedUrl.origin === EXPECTED_CHANGELOG_URL.origin,
            ctx,
            `unexpected origin ${parsedUrl.origin}`,
          );
          assertInvariant(
            parsedUrl.pathname === EXPECTED_CHANGELOG_URL.pathname,
            ctx,
            `path injection detected: ${parsedUrl.pathname}`,
          );
          assertInvariant(
            parsedUrl.search === "",
            ctx,
            `query injection detected: ${parsedUrl.search}`,
          );
          assertInvariant(
            parsedUrl.hash === "" || VALID_CHANGELOG_HASH_RE.test(parsedUrl.hash),
            ctx,
            `invalid hash ${parsedUrl.hash}`,
          );

          const rawHref = rng.pick([
            "",
            "   ",
            "https://renhq.dev/changelog",
            "<https://renhq.dev/docs>",
            "http://example.com/path?a=1#b",
            "javascript:alert(1)",
            "java\tscript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "file:///etc/passwd",
            "vbscript:msgbox(1)",
            "not a url",
          ]);
          const href = safeExternalHref(rawHref);
          if (href !== null) {
            const parsedHref = new URL(href);
            assertInvariant(
              parsedHref.protocol === "https:" || parsedHref.protocol === "http:",
              ctx,
              `safeExternalHref allowed ${parsedHref.protocol}`,
            );
          }

          const dateMode = rng.int(4);
          let dateInput: string | null | undefined;
          if (dateMode === 0) {
            const y = String(rng.pick([0, 50, 99, 1900, 2000, 2024, 2026, 2027, 9999])).padStart(
              4,
              "0",
            );
            const m = String(rng.pick([0, 1, 2, 4, 6, 9, 11, 12, 13, 99])).padStart(2, "0");
            const d = String(rng.pick([0, 1, 28, 29, 30, 31, 32, 99])).padStart(2, "0");
            dateInput = `${y}-${m}-${d}`;
          } else if (dateMode === 1) {
            dateInput = rng.bool(0.15)
              ? undefined
              : rng.pick([
                  null,
                  "",
                  "   ",
                  "2026-2-5",
                  "2026-02-30",
                  "2026-13-01",
                  "2026-01-01T00:00:00Z",
                  "-2026-01-01",
                  "2026/01/01",
                  "not-a-date",
                ]);
          } else if (dateMode === 2) {
            const y = 2000 + rng.int(35);
            const m = 1 + rng.int(12);
            const d = 1 + rng.int(31);
            dateInput = `  ${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}  `;
          } else {
            dateInput = "2026-02-29";
          }

          const locale = rng.pick(["en", "ja", "de"]);
          const dateCtx = `seed=${seed} trial=${trial} dateInput=${JSON.stringify(dateInput)} locale=${locale}`;
          withContext(dateCtx, () => {
            const parsedDate = parseReleaseDate(dateInput);
            const formatted = formatReleaseDate(dateInput, locale);
            if (parsedDate === null) {
              assertInvariant(
                formatted === null,
                dateCtx,
                `formatted date when parseReleaseDate returned null`,
              );
            } else {
              validDateCount++;
              assertInvariant(
                !Number.isNaN(parsedDate.getTime()) &&
                  typeof formatted === "string" &&
                  formatted.length > 0,
                dateCtx,
                `invalid parsed Date or empty formatted string`,
              );
              const parts = dateInput!.trim().split("-").map(Number);
              assertInvariant(
                parsedDate.getUTCFullYear() === parts[0] &&
                  parsedDate.getUTCMonth() + 1 === parts[1] &&
                  parsedDate.getUTCDate() === parts[2],
                dateCtx,
                `calendar date rolled over to ${parsedDate.toISOString()}`,
              );
            }
          });
        }

        const throwOnRead = rng.bool(0.15);
        const throwOnWrite = rng.bool(0.15);
        const { map, storage } = makeMemoryStorage(throwOnRead, throwOnWrite);
        let maxMarked: string | null = null;
        for (let step = 0; step < 12; step++) {
          const v = rng.pick(["0.1.0", "0.2.0", "0.3.0", "1.0.0", "invalid", ""]);
          const meta: ReleaseMetadata | null = rng.bool(0.25)
            ? null
            : {
                version: rng.pick(["0.1.0", "0.2.0", "0.3.0", "1.0.0"]),
                date: "2026-12-24",
                itemCount: 1,
                sourceDigest: "d",
              };
          const seenCtx = `seed=${seed} step=${step} version=${JSON.stringify(v)} meta=${JSON.stringify(meta?.version ?? null)} throwOnRead=${throwOnRead} throwOnWrite=${throwOnWrite}`;
          withContext(seenCtx, () => {
            const res = resolvePostUpdateRelease(v, meta, storage);
            if (res !== null) {
              assertInvariant(
                res === meta && res.version === readReleaseVersion(v),
                seenCtx,
                `resolvePostUpdateRelease returned mismatched metadata`,
              );
            }
            if (rng.bool(0.5)) {
              markWhatsNewSeen(v, storage);
              const clean = readReleaseVersion(v);
              const stored = map.get(WHATS_NEW_SEEN_VERSION_KEY);
              if (!throwOnRead && stored && maxMarked && clean) {
                assertInvariant(
                  !isNewerVersion(maxMarked, stored),
                  seenCtx,
                  `seen version regressed from ${maxMarked} to ${stored}`,
                );
              }
              if (!throwOnRead && stored) maxMarked = stored;
            }
          });
        }
      });
    }

    expect(validDateCount).toBeGreaterThan(0);
  });

  it("regression: rejects multi-line headings/links, unsafe compareUrls, and handles huge bracket floods linearly", () => {
    expect(parseChangelogSections("## [unclosed\n### Added\n- item [bracket]\n")).toEqual([]);
    expect(parseChangelogSections("## [0.2.0]\n\n[0.2.0]: javascript:alert(1)\n")).toEqual([
      { label: "0.2.0", date: null, body: "", compareUrl: null },
    ]);

    const start = performance.now();
    const flood = `## [0.2.0]\n${"\n[".repeat(25_000)}`;
    const sections = parseChangelogSections(flood);
    expect(sections).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(1000);

    expect(parseReleaseDate("2026-02-30")).toBeNull();
    expect(parseReleaseDate("2026-02-29")).toBeNull();
    expect(parseReleaseDate("1900-02-29")).toBeNull();
    expect(parseReleaseDate("2026-13-01")).toBeNull();
    expect(parseReleaseDate("2024-02-29")?.toISOString()).toBe("2024-02-29T00:00:00.000Z");
    expect(parseReleaseDate("2000-02-29")?.toISOString()).toBe("2000-02-29T00:00:00.000Z");

    expect(changelogUrlForVersion("../0.2.0")).toBe(CHANGELOG_URL);
    expect(changelogUrlForVersion("0.2.0?x=1")).toBe(CHANGELOG_URL);
    expect(changelogUrlForVersion("0.2.0#evil")).toBe(CHANGELOG_URL);
    expect(changelogUrlForVersion("0.2.0\n#evil")).toBe(CHANGELOG_URL);
    expect(changelogUrlForVersion("0.2.0\0")).toBe(CHANGELOG_URL);
    expect(changelogUrlForVersion("  v0.2.0  ")).toBe(`${CHANGELOG_URL}#v0.2.0`);

    const deepQuotes = `${"> ".repeat(6000)}abc`;
    const quoteBody = parseReleaseSectionBody(deepQuotes);
    expect(quoteBody.intro.length).toBeGreaterThan(0);
    expect(quoteBody.groups).toEqual([]);

    const deepStars = `${"*".repeat(6000)}a${"*".repeat(6000)}`;
    const deepNodes = tokenizeInlineMarkdown(deepStars);
    expect(deepNodes.length).toBeGreaterThan(0);
    assertValidInlineNodes(deepNodes, false, "deep-stars");
    const maxInlineDepth = (nodes: readonly ChangelogInlineNode[]): number => {
      let max = 0;
      for (const node of nodes) {
        if (node.kind === "strong" || node.kind === "link") {
          max = Math.max(max, 1 + maxInlineDepth(node.children));
        }
      }
      return max;
    };
    expect(maxInlineDepth(deepNodes)).toBeLessThanOrEqual(64);
    expect(inlineNodesToPlainText(deepNodes)).toContain("a");
  });
});

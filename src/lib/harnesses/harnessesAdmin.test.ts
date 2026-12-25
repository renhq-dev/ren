import { buildParentHarnessByAccountId } from "./accountRegistry";
import { describe, expect, it } from "vitest";
import {
  buildAccountSignInCommand,
  buildAlternateAccountId,
  canResolveHarnessSignIn,
  describeAccountSignInAction,
  evaluateAccountAuthStatus,
  expandAccountConfigDir,
  findAccountConfigDirConflict,
  getAccountHarnessSpec,
  groupCatalogByParent,
  groupHarnessesByParent,
  parseAlternateAccounts,
  parseParentConfigDirs,
  resolveHarnessSignInRequest,
  HARNESS_ID_PATTERN,
  shellSingleQuote,
  slugifyAccountName,
  suggestAccountConfigDir,
} from "./harnessAccounts";
import {
  canToggleHarness,
  canUpdateHarness,
  describeFailedChecks,
  describeHarness,
  describeHarnessModels,
  describeHarnessProblems,
  describeHarnessVersion,
  harnessInstallUrl,
  isActiveHarness,
  needsHarnessTurnedOn,
  normalizeHarnesses,
  placeHarness,
  sameHarness,
  type Harness,
  type HarnessDetail,
} from "./harnessesAdmin";
import type { HarnessCatalogEntry } from "./models";
import type { UsageReportEntry } from "../usage/usageReconcile";

const harness = (patch: Partial<Harness> = {}): Harness => ({
  provider: "claude",
  label: "Claude Code",
  status: "ready",
  enabled: true,
  error: null,
  modelCount: 19,
  ...patch,
});
const detail = (
  version: string | null,
  updateCheck: HarnessDetail["updateCheck"] = null,
  canUpdate = true,
): HarnessDetail => ({
  installation: {
    canUpdate,
    inspection: version ? { status: "installed", version } : { status: "not_installed" },
  },
  updateCheck,
});

describe("harness normalization, placement, and URL guards", () => {
  it("normalizes order/labels, preserves previous state while loading, and reports active failures only", () => {
    const list = normalizeHarnesses(
      [
        { provider: "pi", status: "ready", enabled: true },
        { provider: "codex", status: "ready", enabled: true },
        { provider: "antigravity", status: "ready", enabled: true },
      ],
      [],
    );
    expect(list.map((h) => h.label)).toEqual(["Antigravity", "Codex", "Pi"]);
    const before = normalizeHarnesses(
      [{ provider: "pi", status: "unavailable", error: "gone", enabled: true }],
      [],
    );
    expect(
      normalizeHarnesses([{ provider: "pi", status: "loading", enabled: true }], before),
    ).toEqual(before);

    expect(
      describeFailedChecks(
        [harness(), harness({ provider: "omp", label: "Oh My Pi", enabled: false })],
        new Map([
          ["claude", "offline"],
          ["omp", "nope"],
        ]),
      ),
    ).toBe("Couldn't check Claude Code. offline");
    expect(
      describeFailedChecks([harness({ enabled: false })], new Map([["claude", "offline"]])),
    ).toBeNull();
  });

  it("carries the snapshot's docs link and icon, and notices when either changes", () => {
    const iconSvg = "<svg></svg>";
    const entry = {
      provider: "cline",
      status: "ready" as const,
      enabled: true,
      docsUrl: "https://cline.bot/cli",
      iconSvg,
    };
    const [cline] = normalizeHarnesses([entry], []);
    expect(cline).toMatchObject({ docsUrl: "https://cline.bot/cli", iconSvg });
    expect(sameHarness(cline, { ...cline })).toBe(true);
    expect(sameHarness(cline, { ...cline, iconSvg: undefined })).toBe(false);
  });

  it("asks to turn a harness on only when an installed one is off and none is active", () => {
    const off = harness({ provider: "omp", enabled: false });
    expect(needsHarnessTurnedOn([off])).toBe(true);
    expect(needsHarnessTurnedOn([off, harness()])).toBe(false);
    expect(needsHarnessTurnedOn([off, harness({ provider: "codex", status: "unavailable" })])).toBe(
      true,
    );
    expect(needsHarnessTurnedOn([])).toBe(false);
    expect(needsHarnessTurnedOn([harness({ status: "unavailable" })])).toBe(false);
  });

  it("places harnesses by installation state and enforces toggle/update/active predicates", () => {
    const notInstalled: HarnessDetail = {
      installation: { inspection: { status: "not_installed" } },
      updateCheck: null,
    };
    const installed = detail("1.4.0", { status: "available" });
    const off = { enabled: false, status: "unavailable" as const };
    expect(placeHarness(harness(off), installed)).toBe("list");
    expect(placeHarness(harness(off), notInstalled)).toBe("not_installed");
    expect(placeHarness(harness(off), undefined)).toBe("list");
    expect(placeHarness(harness({ provider: "cursor", status: "unavailable" }), undefined)).toBe(
      "unavailable",
    );
    expect(isActiveHarness(harness({ status: "error" }))).toBe(true);
    expect(isActiveHarness(harness({ enabled: false }))).toBe(false);
    expect(canToggleHarness(harness({ status: "unavailable" }))).toBe(false);
    expect(canToggleHarness(harness(off))).toBe(true);
    expect(canUpdateHarness(installed)).toBe(true);
    expect(canUpdateHarness(detail("1.0", { status: "available" }, false))).toBe(false);
    expect(canUpdateHarness(detail("1.0", { status: "current" }))).toBe(false);
  });

  it("allows only http/https install/docs URLs and prefers the host install URL over docs", () => {
    const withUrl = (installUrl?: string): HarnessDetail => ({
      installation: { installUrl, inspection: { status: "not_installed" } },
      updateCheck: null,
    });
    const h = harness({ docsUrl: "https://docs.example.com/cli" });
    expect(harnessInstallUrl(h, withUrl("https://host.example/install"))).toBe(
      "https://host.example/install",
    );
    expect(harnessInstallUrl(h, withUrl())).toBe("https://docs.example.com/cli");
    expect(harnessInstallUrl(harness(), withUrl("javascript:alert(1)"))).toBeNull();
    expect(harnessInstallUrl(harness({ docsUrl: "file:///etc/passwd" }), undefined)).toBeNull();
  });

  it("describes harness state, version rows, models, and problems", () => {
    expect(
      describeHarness(harness(), detail("2.1", { status: "available", versions: ["2.2"] })),
    ).toMatchObject({ tone: "notable", text: "2.2 available" });
    expect(describeHarness(harness({ enabled: false }), detail("2.1")).text).toBeNull();
    expect(describeHarness(harness({ status: "error", error: "Boom" }), detail("2.1"))).toEqual({
      text: "Boom",
      tone: "danger",
    });
    expect(
      describeHarnessVersion(detail("0.46", { status: "available", versions: ["0.48"] })),
    ).toEqual({ current: "0.46", next: "0.48", note: null });
    expect(describeHarnessVersion(undefined)).toEqual({
      current: "Unknown",
      next: null,
      note: null,
    });
    expect(describeHarnessModels(harness({ modelCount: 0 }))).toBeNull();
    expect(
      describeHarnessProblems(
        harness({ status: "error", error: "auth" }),
        detail("1.0", { status: "error", message: "offline" }),
      ),
    ).toHaveLength(2);
  });
});

describe("multi-account harnesses", () => {
  it("parses extended providers, skips self-loops, slugifies/dedupes IDs, and expands/validates config dirs", () => {
    const accounts = parseAlternateAccounts({
      claude: { enabled: true },
      "claude-work": {
        extends: "claude",
        label: "Work",
        env: { CLAUDE_CONFIG_DIR: "/Users/me/.claude-work" },
      },
      "self-loop": { extends: "self-loop", label: "Broken" },
    });
    expect(accounts.map((a) => a.id)).toEqual(["claude-work"]);
    expect(buildParentHarnessByAccountId(accounts).get("claude-work")).toBe("claude");
    expect([getAccountHarnessSpec("claude")?.envKey, getAccountHarnessSpec("antigravity")]).toEqual(
      ["CLAUDE_CONFIG_DIR", null],
    );
    expect(slugifyAccountName("  Acme Work! ")).toBe("acme-work");
    expect(suggestAccountConfigDir("codex", "Work!", ["/Users/me/.codex-work"])).toBe(
      "~/.codex-work-2",
    );

    const id = buildAlternateAccountId("claude", "Acme!", ["claude"]);
    expect([id, HARNESS_ID_PATTERN.test(id!)]).toEqual(["claude-acme", true]);
    expect(buildAlternateAccountId("claude", "Acme", ["claude", "claude-acme"])).toBe(
      "claude-acme-2",
    );
    expect(buildAlternateAccountId("claude", "!!!", [])).toBeNull();

    expect(expandAccountConfigDir("~/.claude-work/", "/Users/me/")).toEqual({
      path: "/Users/me/.claude-work",
      error: null,
    });
    for (const bad of [
      "",
      "relative",
      "~",
      "/",
      "/Users/me",
      "/Users/me/.c\nrm",
      "~/.c/.",
      "/Users/me/.c/../.d",
    ]) {
      expect(expandAccountConfigDir(bad, "/Users/me").path).toBeNull();
    }
    const parentDirs = parseParentConfigDirs({
      codex: { env: { CODEX_HOME: "/Users/me/.codex-work" } },
    });
    expect(
      findAccountConfigDirConflict(
        "/Users/me/.codex-work",
        "codex",
        [],
        "/Users/me",
        parentDirs.get("codex"),
      ),
    ).toContain("Default account");
    expect(
      findAccountConfigDirConflict(
        "/Users/me/.codex-work",
        "codex",
        [{ configDir: "/Users/me/.codex-work/." }],
        "/Users/me",
      ),
    ).toContain("another account");
  });

  it("shell-quotes sign-in commands safely against spaces, quotes, and command substitution", () => {
    expect(shellSingleQuote("/Users/me/o'clock")).toBe("'/Users/me/o'\\''clock'");
    const cmd = buildAccountSignInCommand("claude", "/Users/me/dir $(whoami) 'q'");
    expect(cmd).toContain(
      "CLAUDE_CONFIG_DIR='/Users/me/dir $(whoami) '\\''q'\\''' claude auth login",
    );
    expect(buildAccountSignInCommand("antigravity", "/Users/me/.ag")).toBeNull();
    expect(buildAccountSignInCommand("codex", "/")).toBeNull();
    expect(buildAccountSignInCommand("codex", "///")).toBeNull();
  });

  it("groups harnesses and catalogs under account-capable parents only", () => {
    const accounts = parseAlternateAccounts({
      "claude-work": { extends: "claude", label: "Work" },
      "opencode-work": { extends: "opencode", label: "OpenCode Work" },
    });
    const list = [
      harness({ provider: "claude", label: "Claude Code" }),
      harness({ provider: "claude-work", label: "Claude Code (Work)" }),
      harness({ provider: "opencode", label: "OpenCode" }),
      harness({ provider: "opencode-work", label: "OpenCode Work" }),
    ];
    const grouped = groupHarnessesByParent(list, accounts);
    expect(grouped.topLevel.map((h) => h.provider)).toEqual([
      "claude",
      "opencode",
      "opencode-work",
    ]);
    expect(grouped.accountsByParent.get("claude")?.map((a) => a.id)).toEqual(["claude-work"]);

    const catalog: HarnessCatalogEntry[] = [
      { provider: "claude-work", label: "Claude Code (Work)", models: [], modes: [] },
      { provider: "claude", label: "Claude Code", models: [], modes: [] },
      { provider: "opencode-work", label: "OpenCode Work", models: [], modes: [] },
    ];
    const catGroups = groupCatalogByParent(
      catalog,
      buildParentHarnessByAccountId(accounts),
      accounts,
    );
    expect(catGroups[0]?.accounts.map((a) => [a.harnessId, a.isDefault])).toEqual([
      ["claude", true],
      ["claude-work", false],
    ]);
  });

  it("evaluates account sign-in status from reported auth, tagged usage reports, and errors", () => {
    const account = { id: "claude-work", parentHarnessId: "claude", label: "Work" };
    const usage = (
      report: UsageReportEntry["report"],
      providerId = "claude-work",
    ): UsageReportEntry => ({
      id: `claude:${providerId}`,
      sourceId: "claude",
      providerId,
      sourceLabel: "Claude",
      account: { label: "sam@work.test" },
      fetchedAt: "2026-12-17T00:00:00.000Z",
      report,
    });
    const available = { status: "available" as const, windows: [] };
    const work = (over: Partial<Harness>) => [harness({ provider: "claude-work", ...over })];
    const status = (input: Partial<Parameters<typeof evaluateAccountAuthStatus>[0]>) =>
      evaluateAccountAuthStatus({
        account,
        parentHarnessByAccountId: buildParentHarnessByAccountId([account]),
        harnesses: [],
        usageReports: [],
        ...input,
      });

    expect(status({ harnesses: work({ authStatus: "ready" }) })).toEqual({ kind: "signed_in" });
    expect(
      status({
        harnesses: work({ status: "unavailable", authStatus: "not_signed_in" }),
        usageReports: [usage(available)],
      }),
    ).toEqual({ kind: "not_signed_in" });
    expect(
      status({
        harnesses: work({ status: "ready", modelCount: 4 }),
        usageReports: [usage(available, "claude")],
      }),
    ).toEqual({ kind: "not_signed_in" });
    expect(
      status({ harnesses: work({ status: "ready" }), usageReports: [usage(available)] }),
    ).toEqual({ kind: "signed_in" });
    expect(status({ harnesses: work({ status: "error", error: "Binary crashed" }) })).toEqual({
      kind: "error",
      message: "Binary crashed",
    });
    expect(
      status({
        harnesses: work({ authStatus: "ready" }),
        usageReports: [
          usage({
            status: "unavailable",
            problem: { kind: "expired", expiresAt: "2026-12-14T00:00:00.000Z" },
          }),
        ],
      }),
    ).toEqual({ kind: "error", message: "Session expired" });
    expect(
      status({
        usageReports: [
          usage({ status: "unavailable", problem: { kind: "rejected", status: 403 } }),
        ],
      }),
    ).toEqual({ kind: "error", message: "Access rejected (403)" });
    expect(status({ refreshError: "Daemon unreachable" })).toEqual({
      kind: "error",
      message: "Daemon unreachable",
    });

    expect(describeAccountSignInAction({ kind: "signed_in", highlight: false }).again).toBe(true);
    expect(describeAccountSignInAction({ kind: "checking_sign_in" })).toMatchObject({
      again: false,
      disabled: true,
    });
    expect(describeAccountSignInAction({ kind: "not_signed_in", afterSignIn: true })).toMatchObject(
      { again: false, label: "Try again" },
    );
  });

  it("resolves timeline sign-in commands from host config for configured base dirs and alternates", () => {
    const configs = {
      codex: { env: { CODEX_HOME: "/home/me/.codex-work" } },
      "codex-extra": {
        extends: "codex",
        label: "Extra",
        env: {
          CLAUDE_CONFIG_DIR: "/home/me/.claude-unrelated",
          CODEX_HOME: "/home/me/.codex-extra",
        },
      },
      "codex-wrong-env": {
        extends: "codex",
        label: "Wrong Env",
        env: { CLAUDE_CONFIG_DIR: "/home/me/.claude-only" },
      },
      "codex-nodir": { extends: "codex", label: "Missing Dir" },
    };
    expect(
      canResolveHarnessSignIn("codex-extra", [{ id: "codex-extra", parentHarnessId: "codex" }]),
    ).toBe(true);
    expect(canResolveHarnessSignIn("opencode")).toBe(false);

    expect(
      resolveHarnessSignInRequest({
        harnessId: "codex",
        harnessConfigs: configs,
        homeDir: "/home/me",
      }),
    ).toEqual({
      parentHarnessId: "codex",
      accountId: "codex",
      label: "Codex",
      command: "mkdir -p '/home/me/.codex-work' && CODEX_HOME='/home/me/.codex-work' codex login",
      homeDir: "/home/me",
    });

    expect(
      resolveHarnessSignInRequest({
        harnessId: "codex-extra",
        harnessConfigs: configs,
        homeDir: "/home/me",
      }),
    ).toEqual({
      parentHarnessId: "codex",
      accountId: "codex-extra",
      label: "Extra",
      command: "mkdir -p '/home/me/.codex-extra' && CODEX_HOME='/home/me/.codex-extra' codex login",
      homeDir: "/home/me",
    });

    expect(
      resolveHarnessSignInRequest({
        harnessId: "codex-wrong-env",
        harnessConfigs: configs,
        homeDir: "/home/me",
      }),
    ).toBeNull();

    expect(
      resolveHarnessSignInRequest({
        harnessId: "codex-nodir",
        harnessConfigs: configs,
        homeDir: "/home/me",
      }),
    ).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import { buildParentHarnessByAccountId } from "./accountRegistry";
import {
  buildAccountSignInCommand,
  buildAlternateAccountId,
  canResolveHarnessSignIn,
  describeAccountSignInAction,
  expandAccountConfigDir,
  findAccountConfigDirConflict,
  getAccountHarnessSpec,
  groupCatalogByParent,
  groupHarnessesByParent,
  loadTimelineSignInRequest,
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
import { must } from "../../test/assert";
import { fakeRoutedClient } from "../../test/fakeDaemon";

const harness = (patch: Partial<Harness> = {}): Harness => ({
  harnessId: "claude",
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

    const disabledBefore = normalizeHarnesses(
      [{ provider: "claude", status: "unavailable", enabled: false }],
      [],
    );
    expect(
      normalizeHarnesses(
        [{ provider: "claude", status: "loading", enabled: true }],
        disabledBefore,
      )[0],
    ).toMatchObject({ harnessId: "claude", enabled: true, status: "loading" });

    expect(
      describeFailedChecks(
        [harness(), harness({ harnessId: "omp", label: "Oh My Pi", enabled: false })],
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
    const cline = must(normalizeHarnesses([entry], [])[0]);
    expect(cline).toMatchObject({ docsUrl: "https://cline.bot/cli", iconSvg });
    expect(sameHarness(cline, { ...cline })).toBe(true);
    const { iconSvg: _removed, ...withoutIcon } = cline;
    expect(sameHarness(cline, withoutIcon)).toBe(false);
  });

  it("asks to turn a harness on only when an installed one is off and none is active", () => {
    const off = harness({ harnessId: "omp", enabled: false });
    expect(needsHarnessTurnedOn([off])).toBe(true);
    expect(needsHarnessTurnedOn([off, harness()])).toBe(false);
    expect(
      needsHarnessTurnedOn([off, harness({ harnessId: "codex", status: "unavailable" })]),
    ).toBe(true);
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
    expect(placeHarness(harness({ harnessId: "cursor", status: "unavailable" }), undefined)).toBe(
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
      harness({ harnessId: "claude", label: "Claude Code" }),
      harness({ harnessId: "claude-work", label: "Claude Code (Work)" }),
      harness({ harnessId: "opencode", label: "OpenCode" }),
      harness({ harnessId: "opencode-work", label: "OpenCode Work" }),
    ];
    const grouped = groupHarnessesByParent(list, accounts);
    expect(grouped.topLevel.map((h) => h.harnessId)).toEqual([
      "claude",
      "opencode",
      "opencode-work",
    ]);
    expect(grouped.accountsByParent.get("claude")?.map((a) => a.id)).toEqual(["claude-work"]);

    const catalog: HarnessCatalogEntry[] = [
      { harnessId: "claude-work", label: "Claude Code (Work)", models: [], permissions: [] },
      { harnessId: "claude", label: "Claude Code", models: [], permissions: [] },
      { harnessId: "opencode-work", label: "OpenCode Work", models: [], permissions: [] },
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

    const tiedAccounts = [
      { id: "claude-b", parentHarnessId: "claude", label: "Team", configDir: "/b", enabled: true },
      { id: "claude-a", parentHarnessId: "claude", label: "team", configDir: "/a", enabled: true },
    ];
    const tiedCatalog: HarnessCatalogEntry[] = [
      { harnessId: "zeta-acp", label: "Shared", models: [], permissions: [] },
      { harnessId: "alpha-acp", label: "shared", models: [], permissions: [] },
      { harnessId: "claude-b", label: "Claude Code (Team)", models: [], permissions: [] },
      { harnessId: "claude-a", label: "Claude Code (team)", models: [], permissions: [] },
    ];
    const tiedGroups = groupCatalogByParent(
      tiedCatalog,
      buildParentHarnessByAccountId(tiedAccounts),
      tiedAccounts,
    );
    expect(tiedGroups.map((group) => group.parentHarnessId)).toEqual([
      "claude",
      "alpha-acp",
      "zeta-acp",
    ]);
    expect(tiedGroups[0]?.accounts.map((account) => account.harnessId)).toEqual([
      "claude-a",
      "claude-b",
    ]);
  });

  it("describes account sign-in action states", () => {
    expect(describeAccountSignInAction({ kind: "signed_in", highlight: false }).again).toBe(true);
    expect(describeAccountSignInAction({ kind: "checking_sign_in" })).toMatchObject({
      again: false,
      disabled: true,
    });
    expect(describeAccountSignInAction({ kind: "not_signed_in", afterSignIn: true })).toMatchObject(
      { again: false, label: "Retry" },
    );
  });

  it("loads the managed account's timeline command and keeps config fallback on snapshot failure", async () => {
    const providers = {
      "codex-work": { extends: "codex", instanceSettings: { codexHome: { mode: "managed" } } },
      "codex-extra": { extends: "codex", env: { CODEX_HOME: "~/extra" } },
    };
    const command = "CODEX_HOME=/managed codex login";
    const snapshot = vi.fn(async () => ({
      entries: [
        { provider: "codex", signInCommand: "codex login" },
        { provider: "codex-work", signInCommand: ` ${command} ` },
      ],
    }));
    const client = fakeRoutedClient({
      config: { get: async () => ({ config: { providers } }) },
      harnesses: { snapshot },
    });

    await expect(
      loadTimelineSignInRequest(client, "codex-work", "/home/me"),
    ).resolves.toMatchObject({
      accountId: "codex-work",
      parentHarnessId: "codex",
      command,
    });
    snapshot.mockRejectedValue(new Error("offline"));
    await expect(
      loadTimelineSignInRequest(client, "codex-extra", "/home/me"),
    ).resolves.toMatchObject({
      command: "mkdir -p '/home/me/extra' && CODEX_HOME='/home/me/extra' codex login",
    });
    await expect(loadTimelineSignInRequest(client, "codex-work", "/home/me")).resolves.toBeNull();
  });

  it("only uses the default login for an unconfigured base directory", () => {
    const base = { harnessId: "codex", homeDir: "/home/me", harnessConfigs: {} };
    expect(resolveHarnessSignInRequest(base)?.command).toBe("codex login");
    const managed = {
      ...base,
      harnessConfigs: { codex: { instanceSettings: { codexHome: { mode: "managed" } } } },
    };
    expect(resolveHarnessSignInRequest(managed)).toBeNull();
    const command = "CODEX_HOME=/managed codex login";
    expect(
      resolveHarnessSignInRequest({
        ...managed,
        harnesses: [{ harnessId: "codex", signInCommand: command }],
      })?.command,
    ).toBe(command);
  });

  it("never quotes a literal tilde when the host home is unknown", () => {
    const input = {
      harnessId: "claude-work",
      harnessConfigs: {
        "claude-work": {
          extends: "claude",
          instanceSettings: { configDir: { mode: "custom", path: "~/work" } },
        },
      },
      homeDir: null,
    };
    expect(resolveHarnessSignInRequest(input)).toBeNull();
    const command = "CLAUDE_CONFIG_DIR=/home/me/work claude auth login";
    expect(
      resolveHarnessSignInRequest({
        ...input,
        harnesses: [{ harnessId: input.harnessId, signInCommand: command }],
      })?.command,
    ).toBe(command);
  });

  it.each(["claude", "claude-work"])(
    "prepares a custom path for %s without losing the login store",
    (harnessId) => {
      const command =
        "CLAUDE_CONFIG_DIR='/home/me/Work dir' CLAUDE_SECURESTORAGE_CONFIG_DIR=/store claude auth login";
      const request = resolveHarnessSignInRequest({
        harnessId,
        harnessConfigs: {
          [harnessId]: {
            ...(harnessId === "claude" ? {} : { extends: "claude" }),
            instanceSettings: { configDir: { mode: "custom", path: "~/Work dir//" } },
          },
        },
        harnesses: [{ harnessId: harnessId, signInCommand: command }],
        homeDir: "/home/me",
      });
      expect(request?.command).toBe(`mkdir -p '/home/me/Work dir' && ${command}`);
    },
  );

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
        harnesses: [{ harnessId: "codex-extra", signInCommand: " codex login " }],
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
        harnesses: [{ harnessId: "codex-nodir", signInCommand: "codex login" }],
        harnessConfigs: configs,
        homeDir: "/home/me",
      }),
    ).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import type { RenProject } from "@ren/client";
import {
  buildProjectDefaultOptions,
  decodeProjectDefault,
  describeRemoval,
  encodeProjectDefault,
  nextCustomName,
  readSetupCommand,
  rebaseSetupCommand,
  sameSetupCommand,
  toProjectRows,
  writeSetupCommand,
  type ProjectConfig,
} from "./projectSettings";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { Profile } from "../harnesses/profiles";

describe("project settings", () => {
  it("lists projects by name with their kind and a short path", () => {
    const rows = toProjectRows([
      {
        projectId: "p2",
        projectDisplayName: "zeta",
        projectRootPath: "/Users/me/zeta",
        projectKind: "directory",
      },
      {
        projectId: "p1",
        projectDisplayName: "Alpha",
        projectCustomName: "Alpha",
        projectRootPath: "/srv/alpha",
        projectDefaultBaseBranch: "develop",
        projectKind: "git",
      },
    ] as RenProject[]);
    expect(rows).toEqual([
      {
        projectId: "p1",
        name: "Alpha",
        customName: "Alpha",
        rootPath: "/srv/alpha",
        path: "/srv/alpha",
        isGit: true,
        defaultBaseBranch: "develop",
      },
      {
        projectId: "p2",
        name: "zeta",
        customName: null,
        rootPath: "/Users/me/zeta",
        path: "~/zeta",
        isGit: false,
        defaultBaseBranch: "",
      },
    ]);

    const tied = [
      {
        projectId: "proj-b",
        projectDisplayName: "Docs",
        projectRootPath: "/srv/docs-b",
        projectKind: "git",
      },
      {
        projectId: "proj-a",
        projectDisplayName: "docs",
        projectRootPath: "/srv/docs-a",
        projectKind: "git",
      },
    ] as RenProject[];
    expect(toProjectRows(tied).map((row) => row.projectId)).toEqual(["proj-a", "proj-b"]);
    expect(toProjectRows(tied.toReversed()).map((row) => row.projectId)).toEqual([
      "proj-a",
      "proj-b",
    ]);
  });

  it("renames only on a real change and clears the custom name when emptied", () => {
    const row = { name: "ren", customName: null };
    expect(nextCustomName(row, " ren ")).toBeUndefined();
    expect(nextCustomName(row, "Ren app")).toBe("Ren app");
    expect(nextCustomName({ name: "Ren app", customName: "Ren app" }, "")).toBeNull();
  });

  it("writes the setup command in its original shape and keeps every other key", () => {
    const config = {
      worktree: {
        setup: ["pnpm install"],
        teardown: "rm -rf tmp",
        servicePorts: { range: "4000-4100" },
      },
      scripts: { dev: { command: "pnpm dev" } },
      custom: true,
    } as ProjectConfig;
    expect(readSetupCommand(config)).toEqual({
      text: "pnpm install",
      kind: "array",
      editable: true,
    });
    expect(writeSetupCommand(config, "pnpm install\n\n  pnpm build  ", "array")).toEqual({
      ...config,
      worktree: { ...config.worktree, setup: ["pnpm install", "pnpm build"] },
    });

    expect(writeSetupCommand({ worktree: { setup: "a" } }, "a\nb", "string")).toEqual({
      worktree: { setup: "a\nb" },
    });
    expect(writeSetupCommand(null, "make", "missing")).toEqual({ worktree: { setup: "make" } });
    expect(writeSetupCommand(null, "a\nb", "missing")).toEqual({ worktree: { setup: ["a", "b"] } });
    expect(writeSetupCommand({ worktree: { setup: "a" }, scripts: {} }, " \n", "string")).toEqual({
      scripts: {},
    });
    expect(readSetupCommand(null)).toEqual({ text: "", kind: "missing", editable: true });
  });

  it("keeps a string setup command exactly as typed, whitespace included", () => {
    const script = "cat <<EOF > .env\n  PORT=4000\nEOF\n";
    const saved = readSetupCommand({ worktree: { setup: script } });
    expect(saved).toEqual({ text: script, kind: "string", editable: true });
    expect(writeSetupCommand(null, script, "string")).toEqual({ worktree: { setup: script } });
    expect(sameSetupCommand(script, saved)).toBe(true);
    expect(sameSetupCommand(script.replace("  PORT", "PORT"), saved)).toBe(false);
  });

  it("ignores blank lines and indentation between list steps when deciding whether setup changed", () => {
    const saved = readSetupCommand({ worktree: { setup: ["a", "b"] } });
    expect(sameSetupCommand("a\n\n  b ", saved)).toBe(true);
    expect(sameSetupCommand("a", saved)).toBe(false);
  });

  it("leaves a list with multi-line steps read-only instead of splitting them", () => {
    const setup = ["cd web\npnpm i", "pnpm test"];
    const saved = readSetupCommand({ worktree: { setup } });
    expect(saved).toEqual({ text: "cd web\npnpm i\npnpm test", kind: "array", editable: false });
    expect(sameSetupCommand("anything else", saved)).toBe(true);
  });

  it("keeps an unsaved edit's shape when ren.json changes under it", () => {
    const heredoc = "cat <<EOF > .env\n  PORT=4000\nEOF\n";
    const saved = readSetupCommand({ worktree: { setup: "make" } });
    for (const remoteConfig of [{ worktree: { setup: ["make"] } }, null]) {
      const next = rebaseSetupCommand(heredoc, saved, readSetupCommand(remoteConfig));
      expect(next).toEqual({ draft: heredoc, saved });
      expect(writeSetupCommand(remoteConfig, next.draft, next.saved.kind)).toEqual({
        worktree: { setup: heredoc },
      });
    }

    const listed = readSetupCommand({ worktree: { setup: ["make"] } });
    const multiLine = readSetupCommand({ worktree: { setup: ["cd web\npnpm i", "pnpm test"] } });
    const kept = rebaseSetupCommand("make\npnpm build", listed, multiLine);
    expect(kept.saved).toMatchObject({ kind: "array", editable: true });
    expect(sameSetupCommand(kept.draft, kept.saved)).toBe(false);
    expect(rebaseSetupCommand("make", listed, multiLine)).toEqual({
      draft: multiLine.text,
      saved: multiLine,
    });
  });

  it("says what removing a project takes with it", () => {
    expect(describeRemoval({ threads: 0, isGit: false })).toBe(
      "Removing it stops its terminals. Its directory stays on disk.",
    );
    expect(describeRemoval({ threads: 1, isGit: false })).toBe(
      "Removing it archives its 1 thread and stops its terminals. Its directory stays on disk.",
    );
    expect(describeRemoval({ threads: 0, isGit: true })).toBe(
      "Removing it deletes the worktrees ren manages for it and stops its terminals. Its main checkout stays on disk.",
    );
    expect(describeRemoval({ threads: 4, isGit: true })).toBe(
      "Removing it archives its 4 threads, deletes the worktrees ren manages for it, and stops its terminals. Its main checkout stays on disk.",
    );
  });

  it("builds project default options with profiles and grouped multi-account labels", () => {
    const catalog: HarnessCatalogEntry[] = [
      { provider: "claude", label: "Claude Code", models: [], modes: [] },
      { provider: "claude-work", label: "Claude Code (Work)", models: [], modes: [] },
      { provider: "codex", label: "Codex", models: [], modes: [] },
    ];
    const profiles: Profile[] = [
      { id: "p-fast", name: "Work Fast", provider: "claude-work", model: "claude-sonnet-4-6" },
    ];
    const accounts = [
      {
        id: "claude-work",
        parentHarnessId: "claude",
        label: "Work",
        configDir: "/Users/me/.claude-work",
        enabled: true,
      },
    ];

    const built = buildProjectDefaultOptions({
      harnesses: catalog,
      profiles,
      accounts,
      current: null,
    });
    expect(built.options.map((o) => [o.value, o.label, o.accountLabel])).toEqual([
      ["", "Last used", undefined],
      ["profile:p-fast", "Work Fast", undefined],
      ["harness:claude", "Claude Code", "Default"],
      ["harness:claude-work", "Claude Code", "Work"],
      ["harness:codex", "Codex", undefined],
    ]);
    expect(built.groups?.map((g) => g.id)).toEqual(["profiles", "harnesses"]);

    expect(encodeProjectDefault({ kind: "harness", provider: "claude-work" })).toBe(
      "harness:claude-work",
    );
    expect(decodeProjectDefault("profile:p-fast")).toEqual({
      kind: "profile",
      profileId: "p-fast",
    });
    expect(decodeProjectDefault("")).toBeNull();

    const missing = buildProjectDefaultOptions({
      harnesses: catalog,
      profiles,
      accounts,
      current: { kind: "profile", profileId: "p-gone" },
    });
    expect(
      missing.options.some((o) => o.value === "profile:p-gone" && o.label === "Removed profile"),
    ).toBe(true);

    const disabledBase = buildProjectDefaultOptions({
      harnesses: [{ provider: "claude-work", label: "Claude Code (Work)", models: [], modes: [] }],
      profiles: [],
      accounts,
      current: null,
    });
    expect(disabledBase.options.map((o) => [o.value, o.label, o.accountLabel])).toEqual([
      ["", "Last used", undefined],
      ["harness:claude-work", "Claude Code", "Work"],
    ]);

    const disabledAlternate = buildProjectDefaultOptions({
      harnesses: [{ provider: "claude", label: "Claude Code", models: [], modes: [] }],
      profiles: [],
      accounts: [
        {
          id: "claude-alt",
          parentHarnessId: "claude",
          label: "Research",
          configDir: "/Users/me/.claude-alt",
          enabled: false,
        },
      ],
      current: { kind: "harness", provider: "claude-alt" },
    });
    expect(disabledAlternate.options.map((o) => [o.value, o.label, o.accountLabel])).toEqual([
      ["", "Last used", undefined],
      ["harness:claude", "Claude Code", undefined],
      ["harness:claude-alt", "Claude Code", "Research"],
    ]);
  });
});

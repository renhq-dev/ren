import { describe, expect, it, vi } from "vitest";
import type { AcpCatalogEntry } from "@ren/protocol/acp-catalog";
import {
  buildAcpAddPatch,
  buildAcpRemovePatch,
  collectHarnessIds,
  buildAddHarnessRows,
  filterAddHarnessRows,
  filterHarnesses,
  installLinkHost,
  parseAcpHarnessIds,
  prepareAddHarnessRows,
} from "./acpHarnesses";
import { must } from "../../test/assert";

const entry = (
  id: string,
  title: string,
  extra: Partial<AcpCatalogEntry> = {},
): AcpCatalogEntry => ({
  id,
  title,
  description: `${title} description`,
  version: "1.0.0",
  installLink: `https://example.com/${id}`,
  command: [id, "acp"],
  ...extra,
});

describe("buildAcpAddPatch", () => {
  it("writes the shape ren's own app writes, with an empty env when the entry has none", () => {
    expect(buildAcpAddPatch(entry("qwen-code", "Qwen Code"), new Set())).toEqual({
      providers: {
        "qwen-code": {
          extends: "acp",
          label: "Qwen Code",
          description: "Qwen Code description",
          command: ["qwen-code", "acp"],
          env: {},
        },
      },
    });
  });

  it("copies env and params without sharing the catalog's objects", () => {
    const source = entry("factory-droid", "Factory Droid", {
      env: { DROID_DISABLE_AUTO_UPDATE: "true" },
      params: { supportsMcpServers: false },
    });
    const config = buildAcpAddPatch(source, new Set())!.providers["factory-droid"];
    expect(must(config).env).toEqual({ DROID_DISABLE_AUTO_UPDATE: "true" });
    expect(must(config).params).toEqual({ supportsMcpServers: false });
    expect(must(config).env).not.toBe(source.env);
    expect(must(config).command).not.toBe(source.command);
  });

  it("refuses to write an ID the host already has, whatever its case", () => {
    expect(buildAcpAddPatch(entry("cursor", "Cursor"), new Set(["cursor"]))).toBeNull();
    expect(buildAcpAddPatch(entry("Cursor", "Cursor"), new Set(["cursor"]))).toBeNull();
  });
});

describe("collectHarnessIds", () => {
  it("joins the snapshot and every config key, so a disabled or broken entry still counts as added", () => {
    const ids = collectHarnessIds([{ harnessId: "Claude" }], {
      kilo: { enabled: false },
      " Junie ": {},
    });
    expect([...ids].sort()).toEqual(["claude", "junie", "kilo"]);
  });
});

describe("buildAcpRemovePatch", () => {
  const providers = {
    "qwen-code": { extends: "acp", label: "Qwen Code" },
    "claude-work": { extends: "claude", label: "Work" },
    claude: { shownModels: [] },
  };

  it("removes an ACP harness by its config key", () => {
    expect(buildAcpRemovePatch("qwen-code", providers)).toEqual({ removeProviders: ["qwen-code"] });
    expect(buildAcpRemovePatch("QWEN-CODE", providers)).toEqual({ removeProviders: ["qwen-code"] });
  });

  it("never removes built-in harnesses, accounts, or IDs the config doesn't hold", () => {
    expect(buildAcpRemovePatch("claude", providers)).toBeNull();
    expect(buildAcpRemovePatch("claude-work", providers)).toBeNull();
    expect(buildAcpRemovePatch("vtcode", providers)).toBeNull();
    expect(buildAcpRemovePatch("qwen-code", undefined)).toBeNull();
  });
});

describe("parseAcpHarnessIds", () => {
  it("lists only entries that extend acp", () => {
    expect(
      parseAcpHarnessIds({
        vtcode: { extends: "acp" },
        "Qwen-Code": { extends: " ACP " },
        "claude-work": { extends: "claude" },
        opencode: { enabled: false },
        broken: "nope",
      }),
    ).toEqual(["qwen-code", "vtcode"]);
    expect(parseAcpHarnessIds(undefined)).toEqual([]);
  });
});

describe("filterHarnesses", () => {
  const catalog = [
    entry("qwen-code", "Qwen Code"),
    entry("cline", "Cline"),
    entry("kilo", "Kilo"),
    entry("amp-acp", "Amp"),
    entry("vtcode", "VT Code"),
  ];

  it("sorts by title with no query and breaks title ties deterministically by id", () => {
    expect(filterHarnesses(catalog, "  ").map((item) => item.title)).toEqual([
      "Amp",
      "Cline",
      "Kilo",
      "Qwen Code",
      "VT Code",
    ]);
    const tied = [entry("b-agent", "Same"), entry("a-agent", "same")];
    expect(filterHarnesses(tied, "").map((item) => item.id)).toEqual(["a-agent", "b-agent"]);
    expect(filterHarnesses(tied.toReversed(), "").map((item) => item.id)).toEqual([
      "a-agent",
      "b-agent",
    ]);
  });

  it("matches titles and IDs, title prefixes first, then word starts, then the rest", () => {
    expect(filterHarnesses(catalog, "code").map((item) => item.id)).toEqual([
      "qwen-code",
      "vtcode",
    ]);
    expect(filterHarnesses(catalog, "c").map((item) => item.id)).toEqual([
      "cline",
      "qwen-code",
      "vtcode",
      "amp-acp",
      "kilo",
    ]);
    expect(filterHarnesses(catalog, "acp").map((item) => item.id)).toEqual(["amp-acp"]);
  });

  it("needs every term to match and ignores case", () => {
    expect(filterHarnesses(catalog, "QWEN code").map((item) => item.id)).toEqual(["qwen-code"]);
    expect(filterHarnesses(catalog, "qwen kilo")).toEqual([]);
  });

  it("reuses WeakMap normalized and clean-ID indexes across repeated harness searches", () => {
    const corpus = Array.from({ length: 30 }, (_, i) => entry(`Agent-${i}`, `Agent ${i}`));
    const hosted = [
      {
        harnessId: "Hosted-One",
        label: "Hosted One",
        placement: "not_installed" as const,
        installUrl: null,
      },
    ];
    const hostIds = new Set(["agent-0"]);
    expect(filterHarnesses(corpus, "agent 15")).toHaveLength(1);
    expect(buildAddHarnessRows(corpus, hostIds, hosted, "agent 15")).toHaveLength(1);
    const prepared = prepareAddHarnessRows(corpus, hostIds, hosted);
    expect(filterAddHarnessRows(prepared, "agent 15")).toHaveLength(1);

    const normalizeSpy = vi.spyOn(String.prototype, "normalize");
    const lowerSpy = vi.spyOn(String.prototype, "toLowerCase");
    try {
      expect(filterHarnesses(corpus, "agent 18").map((item) => item.id)).toEqual(["Agent-18"]);
      expect(buildAddHarnessRows(corpus, hostIds, hosted, "agent 24").map((r) => r.id)).toEqual([
        "Agent-24",
      ]);
      expect(filterAddHarnessRows(prepared, "hosted").map((r) => r.id)).toEqual(["Hosted-One"]);
      expect(normalizeSpy.mock.calls.length).toBe(3);
      expect(lowerSpy.mock.calls.length).toBe(0);
    } finally {
      normalizeSpy.mockRestore();
      lowerSpy.mockRestore();
    }
  });
});

describe("filterHarnesses descriptions", () => {
  it("matches descriptions after names", () => {
    const catalog = [
      entry("cline", "Cline", { description: "Autonomous coding agent CLI" }),
      entry("auto", "Autohand Code", { description: "Coding agent" }),
      entry("kilo", "Kilo", { description: "Open source" }),
    ];
    expect(filterHarnesses(catalog, "auto").map((item) => item.id)).toEqual(["auto", "cline"]);
    expect(filterHarnesses(catalog, "open source").map((item) => item.id)).toEqual(["kilo"]);
  });
});

describe("buildAddHarnessRows", () => {
  const catalog = [
    entry("cline", "Cline"),
    entry("qwen-code", "Qwen Code"),
    entry("cursor", "Cursor"),
  ];

  it("merges catalog entries the host lacks with harnesses it can't run, alphabetically", () => {
    const rows = buildAddHarnessRows(
      catalog,
      new Set(["claude", "cursor", "omp", "copilot"]),
      [
        {
          harnessId: "omp",
          label: "Oh My Pi",
          placement: "not_installed",
          installUrl: "https://omp.sh",
        },
        { harnessId: "copilot", label: "Copilot", placement: "not_installed", installUrl: null },
        {
          harnessId: "cursor",
          label: "Cursor",
          placement: "unavailable",
          installUrl: "https://cursor.com",
        },
      ],
      "",
    );
    expect(rows.map((row) => [row.kind, row.id])).toEqual([
      ["catalog", "cline"],
      ["host", "copilot"],
      ["host", "cursor"],
      ["host", "omp"],
      ["catalog", "qwen-code"],
    ]);
    expect(rows.find((row) => row.id === "omp")).toMatchObject({ installUrl: "https://omp.sh/" });
    expect(rows.find((row) => row.id === "copilot")).toMatchObject({ installUrl: null });
    expect(rows.find((row) => row.id === "cursor")).toMatchObject({
      installUrl: null,
      description: "Cursor description",
    });
  });

  it("leads with the major harnesses until a search ranks by match", () => {
    const hosted = ["mistral-vibe", "opencode", "codex", "claude", "antigravity"].map(
      (harnessId) => ({
        harnessId,
        label: harnessId,
        placement: "not_installed" as const,
        installUrl: null,
      }),
    );
    const all = [...catalog, entry("gemini", "Gemini CLI")];
    const ids = (query: string) =>
      buildAddHarnessRows(all, new Set(), hosted, query).map((row) => row.id);
    expect(ids(" ")).toEqual([
      "claude",
      "codex",
      "antigravity",
      "opencode",
      "gemini",
      "mistral-vibe",
      "cline",
      "cursor",
      "qwen-code",
    ]);
    expect(ids("c").slice(0, 4)).toEqual(["claude", "cline", "codex", "cursor"]);
  });

  it("puts a removed catalog harness back as Add, and searches both kinds", () => {
    const hosted = [
      {
        harnessId: "omp",
        label: "Oh My Pi",
        placement: "not_installed" as const,
        installUrl: null,
      },
    ];
    const added = buildAddHarnessRows(catalog, new Set(["qwen-code", "omp"]), hosted, "");
    expect(added.map((row) => row.id)).not.toContain("qwen-code");
    const removed = buildAddHarnessRows(catalog, new Set(["omp"]), hosted, "");
    expect(removed.find((row) => row.id === "qwen-code")?.kind).toBe("catalog");
    expect(
      buildAddHarnessRows(catalog, new Set(["omp"]), hosted, "pi").map((row) => row.id),
    ).toEqual(["omp"]);
    expect(
      buildAddHarnessRows(catalog, new Set(["omp"]), hosted, "qwen description").map(
        (row) => row.id,
      ),
    ).toEqual(["qwen-code"]);
    const described = [{ ...must(hosted[0]), description: "Coding agent with native approvals" }];
    expect(
      buildAddHarnessRows(catalog, new Set(["omp"]), described, "native approvals").map(
        (row) => row.id,
      ),
    ).toEqual(["omp"]);
  });

  it("takes each row's icon from where the row comes from and drops unsafe or irrelevant install links", () => {
    const rows = buildAddHarnessRows(
      [
        entry("cline", "Cline", { iconSvg: "<svg>catalog</svg>" }),
        entry("qwen-code", "Qwen Code", { iconSvg: "<svg>catalog</svg>" }),
      ],
      new Set(["qwen-code", "omp", "kilo"]),
      [
        {
          harnessId: "qwen-code",
          label: "Qwen Code",
          placement: "not_installed",
          installUrl: "https://qwen.example/docs",
          iconSvg: "<svg>host</svg>",
        },
        {
          harnessId: "omp",
          label: "Oh My Pi",
          placement: "not_installed",
          installUrl: "javascript:alert(1)",
        },
        {
          harnessId: "kilo",
          label: "Kilo",
          placement: "unavailable",
          installUrl: "https://kilo.example",
        },
      ],
      "",
    );
    const row = (id: string) => rows.find((candidate) => candidate.id === id);
    expect(row("cline")).toMatchObject({ kind: "catalog", iconSvg: "<svg>catalog</svg>" });
    expect(row("qwen-code")).toMatchObject({
      kind: "host",
      iconSvg: "<svg>host</svg>",
      installUrl: "https://qwen.example/docs",
    });
    expect(row("omp")).toMatchObject({ installUrl: null });
    expect(row("kilo")).toMatchObject({ installUrl: null });
  });
});

describe("installLinkHost", () => {
  it("names the site an install link opens", () => {
    expect(installLinkHost("https://www.augmentcode.com/")).toBe("augmentcode.com");
    expect(
      installLinkHost("https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md"),
    ).toBe("github.com");
    expect(installLinkHost("not a url")).toBe("not a url");
  });
});

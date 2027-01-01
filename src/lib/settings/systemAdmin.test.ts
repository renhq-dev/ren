import { describe, expect, it } from "vitest";
import type { HarnessCatalogEntry } from "../harnesses/models";
import { formatBuildTooltip } from "../platform/appUpdateState";
import {
  applyTitlesEdit,
  assignModel,
  serverFacts,
  describeServerBuild,
  describePrimaryHost,
  describeSpeechModel,
  diagnosticsFileName,
  splitSpeechModels,
  pickForSlot,
  pickModel,
  readServerSummary,
  readDictation,
  readPromptPredictions,
  readThreadTitles,
  readMainCheckoutAutoUpdate,
  readVisuals,
  samePick,
  summarizePromptPredictions,
  summarizeThreadTitles,
  threadTitlesPatch,
  titlesChanges,
  titlesDraft,
  type SpeechModel,
} from "./systemAdmin";

const MB = 1024 * 1024;
const model = (patch: Partial<SpeechModel> = {}): SpeechModel => ({
  id: "parakeet",
  label: "Parakeet v2",
  description: "English",
  languages: ["en"],
  downloadSizeBytes: 100 * MB,
  isDefault: false,
  inUse: false,
  status: "not_installed",
  ...patch,
});

describe("systemAdmin speech and server", () => {
  it("reads dictation, describes and splits speech models, and names the diagnostics file", () => {
    const cfg = (features: unknown) => ({ features }) as Parameters<typeof readDictation>[0];
    expect(
      readDictation(cfg({ dictation: { enabled: true, stt: { model: "parakeet-v2" } } })),
    ).toEqual({ enabled: true });
    expect(readDictation(cfg(undefined))).toBeNull();

    expect(
      describeSpeechModel(model({ status: "downloading", receivedBytes: 45, totalBytes: 100 }))
        .text,
    ).toBe("100.0 MB, 45% downloaded");
    expect(describeSpeechModel(model({ status: "failed", error: "No network" }))).toEqual({
      text: "No network",
      danger: true,
    });

    const absent = model({ id: "absent" });
    const relevant = [
      model({ id: "chosen", inUse: true }),
      model({ id: "installed", status: "installed" }),
      model({ id: "downloading", status: "downloading" }),
      model({ id: "extracting", status: "extracting" }),
      model({ id: "failed", status: "failed" }),
    ];
    expect(splitSpeechModels([absent, ...relevant])).toEqual({
      shown: [...relevant, absent],
      other: [],
    });
    expect(splitSpeechModels([absent])).toEqual({ shown: [absent], other: [] });

    expect(diagnosticsFileName(new Date("2026-12-15T09:08:07.123Z"))).toBe(
      "ren-diagnostics-2026-12-15-09-08-07.txt",
    );
  });

  it("describes how the primary host runs, and counts clients only once they're known", () => {
    const describe = (mode: Parameters<typeof describePrimaryHost>[1], clients: number | null) =>
      describePrimaryHost(true, mode, "127.0.0.1:5173", clients);
    expect(describe("service", 2)).toBe("Background service on 127.0.0.1:5173, 2\u00a0clients");
    expect(describe("terminal", 1)).toBe("Running in terminal on 127.0.0.1:5173, 1\u00a0client");
    expect(describe("dev", null)).toBe("Dev on 127.0.0.1:5173");
    expect(describe(null, null)).toBe("Running on 127.0.0.1:5173");
    expect(describePrimaryHost(false, "service", "127.0.0.1:5173", 2)).toBe("Not connected");
  });

  it("reads the server summary, preferring its status over the handshake", () => {
    type Info = Parameters<typeof readServerSummary>[0];
    type Status = Parameters<typeof readServerSummary>[1];
    const builtAt = "2026-12-22T10:42:00.000Z";
    const info = {
      version: "0.22.1",
      renBuild: "edc3c2275470",
      renBuiltAt: builtAt,
      hostname: "Studio",
    } as Info;
    const status = {
      version: "0.22.3",
      renBuild: "f00dfeed1234",
      listen: "127.0.0.1:6768",
      extraListeners: [
        { address: "100.1:6768", state: "listening" },
        { address: "100.2:6768", state: "waiting" },
      ],
    } as unknown as Status;

    const live = readServerSummary(info, status, [{ socketCount: 1 }, { socketCount: 0 }]);
    expect(live).toEqual({
      hostname: "Studio",
      version: "0.22.3",
      build: "f00dfeed1234",
      builtAt: "",
      listen: ["127.0.0.1:6768", "100.1:6768"],
      clients: 1,
    });
    expect(serverFacts(live)).toEqual([
      {
        id: "version",
        label: "Version",
        value: "v0.22.3",
        mono: true,
        detail: "(f00dfeed)",
        tooltip: formatBuildTooltip("f00dfeed1234", ""),
      },
      { id: "listen", label: "Listening on", value: "127.0.0.1:6768, 100.1:6768", mono: true },
      { id: "clients", label: "Clients", value: "1 connected" },
    ]);

    const handshake = readServerSummary(info, null, null);
    expect(handshake).toMatchObject({
      version: "0.22.1",
      build: "edc3c2275470",
      builtAt,
      listen: [],
      clients: null,
    });
    expect(describeServerBuild(handshake)).toEqual({
      text: "v0.22.1, edc3c227",
      tooltip: formatBuildTooltip("edc3c2275470", builtAt),
    });
    expect(
      describeServerBuild(readServerSummary({ version: "0.22.1" } as Info, null, null)),
    ).toEqual({
      text: "v0.22.1",
    });
    expect(describeServerBuild(readServerSummary(null, null, null))).toBeNull();
    expect(serverFacts(null)).toEqual([]);
  });
});

describe("thread titles, visuals, and predictions", () => {
  type Config = Parameters<typeof readThreadTitles>[0];
  const cfg = (patch: Record<string, unknown>) =>
    ({
      metadataGeneration: { providers: [] },
      ren: {
        threadTitles: { enabled: false },
        visuals: { enabled: false },
        promptPredictions: { enabled: false },
        mainCheckoutAutoUpdate: { enabled: false },
      },
      ...patch,
    }) as unknown as Config;
  const luna = { provider: "codex", model: "gpt-6-luna", thinkingOptionId: "low" };
  const hydrogen = { provider: "antigravity", model: "gemini-4-hydrogen", thinkingOptionId: "low" };
  const catalog: HarnessCatalogEntry[] = [
    {
      harnessId: "claude",
      label: "Claude Code",
      permissions: [],
      models: [
        { id: "haiku", label: "Haiku", reasoningOptions: [{ id: "low", label: "Low" }] },
        { id: "sonnet", label: "Sonnet", reasoningOptions: [] },
      ],
    },
  ];

  it("reads the feature switches", () => {
    const ren = {
      threadTitles: { enabled: true },
      visuals: { enabled: false },
      promptPredictions: { enabled: true, model: "claude/haiku" },
      mainCheckoutAutoUpdate: { enabled: true },
    };
    const on = cfg({ ren });
    expect(readThreadTitles(on)).toMatchObject({ enabled: true });
    expect(summarizeThreadTitles(readThreadTitles(on), catalog)).toBe("Default style, Auto model");
    expect(readVisuals(on)).toEqual({ enabled: false });
    expect(readMainCheckoutAutoUpdate(on)).toEqual({ enabled: true });
    expect(readPromptPredictions(on).enabled).toBe(true);
    expect(summarizePromptPredictions(readPromptPredictions(on), catalog)).toBe(
      "Claude Code / Haiku",
    );
  });

  it("splits title edits, preserves untouched halves, promotes slots, and restores saved reasoning levels", () => {
    const titles = {
      ...readThreadTitles(cfg({ metadataGeneration: { providers: [hydrogen, luna] } })),
      instructions: "Short.",
    };
    expect(
      titlesChanges(titles, {
        models: { primary: hydrogen, fallback: luna, rest: [] },
        instructions: " Short. ",
      }),
    ).toEqual({ models: null, instructions: null });
    expect(titlesChanges(titles, { models: null, instructions: "  " })).toEqual({
      models: null,
      instructions: "",
    });
    expect(
      applyTitlesEdit(titles, {
        models: { primary: luna, fallback: null, rest: [] },
        instructions: null,
      }),
    ).toMatchObject({ primary: luna, instructions: "Short." });

    expect(pickModel(luna, { harness: "claude", model: "haiku" }, catalog)).toEqual({
      provider: "claude",
      model: "haiku",
      thinkingOptionId: "low",
    });
    expect(pickModel(luna, { harness: "claude", model: "sonnet" }, catalog)).toEqual({
      provider: "claude",
      model: "sonnet",
    });

    const three = readThreadTitles(
      cfg({
        metadataGeneration: { providers: [hydrogen, luna, { provider: "claude", model: "haiku" }] },
      }),
    );
    const promoted = assignModel(titlesDraft(three), "primary", luna);
    expect(threadTitlesPatch(promoted).providers).toEqual([
      luna,
      { provider: "claude", model: "haiku" },
    ]);
    expect(threadTitlesPatch(assignModel(titlesDraft(three), "primary", null)).providers).toEqual(
      [],
    );

    const high = { ...hydrogen, thinkingOptionId: "high" };
    const dup = readThreadTitles(cfg({ metadataGeneration: { providers: [hydrogen, high] } }));
    const cleared = assignModel(titlesDraft(dup), "fallback", null);
    const pick = pickForSlot(
      dup,
      cleared,
      "fallback",
      { harness: "antigravity", model: "gemini-4-hydrogen" },
      catalog,
    );
    expect([pick, samePick(pick, cleared.primary)]).toEqual([high, false]);
  });
});

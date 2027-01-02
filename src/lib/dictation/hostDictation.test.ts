import { afterEach, describe, expect, it, vi } from "vitest";
import type { RenDaemonClient } from "../daemon/client";
import { getHostConfigStore, setPrimaryHostConfigStore } from "../daemon/hostConfigStore";
import { dictationAvailable, dictationOff } from "./hostDictation";

const dictationConfig = vi.hoisted(() => ({
  engine: "host" as "host" | "gemini",
  engineKnown: true,
}));

vi.mock("./dictationSupport", () => ({ canDictate: () => true }));
vi.mock("./dictationConfigStore", () => ({
  getDictationConfigStore: () => ({
    engineKnown: () => dictationConfig.engineKnown,
    config: () => ({ engine: dictationConfig.engine }),
  }),
}));

function makeHostConfig(enabled: boolean) {
  const client = {
    config: {
      get: vi.fn(async () => ({ config: { features: { dictation: { enabled } } } })),
      patch: vi.fn(async (patch: { features?: { dictation?: { enabled?: boolean } } }) => ({
        config: {
          features: { dictation: { enabled: patch.features?.dictation?.enabled ?? enabled } },
        },
      })),
    },
  } as unknown as RenDaemonClient;
  return getHostConfigStore(client);
}

afterEach(() => {
  setPrimaryHostConfigStore(null);
  dictationConfig.engine = "host";
  dictationConfig.engineKnown = true;
});

describe("dictationAvailable", () => {
  it("hides the mic only for the host engine with the primary host's dictation off", async () => {
    const primary = makeHostConfig(false);
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    expect(dictationOff()).toBe(true);
    expect(dictationAvailable()).toBe(false);
    await primary.patch({ features: { dictation: { enabled: true } } });
    expect(dictationAvailable()).toBe(true);
  });

  it("keeps the mic for Gemini Live whatever the daemon flag says", async () => {
    dictationConfig.engine = "gemini";
    const primary = makeHostConfig(false);
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    expect(dictationAvailable()).toBe(true);
  });

  it("keeps the mic until both the flag and the voice settings are known", async () => {
    expect(dictationAvailable()).toBe(true);
    dictationConfig.engineKnown = false;
    const primary = makeHostConfig(false);
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    expect(dictationAvailable()).toBe(true);
  });

  it("ignores peer host dictation changes", async () => {
    const primary = makeHostConfig(true);
    const peer = makeHostConfig(false);
    setPrimaryHostConfigStore(primary);
    await primary.forceRefresh();
    await peer.patch({ features: { dictation: { enabled: false } } });
    expect(dictationOff()).toBe(false);
    expect(dictationAvailable()).toBe(true);
  });
});

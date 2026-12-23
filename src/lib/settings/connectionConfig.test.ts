import { createRoot, createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { createConnectionConfigSync } from "./connectionConfig";
import { createInstructionsStore } from "./instructionsStore";
import { arePromptPredictionsEnabled, setPromptPredictionsEnabled } from "./promptPredictionsStore";

const settle = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => setPromptPredictionsEnabled(false));

it("keeps the thread prompt and prompt predictions through a reconnect, and clears them when the connection fails", async () => {
  let respond: () => Promise<unknown> = async () => ({
    config: { appendSystemPrompt: "Be brief." },
  });
  const get = vi.fn(() => respond());
  const client = { config: { get } } as unknown as RenDaemonClient;
  const instructions = createInstructionsStore({
    api: { load: vi.fn(async () => ({})), save: vi.fn(), applied: vi.fn() } as never,
  });
  const [connState, setConnState] = createSignal<DaemonConnState>("connecting");
  const dispose = createRoot((d) => {
    createConnectionConfigSync({
      daemon: { connState, getClient: () => client, getClientForHost: () => client },
      instructions,
    });
    return d;
  });

  const drops: ((err: Error) => void)[] = [];
  const loaded = respond;
  respond = () =>
    new Promise((_, reject) => {
      drops.push(reject);
    });
  setConnState("connected");
  setConnState("reconnecting");
  expect(drops).toHaveLength(2);
  for (const drop of drops) drop(new Error("Connection lost"));
  await settle();
  expect(instructions.threadPromptError()).toBeNull();

  respond = loaded;
  setConnState("connected");
  await settle();
  setPromptPredictionsEnabled(true);
  const calls = get.mock.calls.length;
  setConnState("reconnecting");
  expect([instructions.threadPrompt(), arePromptPredictionsEnabled()]).toEqual(["Be brief.", true]);
  setConnState("connected");
  expect(instructions.threadPrompt()).toBe("Be brief.");
  expect(get.mock.calls.length).toBeGreaterThan(calls);

  setConnState("error");
  expect([instructions.threadPrompt(), arePromptPredictionsEnabled()]).toEqual([null, false]);
  dispose();
});

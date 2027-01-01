import { expect, it } from "vitest";
import { load, save } from "./draftStorage";

it("hydrates an existing v1 draft and preserves the stored field names on edits", () => {
  const key = "ren.newThreadDraft.v1";
  const stored = {
    text: "before",
    hostId: "peer",
    hasExplicitHost: true,
    destination: { kind: "workspace", workspaceId: "peer:w1", projectId: "p1" },
    worktreeOptions: null,
    folderId: "folder",
    hasExplicitFolder: true,
    provider: "codex",
    modelId: "gpt",
    thinkingOptionId: "high",
    modeId: "ask",
    harnessOrigin: "manual",
    profileId: "review",
    systemPrompt: "Review carefully",
    systemPromptSource: "Review",
    providerOptions: { service_tier: "fast" },
    carriesOptions: false,
    createdWorkspaceId: "peer:w1",
    pendingAgentId: "peer:t1",
    pendingClientMessageId: "m1",
    pendingHadImages: false,
    pendingHadAttachments: false,
  };
  const data = new Map([[key, JSON.stringify(stored)]]);
  const storage = {
    getItem: (name: string) => data.get(name) ?? null,
    setItem: (name: string, value: string) => data.set(name, value),
    removeItem: (name: string) => data.delete(name),
  };
  const draft = load(storage);
  expect(draft).toMatchObject({
    location: stored.destination,
    harnessId: "codex",
    reasoningId: "high",
    permissionId: "ask",
    instructions: stored.systemPrompt,
    instructionsSource: stored.systemPromptSource,
    harnessOptions: stored.providerOptions,
    createdLocationId: "peer:w1",
    pendingThreadId: "peer:t1",
  });
  save({ ...draft, text: "after", reasoningId: "low" }, storage);
  expect(JSON.parse(storage.getItem(key) ?? "null")).toEqual({
    ...stored,
    text: "after",
    thinkingOptionId: "low",
  });
});
